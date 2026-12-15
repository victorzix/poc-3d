import { z } from "zod";
import { brandLabel, brandMention, findBrandColor, findBrandColorInText, lookupBasicColor, norm } from "@/lib/color-catalog";
import { HEX_RE, type MaterialAction as Action } from "./types";

// Campos (opcionais) que o LLM preenche quando a cor é de MARCA/CATÁLOGO. Usados no schema flat dos dois agentes.
export const CorReferenciaSchema = z
  .object({ marca: z.string().optional(), nome: z.string().optional(), codigo: z.string().optional() })
  .describe("cor de marca/catálogo pedida (Suvinil, Coral, RAL, Pantone, código tipo R085...). Só preencha se o usuário citou marca, catálogo ou código");
export const ConfiancaSchema = z.enum(["alta", "media", "baixa"]).describe("confiança de que o hex é o OFICIAL. Cor de marca sem hex do usuário/catálogo local: no máximo media/baixa");
export const CorAproximadaSchema = z.boolean().describe("true SOMENTE para cor de marca/catálogo cujo hex foi estimado por você (não veio do usuário nem do catálogo local)");

export type CorReferencia = z.infer<typeof CorReferenciaSchema>;
type ColorMeta = { corReferencia?: CorReferencia; confianca?: "alta" | "media" | "baixa"; corAproximada?: boolean };

export type ColorSource = "usuario" | "catalogo" | "busca_confirmada" | "aproximada_confirmada" | "perguntar" | "generica";
export type ColorInfo = { fonte: ColorSource; hex?: string; catalogo?: string; corReferencia?: CorReferencia; confianca?: string };

// Hex (#rrggbb ou #rgb) e rgb(r,g,b) escritos literalmente pelo usuário. Só vale se for UMA cor distinta.
export function extractUserColor(text: string): string | null {
  const found = new Set<string>();
  for (const m of text.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-z])/gi)) {
    const h = m[1].toLowerCase();
    found.add("#" + (h.length === 3 ? [...h].map((c) => c + c).join("") : h));
  }
  for (const m of text.matchAll(/rgb\s*\(?\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*\)?/gi)) {
    const v = [m[1], m[2], m[3]].map(Number);
    if (v.every((n) => n <= 255)) found.add("#" + v.map((n) => n.toString(16).padStart(2, "0")).join(""));
  }
  return found.size === 1 ? [...found][0] : null;
}

// Confirmação do usuário (vinda do histórico, detectada em followup.ts) para aplicar um hex que não é de catálogo.
export type ColorConfirm = { kind: "aproximada" | "busca_confirmada"; hex?: string; label?: string };
export type ColorAsk = { label: string; approxHex?: string };

// A cor pedida é de MARCA/CATÁLOGO? Evidência: marca conhecida no texto do usuário, OU o LLM citou marca/código em
// corReferencia (lado seguro: na dúvida, pergunta). Só nome ("azul petróleo") ou corAproximada isolados NÃO bastam, e
// "coral" sozinho é cor (a marca Coral só vale via brandMention: "da coral", "tinta coral").
export function isBrandRequest(userText: string, ref?: CorReferencia): boolean {
  if (brandMention(userText)) return true;
  if (!ref) return false;
  return (!!norm(ref.marca) && norm(ref.marca) !== "coral") || !!norm(ref.codigo);
}

// Pós-processa ações de cor. Precedência: hex do usuário > catálogo local > confirmação do usuário (busca/aproximação)
// > cor de marca fora do catálogo (NÃO aplica: devolve `ask`) > cor genérica (sem aviso).
export function resolveColors(
  actions: Action[],
  text: string,
  userText: string,
  metas: ColorMeta[],
  confirm?: ColorConfirm,
  brandDialog = false, // a mensagem anterior do assistente era a pergunta de cor de marca (sem confirmação = não aplica)
): { actions: Action[]; text: string; info: ColorInfo | null; ask?: ColorAsk; clarify?: string } {
  const colorActions = actions.filter((a) => a.material.tipo === "cor");
  if (!colorActions.length) return { actions, text, info: null };

  const ref = metas.map((m) => m.corReferencia).find((r) => r && (r.marca || r.nome || r.codigo));
  const confianca = metas.map((m) => m.confianca).find(Boolean);
  const recolor = (hex: string): Action[] =>
    actions.map((a) => (a.material.tipo === "cor" ? { ...a, material: { tipo: "cor" as const, cor: hex } } : a));
  const n = colorActions.reduce((s, a) => s + a.alvos.length, 0);
  const alvos = `${n} ${n === 1 ? "alvo" : "alvos"}`;

  const user = extractUserColor(userText);
  if (user && HEX_RE.test(user)) {
    return { actions: recolor(user), text, info: { fonte: "usuario", hex: user, corReferencia: ref, confianca: "alta" } };
  }

  const refs = [ref, ...metas.map((m) => m.corReferencia)];
  const found = refs.map(findBrandColor).find((f) => f.entry || f.ambiguous.length) ?? findBrandColorInText(userText);
  const entry = found.entry;
  if (entry) {
    const label = `${brandLabel(entry)} (${entry.hex})`;
    return { actions: recolor(entry.hex), text: `Apliquei ${label} em ${alvos}.`, info: { fonte: "catalogo", hex: entry.hex, catalogo: label, corReferencia: ref, confianca: "alta" } };
  }

  // Nome repetido em famílias/cores diferentes: não escolhe sozinho, pergunta (o código resolve).
  if (!entry && found.ambiguous.length) {
    const opts = found.ambiguous.slice(0, 6).map((e) => `${brandLabel(e)}${e.familia ? ` (${e.familia})` : ""}`).join("; ");
    return { actions: [], text, clarify: `Encontrei mais de uma cor com esse nome no catálogo: ${opts}. Qual delas? Se puder, me diga o código.`, info: { fonte: "perguntar", corReferencia: ref, confianca: "baixa" } };
  }

  const llmHex = colorActions[0].material.tipo === "cor" ? colorActions[0].material.cor : undefined;
  const nome = (confirm?.label || [ref?.marca, ref?.nome, ref?.codigo].filter(Boolean).join(" ")).trim();

  if (confirm?.kind === "busca_confirmada" && confirm.hex && HEX_RE.test(confirm.hex)) {
    const hex = confirm.hex.toLowerCase();
    return { actions: recolor(hex), text: `Apliquei ${hex}${nome ? ` (${nome})` : ""} em ${alvos}, conforme você confirmou. Veio de busca na web, então confira se é o oficial (Ctrl+Z desfaz).`, info: { fonte: "busca_confirmada", hex, corReferencia: ref, confianca: "media" } };
  }
  if (confirm?.kind === "aproximada") {
    const hex = confirm.hex && HEX_RE.test(confirm.hex) ? confirm.hex.toLowerCase() : llmHex && HEX_RE.test(llmHex) ? llmHex.toLowerCase() : undefined;
    if (hex) {
      return { actions: recolor(hex), text: `Apliquei ${hex}${nome ? ` como aproximação de ${nome}` : " como aproximação"} em ${alvos}. Não é o hex oficial: se tiver, me passe que eu ajusto (ou desfaça com Ctrl+Z).`, info: { fonte: "aproximada_confirmada", hex, corReferencia: ref, confianca: "baixa" } };
    }
  }

  // Trava de segurança: cor de marca fora do catálogo, sem hex do usuário e sem confirmação NUNCA é aplicada.
  if (brandDialog || isBrandRequest(userText, ref)) {
    const label = nome || userText.trim();
    return { actions: [], text, ask: { label, approxHex: llmHex && HEX_RE.test(llmHex) ? llmHex.toLowerCase() : undefined }, info: { fonte: "perguntar", hex: llmHex, corReferencia: ref, confianca: confianca ?? "baixa" } };
  }
  // Nome genérico (sem marca/código) que bate com uma cor básica CSS ("vermelho", "bege"): usa o hex padrão, sem aviso de marca.
  const basic = ref && !ref.marca && !ref.codigo ? lookupBasicColor(ref.nome) : null;
  if (basic) return { actions: recolor(basic.hex), text, info: { fonte: "generica", hex: basic.hex, confianca } };
  return { actions, text, info: { fonte: "generica", hex: llmHex, confianca } };
}
