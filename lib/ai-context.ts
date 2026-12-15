import { useScene, wallLength } from "@/store/useScene";
import { roomGeom, roomWalls, wallRooms } from "@/lib/planar";
import { availableTextures, describeMaterial, getMaterial } from "@/lib/material";
import type { SceneContext, TargetKind } from "@/lib/ai/types";

// O que o chat sabe da cena (enviado a cada mensagem). O servidor só aceita nas ações os ids presentes aqui.
// Limites protegem os tokens; o que passar disso é cortado e registrado em `truncado` (o modelo é avisado).
const MAX_SEL = 40;
const MAX_ROOMS = 40;
const MAX_ROOM_WALLS = 12;
const MAX_WALLS = 80;
const MAX_ITEMS = 30;

const clean = (s: string, n = 40) => s.replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);

export function getSceneContext(): SceneContext {
  const s = useScene.getState();
  const truncado: string[] = [];
  const cut = <T,>(label: string, arr: T[], max: number): T[] => {
    if (arr.length <= max) return arr;
    truncado.push(`${label}: mostrando ${max} de ${arr.length}`);
    return arr.slice(0, max);
  };

  const dims = (kind: TargetKind, id: string): { nome?: string; material?: string; travado?: boolean; dimensoes?: string } => {
    if (kind === "wall") {
      const w = s.walls.find((x) => x.id === id);
      if (!w) return {};
      return {
        material: describeMaterial(getMaterial(w)),
        travado: w.locked,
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
        dimensoes: g?.rect ? `vão ${Math.round(g.rect.l)} x ${Math.round(g.rect.c)} cm` : undefined,
      };
    }
    const i = s.items.find((x) => x.id === id);
    return i ? { material: describeMaterial(getMaterial(i)), travado: i.locked, dimensoes: `posição ${i.position.map(Math.round).join(", ")}` } : {};
  };

  const selecao = cut("seleção", s.selected, MAX_SEL).map((x) => ({ id: x.id, kind: x.kind, ...dims(x.kind, x.id) }));
  const comodos = cut("cômodos", s.rooms, MAX_ROOMS).map((r) => ({
    id: r.id,
    nome: clean(r.nome),
    material: describeMaterial(getMaterial(r)),
    paredes: roomWalls(r, s.rooms, s.walls).slice(0, MAX_ROOM_WALLS),
  }));
  const paredes = cut("paredes", s.walls, MAX_WALLS).map((w) => {
    const owners = wallRooms(w.id, s.rooms, s.walls);
    return { id: w.id, material: describeMaterial(getMaterial(w)), comodos: owners.length ? owners : undefined };
  });
  const itens = cut("itens", s.items, MAX_ITEMS).map((i) => ({ id: i.id, material: describeMaterial(getMaterial(i)) }));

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
