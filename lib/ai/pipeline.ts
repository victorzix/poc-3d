import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { sanitizeActions, TEXTURE_MISSING } from "./actions";
import { NANO_BANANA_MESSAGE } from "./image";
import { resolveColors, type ColorInfo } from "./color";
import { askText, detectFollowUp, inBrandDialog, searchFoundText } from "./followup";
import { interpret, type Msg } from "./interpreter";
import { decide } from "./router";
import { searchOfficialHex, type SearchFn } from "./search";
import { fixUnits } from "./units";
import { HEX_RE, type Action, type ChatResponse, type MaterialAction, type SceneContext } from "./types";

export type Deps = { getModel: (role: "interpreter" | "router") => Promise<BaseChatModel>; search?: SearchFn };

// Pedido de textura sem biblioteca/upload: explica e oferece uma cor aproximada (só aplica se o usuário confirmar).
function textureAlternative(cor?: string, nome?: string): string {
  const c = cor && HEX_RE.test(cor.trim()) ? cor.trim().toLowerCase() : null;
  const what = nome?.trim() ? ` ("${nome.trim().slice(0, 60)}")` : "";
  return (
    `Ainda não tenho biblioteca nem upload de texturas${what}, então não consigo aplicar esse material. ` +
    (c ? `Posso aplicar uma cor aproximada (${c}) no lugar. Quer que eu aplique?` : "Posso aplicar uma cor aproximada no lugar. Qual cor você prefere?")
  );
}

const FALLBACK_ASK = "Pode detalhar melhor o que você quer fazer na cena?";

// Pipeline: agente 1 (intérprete) -> [agente 2 (roteador)] -> resposta.
// Regra para PULAR o agente 2: o agente 1 classificou "conversa" e trouxe a resposta. Aí só há
// 1 chamada LLM. Qualquer outro tipo (ação, 3D, esclarecimento) passa pelo agente 2, que confronta e decide.
export async function runPipeline(msgs: Msg[], ctx: SceneContext, deps: Deps, signal: AbortSignal): Promise<ChatResponse> {
  const userText = msgs[msgs.length - 1].text;
  const followUp = detectFollowUp(msgs);

  // Continuação de cor de marca: "buscar" (busca na web, sem aplicar; pede confirmação).
  if (followUp?.kind === "buscar") {
    const found = await (deps.search ?? searchOfficialHex)(followUp.label, signal);
    const debug = { avisos: [], cor: { fonte: "busca", ok: found.ok } };
    if (found.ok) return { text: searchFoundText(followUp.label, found.hex, found.fonte), route: "perguntar", debug };
    const why = found.motivo === "indisponivel" ? "A busca na web não está disponível agora." : "A busca não encontrou um hex confiável para essa cor.";
    return { text: askText(followUp.label, followUp.hex, { semBusca: why }), route: "perguntar", debug };
  }
  const intent = await interpret(await deps.getModel("interpreter"), msgs, ctx, signal);

  if (intent.tipo === "conversa" && intent.resposta?.trim()) {
    return { text: intent.resposta.trim(), route: "responder", debug: { intent } };
  }

  const decision = await decide(await deps.getModel("router"), intent, userText, ctx, signal);
  const debug: { intent: unknown; decision: unknown; avisos: string[]; cor?: ColorInfo } = { intent, decision, avisos: [] };

  switch (decision.rota) {
    case "nano_banana":
      // Encaixe: quando existir, chamar o gerador (lib/ai/image.ts) aqui.
      return { text: NANO_BANANA_MESSAGE, route: "nano_banana", debug };
    case "material": // apelido legado de "acao"
    case "acao": {
      // Rede de segurança de unidades: corrige medidas que o modelo esqueceu de converter para cm (ver units.ts).
      const { actions: all, rejected } = sanitizeActions(fixUnits(decision.acoes ?? [], userText), ctx);
      debug.avisos = rejected;
      const mat = all.filter((a): a is MaterialAction => a.type === "aplicar_material");
      const rest = all.filter((a) => a.type !== "aplicar_material");
      // Rede de segurança: textura pedida sem biblioteca nunca é aplicada nem trocada por cor sem confirmação.
      const wantsTexture = intent.parametros?.tipoMaterial === "textura";
      const noLibrary = ctx.texturasDisponiveis.length === 0;
      const onlyColor = mat.length > 0 && mat.every((a) => a.material.tipo === "cor");
      if (rejected.includes(TEXTURE_MISSING) || (wantsTexture && noLibrary && onlyColor)) {
        return { text: textureAlternative(intent.parametros?.cor, intent.parametros?.material), route: "perguntar", debug };
      }
      if (!all.length) {
        const why = rejected.length ? ` (${[...new Set(rejected)].join("; ")})` : "";
        return { text: `Não consegui aplicar essa alteração${why}. Pode reformular ou selecionar o alvo?`, route: "responder", debug };
      }
      let text = decision.texto.trim() || "Feito.";
      let out: Action[] = rest;
      if (mat.length) {
        const colored = resolveColors(mat, text, userText, [decision, intent.parametros ?? {}], followUp ?? undefined, inBrandDialog(msgs));
        if (colored.info) debug.cor = colored.info;
        if (colored.clarify) return { text: colored.clarify, route: "perguntar", debug };
        if (colored.ask) return { text: askText(colored.ask.label, colored.ask.approxHex), route: "perguntar", debug };
        text = colored.text;
        out = [...colored.actions, ...rest];
      }
      return { text, route: "acao", actions: out, debug };
    }
    case "perguntar":
      return { text: decision.texto.trim() || intent.resposta?.trim() || FALLBACK_ASK, route: "perguntar", debug };
    default:
      return { text: decision.texto.trim() || intent.resposta?.trim() || FALLBACK_ASK, route: "responder", debug };
  }
}
