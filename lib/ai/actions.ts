import { z } from "zod";
import { MAX_ESCALA, MIN_ESCALA, resolveTextureRef } from "@/lib/material";
import { HEX_RE, MAX_ACOES, MAX_ALVOS, type Action, type SceneContext } from "./types";

// Schema "frouxo" mostrado ao LLM (flat, sem uniões: funciona em Gemini e Bedrock).
// A validação real (whitelist, ids conhecidos, hex) é feita em sanitizeActions.
export const TargetLooseSchema = z.object({
  id: z.string().describe("id EXATO copiado do contexto da cena"),
  kind: z.enum(["wall", "room", "item"]).describe("wall=parede, room=piso do cômodo, item=objeto"),
});
export const ActionLooseSchema = z.object({
  type: z.enum(["aplicar_material"]).describe("única ação suportada: aplicar_material"),
  alvos: z.array(TargetLooseSchema).describe("superfícies/objetos que recebem o material"),
  tipoMaterial: z.enum(["cor", "textura"]).describe("cor = cor lisa; textura = só com texturaRef vinda de texturasDisponiveis"),
  cor: z.string().optional().describe("tipoMaterial=cor: cor em hex #rrggbb (converta nomes para hex). Em textura: tint opcional"),
  texturaRef: z.string().optional().describe("tipoMaterial=textura: ref EXATA de texturasDisponiveis; nunca invente"),
  escala: z.number().optional().describe("textura: centímetros por repetição (opcional)"),
});

// Schema estrito (saída da rota; só vai ao cliente, pode ser união).
export const ActionSchema = z.object({
  type: z.literal("aplicar_material"),
  alvos: z.array(z.object({ id: z.string().min(1).max(64), kind: z.enum(["wall", "room", "item"]) })).min(1).max(MAX_ALVOS),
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

export const knownIds = (ctx: SceneContext): Set<string> => {
  const s = new Set<string>();
  for (const x of ctx.selecao) s.add(x.id);
  for (const r of ctx.comodos) {
    s.add(r.id);
    for (const w of r.paredes) s.add(w);
  }
  for (const w of ctx.paredes) s.add(w.id);
  for (const i of ctx.itens) s.add(i.id);
  return s;
};

// Alias legado: {type:"pintar", alvos, cor} vira aplicar_material de tipo cor.
const legacy = (a: unknown): unknown =>
  a && typeof a === "object" && (a as { type?: unknown }).type === "pintar" ? { ...(a as object), type: "aplicar_material", tipoMaterial: "cor" } : a;

export const TEXTURE_MISSING = "textura fora de texturasDisponiveis";

// Valida ações vindas do LLM: whitelist de tipo, hex, ids presentes no contexto, textura só da lista do contexto,
// sem duplicatas, limites. Devolve só o que é seguro + motivos do que foi descartado.
export function sanitizeActions(raw: unknown, ctx: SceneContext): { actions: Action[]; rejected: string[] } {
  const rejected: string[] = [];
  const actions: Action[] = [];
  if (!Array.isArray(raw)) return { actions, rejected: ["ações em formato inválido"] };
  const known = knownIds(ctx);
  const refs = new Set(ctx.texturasDisponiveis.map((t) => t.ref));
  for (const a of raw.slice(0, MAX_ACOES)) {
    const loose = ActionLooseSchema.safeParse(legacy(a));
    if (!loose.success) {
      rejected.push("ação desconhecida ou malformada");
      continue;
    }
    const d = loose.data;
    const cor = d.cor?.trim().toLowerCase();
    let material: unknown;
    if (d.tipoMaterial === "cor") {
      if (!cor || !HEX_RE.test(cor)) {
        rejected.push(`cor inválida "${(d.cor ?? "").slice(0, 20)}"`);
        continue;
      }
      material = { tipo: "cor", cor };
    } else {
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
    }
    const seen = new Set<string>();
    const alvos = [];
    for (const t of d.alvos) {
      if (!known.has(t.id)) rejected.push("alvo inexistente na cena");
      else if (!seen.has(t.id)) {
        seen.add(t.id);
        alvos.push(t);
      }
    }
    if (alvos.length > MAX_ALVOS) {
      rejected.push(`mais de ${MAX_ALVOS} alvos (excedente ignorado)`);
      alvos.length = MAX_ALVOS;
    }
    const ok = ActionSchema.safeParse({ type: "aplicar_material", alvos, material });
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
  selecao: z.array(z.object({ id: s(64), kind, nome: s(60).optional(), material: s(20).optional(), travado: z.boolean().optional(), dimensoes: s(120).optional() })).max(60),
  comodos: z.array(z.object({ id: s(64), nome: s(60), material: s(20).optional(), paredes: z.array(s(64)).max(40) })).max(60),
  paredes: z.array(z.object({ id: s(64), material: s(20).optional(), comodos: z.array(s(64)).max(8).optional() })).max(120),
  itens: z.array(z.object({ id: s(64), material: s(20).optional() })).max(60),
  texturasDisponiveis: z.array(z.object({ ref: s(200), nome: s(60) })).max(40).default([]),
  truncado: z.array(s(120)).max(10).optional(),
});
