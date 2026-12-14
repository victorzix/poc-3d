// Enquadrar a seleção (atalho F / botão). Sem React: a Scene registra quem mexe na câmera (planta ou 3D).
import { useScene } from "@/store/useScene";
import { summarize, type Box } from "./measure";
import { wallPolys } from "./planar";

let apply: ((box: Box) => void) | null = null;
export function registerFrame(fn: ((box: Box) => void) | null) {
  apply = fn;
}

// Centraliza e ajusta zoom (planta) / distância (3D) para caber a caixa da seleção com ~15% de margem.
export function frameSelection() {
  const st = useScene.getState();
  if (!st.selected.length) {
    st.setNotice("Nada selecionado para enquadrar");
    return;
  }
  const sm = summarize(st.selected, st.items, st.walls, st.rooms, wallPolys(st.walls));
  if (!sm.box || !apply) {
    st.setNotice("Não foi possível enquadrar a seleção");
    return;
  }
  apply(sm.box);
}
