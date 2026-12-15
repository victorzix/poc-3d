import { create } from "zustand";
import { persist } from "zustand/middleware";
import { parallelInfo, resizeRoom, stretchWalls, type Anchor, type RoomAnchor } from "@/lib/stretch";
import { alignEnds, autoRooms, canMerge, cleanDuplicates, dropRooms, pruneGhostRooms, roomGeom, roomWalls, wallCovered, wallRooms } from "@/lib/planar";
import type { DimSize, Unit } from "@/lib/dims";
import { HEX_RE, MAX_ACOES, MAX_ALVOS, MAX_DIM, MIN_DIM, type Action, type ActionResult, type ResizeAction, type Target } from "@/lib/ai/types";
import { applyMaterialTargets, describeCounts, normalizeMaterial, type Material } from "@/lib/material";
import { DEFAULT_CAM2D, DEFAULT_CAM3D, d3ToPlan, planTo3d, validCam2d, validCam3d, type Cam2d, type Cam3d } from "@/lib/cam";

// Unidade: 1 unidade three = 1 cm. Tudo inteiro.
export type Pt = { x: number; z: number };
// material: aparência (cor ou textura, ver lib/material.ts). `cor` (parede/item) e `pisoCor` (cômodo) são o formato
// legado e continuam válidos: lê-se sempre via getMaterial(). Tudo opcional, então cenas antigas seguem válidas sem migração.
// size = [largura x, altura y, profundidade z] em cm; ausente = cubo padrão CUBE_SIZE (cenas antigas seguem válidas). position = centro.
// hidden = oculto SÓ na renderização 3D (não desenhado, sem raycast). Na planta aparece "fantasma". Nunca entra em geometria/medidas.
export type Item = { id: string; position: [number, number, number]; locked?: boolean; hidden?: boolean; cor?: string; material?: Material; size?: [number, number, number] };
export type Wall = { id: string; a: Pt; b: Pt; espessura: number; altura: number; roomId?: string; locked?: boolean; hidden?: boolean; cor?: string; material?: Material };
// Cômodo = nome, cor, vínculo de grupo (walls com roomId) e seed (ponto dentro do vão interno).
// O piso é a face do grafo de paredes que contém o seed (lib/planar.ts).
export type Room = { id: string; nome: string; pisoCor: string; seed: Pt; locked?: boolean; hidden?: boolean /* só piso (3D); as paredes têm o próprio hidden */; material?: Material };
// Vão interno (cm): x,z = canto superior esquerdo.
export type RoomRect = { x: number; z: number; l: number; c: number };
export const PISOS = [
  { nome: "Cinza", cor: "#d6d3d1" },
  { nome: "Madeira", cor: "#c8a27a" },
  { nome: "Branco", cor: "#f5f5f4" },
  { nome: "Azul", cor: "#bfdbfe" },
  { nome: "Verde", cor: "#bbf7d0" },
  { nome: "Bege", cor: "#f5deb3" },
];
export const ROOM_T = 15;
export const ROOM_H = 270;

// 4 paredes com pontas exatamente nos 4 cantos da linha de centro (vão interno + t/2 de cada lado);
// a mitra (wallPolys) fecha os cantos e o vão interno fica exatamente l x c.
// Com t=15 a linha de centro cai em .5 cm; é o preço da medida interna exata.
function buildRoomWalls(roomId: string, rc: RoomRect, ids: string[], t: number, h: number): Wall[] {
  const { x, z, l, c } = rc;
  const x0 = x - t / 2;
  const x1 = x + l + t / 2;
  const z0 = z - t / 2;
  const z1 = z + c + t / 2;
  const w = (i: number, a: Pt, b: Pt): Wall => ({ id: ids[i], a, b, espessura: t, altura: h, roomId });
  return [
    w(0, { x: x0, z: z0 }, { x: x1, z: z0 }),
    w(1, { x: x1, z: z0 }, { x: x1, z: z1 }),
    w(2, { x: x1, z: z1 }, { x: x0, z: z1 }),
    w(3, { x: x0, z: z1 }, { x: x0, z: z0 }),
  ];
}
// Cômodo sem nenhuma parede (fronteira do piso ou vínculo roomId) se desfaz.
const pruneRooms = (rooms: Room[], walls: Wall[]) => rooms.filter((r) => roomWalls(r, rooms, walls).length > 0);
// Idem + cômodo fantasma (sem piso, paredes todas de outros cômodos). Só em ações que mudam as paredes (nunca por frame).
function tidyRooms(rooms: Room[], walls: Wall[]): { rooms: Room[]; walls: Wall[] } {
  try {
    const a = pruneRooms(rooms, walls);
    const g = pruneGhostRooms(a, walls);
    return g.removed || a.length !== rooms.length ? { rooms: g.rooms, walls: g.walls } : { rooms, walls };
  } catch {
    return { rooms, walls };
  }
}

export type Sel = { id: string; kind: "item" | "wall" | "room" };
// Posições iniciais dos selecionados, para arrastar o grupo preservando as relativas.
// Cômodo selecionado entra com as paredes vinculadas (grupo).
export type Snap = {
  items: Record<string, [number, number, number]>;
  walls: Record<string, { a: Pt; b: Pt }>;
  seeds: Record<string, Pt>;
  shared?: boolean; // algum cômodo selecionado tem parede compartilhada: ele não se move (só as paredes selecionadas)
};
export type View = "plan" | "3d";
export type Tool = "select" | "wall" | "room";

export const CUBE_SIZE = 50;
export const itemSize = (i: { size?: [number, number, number] }): [number, number, number] => i.size ?? [CUBE_SIZE, CUBE_SIZE, CUBE_SIZE];
export const uid = () => Math.random().toString(36).slice(2, 9);
export const wallLength = (w: Pick<Wall, "a" | "b">) => Math.hypot(w.b.x - w.a.x, w.b.z - w.a.z);

// ---- Edições puras (usadas pela UI e pela IA): devolvem os dados novos ou o motivo da falha (sem tocar no store) ----
type Edit = { ok: true; walls: Wall[]; rooms: Room[] } | { ok: false; reason: string };
const failEdit = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

// Edita o cômodo. Âncora = lado/centro que fica parado (padrão: topo-esquerda). l = largura (eixo x), c = comprimento (eixo z),
// medidas internas (vão); t = espessura e h = altura das paredes exclusivas.
// Retângulo com 4 paredes exclusivas: l/c/t reposicionam as 4 paredes (t muda as linhas de centro, não o vão).
// Demais retângulos (paredes compartilhadas/extras): l/c usam lib/stretch.ts (resizeRoom); se não der, falha com o motivo.
export function roomEditResult(walls: Wall[], rooms: Room[], id: string, p: { l?: number; c?: number; t?: number; h?: number }, anchor: RoomAnchor = { h: "l", v: "t" }): Edit {
  const room = rooms.find((r) => r.id === id);
  if (!room) return failEdit("cômodo não encontrado");
  const ids = new Set(roomWalls(room, rooms, walls));
  const mine = walls.filter((w) => ids.has(w.id));
  if (!mine.length) return failEdit("cômodo sem paredes");
  if (room.locked) return failEdit("o cômodo está travado (cadeado)");
  const anyLocked = mine.some((w) => w.locked);
  const g = roomGeom(room, walls, rooms);
  const sizeEdit = p.l !== undefined || p.c !== undefined;
  const geom = sizeEdit || p.t !== undefined;
  const excl = new Set(mine.filter((w) => wallRooms(w.id, rooms, walls).length < 2).map((w) => w.id));
  // medidas direto: retângulo, exatamente 4 paredes de fronteira e nenhuma compartilhada
  if (geom && g?.rect && mine.length === 4 && excl.size === 4) {
    if (anyLocked) return failEdit("tem parede travada (cadeado)");
    const l = p.l ?? g.rect.l;
    const c = p.c ?? g.rect.c;
    if (p.t !== undefined && p.t >= Math.min(l, c)) return failEdit("a espessura das paredes não cabe nesse cômodo");
    const fx = anchor.h === "l" ? 0 : anchor.h === "c" ? 0.5 : 1;
    const fz = anchor.v === "t" ? 0 : anchor.v === "c" ? 0.5 : 1;
    const x = g.rect.x + (g.rect.l - l) * fx;
    const z = g.rect.z + (g.rect.c - c) * fz;
    const nw = buildRoomWalls(id, { x, z, l, c }, mine.map((w) => w.id), p.t ?? mine[0].espessura, p.h ?? mine[0].altura).map((n) =>
      mine.find((o) => o.id === n.id)?.hidden ? { ...n, hidden: true } : n, // reconstruir não pode reexibir parede oculta
    );
    return {
      ok: true,
      walls: [...walls.filter((w) => !ids.has(w.id)), ...nw],
      rooms: rooms.map((r) => (r.id === id ? { ...r, seed: { x: x + l / 2, z: z + c / 2 } } : r)),
    };
  }
  let ws = walls;
  let rs = rooms;
  if (sizeEdit) {
    for (const [dim, v] of [["l", p.l], ["c", p.c]] as const) {
      if (v === undefined || (g?.rect && Math.abs(v - g.rect[dim]) < 0.01)) continue;
      const r = resizeRoom(ws, rs, id, dim, v, anchor);
      if (!r.ok) return failEdit(g && !g.exact ? `${r.reason}. Pontas desalinhadas: use Alinhar pontas no painel ?` : r.reason);
      ({ walls: ws, rooms: rs } = r);
    }
    if (p.h === undefined && p.t === undefined) return { ok: true, ...tidyRooms(rs, ws) };
  }
  if (anyLocked) return failEdit("tem parede travada (cadeado)");
  if (!excl.size) return failEdit("todas as paredes são compartilhadas: altura e espessura valem só para as paredes exclusivas");
  ws = ws.map((w) => (excl.has(w.id) ? { ...w, espessura: p.t ?? w.espessura, altura: p.h ?? w.altura } : w)); // só as exclusivas
  return { ok: true, ...tidyRooms(rs, ws) };
}

// Edita uma parede: c = comprimento (stretch: o que está colado acompanha; âncora = ponta que fica parada), t, h.
export function wallEditResult(walls: Wall[], rooms: Room[], id: string, p: { c?: number; t?: number; h?: number }, anchor: RoomAnchor = { h: "l", v: "t" }): Edit {
  const w = walls.find((x) => x.id === id);
  if (!w) return failEdit("parede não encontrada");
  if (w.locked) return failEdit("a parede está travada (cadeado)");
  let ws = walls;
  let rs = rooms;
  if (p.c !== undefined) {
    const d = p.c - Math.round(wallLength(w));
    if (Math.abs(d) >= 0.5) {
      const axis = parallelInfo(walls, [id], 1)?.axis;
      const ax = axis === "v" ? anchor.v : axis === "h" ? anchor.h : "l";
      const a: Anchor = ax === "c" ? "center" : ax === "l" || ax === "t" ? "start" : "end";
      const r = stretchWalls(ws, rs, [id], 0, a, d);
      if (!r.ok) return failEdit(r.reason);
      ({ walls: ws, rooms: rs } = r);
    }
  }
  if (p.t !== undefined || p.h !== undefined) ws = ws.map((x) => (x.id === id ? { ...x, espessura: p.t ?? x.espessura, altura: p.h ?? x.altura } : x));
  return { ok: true, ...tidyRooms(rs, ws) };
}

// Edita as dimensões do item (x = largura, y = altura, z = profundidade, cm). A base fica onde estava (o centro sobe/desce).
export function itemEditResult(items: Item[], id: string, p: { x?: number; y?: number; z?: number }): { ok: true; items: Item[] } | { ok: false; reason: string } {
  const it = items.find((i) => i.id === id);
  if (!it) return failEdit("item não encontrado");
  if (it.locked) return failEdit("o item está travado (cadeado)");
  const [x, y, z] = itemSize(it);
  const n: [number, number, number] = [p.x ?? x, p.y ?? y, p.z ?? z];
  if (n.some((v) => !Number.isFinite(v) || v < MIN_DIM || v > MAX_DIM)) return failEdit(`as medidas precisam ficar entre ${MIN_DIM} e ${MAX_DIM} cm`);
  const pos: [number, number, number] = [it.position[0], it.position[1] - y / 2 + n[1] / 2, it.position[2]];
  return { ok: true, items: items.map((i) => (i.id === id ? { ...i, size: n, position: pos } : i)) };
}

const ANCHOR_H = { esq: "l", centro: "c", dir: "r" } as const;
const ANCHOR_V = { topo: "t", centro: "c", base: "b" } as const;
const anchorOf = (a: ResizeAction["ancora"]): RoomAnchor => ({ h: ANCHOR_H[a?.h ?? "esq"], v: ANCHOR_V[a?.v ?? "topo"] });
// Frase para o usuário: o que ficou parado.
function anchorText(r: RoomAnchor): string {
  const h = r.h === "l" ? "esquerdo" : r.h === "r" ? "direito" : "";
  const v = r.v === "t" ? "superior" : r.v === "b" ? "inferior" : "";
  if (h && v) return `o canto ${v} ${h}`;
  if (!h && !v) return "o centro";
  return h ? `o lado ${h} (centro na vertical)` : `o lado ${v} (centro na horizontal)`;
}
const cmN = (n: number) => String(Math.round(n * 10) / 10).replace(".", ",");

// Aplica UMA ação redimensionar sobre os dados (puro). Devolve os dados novos (se mudou) e o resultado para o chat.
function resizeAction(d: Data, a: ResizeAction): { d: Data; result: ActionResult } {
  const bad = (subject: string, reason: string): { d: Data; result: ActionResult } => ({ d, result: { ok: false, motivo: `${subject}: ${reason}` } });
  const { id, kind } = a.alvo ?? {};
  const anchor = anchorOf(a.ancora);
  const fixed = `Ficou parado ${anchorText(anchor)}${a.ancora ? "" : "; se preferir outro lado, é só pedir"}.`;
  const rnd = (v: number | undefined) => (v === undefined ? undefined : Math.round(v));
  if (kind === "room") {
    const room = d.rooms.find((r) => r.id === id);
    if (!room) return bad("Cômodo", "não encontrado na cena");
    const nome = room.nome;
    let l = rnd(a.largura);
    let c = rnd(a.comprimento);
    if (a.area !== undefined && (l === undefined || c === undefined)) {
      const rect = roomGeom(room, d.walls, d.rooms)?.rect;
      if (!rect) return bad(nome, "o piso não é um retângulo: não dá para ajustar pela área");
      if (l !== undefined) c = Math.round((a.area * 10000) / l);
      else if (c !== undefined) l = Math.round((a.area * 10000) / c);
      else c = Math.round((a.area * 10000) / rect.l);
    }
    if ([l, c].some((v) => v !== undefined && (v < MIN_DIM || v > MAX_DIM))) return bad(nome, `a medida resultante fica fora do limite (${MIN_DIM} a ${MAX_DIM} cm)`);
    const before = roomGeom(room, d.walls, d.rooms)?.rect;
    if (before && a.altura === undefined && a.espessura === undefined && (l === undefined || l === Math.round(before.l)) && (c === undefined || c === Math.round(before.c))) {
      return { d, result: { ok: true, texto: `O ${nome} já tem ${cmN(before.l)} x ${cmN(before.c)} cm (largura x comprimento); nada mudou.` } };
    }
    const r = roomEditResult(d.walls, d.rooms, id, { l, c, t: rnd(a.espessura), h: rnd(a.altura) }, anchor);
    if (!r.ok) return bad(nome, r.reason);
    const nd = { ...d, walls: r.walls, rooms: r.rooms };
    const rect = roomGeom(room, nd.walls, nd.rooms)?.rect;
    const parts: string[] = [];
    if ((l !== undefined || c !== undefined) && rect) parts.push(`para ${cmN(rect.l)} x ${cmN(rect.c)} cm (largura x comprimento internos)`);
    else if (l !== undefined || c !== undefined) parts.push("as medidas");
    if (a.altura !== undefined) parts.push(`altura das paredes ${cmN(a.altura)} cm`);
    if (a.espessura !== undefined) parts.push(`espessura das paredes ${cmN(a.espessura)} cm`);
    const moved = l !== undefined || c !== undefined;
    return { d: nd, result: { ok: true, texto: `Redimensionei o ${nome} ${parts.join(", ")}.${moved ? ` ${fixed}` : ""}` } };
  }
  if (kind === "wall") {
    if (!d.walls.some((w) => w.id === id)) return bad("Parede", "não encontrada na cena");
    const r = wallEditResult(d.walls, d.rooms, id, { c: rnd(a.comprimento), t: rnd(a.espessura), h: rnd(a.altura) }, anchor);
    if (!r.ok) return bad("A parede", r.reason);
    const w = r.walls.find((x) => x.id === id);
    const parts: string[] = [];
    if (a.comprimento !== undefined && w) parts.push(`comprimento ${cmN(wallLength(w))} cm`);
    if (a.altura !== undefined) parts.push(`altura ${cmN(a.altura)} cm`);
    if (a.espessura !== undefined) parts.push(`espessura ${cmN(a.espessura)} cm`);
    return { d: { ...d, walls: r.walls, rooms: r.rooms }, result: { ok: true, texto: `Ajustei a parede: ${parts.join(", ")}.${a.comprimento !== undefined ? ` ${fixed}` : ""}` } };
  }
  if (kind === "item") {
    const r = itemEditResult(d.items, id, { x: a.largura, y: a.altura, z: a.comprimento });
    if (!r.ok) return bad("O item", r.reason);
    const it = r.items.find((i) => i.id === id)!;
    const [x, y, z] = itemSize(it);
    return { d: { ...d, items: r.items }, result: { ok: true, texto: `Redimensionei o item: largura ${cmN(x)}, profundidade ${cmN(z)}, altura ${cmN(y)} cm.` } };
  }
  return bad("Ação", "alvo desconhecido");
}

type State = {
  items: Item[];
  walls: Wall[];
  rooms: Room[];
  roomDraft: Pt | null; // 1o canto do cômodo em desenho
  selected: Sel[];
  dragging: boolean;
  view: View;
  tool: Tool;
  gridSnap: number;
  draft: Pt | null; // ultimo ponto fixado da cadeia em desenho
  cursor: Pt | null;
  zoom: number;
  cam2d: Cam2d; // câmera lembrada (fora do histórico; só escrita ao soltar controles / trocar de vista)
  cam3d: Cam3d;
  arrowStep: number; // passo (cm) das setas, pelo zoom da vista
  showDims: boolean; // cotas externas automáticas (planta)
  unit: Unit; // unidade de exibição das cotas
  dimSize: DimSize; // tamanho das cotas P/M/G (fora do undo)
  notice: { text: string; k: number } | null; // aviso transitório (fora do persist e do undo)
  setNotice: (text: string | null) => void;
  limparDuplicatas: () => void;
  alinharPontas: () => void;
  loadScene: (raw: unknown) => string | null; // null = ok; senão, motivo da recusa
  cycleDimSize: () => void;
  toggleDims: () => void;
  toggleUnit: () => void;
  canUndo: boolean;
  canRedo: boolean;
  undo: () => void;
  redo: () => void;
  select: (sel: Sel | null) => void;
  setSelection: (sel: Sel[]) => void;
  toggleSelect: (sel: Sel) => void;
  removeSelected: () => void;
  toggleLock: () => void;
  toggleHidden: () => void; // olho da seleção: todos ocultos -> mostra; senão oculta todos (1 passo de undo)
  toggleRoomWalls: (roomId: string) => void; // oculta/mostra as paredes EXCLUSIVAS do cômodo (1 passo)
  showAll: () => void; // reexibe tudo (1 passo)
  moveGroup: (snap: Snap, dx: number, dz: number) => void;
  setDragging: (v: boolean) => void;
  setView: (v: View) => void;
  setTool: (t: Tool) => void;
  setGridSnap: (n: number) => void;
  setDraft: (p: Pt | null) => void;
  setRoomDraft: (p: Pt | null) => void;
  addRoom: (x: number, z: number, largura: number, comprimento: number) => void;
  updateRoom: (id: string, patch: Partial<Pick<Room, "nome" | "pisoCor">>) => void;
  editRoom: (id: string, patch: { l?: number; c?: number; t?: number; h?: number }, anchor?: RoomAnchor) => void;
  removeRoom: (id: string) => void;
  setCursor: (p: Pt | null) => void;
  setZoom: (z: number) => void;
  setArrowStep: (n: number) => void;
  moveItem: (id: string, position: [number, number, number]) => void;
  addWall: (a: Pt, b: Pt) => void;
  updateWall: (id: string, patch: Partial<Wall>) => void;
  removeWall: (id: string) => void;
  mergeWalls: (idA: string, idB: string) => void;
  stretchSelected: (length: number, anchor: Anchor) => void;
  // Aplica/remove material (null) da seleção atual (UI manual). Cadeado não impede: protege geometria, não aparência. 1 passo de undo.
  setMaterial: (material: Material | null) => void;
  // Aplica ações vindas da IA (dados). Revalida tipo, hex, medidas e ids existentes. As ações rodam em sequência sobre
  // uma cópia e o lote todo é gravado em um único set = 1 passo de undo (Ctrl+Z desfaz tudo). Falha de uma ação não
  // impede as outras. Devolve um resultado por ação (mesma ordem), para o chat mostrar o que foi feito e o que falhou.
  applyAiActions: (actions: Action[]) => ActionResult[];
  setItemSize: (id: string, p: { x?: number; y?: number; z?: number }) => void; // dimensões do item (UI); 1 passo de undo
};

// Estado do cadeado da seleção: todos travados / nenhum / misto.
export function lockState(s: { items: Item[]; walls: Wall[]; rooms: Room[]; selected: Sel[] }): "all" | "none" | "mixed" {
  if (!s.selected.length) return "none";
  let n = 0;
  for (const x of s.selected) {
    const o = (x.kind === "item" ? s.items : x.kind === "wall" ? s.walls : s.rooms).find((o) => o.id === x.id);
    if (o?.locked) n++;
  }
  return n === 0 ? "none" : n === s.selected.length ? "all" : "mixed";
}

// Estado do olho da seleção: cômodo conta o próprio hidden (piso), não o das paredes.
export function hiddenState(s: { items: Item[]; walls: Wall[]; rooms: Room[]; selected: Sel[] }): "all" | "none" | "mixed" {
  if (!s.selected.length) return "none";
  let n = 0;
  for (const x of s.selected) {
    const o = (x.kind === "item" ? s.items : x.kind === "wall" ? s.walls : s.rooms).find((o) => o.id === x.id);
    if (o?.hidden) n++;
  }
  return n === 0 ? "none" : n === s.selected.length ? "all" : "mixed";
}
export const hiddenCount = (s: { items: Item[]; walls: Wall[]; rooms: Room[] }) =>
  s.items.filter((o) => o.hidden).length + s.walls.filter((o) => o.hidden).length + s.rooms.filter((o) => o.hidden).length;

// Edições puras de visibilidade (sem tocar na geometria). flag undefined = remove o campo (JSON limpo).
const setHid = <T extends { id: string; hidden?: boolean }>(arr: T[], ids: Set<string>, v: boolean): T[] =>
  arr.map((o) => {
    if (!ids.has(o.id) || !!o.hidden === v) return o;
    if (v) return { ...o, hidden: true };
    const { hidden: _h, ...rest } = o;
    void _h;
    return rest as T;
  });
export function toggleHiddenData(s: Data & { selected: Sel[] }): Data {
  if (!s.selected.length) return data(s);
  const v = hiddenState(s) !== "all";
  const ids = new Set(s.selected.map((x) => x.id));
  return { items: setHid(s.items, ids, v), walls: setHid(s.walls, ids, v), rooms: setHid(s.rooms, ids, v) };
}
// Paredes exclusivas (1 só cômodo dono) do cômodo. Compartilhadas ficam de fora: cercam outro cômodo, o usuário oculta à mão.
export function roomExclusiveWalls(d: Data, roomId: string): Wall[] {
  const room = d.rooms.find((r) => r.id === roomId);
  if (!room) return [];
  const ids = new Set(roomWalls(room, d.rooms, d.walls));
  return d.walls.filter((w) => ids.has(w.id) && wallRooms(w.id, d.rooms, d.walls).length < 2);
}
export function toggleRoomWallsData(d: Data, roomId: string): Data {
  const ex = roomExclusiveWalls(d, roomId);
  if (!ex.length) return d;
  const v = !ex.every((w) => w.hidden);
  return { ...d, walls: setHid(d.walls, new Set(ex.map((w) => w.id)), v) };
}
export function showAllData(d: Data): Data {
  const all = (arr: { id: string }[]) => new Set(arr.map((o) => o.id));
  return { items: setHid(d.items, all(d.items), false), walls: setHid(d.walls, all(d.walls), false), rooms: setHid(d.rooms, all(d.rooms), false) };
}

// Ponte com a cena: lê a câmera atual (refs do three) e informa a altura do canvas (px).
type CamRead = { cam2d?: Cam2d; cam3d?: Cam3d };
let camReader: (() => CamRead | null) | null = null;
let camH = 0;
export function registerCam(reader: (() => CamRead | null) | null, h: number) {
  camReader = reader;
  camH = h;
}
// Grava a câmera atual no store (sem histórico, sem rerender: ninguém assina cam2d/cam3d).
export function commitCam() {
  const r = camReader?.();
  if (r) useScene.setState(r);
}

export const useScene = create<State>()(
  persist(
    (set) => ({
      items: [{ id: "cubo-1", position: [0, CUBE_SIZE / 2, 0] }],
      walls: [],
      rooms: [],
      roomDraft: null,
      selected: [],
      dragging: false,
      view: "plan",
      tool: "select",
      gridSnap: 10,
      draft: null,
      cursor: null,
      zoom: 1,
      cam2d: DEFAULT_CAM2D,
      cam3d: DEFAULT_CAM3D,
      arrowStep: 5,
      showDims: true,
      unit: "cm",
      dimSize: "M",
      notice: null,
      setNotice: (text) => set((s) => ({ notice: text ? { text, k: (s.notice?.k ?? 0) + 1 } : null })),
      limparDuplicatas: () => {
        const s = useScene.getState();
        const r = cleanDuplicates(s.walls, s.rooms);
        if (!r.removedWalls && !r.removedRooms) {
          s.setNotice("Nenhuma duplicata encontrada");
          return;
        }
        const ids = new Set([...r.walls, ...r.rooms].map((x) => x.id));
        set({ walls: r.walls, rooms: r.rooms, selected: s.selected.filter((x) => ids.has(x.id) || x.kind === "item") });
        useScene.getState().setNotice(`Removidas: ${r.removedWalls} parede(s) e ${r.removedRooms} cômodo(s) duplicados`);
      },
      // Une pontas quase coincidentes (lib/planar.ts alignEnds). Só por ação do usuário; 1 passo de undo.
      alinharPontas: () => {
        const s = useScene.getState();
        const r = alignEnds(s.walls);
        const ign = r.ignored ? ` (${r.ignored} ponta(s) ignorada(s) por ambiguidade)` : "";
        if (!r.aligned) {
          s.setNotice(`Nada a alinhar${ign}`);
          return;
        }
        const t = tidyRooms(s.rooms, r.walls);
        const ids = new Set([...t.walls, ...t.rooms].map((x) => x.id));
        set({ walls: t.walls, rooms: t.rooms, selected: s.selected.filter((x) => ids.has(x.id) || x.kind === "item") });
        useScene.getState().setNotice(`${r.aligned} ponta(s) alinhada(s)${ign}`);
      },
      loadScene: (raw) => {
        const v = parseScene(raw);
        if (typeof v === "string") return v;
        set({ ...v, selected: [], draft: null, roomDraft: null, dragging: false });
        return null;
      },
      cycleDimSize: () => set((s) => ({ dimSize: s.dimSize === "P" ? "M" : s.dimSize === "M" ? "G" : "P" })),
      toggleDims: () => set((s) => ({ showDims: !s.showDims })),
      toggleUnit: () => set((s) => ({ unit: s.unit === "cm" ? "m" : "cm" })),
      canUndo: false,
      canRedo: false,
      undo: () => stepHistory(true),
      redo: () => stepHistory(false),
      select: (sel) => set({ selected: sel ? [sel] : [] }),
      setSelection: (selected) => set({ selected }),
      toggleSelect: (sel) =>
        set((s) => ({
          selected: s.selected.some((x) => x.id === sel.id) ? s.selected.filter((x) => x.id !== sel.id) : [...s.selected, sel],
        })),
      removeSelected: () =>
        set((s) => {
          const ids = new Set(s.selected.map((x) => x.id));
          const roomIds = new Set(s.rooms.filter((r) => ids.has(r.id)).map((r) => r.id));
          const r = dropRooms(s.rooms, s.walls, roomIds, new Set(s.walls.filter((w) => ids.has(w.id)).map((w) => w.id)));
          return {
            items: s.items.filter((i) => !ids.has(i.id)),
            rooms: pruneRooms(r.rooms, r.walls),
            walls: r.walls,
            selected: [],
          };
        }),
      // Alterna o cadeado da seleção: todos travados -> destrava; senão trava todos.
      // Cômodo leva as paredes vinculadas junto.
      toggleLock: () =>
        set((s) => {
          if (!s.selected.length) return {};
          const v = lockState(s) !== "all";
          const flag = v ? true : undefined;
          const ids = new Set(s.selected.map((x) => x.id));
          // cômodo leva todas as paredes da fronteira (inclusive as compartilhadas) junto
          const wIds = new Set(ids);
          for (const r of s.rooms) if (ids.has(r.id)) for (const id of roomWalls(r, s.rooms, s.walls)) wIds.add(id);
          return {
            items: s.items.map((i) => (ids.has(i.id) ? { ...i, locked: flag } : i)),
            walls: s.walls.map((w) => (wIds.has(w.id) ? { ...w, locked: flag } : w)),
            rooms: s.rooms.map((r) => (ids.has(r.id) ? { ...r, locked: flag } : r)),
          };
        }),
      // Olho: aparência, não geometria. Cadeado não impede. Cômodo oculta só o piso (as paredes têm o próprio olho).
      toggleHidden: () => set((s) => (s.selected.length ? toggleHiddenData(s) : {})),
      toggleRoomWalls: (roomId) =>
        set((s) => {
          const r = toggleRoomWallsData(s, roomId);
          return r.walls === s.walls ? {} : { walls: r.walls };
        }),
      showAll: () => set((s) => showAllData(s)),
      moveGroup: (snap, dx, dz) =>
        set((s) => ({
          walls: s.walls.map((w) => {
            const o = snap.walls[w.id];
            return o ? { ...w, a: { x: o.a.x + dx, z: o.a.z + dz }, b: { x: o.b.x + dx, z: o.b.z + dz } } : w;
          }),
          items: s.items.map((i) => {
            const o = snap.items[i.id];
            return o ? { ...i, position: [o[0] + dx, o[1], o[2] + dz] as [number, number, number] } : i;
          }),
          rooms: s.rooms.map((r) => {
            const o = snap.seeds[r.id];
            return o ? { ...r, seed: { x: o.x + dx, z: o.z + dz } } : r;
          }),
        })),
      // Ao soltar o arrasto, limpa fantasma no mesmo set (1 passo de undo só).
      setDragging: (dragging) =>
        set((s) => {
          if (dragging || !s.dragging) return { dragging };
          const t = tidyRooms(s.rooms, s.walls);
          return t.rooms === s.rooms && t.walls === s.walls ? { dragging } : { dragging, ...t };
        }),
      setView: (view) =>
        set((s) => {
          let cams = {};
          if (view !== s.view) {
            // lê a câmera atual agora (sem depender do debounce) e sincroniza centro + escala na vista destino
            const r = camReader?.();
            let cam2d = r?.cam2d ?? s.cam2d;
            let cam3d = r?.cam3d ?? s.cam3d;
            if (camH > 0) {
              if (view === "3d") cam3d = planTo3d(cam2d, cam3d, camH);
              else cam2d = d3ToPlan(cam3d, camH);
            }
            cams = { cam2d, cam3d };
          }
          return { ...cams, view, dragging: false, roomDraft: null, tool: view === "3d" && s.tool === "room" ? "select" : s.tool };
        }),
      setTool: (tool) => set({ tool, draft: null, roomDraft: null, selected: [] }),
      setGridSnap: (gridSnap) => set({ gridSnap }),
      setDraft: (draft) => set({ draft }),
      setRoomDraft: (roomDraft) => set({ roomDraft }),
      addRoom: (x, z, largura, comprimento) =>
        set((s) => {
          const room: Room = {
            id: uid(),
            nome: `Cômodo ${s.rooms.length + 1}`,
            pisoCor: PISOS[0].cor,
            seed: { x: x + largura / 2, z: z + comprimento / 2 },
          };
          const ids = [uid(), uid(), uid(), uid()];
          return {
            rooms: [...s.rooms, room],
            walls: [...s.walls, ...buildRoomWalls(room.id, { x, z, l: largura, c: comprimento }, ids, ROOM_T, ROOM_H)],
            selected: [{ id: room.id, kind: "room" as const }],
            roomDraft: null,
          };
        }),
      // trocar pisoCor à mão substitui o material (senão uma textura antiga continuaria valendo)
      updateRoom: (id, patch) =>
        set((s) => ({
          rooms: s.rooms.map((r) => {
            if (r.id !== id) return r;
            const { material: _m, ...rest } = r;
            void _m;
            return "pisoCor" in patch ? { ...rest, ...patch } : { ...r, ...patch };
          }),
        })),
      // Edita o cômodo em 1 passo (1 undo); regras em roomEditResult. Falha = só aviso (notice).
      editRoom: (id, p, anchor = { h: "l", v: "t" }) =>
        set((s) => {
          const r = roomEditResult(s.walls, s.rooms, id, p, anchor);
          if (!r.ok) return { notice: { text: r.reason.charAt(0).toUpperCase() + r.reason.slice(1), k: (s.notice?.k ?? 0) + 1 } };
          return { walls: r.walls, rooms: r.rooms };
        }),
      // Remove o cômodo, o piso e as paredes exclusivas dele; as compartilhadas ficam (cercam outro cômodo).
      removeRoom: (id) =>
        set((s) => {
          const r = dropRooms(s.rooms, s.walls, new Set([id]));
          return { rooms: pruneRooms(r.rooms, r.walls), walls: r.walls, selected: [] };
        }),
      setCursor: (cursor) => set({ cursor }),
      setZoom: (zoom) => set({ zoom }),
      setArrowStep: (arrowStep) => set({ arrowStep }),
      moveItem: (id, position) =>
        set((s) => ({ items: s.items.map((i) => (i.id === id ? { ...i, position } : i)) })),
      // Fixar parede na ferramenta de desenhar. Se ela fecha uma região sem cômodo, cria o cômodo na
      // mesma atualização (1 passo de undo). Não seleciona o cômodo criado.
      addWall: (a, b) =>
        set((s) => {
          // 100% sobre uma parede existente (colinear, ~2 cm): não duplica; a cadeia continua (draft é da cena)
          if (wallCovered(a, b, s.walls)) return { notice: { text: "Parede já existe nesse trecho: não duplicada", k: (s.notice?.k ?? 0) + 1 } };
          const w: Wall = { id: uid(), a, b, espessura: 15, altura: 270 };
          let walls = [...s.walls, w];
          let rooms = s.rooms;
          try {
            const r = autoRooms(walls, rooms, w.id, { id: uid, pisoCor: PISOS[0].cor });
            if (r) ({ walls, rooms } = r);
          } catch {
            // falha na criação automática não pode impedir a parede
          }
          return tidyRooms(rooms, walls);
        }),
      updateWall: (id, patch) =>
        set((s) => {
          const walls = s.walls.map((w) => (w.id === id ? { ...w, ...patch } : w));
          return tidyRooms(s.rooms, walls);
        }),
      // Une duas paredes alinhadas em uma (id da primeira). 1 passo de undo; sem auto-cômodo; regra falhou = nada muda.
      mergeWalls: (idA, idB) =>
        set((s) => {
          const wa = s.walls.find((w) => w.id === idA);
          const wb = s.walls.find((w) => w.id === idB);
          if (!wa || !wb || idA === idB) return {};
          const m = canMerge(wa, wb);
          if (!m.ok) return {};
          const merged: Wall = { ...wa, a: m.a, b: m.b };
          if (m.roomId) merged.roomId = m.roomId;
          return {
            walls: s.walls.filter((w) => w.id !== idB).map((w) => (w.id === idA ? merged : w)),
            selected: [{ id: idA, kind: "wall" as const }],
          };
        }),
      // Altera o comprimento das paredes paralelas selecionadas juntas; o que está colado acompanha (lib/stretch.ts).
      // 1 passo de undo; falha (bloqueio, colapso) = só aviso.
      stretchSelected: (length, anchor) => {
        const s = useScene.getState();
        const ids = s.selected.filter((x) => x.kind === "wall").map((x) => x.id);
        const r = stretchWalls(s.walls, s.rooms, ids, Math.round(length), anchor);
        if (!r.ok) s.setNotice(r.reason);
        else set(tidyRooms(r.rooms, r.walls));
      },
      setMaterial: (material) => {
        const s = useScene.getState();
        const m = material === null ? null : normalizeMaterial(material);
        if (material !== null && !m) return;
        const targets: Target[] = s.selected.map((x) => ({ id: x.id, kind: x.kind }));
        const r = applyMaterialTargets(s, targets, m, PISOS[0].cor);
        set({ items: r.items, walls: r.walls, rooms: r.rooms });
      },
      setItemSize: (id, p) =>
        set((s) => {
          const r = itemEditResult(s.items, id, p);
          return r.ok ? { items: r.items } : { notice: { text: r.reason.charAt(0).toUpperCase() + r.reason.slice(1), k: (s.notice?.k ?? 0) + 1 } };
        }),
      applyAiActions: (actions) => {
        const s = useScene.getState();
        let d: Data = { items: s.items, walls: s.walls, rooms: s.rooms };
        const results: ActionResult[] = [];
        for (const a of actions.slice(0, MAX_ACOES)) {
          if (a && a.type === "redimensionar" && a.alvo && typeof a.alvo.id === "string") {
            const r = resizeAction(d, a);
            d = r.d;
            results.push(r.result);
            continue;
          }
          const m = a && a.type === "aplicar_material" ? normalizeMaterial(a.material) : null;
          if (!m || !a || a.type !== "aplicar_material" || !Array.isArray(a.alvos)) {
            results.push({ ok: false, motivo: "ação desconhecida ou inválida" });
            continue;
          }
          // ids revalidados: applyMaterialTargets só toca no que existe (o resto conta como ignorado)
          const r = applyMaterialTargets(d, a.alvos.slice(0, MAX_ALVOS), m, PISOS[0].cor);
          d = { items: r.items, walls: r.walls, rooms: r.rooms };
          const what = describeCounts(r.counts);
          results.push(
            what
              ? { ok: true, texto: `Apliquei ${m.tipo === "cor" ? `cor ${m.cor}` : "textura"} em ${what}${r.ignored ? ` (${r.ignored} alvo(s) não encontrado(s))` : ""}.` }
              : { ok: false, motivo: "alvo não encontrado na cena" },
          );
        }
        if (d.items !== s.items || d.walls !== s.walls || d.rooms !== s.rooms) set(d); // 1 set = 1 passo de undo
        return results;
      },
      removeWall: (id) =>
        set((s) => {
          const walls = s.walls.filter((w) => w.id !== id);
          return { walls, rooms: pruneRooms(s.rooms, walls), selected: [] };
        }),
    }),
    {
      name: "td-scene",
      version: 5, // v1-v4 descartados (v5: cômodo com seed). `cor` e `material` são opcionais: NÃO subir a versão (migrate descarta a cena)
      // cam2d/cam3d/view/showDims/unit são opcionais (sem subir a versão): ausentes ou inválidos = padrão
      partialize: (s) => ({ items: s.items, walls: s.walls, rooms: s.rooms, gridSnap: s.gridSnap, view: s.view, cam2d: s.cam2d, cam3d: s.cam3d, showDims: s.showDims, unit: s.unit, dimSize: s.dimSize }),
      merge: (p, cur) => {
        const o = (p ?? {}) as Partial<State>;
        return {
          ...cur,
          ...o,
          view: o.view === "3d" ? "3d" : "plan",
          showDims: o.showDims !== false,
          unit: o.unit === "m" ? "m" : "cm",
          dimSize: o.dimSize === "P" || o.dimSize === "G" ? o.dimSize : "M",
          cam2d: validCam2d(o.cam2d) ?? cur.cam2d,
          cam3d: validCam3d(o.cam3d) ?? cur.cam3d,
        };
      },
      migrate: () => ({ items: [{ id: "cubo-1", position: [0, CUBE_SIZE / 2, 0] }], walls: [], rooms: [], gridSnap: 10 }) as never,
    },
  ),
);

// ---- Depuração: estado persistido como JSON (copiar/colar cena) ----
export function sceneJson(): string {
  const o = useScene.persist.getOptions();
  const s = useScene.getState();
  return JSON.stringify({ version: 5, state: o.partialize ? o.partialize(s) : s }, null, 2);
}
const num = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const pt = (p: unknown): p is Pt => !!p && num((p as Pt).x) && num((p as Pt).z);
const str = (x: unknown): x is string => typeof x === "string" && x.length > 0;
// Valida e normaliza o JSON colado (aceita {version,state} ou o estado direto). Devolve dados ou o motivo.
function parseScene(raw: unknown): Partial<State> | string {
  const o = raw as { state?: unknown } | null;
  const st = (o && typeof o === "object" && "state" in o ? o.state : raw) as Record<string, unknown> | null;
  if (!st || typeof st !== "object") return "JSON não é um objeto de cena";
  const { items, walls, rooms } = st;
  if (!Array.isArray(items) || !Array.isArray(walls) || !Array.isArray(rooms)) return "Faltam items, walls ou rooms (arrays)";
  const ids = new Set<string>();
  const uniq = (id: string) => (ids.has(id) ? false : (ids.add(id), true));
  for (const i of items as Item[])
    if (!i || !str(i.id) || !uniq(i.id) || !Array.isArray(i.position) || i.position.length !== 3 || !i.position.every(num)) return "Item inválido";
  for (const w of walls as Wall[])
    if (!w || !str(w.id) || !uniq(w.id) || !pt(w.a) || !pt(w.b) || !num(w.espessura) || !(w.espessura > 0) || !num(w.altura) || !(w.altura > 0)) return "Parede inválida";
  for (const r of rooms as Room[])
    if (!r || !str(r.id) || !uniq(r.id) || typeof r.nome !== "string" || typeof r.pisoCor !== "string" || !pt(r.seed)) return "Cômodo inválido";
  // cor e material são opcionais: inválidos são descartados (a cena continua carregando); material é normalizado
  const okLook = <T extends { cor?: string; material?: Material; hidden?: boolean }>(o: T): T => {
    const { cor, material, hidden, ...rest } = o;
    const out: Record<string, unknown> = rest;
    if (hidden === true) out.hidden = true; // opcional: qualquer outro valor é descartado
    if (typeof cor === "string" && HEX_RE.test(cor)) out.cor = cor;
    const m = normalizeMaterial(material);
    if (m) out.material = m;
    return out as T;
  };
  const okRoom = (r: Room): Room => {
    const { material, hidden, ...rest } = r;
    const m = normalizeMaterial(material);
    const o: Room = m ? { ...rest, material: m } : rest;
    return hidden === true ? { ...o, hidden: true } : o;
  };
  // size do item (opcional): inválido é descartado (volta ao cubo padrão)
  const okItem = (i: Item): Item => {
    const { size, ...rest } = okLook(i);
    return Array.isArray(size) && size.length === 3 && size.every((v) => num(v) && v >= MIN_DIM && v <= MAX_DIM) ? { ...rest, size: size as [number, number, number] } : rest;
  };
  const out: Partial<State> = { items: (items as Item[]).map(okItem), walls: (walls as Wall[]).map(okLook), rooms: (rooms as Room[]).map(okRoom) };
  if (num(st.gridSnap) && st.gridSnap > 0) out.gridSnap = st.gridSnap;
  if (st.unit === "cm" || st.unit === "m") out.unit = st.unit;
  if (typeof st.showDims === "boolean") out.showDims = st.showDims;
  if (st.dimSize === "P" || st.dimSize === "M" || st.dimSize === "G") out.dimSize = st.dimSize;
  const c2 = validCam2d(st.cam2d);
  const c3 = validCam3d(st.cam3d);
  if (c2) out.cam2d = c2;
  if (c3) out.cam3d = c3;
  return out;
}

export const snapEmpty = (n: Snap) => !Object.keys(n.items).length && !Object.keys(n.walls).length && !Object.keys(n.seeds).length;

export function groupSnapshot(extraIds: string[] = []): Snap {
  const s = useScene.getState();
  const snap: Snap = { items: {}, walls: {}, seeds: {} };
  const ids = new Set([...s.selected.map((x) => x.id), ...extraIds]);
  // Travados ficam parados. Cômodo travado (ou com parede da fronteira travada) não move nada do grupo dele.
  // Cômodo com parede COMPARTILHADA também não move nada (nem o piso, nem as paredes exclusivas): só as paredes
  // selecionadas explicitamente se movem.
  const moving = new Set<string>(); // cômodos que se movem junto (seed + paredes da fronteira, todas exclusivas)
  const wallIds = new Set<string>();
  for (const r of s.rooms) {
    if (!ids.has(r.id)) continue;
    const rw = roomWalls(r, s.rooms, s.walls);
    if (rw.some((id) => wallRooms(id, s.rooms, s.walls).length > 1)) {
      snap.shared = true;
      continue;
    }
    if (r.locked || s.walls.some((w) => rw.includes(w.id) && w.locked)) continue;
    moving.add(r.id);
    for (const id of rw) wallIds.add(id);
  }
  for (const i of s.items) if (ids.has(i.id) && !i.locked) snap.items[i.id] = i.position;
  for (const w of s.walls) if (!w.locked && (ids.has(w.id) || wallIds.has(w.id))) snap.walls[w.id] = { a: w.a, b: w.b };
  for (const r of s.rooms) if (moving.has(r.id)) snap.seeds[r.id] = r.seed;
  return snap;
}

// ---- Histórico (undo/redo): pilhas de snapshots {items, walls, rooms}, não persistido ----
type Data = { items: Item[]; walls: Wall[]; rooms: Room[] };
const LIMIT = 100;
let past: Data[] = [];
let future: Data[] = [];
let applying = false;
let dragBase: Data | null = null; // durante arrasto: estado de antes do gesto (1 passo só)
const data = (s: Data): Data => ({ items: s.items, walls: s.walls, rooms: s.rooms });
const same = (a: Data, b: Data) =>
  (a.items === b.items && a.walls === b.walls && a.rooms === b.rooms) || JSON.stringify(data(a)) === JSON.stringify(data(b));
const flags = () => useScene.setState({ canUndo: past.length > 0, canRedo: future.length > 0 });
function record(base: Data) {
  past.push(base);
  if (past.length > LIMIT) past.shift();
  future = [];
  flags();
}
function stepHistory(undo: boolean) {
  const st = useScene.getState();
  if (st.dragging) return;
  const from = undo ? past : future;
  const to = undo ? future : past;
  const target = from.pop();
  if (!target) return;
  to.push(data(st));
  applying = true;
  const ids = new Set([...target.items, ...target.walls, ...target.rooms].map((x) => x.id));
  useScene.setState({ ...target, selected: st.selected.filter((x) => ids.has(x.id)) });
  applying = false;
  flags();
}
export function clearHistory() {
  past = [];
  future = [];
  dragBase = null;
  flags();
}
useScene.subscribe((s, prev) => {
  if (applying) return;
  if (s.dragging && !prev.dragging) dragBase = data(prev.dragging ? prev : s);
  else if (!s.dragging && prev.dragging) {
    const base = dragBase;
    dragBase = null;
    if (base && !same(base, s)) record(base);
    return;
  }
  if (s.dragging) return; // arrasto: sem passo por frame
  if (s.items === prev.items && s.walls === prev.walls && s.rooms === prev.rooms) return;
  if (!same(prev, s)) record(data(prev));
});
useScene.persist.onFinishHydration(clearHistory);
clearHistory();
