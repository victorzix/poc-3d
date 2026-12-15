// ENCAIXE do nano banana (geração/adição de móvel 3D a partir de imagem). Ainda não implementado.
// Quando vier: criar o modelo com createChatModel/um cliente próprio usando AI_MODEL_IMAGE, gerar o asset
// e devolver uma Action nova (ex.: { type: "adicionar_item", ... }) pelo mesmo contrato de /api/chat.
// Ponto de chamada: lib/ai/pipeline.ts, ramo `rota === "nano_banana"`.
export const NANO_BANANA_AVAILABLE = false;

export const NANO_BANANA_MESSAGE =
  "Gerar ou adicionar móveis em 3D ainda não está disponível. Por enquanto consigo aplicar cor em paredes, pisos e itens.";
