import { itemSize, useScene, wallLength } from "@/store/useScene";
import { roomGeom, roomWalls, wallRooms } from "@/lib/planar";
import { availableTextures, describeMaterial, getMaterial } from "@/lib/material";
import type { SceneContext, TargetKind } from "@/lib/ai/types";

// O que o chat sabe da cena (enviado a cada mensagem). O servidor só aceita nas ações os ids presentes aqui.
// Limites protegem os tokens; o que passar disso é cortado e registrado em `truncado` (o modelo é avisado).
const MAX_SEL = 40;
const MAX_ROOMS = 30;
const MAX_ROOM_WALLS = 12;
const MAX_WALLS = 60;
const MAX_ITEMS = 30;
const MAX_JSON = 26_000; // a rota recusa contexto acima de 30 000 caracteres: corta as paredes (menos úteis) antes de estourar

const clean = (s: string, n = 40) => s.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);

export function getSceneContext(): SceneContext {
  const s = useScene.getState();
  const truncado: string[] = [];
  const cut = <T,>(label: string, arr: T[], max: number): T[] => {
    if (arr.length <= max) return arr;
    truncado.push(`${label}: mostrando ${max} de ${arr.length}`);
    return arr.slice(0, max);
  };

  const dims = (kind: TargetKind, id: string): { nome?: string; material?: string; travado?: boolean; oculto?: boolean; dimensoes?: string } => {
    if (kind === "wall") {
      const w = s.walls.find((x) => x.id === id);
      if (!w) return {};
      return {
        material: describeMaterial(getMaterial(w)),
        travado: w.locked,
        oculto: w.hidden || undefined,
        dimensoes: `comprimento ${Math.round(wallLength(w))} cm, espessura ${w.espessura} cm, altura ${w.altura} cm`,
      };
    }
    if (kind === "room") {
      const r = s.rooms.find((x) => x.id === id);
      if (!r) return {};
      const g = roomGeom(r, s.walls, s.rooms);
      return {
        nome: clean(r.nome),
        material: describeMaterial(getMaterial(r)),
        travado: r.locked,
        oculto: r.hidden || undefined,
        dimensoes: g?.rect ? `vão interno largura ${Math.round(g.rect.l)} x comprimento ${Math.round(g.rect.c)} cm` : "piso não retangular",
      };
    }
    const i = s.items.find((x) => x.id === id);
    if (!i) return {};
    const [x, y, z] = itemSize(i);
    return { material: describeMaterial(getMaterial(i)), travado: i.locked, oculto: i.hidden || undefined, dimensoes: `largura ${Math.round(x)}, profundidade ${Math.round(z)}, altura ${Math.round(y)} cm` };
  };

  const selecao = cut("seleção", s.selected, MAX_SEL).map((x) => ({ id: x.id, kind: x.kind, ...dims(x.kind, x.id) }));
  const comodos = cut("cômodos", s.rooms, MAX_ROOMS).map((r) => {
    const ids = roomWalls(r, s.rooms, s.walls);
    const g = roomGeom(r, s.walls, s.rooms);
    const shared = ids.filter((id) => wallRooms(id, s.rooms, s.walls).length > 1).length;
    return {
      id: r.id,
      nome: clean(r.nome),
      material: describeMaterial(getMaterial(r)),
      paredes: ids.slice(0, MAX_ROOM_WALLS),
      largura: g?.rect ? Math.round(g.rect.l) : undefined,
      comprimento: g?.rect ? Math.round(g.rect.c) : undefined,
      naoRetangular: g && !g.rect ? true : undefined,
      travado: r.locked || s.walls.some((w) => w.locked && ids.includes(w.id)) ? true : undefined,
      compartilhadas: shared || undefined,
      pontasDesalinhadas: g && !g.exact ? true : undefined,
      oculto: r.hidden || undefined,
    };
  });
  let paredes = cut("paredes", s.walls, MAX_WALLS).map((w) => {
    const owners = wallRooms(w.id, s.rooms, s.walls);
    return {
      id: w.id,
      material: describeMaterial(getMaterial(w)),
      comodos: owners.length ? owners : undefined,
      comprimento: Math.round(wallLength(w)),
      espessura: w.espessura,
      altura: w.altura,
      travado: w.locked || undefined,
      oculto: w.hidden || undefined,
    };
  });
  const itens = cut("itens", s.items, MAX_ITEMS).map((i) => {
    const [x, y, z] = itemSize(i);
    return { id: i.id, material: describeMaterial(getMaterial(i)), largura: Math.round(x), profundidade: Math.round(z), altura: Math.round(y), travado: i.locked || undefined, oculto: i.hidden || undefined };
  });
  // limite de tamanho: corta paredes (os cômodos já trazem os ids das paredes deles) até caber
  while (paredes.length > 10 && JSON.stringify({ comodos, paredes, itens, selecao }).length > MAX_JSON) {
    truncado.push(`paredes: mostrando ${Math.floor(paredes.length / 2)} de ${s.walls.length}`);
    paredes = paredes.slice(0, Math.floor(paredes.length / 2));
  }

  return {
    contagens: { paredes: s.walls.length, comodos: s.rooms.length, itens: s.items.length },
    selecao,
    comodos,
    paredes,
    itens,
    texturasDisponiveis: availableTextures().filter((t) => t.ref.length <= 200).slice(0, 40).map((t) => ({ ref: t.ref, nome: clean(t.nome, 60) })),
    truncado: truncado.length ? truncado : undefined,
  };
}
