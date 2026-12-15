import { z } from "zod";
import { MAX_ESCALA, MIN_ESCALA, resolveTextureRef } from "@/lib/material";
import { HEX_RE, MAX_ACOES, MAX_ALVOS, MAX_AREA, MAX_DIM, MIN_AREA, MIN_DIM, type Action, type SceneContext, type TargetKind } from "./types";

// Schema "frouxo" mostrado ao LLM (flat, sem uniões: funciona em Gemini e Bedrock).
// A validação real (whitelist, ids conhecidos, hex) é feita em sanitizeActions.
export const TargetLooseSchema = z.object({
  id: z.string().describe("id EXATO copiado do contexto da cena"),
  kind: z.enum(["wall", "room", "item"]).describe("wall=parede, room=piso do cômodo, item=objeto"),
});
export const AncoraLooseSchema = z.object({
  h: z.enum(["esq", "centro", "dir"]).optional().describe("lado horizontal que fica PARADO: esq (padrão), centro ou dir"),
  v: z.enum(["topo", "centro", "base"]).optional().describe("lado vertical que fica PARADO: topo (padrão), centro ou base"),
});
export const ActionLooseSchema = z.object({
  type: z.enum(["aplicar_material", "redimensionar"]).describe("aplicar_material (cor/textura) ou redimensionar (tamanho de cômodo/parede/item)"),
  alvos: z.array(TargetLooseSchema).optional().describe("aplicar_material: superfícies/objetos que recebem o material"),
  alvo: TargetLooseSchema.optional().describe("redimensionar: o cômodo, parede ou item a redimensionar (id copiado do contexto)"),
  tipoMaterial: z.enum(["cor", "textura"]).optional().describe("aplicar_material: cor = cor lisa; textura = só com texturaRef vinda de texturasDisponiveis"),
  cor: z.string().optional().describe("tipoMaterial=cor: cor em hex #rrggbb (converta nomes para hex). Em textura: tint opcional"),
  texturaRef: z.string().optional().describe("tipoMaterial=textura: ref EXATA de texturasDisponiveis; nunca invente"),
  escala: z.number().optional().describe("textura: centímetros por repetição (opcional)"),
  largura: z.number().optional().describe("redimensionar, em CM (3 m = 300): cômodo = vão interno no eixo x; item = eixo x"),
  comprimento: z.number().optional().describe("redimensionar, em CM: cômodo = vão interno no eixo z; parede = comprimento; item = profundidade (eixo z)"),
  altura: z.number().optional().describe("redimensionar, em CM: altura das paredes do cômodo, da parede ou do item"),
  espessura: z.number().optional().describe("redimensionar, em CM: espessura das paredes do cômodo ou da parede"),
  area: z.number().optional().describe("redimensionar cômodo, em M² (não cm): mantém a largura e ajusta o comprimento"),
  ancora: AncoraLooseSchema.optional().describe("redimensionar cômodo/parede: lado que fica parado; omita se o usuário não disse (padrão topo-esquerdo)"),
});

// Schema estrito (saída da rota; só vai ao cliente, pode ser união).
const TargetSchema = z.object({ id: z.string().min(1).max(64), kind: z.enum(["wall", "room", "item"]) });
const dim = z.number().min(MIN_DIM).max(MAX_DIM);
export const MaterialActionSchema = z.object({
  type: z.literal("aplicar_material"),
  alvos: z.array(TargetSchema).min(1).max(MAX_ALVOS),
  material: z.discriminatedUnion("tipo", [
    z.object({ tipo: z.literal("cor"), cor: z.string().regex(HEX_RE) }),
    z.object({
      tipo: z.literal("textura"),
      ref: z.string().min(1).max(200),
      escala: z.number().min(MIN_ESCALA).max(MAX_ESCALA).optional(),
      cor: z.string().regex(HEX_RE).optional(),
    }),
  ]),
});
export const ResizeActionSchema = z.object({
  type: z.literal("redimensionar"),
  alvo: TargetSchema,
  largura: dim.optional(),
  comprimento: dim.optional(),
  altura: dim.optional(),
  espessura: dim.optional(),
  area: z.number().min(MIN_AREA).max(MAX_AREA).optional(),
  ancora: z.object({ h: z.enum(["esq", "centro", "dir"]).optional(), v: z.enum(["topo", "centro", "base"]).optional() }).optional(),
});
export const ActionSchema = z.discriminatedUnion("type", [MaterialActionSchema, ResizeActionSchema]);

export const knownIds = (ctx: SceneContext): Set<string> => new Set(kindsById(ctx).keys());

// id -> kind conhecido no contexto (para conferir que o kind do alvo bate com o id).
function kindsById(ctx: SceneContext): Map<string, TargetKind> {
  const m = new Map<string, TargetKind>();
  for (const w of ctx.paredes) m.set(w.id, "wall");
  for (const i of ctx.itens) m.set(i.id, "item");
  for (const r of ctx.comodos) {
    for (const w of r.paredes) m.set(w, "wall");
    m.set(r.id, "room");
  }
  for (const x of ctx.selecao) m.set(x.id, x.kind);
  return m;
}

// Alias legado: {type:"pintar", alvos, cor} vira aplicar_material de tipo cor.
const legacy = (a: unknown): unknown =>
  a && typeof a === "object" && (a as { type?: unknown }).type === "pintar" ? { ...(a as object), type: "aplicar_material", tipoMaterial: "cor" } : a;

export const TEXTURE_MISSING = "textura fora de texturasDisponiveis";

// Campos de medida aceitos por tipo de alvo (largura/comprimento do item = eixos x/z).
const RESIZE_FIELDS: Record<TargetKind, readonly string[]> = {
  room: ["largura", "comprimento", "area", "altura", "espessura"],
  wall: ["comprimento", "altura", "espessura"],
  item: ["largura", "comprimento", "altura"],
};
const KIND_NAME: Record<TargetKind, string> = { room: "cômodo", wall: "parede", item: "item" };
const MEASURES = ["largura", "comprimento", "altura", "espessura"] as const;

// Valida UMA ação redimensionar solta, já com o alvo escolhido. Devolve a ação estrita ou o motivo (pt-BR).
function resizeOne(d: z.infer<typeof ActionLooseSchema>, alvo: { id: string; kind: TargetKind }): { action: Action } | { reason: string } {
  const raw: Record<string, unknown> = { type: "redimensionar", alvo };
  let any = false;
  for (const f of [...MEASURES, "area"] as const) {
    const v = d[f];
    if (v === undefined) continue;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return { reason: `${f} inválida` };
    if (!RESIZE_FIELDS[alvo.kind].includes(f)) return { reason: `${KIND_NAME[alvo.kind]} não tem ${f}` };
    const [lo, hi, un] = f === "area" ? [MIN_AREA, MAX_AREA, "m²"] : [MIN_DIM, MAX_DIM, "cm"];
    if (v < lo || v > hi) return { reason: `${f} ${v} ${un} fora do limite (${lo} a ${hi} ${un})` };
    raw[f] = f === "area" ? Math.round(v * 100) / 100 : Math.round(v * 10) / 10;
    any = true;
  }
  if (!any) return { reason: "nenhuma medida informada" };
  if (d.ancora && alvo.kind !== "item") raw.ancora = d.ancora;
  const ok = ResizeActionSchema.safeParse(raw);
  return ok.success ? { action: ok.data } : { reason: "medida inválida" };
}

// Valida ações vindas do LLM: whitelist de tipo, hex, ids presentes no contexto (com o kind certo), textura só da lista
// do contexto, medidas finitas dentro do limite, sem duplicatas, limites. Devolve só o que é seguro + motivos do descartado.
export function sanitizeActions(raw: unknown, ctx: SceneContext): { actions: Action[]; rejected: string[] } {
  const rejected: string[] = [];
  const actions: Action[] = [];
  if (!Array.isArray(raw)) return { actions, rejected: ["ações em formato inválido"] };
  const kinds = kindsById(ctx);
  const refs = new Set(ctx.texturasDisponiveis.map((t) => t.ref));
  for (const a of raw.slice(0, MAX_ACOES)) {
    if (actions.length >= MAX_ACOES) {
      rejected.push(`mais de ${MAX_ACOES} ações (excedente ignorado)`);
      break;
    }
    const loose = ActionLooseSchema.safeParse(legacy(a));
    if (!loose.success) {
      rejected.push("ação desconhecida ou malformada");
      continue;
    }
    const d = loose.data;
    if (d.type === "redimensionar") {
      const list = d.alvo ? [d.alvo] : (d.alvos ?? []);
      if (!list.length) rejected.push("redimensionar sem alvo");
      const seen = new Set<string>();
      for (const t of list.slice(0, MAX_ACOES)) {
        const k = kinds.get(t.id);
        if (!k) rejected.push("alvo inexistente na cena");
        else if (k !== t.kind) rejected.push(`alvo com tipo errado (${t.kind} no lugar de ${k})`);
        else if (!seen.has(t.id)) {
          seen.add(t.id);
          if (actions.length >= MAX_ACOES) {
            rejected.push(`mais de ${MAX_ACOES} ações (excedente ignorado)`);
            break;
          }
          const r = resizeOne(d, { id: t.id, kind: k });
          if ("action" in r) actions.push(r.action);
          else rejected.push(r.reason);
        }
      }
      continue;
    }
    const cor = d.cor?.trim().toLowerCase();
    let material: unknown;
    if (d.tipoMaterial === "cor") {
      if (!cor || !HEX_RE.test(cor)) {
        rejected.push(`cor inválida "${(d.cor ?? "").slice(0, 20)}"`);
        continue;
      }
      material = { tipo: "cor", cor };
    } else if (d.tipoMaterial === "textura") {
      const ref = d.texturaRef?.trim();
      if (!ref || !refs.has(ref) || resolveTextureRef(ref) === null) {
        rejected.push(TEXTURE_MISSING);
        continue;
      }
      material = {
        tipo: "textura",
        ref,
        ...(typeof d.escala === "number" && Number.isFinite(d.escala) ? { escala: Math.min(MAX_ESCALA, Math.max(MIN_ESCALA, d.escala)) } : {}),
        ...(cor && HEX_RE.test(cor) ? { cor } : {}),
      };
    } else {
      rejected.push("ação sem tipo de material");
      continue;
    }
    const seen = new Set<string>();
    const alvos = [];
    for (const t of d.alvos ?? []) {
      if (!kinds.has(t.id)) rejected.push("alvo inexistente na cena");
      else if (!seen.has(t.id)) {
        seen.add(t.id);
        alvos.push(t);
      }
    }
    if (alvos.length > MAX_ALVOS) {
      rejected.push(`mais de ${MAX_ALVOS} alvos (excedente ignorado)`);
      alvos.length = MAX_ALVOS;
    }
    const ok = MaterialActionSchema.safeParse({ type: "aplicar_material", alvos, material });
    if (ok.success) actions.push(ok.data);
    else rejected.push("ação sem alvos válidos");
  }
  if (raw.length > MAX_ACOES) rejected.push(`mais de ${MAX_ACOES} ações (excedente ignorado)`);
  return { actions, rejected };
}

// Validação do contexto recebido do cliente (tamanhos limitados).
const s = (n: number) => z.string().max(n);
const kind = z.enum(["wall", "room", "item"]);
export const SceneContextSchema = z.object({
  contagens: z.object({ paredes: z.number(), comodos: z.number(), itens: z.number() }),
  selecao: z.array(z.object({ id: s(64), kind, nome: s(60).optional(), material: s(20).optional(), travado: z.boolean().optional(), oculto: z.boolean().optional(), dimensoes: s(120).optional() })).max(60),
  comodos: z
    .array(
      z.object({
        id: s(64), nome: s(60), material: s(20).optional(), paredes: z.array(s(64)).max(40),
        largura: z.number().optional(), comprimento: z.number().optional(), naoRetangular: z.boolean().optional(), travado: z.boolean().optional(),
        compartilhadas: z.number().optional(), pontasDesalinhadas: z.boolean().optional(), oculto: z.boolean().optional(),
      }),
    )
    .max(60),
  paredes: z
    .array(
      z.object({
        id: s(64), material: s(20).optional(), comodos: z.array(s(64)).max(8).optional(),
        comprimento: z.number().optional(), espessura: z.number().optional(), altura: z.number().optional(), travado: z.boolean().optional(), oculto: z.boolean().optional(),
      }),
    )
    .max(120),
  itens: z
    .array(z.object({ id: s(64), material: s(20).optional(), largura: z.number().optional(), profundidade: z.number().optional(), altura: z.number().optional(), travado: z.boolean().optional(), oculto: z.boolean().optional() }))
    .max(60),
  texturasDisponiveis: z.array(z.object({ ref: s(200), nome: s(60) })).max(40).default([]),
  truncado: z.array(s(120)).max(10).optional(),
});
