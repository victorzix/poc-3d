import { create } from "zustand";
import { persist } from "zustand/middleware";
import { resizeRoom, stretchWalls, type Anchor, type RoomAnchor } from "@/lib/stretch";
import { alignEnds, autoRooms, canMerge, cleanDuplicates, dropRooms, pruneGhostRooms, roomGeom, roomWalls, wallCovered, wallRooms } from "@/lib/planar";
import type { DimSize, Unit } from "@/lib/dims";
import { HEX_RE, MAX_ACOES, MAX_ALVOS, type Action, type Target } from "@/lib/ai/types";
import { applyMaterialTargets, describeCounts, normalizeMaterial, type Material } from "@/lib/material";
import { DEFAULT_CAM2D, DEFAULT_CAM3D, d3ToPlan, planTo3d, validCam2d, validCam3d, type Cam2d, type Cam3d } from "@/lib/cam";

// Unidade: 1 unidade three = 1 cm. Tudo inteiro.
export type Pt = { x: number; z: number };
// material: aparência (cor ou textura, ver lib/material.ts). `cor` (parede/item) e `pisoCor` (cômodo) são o formato
// legado e continuam válidos: lê-se sempre via getMaterial(). Tudo opcional, então cenas antigas seguem válidas sem migração.
export type Item = { id: string; position: [number, number, number]; locked?: boolean; cor?: string; material?: Material };
export type Wall = { id: string; a: Pt; b: Pt; espessura: number; altura: number; roomId?: string; locked?: boolean; cor?: string; material?: Material };
// Cômodo = nome, cor, vínculo de grupo (walls com roomId) e seed (ponto dentro do vão interno).
// O piso é a face do grafo de paredes que contém o seed (lib/planar.ts).
export type Room = { id: string; nome: string; pisoCor: string; seed: Pt; locked?: boolean; material?: Material };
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
export const uid = () => Math.random().toString(36).slice(2, 9);
export const wallLength = (w: Pick<Wall, "a" | "b">) => Math.hypot(w.b.x - w.a.x, w.b.z - w.a.z);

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
  // Aplica ações vindas da IA (dados). Revalida tipo, hex e ids existentes; o que não existe é ignorado com notice.
  // Tudo em um único set = 1 passo de undo. Devolve o resumo para o chat (ou null se nada mudou).
  applyAiActions: (actions: Action[]) => string | null;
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
      // Edita o cômodo em 1 passo (1 undo). Âncora = lado/centro que fica parado (padrão: topo-esquerda).
      // Retângulo com 4 paredes exclusivas: l/c/t reposicionam as 4 paredes (t muda as linhas de centro, não o vão).
      // Demais retângulos (paredes compartilhadas/extras): l/c usam lib/stretch.ts (resizeRoom); se não der, só aviso.
      // Altura/espessura valem para as paredes exclusivas. Cômodo travado: nada muda.
      editRoom: (id, p, anchor = { h: "l", v: "t" }) =>
        set((s) => {
          const room = s.rooms.find((r) => r.id === id);
          const ids = new Set(room ? roomWalls(room, s.rooms, s.walls) : []);
          const mine = s.walls.filter((w) => ids.has(w.id));
          if (!room || !mine.length || room.locked) return {};
          const anyLocked = mine.some((w) => w.locked);
          const g = roomGeom(room, s.walls, s.rooms);
          const sizeEdit = p.l !== undefined || p.c !== undefined;
          const geom = sizeEdit || p.t !== undefined;
          const excl = new Set(mine.filter((w) => wallRooms(w.id, s.rooms, s.walls).length < 2).map((w) => w.id));
          const notice = (text: string) => ({ notice: { text, k: (s.notice?.k ?? 0) + 1 } });
          // medidas direto: retângulo, exatamente 4 paredes de fronteira e nenhuma compartilhada
          if (geom && g?.rect && mine.length === 4 && excl.size === 4) {
            if (anyLocked) return {};
            const l = p.l ?? g.rect.l;
            const c = p.c ?? g.rect.c;
            const fx = anchor.h === "l" ? 0 : anchor.h === "c" ? 0.5 : 1;
            const fz = anchor.v === "t" ? 0 : anchor.v === "c" ? 0.5 : 1;
            const x = g.rect.x + (g.rect.l - l) * fx;
            const z = g.rect.z + (g.rect.c - c) * fz;
            const nw = buildRoomWalls(id, { x, z, l, c }, mine.map((w) => w.id), p.t ?? mine[0].espessura, p.h ?? mine[0].altura);
            return {
              walls: [...s.walls.filter((w) => !ids.has(w.id)), ...nw],
              rooms: s.rooms.map((r) => (r.id === id ? { ...r, seed: { x: x + l / 2, z: z + c / 2 } } : r)),
            };
          }
          let walls = s.walls;
          let rooms = s.rooms;
          if (sizeEdit) {
            for (const [dim, v] of [["l", p.l], ["c", p.c]] as const) {
              if (v === undefined || (g?.rect && Math.abs(v - g.rect[dim]) < 0.01)) continue;
              const r = resizeRoom(walls, rooms, id, dim, v, anchor);
              if (!r.ok) return notice(g && !g.exact ? `${r.reason}. Pontas desalinhadas: use Alinhar pontas no painel ?` : r.reason);
              ({ walls, rooms } = r);
            }
            return tidyRooms(rooms, walls);
          }
          if (anyLocked) return {};
          return {
            walls: s.walls.map((w) =>
              excl.has(w.id) ? { ...w, espessura: p.t ?? w.espessura, altura: p.h ?? w.altura } : w, // só as exclusivas
            ),
          };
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
      applyAiActions: (actions) => {
        const s = useScene.getState();
        let d = { items: s.items, walls: s.walls, rooms: s.rooms };
        const parts: string[] = [];
        let ignored = 0;
        for (const a of actions.slice(0, MAX_ACOES)) {
          const m = a && a.type === "aplicar_material" ? normalizeMaterial(a.material) : null;
          if (!m || !Array.isArray(a.alvos)) {
            ignored++;
            continue;
          }
          // ids revalidados: applyMaterialTargets só toca no que existe (o resto conta como ignorado)
          const r = applyMaterialTargets(d, a.alvos.slice(0, MAX_ALVOS), m, PISOS[0].cor);
          ignored += r.ignored;
          d = { items: r.items, walls: r.walls, rooms: r.rooms };
          const what = describeCounts(r.counts);
          if (what) parts.push(`Apliquei ${m.tipo === "cor" ? `cor ${m.cor}` : "textura"} em ${what}`);
        }
        if (parts.length) set(d); // 1 set = 1 passo de undo
        if (ignored) s.setNotice(`IA: ${ignored} alvo(s)/ação(ões) ignorado(s) (inexistente ou inválido)`);
        return parts.length ? parts.join("; ") + (ignored ? ` (${ignored} ignorado(s))` : "") : null;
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
  const okLook = <T extends { cor?: string; material?: Material }>(o: T): T => {
    const { cor, material, ...rest } = o;
    const out: Record<string, unknown> = rest;
    if (typeof cor === "string" && HEX_RE.test(cor)) out.cor = cor;
    const m = normalizeMaterial(material);
    if (m) out.material = m;
    return out as T;
  };
  const okRoom = (r: Room): Room => {
    const { material, ...rest } = r;
    const m = normalizeMaterial(material);
    return m ? { ...rest, material: m } : rest;
  };
  const out: Partial<State> = { items: (items as Item[]).map(okLook), walls: (walls as Wall[]).map(okLook), rooms: (rooms as Room[]).map(okRoom) };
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
