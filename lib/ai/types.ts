import type { Material } from "@/lib/material";

// Tipos e constantes compartilhados entre cliente e servidor (sem dependências pesadas).

export const HEX_RE = /^#[0-9a-f]{6}$/i;
export const MAX_ALVOS = 50; // alvos por ação
export const MAX_ACOES = 5; // ações por resposta

export type TargetKind = "wall" | "room" | "item";
export type Target = { id: string; kind: TargetKind };

// Ações são DADOS: o servidor só as devolve; quem altera a cena é o cliente (store.applyAiActions).
// Para ampliar: novo membro da união + schema em lib/ai/actions.ts + `case` em applyAiActions.
// aplicar_material: cor lisa ou textura (ref SEMPRE vinda de SceneContext.texturasDisponiveis). Não gera 3D.
export type Action = { type: "aplicar_material"; alvos: Target[]; material: Material };

// material = executa aplicar_material; nano_banana = geração 3D (indisponível); responder; perguntar.
export type Route = "material" | "nano_banana" | "responder" | "perguntar";

// Foto da cena enviada pelo cliente (lib/ai-context.ts). Os ids aqui presentes são os únicos aceitos nas ações.
export type SceneContext = {
  contagens: { paredes: number; comodos: number; itens: number };
  // material: "#rrggbb" (cor), "textura" ou ausente (padrão)
  selecao: { id: string; kind: TargetKind; nome?: string; material?: string; travado?: boolean; dimensoes?: string }[];
  comodos: { id: string; nome: string; material?: string; paredes: string[] }[];
  paredes: { id: string; material?: string; comodos?: string[] }[];
  itens: { id: string; material?: string }[];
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
