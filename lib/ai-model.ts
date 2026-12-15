import type { BaseChatModel } from "@langchain/core/language_models/chat_models";

// Único ponto de criação do modelo (somente servidor). Lê tudo da env.
// Provedor por AI_PROVIDER: "gemini" (padrão) | "bedrock". Para adicionar outro: novo `case` abaixo
// (import dinâmico do pacote @langchain/*) e o mapeamento de erros em app/api/chat/route.ts.
// Para tool calling/agentes: use `createChatModel().bindTools([...])` ou passe o modelo a um agente.

export class ConfigError extends Error {}

export type Provider = "gemini" | "bedrock";

export function getProvider(): Provider {
  const p = (process.env.AI_PROVIDER?.trim().toLowerCase() || "gemini");
  if (p === "gemini" || p === "bedrock") return p;
  throw new ConfigError(`AI_PROVIDER inválido ("${p.slice(0, 20)}"). Use "gemini" ou "bedrock".`);
}

const num = (name: string, ...vals: (string | undefined)[]): number | undefined => {
  const v = vals.find((x) => x?.trim());
  if (!v) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new ConfigError(`${name} inválida (esperado número positivo).`);
  return n;
};

const missing = (name: string) => new ConfigError(`${name} não configurada no servidor (.env.local). Reinicie o servidor após editar.`);

// Papéis: cada agente do pipeline pede o seu. Hoje todos usam AI_MODEL; "router" aceita AI_MODEL_ROUTER (opcional).
// AI_MODEL_IMAGE está reservado para o modelo de imagem/3D (nano banana): ainda não usado.
export type Role = "interpreter" | "router";

export async function createChatModel(opts: { role?: Role } = {}): Promise<BaseChatModel> {
  const role = opts.role ?? "interpreter";
  const provider = getProvider();
  const env = process.env;
  const temperature = num("AI_TEMPERATURE", env.AI_TEMPERATURE, provider === "bedrock" ? env.BEDROCK_TEMPERATURE : undefined);
  const maxTokens = num("AI_MAX_TOKENS", env.AI_MAX_TOKENS, provider === "bedrock" ? env.BEDROCK_MAX_TOKENS : undefined);

  if (provider === "bedrock") {
    const model = ((role === "router" && env.AI_MODEL_ROUTER) || env.AI_MODEL || env.BEDROCK_MODEL_ID)?.trim();
    if (!model) throw missing("AI_MODEL (ou BEDROCK_MODEL_ID)");
    const region = (env.AWS_REGION || env.AWS_DEFAULT_REGION)?.trim();
    if (!region) throw missing("AWS_REGION");
    const { ChatBedrockConverse } = await import("@langchain/aws");
    return new ChatBedrockConverse({
      model,
      region,
      maxRetries: 1, // falha de credencial/rede não deve ficar em retry longo
      temperature,
      maxTokens,
      // chave de API do Bedrock (opcional); sem ela, usa access key da env ou a cadeia padrão (perfil/SSO)
      bedrockBearerToken: env.AWS_BEARER_TOKEN_BEDROCK?.trim() || undefined,
    });
  }

  const model = ((role === "router" && env.AI_MODEL_ROUTER) || env.AI_MODEL)?.trim();
  if (!model) throw missing("AI_MODEL");
  const apiKey = env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw missing("GEMINI_API_KEY");
  const { ChatGoogleGenerativeAI } = await import("@langchain/google-genai");
  return new ChatGoogleGenerativeAI({ model, apiKey, maxRetries: 1, temperature, maxOutputTokens: maxTokens });
}
