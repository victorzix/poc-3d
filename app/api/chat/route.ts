import { ConfigError, createChatModel, getProvider } from "@/lib/ai-model";
import { SceneContextSchema } from "@/lib/ai/actions";
import { runPipeline } from "@/lib/ai/pipeline";
import type { Msg } from "@/lib/ai/interpreter";
import type { SceneContext } from "@/lib/ai/types";

// Node é o runtime padrão (o export `runtime` não é aceito com cacheComponents).
// Credenciais ficam só na env do servidor; nada delas é logado nem devolvido.
// POST { messages: [{role:"user"|"ai", text}], context?: SceneContext } -> { text, route, actions?, debug? }
// O servidor NUNCA altera a cena: só devolve ações (dados) validadas por whitelist e ids do contexto.

const MAX_MESSAGES = 40;
const MAX_TEXT = 8000;
const MAX_CONTEXT_JSON = 30_000;
const TIMEOUT_MS = 90_000; // total do pipeline (até 2 chamadas LLM)

const fail = (status: number, error: string, extra?: Record<string, unknown>) => Response.json({ error, ...extra }, { status });

// Remove chaves/tokens de qualquer texto antes de logar ou devolver (dev).
function sanitize(text: string): string {
  let t = text;
  for (const k of ["GEMINI_API_KEY", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "AWS_BEARER_TOKEN_BEDROCK"]) {
    const v = process.env[k]?.trim();
    if (v && v.length >= 6) t = t.split(v).join("[REDACTED]");
  }
  return t.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED]").replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]").replace(/([?&]key=)[^&\s"']+/gi, "$1[REDACTED]");
}

function logError(e: unknown) {
  const err = e as { name?: string; status?: number; code?: string | number; message?: string };
  console.error(`[api/chat] erro name=${err?.name} status=${err?.status ?? "-"} code=${err?.code ?? "-"} message=${sanitize(String(err?.message ?? e)).slice(0, 2000)}`);
}
const EMPTY_CTX: SceneContext = { contagens: { paredes: 0, comodos: 0, itens: 0 }, selecao: [], comodos: [], paredes: [], itens: [], texturasDisponiveis: [] };

export async function POST(req: Request) {
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail(400, "Corpo da requisição não é JSON válido.");
  }
  if (!body || typeof body !== "object") return fail(400, "Corpo da requisição inválido.");
  const { messages, context } = body;
  if (!Array.isArray(messages) || !messages.length || messages.length > MAX_MESSAGES) {
    return fail(400, `Histórico deve ter de 1 a ${MAX_MESSAGES} mensagens.`);
  }
  let ctx = EMPTY_CTX;
  if (context !== undefined) {
    const parsed = SceneContextSchema.safeParse(context);
    if (!parsed.success || JSON.stringify(context).length > MAX_CONTEXT_JSON) return fail(400, "Contexto da cena inválido ou grande demais.");
    ctx = parsed.data;
  }

  const msgs: Msg[] = [];
  for (const m of messages) {
    if (!m || (m.role !== "user" && m.role !== "ai") || typeof m.text !== "string" || m.text.length > MAX_TEXT) {
      return fail(400, "Mensagem inválida (papel ou texto).");
    }
    if (m.text.trim()) msgs.push({ role: m.role, text: m.text });
  }
  const last = msgs[msgs.length - 1];
  if (!last || last.role !== "user") return fail(400, "A última mensagem deve ser do usuário e não vazia.");

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await runPipeline(msgs, ctx, { getModel: (role) => createChatModel({ role }) }, ac.signal);
    return Response.json(res);
  } catch (e) {
    logError(e);
    const dev = process.env.NODE_ENV === "development" ? { debugErro: sanitize(`${(e as Error)?.name}: ${(e as Error)?.message ?? e}`).slice(0, 300) } : undefined;
    if (e instanceof ConfigError) return fail(500, e.message, dev);
    const err = e as { name?: string };
    if (!ac.signal.aborted && (err?.name === "OutputParserException" || err?.name === "ZodError" || err?.name === "ParseError")) {
      return fail(502, "O modelo devolveu uma resposta fora do formato esperado. Tente reformular o pedido.", dev);
    }
    const [st, msg] = mapError(e, ac.signal.aborted, getProvider());
    return fail(st, msg, dev);
  } finally {
    clearTimeout(timer);
  }
}

// A mensagem original só é usada para classificar (nunca repassada): pode conter detalhes internos.
function mapError(e: unknown, aborted: boolean, provider: "gemini" | "bedrock"): [number, string] {
  if (aborted) return [504, "O modelo demorou demais para responder (timeout)."];
  const err = e as { name?: string; status?: number; $metadata?: { httpStatusCode?: number }; message?: string };
  const name = err?.name ?? "";
  const msg = err?.message ?? "";
  if (name === "AbortError" || name === "TimeoutError") return [504, "O modelo demorou demais para responder (timeout)."];
  return provider === "gemini" ? mapGemini(err.status, msg) : mapBedrock(name, err.$metadata?.httpStatusCode, msg);
}

function mapGemini(status: number | undefined, msg: string): [number, string] {
  if (status === 429 || /\b429\b|quota|RESOURCE_EXHAUSTED/i.test(msg)) {
    return [429, "Limite de uso do Gemini atingido (cota ou taxa). Tente novamente em instantes."];
  }
  if (/API key not valid|API_KEY_INVALID|API key (expired|not found)|PERMISSION_DENIED|\b40[13]\b/i.test(msg) || status === 401 || status === 403) {
    return [502, "O Gemini recusou a chave de API (inválida, expirada ou sem permissão). Confira GEMINI_API_KEY."];
  }
  if (status === 404 || /\b404\b|not found|not supported for generateContent/i.test(msg)) {
    return [502, "Modelo não encontrado no Gemini. Confira AI_MODEL."];
  }
  if (/fetch failed|ENOTFOUND|ECONNRESET|ETIMEDOUT|timed? ?out/i.test(msg)) {
    return [504, "Não foi possível alcançar o Gemini (rede ou timeout)."];
  }
  return [502, "Falha ao falar com o Gemini. Tente novamente."];
}

function mapBedrock(name: string, status: number | undefined, msg: string): [number, string] {
  if (name === "ThrottlingException" || name === "ServiceQuotaExceededException" || status === 429) {
    return [429, "Limite de uso do Bedrock atingido. Tente novamente em instantes."];
  }
  if (name === "CredentialsProviderError" || /could not load credentials|credential/i.test(name + " " + msg)) {
    return [500, "Credenciais da AWS ausentes ou inválidas no servidor (AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY, AWS_BEARER_TOKEN_BEDROCK ou perfil/SSO)."];
  }
  if (name === "UnrecognizedClientException" || name === "InvalidSignatureException" || name === "ExpiredTokenException" || name === "ExpiredToken" || status === 401) {
    return [502, "A AWS recusou as credenciais (inválidas ou expiradas)."];
  }
  if (name === "AccessDeniedException" || status === 403) {
    return [502, "Sem acesso ao modelo no Bedrock: habilite o acesso ao modelo no console do Bedrock e confira as permissões IAM (bedrock:InvokeModel)."];
  }
  if (name === "ResourceNotFoundException" || name === "ModelNotReadyException") {
    return [502, "Modelo não encontrado nessa região do Bedrock. Confira AI_MODEL e AWS_REGION."];
  }
  if (name === "ValidationException") {
    return [502, "O Bedrock rejeitou a requisição (AI_MODEL inválido, ou o modelo exige perfil de inferência, ou conteúdo incompatível)."];
  }
  return [502, "Falha ao falar com o Bedrock. Tente novamente."];
}
