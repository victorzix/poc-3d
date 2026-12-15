import type { Material } from "@/lib/material";

// Tipos e constantes compartilhados entre cliente e servidor (sem dependências pesadas).

export const HEX_RE = /^#[0-9a-f]{6}$/i;
export const MAX_ALVOS = 50; // alvos por ação
export const MAX_ACOES = 5; // ações por resposta
export const MIN_DIM = 10; // cm: menor dimensão aceita em redimensionar
export const MAX_DIM = 5000; // cm: maior dimensão aceita
export const MAX_AREA = (MAX_DIM / 100) ** 2; // m²
export const MIN_AREA = (MIN_DIM / 100) ** 2; // m²

export type TargetKind = "wall" | "room" | "item";
export type Target = { id: string; kind: TargetKind };

// Ações são DADOS: o servidor só as devolve; quem altera a cena é o cliente (store.applyAiActions).
// Para ampliar: novo membro da união + schema em lib/ai/actions.ts + `case` em applyAiActions.
// aplicar_material: cor lisa ou textura (ref SEMPRE vinda de SceneContext.texturasDisponiveis). Não gera 3D.
export type MaterialAction = { type: "aplicar_material"; alvos: Target[]; material: Material };
// redimensionar: valores em cm (area em m²), 10..5000. Convenção do card do cômodo: largura = eixo x, comprimento = eixo z
// (medidas internas/vão). room: largura/comprimento/area + altura/espessura das paredes; wall: comprimento/espessura/altura;
// item: largura (x), comprimento (z, profundidade), altura (y). ancora = lado que fica parado (padrão: topo-esquerdo).
export type AnchorH = "esq" | "centro" | "dir";
export type AnchorV = "topo" | "centro" | "base";
export type ResizeAction = {
  type: "redimensionar";
  alvo: Target;
  largura?: number;
  comprimento?: number;
  altura?: number;
  espessura?: number;
  area?: number;
  ancora?: { h?: AnchorH; v?: AnchorV };
};
export type Action = MaterialAction | ResizeAction;

// Resultado de CADA ação aplicada no cliente (store.applyAiActions), na mesma ordem das ações. Sem falha silenciosa.
export type ActionResult = { ok: true; texto: string } | { ok: false; motivo: string };

// acao = executa ações (material e/ou redimensionar); material = apelido legado de acao; nano_banana = geração 3D
// (indisponível); responder; perguntar.
export type Route = "acao" | "material" | "nano_banana" | "responder" | "perguntar";

// Foto da cena enviada pelo cliente (lib/ai-context.ts). Os ids aqui presentes são os únicos aceitos nas ações.
export type SceneContext = {
  contagens: { paredes: number; comodos: number; itens: number };
  // material: "#rrggbb" (cor), "textura" ou ausente (padrão)
  selecao: { id: string; kind: TargetKind; nome?: string; material?: string; travado?: boolean; oculto?: boolean; dimensoes?: string }[];
  // largura/comprimento = vão interno em cm (só se o piso é retângulo). Campos ausentes = falso/zero:
  // naoRetangular (sem medidas editáveis), travado (cômodo ou alguma parede com cadeado), compartilhadas (nº de paredes
  // divididas com outro cômodo), pontasDesalinhadas (piso levemente torto: pode falhar; "Alinhar pontas" no painel ?).
  comodos: {
    id: string; nome: string; material?: string; paredes: string[];
    largura?: number; comprimento?: number; naoRetangular?: boolean; travado?: boolean; compartilhadas?: number; pontasDesalinhadas?: boolean;
    oculto?: boolean; // só piso/rótulo no 3D; as paredes têm o próprio oculto
  }[];
  paredes: { id: string; material?: string; comodos?: string[]; comprimento?: number; espessura?: number; altura?: number; travado?: boolean; oculto?: boolean }[];
  // oculto = escondido só no 3D (continua existindo, conta em medidas/área/cômodo)
  itens: { id: string; material?: string; largura?: number; profundidade?: number; altura?: number; travado?: boolean; oculto?: boolean }[];
  // Únicas texturas que a IA pode aplicar (por `ref`). Vazio hoje: ainda não há biblioteca/upload.
  texturasDisponiveis: { ref: string; nome: string }[];
  truncado?: string[]; // avisos de truncamento
};

export type ChatResponse = {
  text: string;
  route: Route;
  actions?: Action[];
  debug?: { intent?: unknown; decision?: unknown; avisos?: string[]; cor?: unknown };
};
