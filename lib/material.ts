import type { Item, Room, Wall } from "@/store/useScene";
import { HEX_RE, type Target } from "@/lib/ai/types";

// ---- Modelo de material (aparência de uma superfície) ----
// cor: cor lisa. textura: imagem repetida; `ref` é uma URL/dataURL resolvida por resolveTextureRef;
// `escala` = cm por repetição (padrão 100); `cor` = tint multiplicado sobre a imagem; `rotacao` = graus.
export type Material =
  | { tipo: "cor"; cor: string }
  | { tipo: "textura"; ref: string; escala?: number; cor?: string; rotacao?: number };

export const DEFAULT_ESCALA = 100;
export const MIN_ESCALA = 1;
export const MAX_ESCALA = 2000;
const MAX_REF = 3_000_000; // dataURL cabe (o persist em localStorage tem ~5 MB no total)

// Texturas que o chat pode referenciar. PONTO DE ENCAIXE da biblioteca (upload/foto/catálogo):
// quando existir, devolver aqui [{ ref, nome }]. Vazio = a IA nunca aplica textura.
export function availableTextures(): { ref: string; nome: string }[] {
  return [];
}

// ref -> URL carregável, ou null (inválida). Aceita dataURL de imagem, caminho do próprio site e http(s).
// ENCAIXE: se a biblioteca usar ids opacos (ex.: "lib:porcelanato-01"), resolva-os aqui.
export function resolveTextureRef(ref: unknown): string | null {
  if (typeof ref !== "string" || !ref || ref.length > MAX_REF) return null;
  if (/^data:image\/(png|jpe?g|webp|gif);base64,[a-z0-9+/=]+$/i.test(ref)) return ref;
  if (/^\/(?!\/)[^\s]*$/.test(ref) || /^https?:\/\/[^\s]+$/i.test(ref)) return ref;
  return null;
}

// Valida e normaliza (tolerante): devolve um Material limpo ou null. Campos opcionais inválidos são descartados.
export function normalizeMaterial(raw: unknown): Material | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  if (m.tipo === "cor") return typeof m.cor === "string" && HEX_RE.test(m.cor) ? { tipo: "cor", cor: m.cor.toLowerCase() } : null;
  if (m.tipo === "textura") {
    if (resolveTextureRef(m.ref) === null) return null;
    const out: Material = { tipo: "textura", ref: m.ref as string };
    if (typeof m.escala === "number" && Number.isFinite(m.escala) && m.escala > 0) out.escala = Math.min(MAX_ESCALA, Math.max(MIN_ESCALA, m.escala));
    if (typeof m.cor === "string" && HEX_RE.test(m.cor)) out.cor = m.cor.toLowerCase();
    if (typeof m.rotacao === "number" && Number.isFinite(m.rotacao)) out.rotacao = m.rotacao % 360;
    return out;
  }
  return null;
}

// Leitura ÚNICA do material de uma entidade. `material` válido vence; senão o legado `cor` (parede/item)
// ou `pisoCor` (cômodo) vira material de tipo cor. null = aparência padrão da entidade.
export function getMaterial(e: { material?: unknown; cor?: unknown; pisoCor?: unknown }): Material | null {
  const m = normalizeMaterial(e.material);
  if (m) return m;
  const legacy = e.cor ?? e.pisoCor;
  return typeof legacy === "string" && HEX_RE.test(legacy) ? { tipo: "cor", cor: legacy } : null;
}

// Cor para texto/contexto da IA (ex.: "#aabbcc" ou "textura").
export function describeMaterial(m: Material | null): string | undefined {
  return !m ? undefined : m.tipo === "cor" ? m.cor : "textura";
}

// ---- Escrita ----
// Decisão: `material` é a fonte da verdade e, para tipo cor, `cor` (parede/item) e `pisoCor` (cômodo) são mantidos
// SINCRONIZADOS (leitores antigos e cenas já salvas continuam funcionando). Textura: parede/item perdem `cor`;
// o cômodo mantém `pisoCor` (campo obrigatório) como cor de reserva. null remove o material (cômodo volta ao padrão).
export type Counts = { wall: number; room: number; item: number };
type Data = { items: Item[]; walls: Wall[]; rooms: Room[] };

// Aplica (ou remove, material=null) em alvos que existem. Puro. Cadeado NÃO bloqueia: protege geometria, não aparência.
export function applyMaterialTargets(d: Data, targets: Target[], material: Material | null, floorDefault: string): Data & { counts: Counts; ignored: number } {
  const want = new Map(targets.map((t) => [t.id + "|" + t.kind, t]));
  const counts: Counts = { wall: 0, room: 0, item: 0 };
  const has = (id: string, kind: Target["kind"]) => want.has(id + "|" + kind);
  const set = <T extends Item | Wall>(o: T, kind: "wall" | "item"): T => {
    if (!has(o.id, kind)) return o;
    counts[kind]++;
    const { cor: _c, material: _m, ...rest } = o;
    void _c;
    void _m;
    if (!material) return rest as T;
    return (material.tipo === "cor" ? { ...rest, material, cor: material.cor } : { ...rest, material }) as T;
  };
  const items = d.items.map((i) => set(i, "item"));
  const walls = d.walls.map((w) => set(w, "wall"));
  const rooms = d.rooms.map((r) => {
    if (!has(r.id, "room")) return r;
    counts.room++;
    const { material: _m, ...rest } = r;
    void _m;
    if (!material) return { ...rest, pisoCor: floorDefault };
    return material.tipo === "cor" ? { ...rest, material, pisoCor: material.cor } : { ...rest, material };
  });
  const found = counts.wall + counts.room + counts.item;
  return { items, walls, rooms, counts, ignored: want.size - found };
}

const plural = (n: number, s: string, p: string) => `${n} ${n === 1 ? s : p}`;
export function describeCounts(c: Counts): string {
  return [
    c.wall && plural(c.wall, "parede", "paredes"),
    c.room && plural(c.room, "piso", "pisos"),
    c.item && plural(c.item, "item", "itens"),
  ]
    .filter(Boolean)
    .join(", ");
}

// Mistura a cor com o âmbar de seleção, mantendo a cor base visível (t = peso do âmbar).
export function tint(hex: string, t = 0.45, to = "#f59e0b"): string {
  const p = (h: string, i: number) => parseInt(h.slice(1 + i * 2, 3 + i * 2), 16);
  const c = [0, 1, 2].map((i) => Math.round(p(hex, i) * (1 - t) + p(to, i) * t));
  return "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
}
