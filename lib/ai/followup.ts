import { norm } from "@/lib/color-catalog";
import { extractUserColor } from "./color";
import type { Msg } from "./interpreter";

// Cor de marca fora do catálogo: o servidor pergunta (nunca aplica sozinho). O servidor é sem estado, então a
// continuação ("buscar", "aplica aproximada", "sim") é detectada pelo texto da mensagem anterior do assistente.
export const ASK_MARK = "nao tenho o hex oficial"; // comparado após norm()
export const CONFIRM_MARK = "confirma aplicar"; // idem

const clean = (s: string) => s.replace(/[\u0000-\u001f"{}\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);

export function askText(label: string, approxHex?: string, opts: { semBusca?: string } = {}): string {
  const l = clean(label) || "essa cor";
  const approx = approxHex ? ` (${approxHex.toLowerCase()})` : "";
  return (
    (opts.semBusca ? `${opts.semBusca} ` : "") +
    `Eu não tenho o hex oficial de "${l}" no meu catálogo local, então não apliquei nenhuma cor. Como prefere seguir?\n` +
    `(a) Me informe o hex ou rgb oficial (ex.: #ffcc00) e eu aplico.\n` +
    (opts.semBusca ? "" : `(b) Digite "buscar" e eu procuro na web (o resultado precisa ser conferido por você).\n`) +
    `(c) Digite "aplicar aproximação" para eu usar uma cor estimada${approx}, que pode não ser a oficial.`
  );
}

export function searchFoundText(label: string, hex: string, fonte?: string): string {
  return (
    `Encontrei ${hex} para "${clean(label) || "essa cor"}" em uma busca na web${fonte ? ` (fonte: ${fonte})` : ""}. ` +
    `Atenção: é um resultado de busca e precisa ser conferido por você, não é garantido como oficial. ` +
    `Confirma aplicar ${hex}? Responda "sim" para aplicar, ou me passe outro hex.`
  );
}

// A mensagem anterior do assistente era a pergunta de cor de marca (ou a confirmação da busca)?
export function inBrandDialog(msgs: Msg[]): boolean {
  const prev = msgs[msgs.length - 2];
  if (!prev || prev.role !== "ai") return false;
  const p = norm(prev.text);
  return p.includes(ASK_MARK) || p.includes(CONFIRM_MARK);
}

export type FollowUp =
  | { kind: "buscar"; label: string; hex?: string }
  | { kind: "aproximada"; label: string; hex?: string }
  | { kind: "busca_confirmada"; label: string; hex: string };

const SIM = /^(sim|s|pode|ok|certo|confirmo|confirma|confirmado|isso|isso mesmo|aplica|aplicar|aplique|pode aplicar|pode sim|manda|manda ver)( (sim|ai|isso|ela|essa|a cor))?$/;

// A última mensagem do usuário continua uma pergunta de cor do assistente? Hex literal do usuário NÃO é continuação:
// vai pelo caminho normal ("hex do usuário" vence tudo em resolveColors).
export function detectFollowUp(msgs: Msg[]): FollowUp | null {
  const last = msgs[msgs.length - 1];
  const prev = msgs[msgs.length - 2];
  if (!last || last.role !== "user" || !prev || prev.role !== "ai") return null;
  if (extractUserColor(last.text)) return null;
  const u = norm(last.text);
  const p = norm(prev.text);
  const label = clean(prev.text.match(/"([^"]{1,100})"/)?.[1] ?? "");

  if (p.includes(CONFIRM_MARK)) {
    const hex = prev.text.match(/Confirma aplicar (#[0-9a-f]{6})\b/i)?.[1];
    if (hex && SIM.test(u)) return { kind: "busca_confirmada", label, hex: hex.toLowerCase() };
    return null;
  }
  if (p.includes(ASK_MARK)) {
    const hex = prev.text.match(/estimada \((#[0-9a-f]{6})\)/i)?.[1]?.toLowerCase();
    if (/\b(busc\w*|pesquis\w*|procur\w*)\b/.test(u) || /^(b|opcao b|letra b)$/.test(u)) return { kind: "buscar", label, hex };
    if (/aproxim/.test(u) || /^(c|opcao c|letra c)$/.test(u) || SIM.test(u)) {
      return { kind: "aproximada", label, hex };
    }
  }
  return null;
}
