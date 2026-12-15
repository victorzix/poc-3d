// Medidas dos itens selecionados (cm). Funções puras; roomGeom usa o cache por array de paredes.
import { itemSize, type Item, type Pt, type Room, type Sel, type Wall } from "@/store/useScene";
import { fmtN, m2, roomGeom, roomWalls, wallRooms, type WallPoly } from "./planar";

const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.z - a.z);

export type WallMeasure = {
  center: number; // linha de centro
  ext: number | null; // face externa (só parede de cômodo com face interna identificada)
  int: number | null; // face interna (trecho voltado para o vão)
  nx: number; // normal unitária (para fora do cômodo, quando conhecida)
  nz: number;
  extPts: [Pt, Pt] | null; // pontas da face externa (ordem a -> b da parede)
  intPts: [Pt, Pt] | null; // pontas do trecho da face interna
};

export function wallMeasure(wall: Wall, rooms: Room[], walls: Wall[], polys: Map<string, WallPoly>): WallMeasure {
  const L = dist(wall.a, wall.b);
  const d = L > 0 ? { x: (wall.b.x - wall.a.x) / L, z: (wall.b.z - wall.a.z) / L } : { x: 1, z: 0 };
  const lf = { x: -d.z, z: d.x };
  const base: WallMeasure = { center: L, ext: null, int: null, nx: lf.x, nz: lf.z, extPts: null, intPts: null };
  const wp = polys.get(wall.id);
  if (!wp || !(L > 0)) return base;
  // parede compartilhada: tenta o cômodo vinculado (roomId) e depois os que ela cerca
  const cand = [...new Set([...(wall.roomId ? [wall.roomId] : []), ...wallRooms(wall.id, rooms, walls)])];
  for (const id of cand) {
    const room = rooms.find((r) => r.id === id);
    const g = room ? roomGeom(room, walls, rooms) : null;
    if (!g) continue;
    const m = measureAgainst(wall, g.poly, wp, d, lf, L);
    if (m) return m;
  }
  return base;
}

function measureAgainst(wall: Wall, P: Pt[], wp: WallPoly, d: Pt, lf: Pt, L: number): WallMeasure | null {
  const h = wall.espessura / 2;
  let best: { s: number; ov: number; t0: number; t1: number; off: number } | null = null;
  for (let i = 0; i < P.length; i++) {
    const a = P[i];
    const b = P[(i + 1) % P.length];
    const el = dist(a, b);
    if (el < 1e-6) continue;
    if (Math.abs(((b.x - a.x) * d.z - (b.z - a.z) * d.x) / el) > 1e-3) continue; // não paralela
    const off = (a.x - wall.a.x) * lf.x + (a.z - wall.a.z) * lf.z;
    if (Math.abs(Math.abs(off) - h) > 1.5) continue; // não está na face desta parede
    const ta = (a.x - wall.a.x) * d.x + (a.z - wall.a.z) * d.z;
    const tb = (b.x - wall.a.x) * d.x + (b.z - wall.a.z) * d.z;
    const t0 = Math.max(Math.min(ta, tb), 0);
    const t1 = Math.min(Math.max(ta, tb), L);
    const ov = t1 - t0;
    if (ov > 0.5 && (!best || ov > best.ov)) best = { s: Math.sign(off), ov, t0, t1, off };
  }
  if (!best) return null;
  const [al, bl, br, ar] = wp.poly; // esquerda: al-bl; direita: ar-br
  const ext = best.s > 0 ? dist(ar, br) : dist(al, bl);
  const at = (t: number): Pt => ({ x: wall.a.x + d.x * t + lf.x * best.off, z: wall.a.z + d.z * t + lf.z * best.off });
  return {
    center: L,
    ext,
    int: best.ov,
    nx: -best.s * lf.x,
    nz: -best.s * lf.z,
    extPts: best.s > 0 ? [ar, br] : [al, bl],
    intPts: [at(best.t0), at(best.t1)],
  };
}

export type Box = { x0: number; x1: number; z0: number; z1: number };
const boxOf = (pts: Pt[]): Box | null =>
  pts.length
    ? {
        x0: Math.min(...pts.map((p) => p.x)),
        x1: Math.max(...pts.map((p) => p.x)),
        z0: Math.min(...pts.map((p) => p.z)),
        z1: Math.max(...pts.map((p) => p.z)),
      }
    : null;

// Caixa externa (faces externas) das paredes do cômodo.
const wallsOfRoom = (room: Room, walls: Wall[], rooms: Room[]): Wall[] => {
  const ids = new Set(roomWalls(room, rooms, walls));
  return walls.filter((w) => ids.has(w.id));
};
export const roomOuterBox = (room: Room, walls: Wall[], rooms: Room[], polys: Map<string, WallPoly>): Box | null =>
  boxOf(wallsOfRoom(room, walls, rooms).flatMap((w) => polys.get(w.id)?.poly ?? []));

export type RoomMeasure = {
  intText: string; // "L x C cm" ou "perímetro N cm"
  intArea: string; // m²
  ext: string | null; // "L x C cm · A m²" ou "perímetro N cm"
};

export function roomMeasure(room: Room, walls: Wall[], rooms: Room[], polys: Map<string, WallPoly>): RoomMeasure | null {
  const g = roomGeom(room, walls, rooms);
  if (!g) return null;
  const mine = wallsOfRoom(room, walls, rooms);
  let ext: string | null = null;
  if (g.rect) {
    const b = boxOf(mine.flatMap((w) => polys.get(w.id)?.poly ?? []));
    if (b) ext = `${fmtN(b.x1 - b.x0)} x ${fmtN(b.z1 - b.z0)} cm · ${m2((b.x1 - b.x0) * (b.z1 - b.z0))} m²`;
  } else {
    const ms = mine.map((w) => wallMeasure(w, rooms, walls, polys));
    if (ms.length && ms.every((m) => m.ext !== null)) ext = `perímetro ${fmtN(ms.reduce((s, m) => s + (m.ext ?? 0), 0))} cm`;
  }
  return {
    intText: g.rect ? `${fmtN(g.rect.l)} x ${fmtN(g.rect.c)} cm` : `perímetro ${fmtN(g.perimeter)} cm`,
    intArea: m2(g.area),
    ext,
  };
}

export type Summary = { n: number; wallsN: number; wallsCm: number; roomsN: number; areaCm2: number; cubes: number; box: Box | null };

export function summarize(sel: Sel[], items: Item[], walls: Wall[], rooms: Room[], polys: Map<string, WallPoly>): Summary {
  const s: Summary = { n: sel.length, wallsN: 0, wallsCm: 0, roomsN: 0, areaCm2: 0, cubes: 0, box: null };
  const pts: Pt[] = [];
  for (const x of sel) {
    if (x.kind === "item") {
      const i = items.find((o) => o.id === x.id);
      if (!i) continue;
      s.cubes++;
      const [sx, , sz] = itemSize(i);
      pts.push({ x: i.position[0] - sx / 2, z: i.position[2] - sz / 2 }, { x: i.position[0] + sx / 2, z: i.position[2] + sz / 2 });
    } else if (x.kind === "wall") {
      const w = walls.find((o) => o.id === x.id);
      if (!w) continue;
      s.wallsN++;
      s.wallsCm += dist(w.a, w.b);
      pts.push(...(polys.get(w.id)?.poly ?? [w.a, w.b]));
    } else {
      const r = rooms.find((o) => o.id === x.id);
      if (!r) continue;
      s.roomsN++;
      const g = roomGeom(r, walls, rooms);
      if (g) s.areaCm2 += g.area;
      for (const w of wallsOfRoom(r, walls, rooms)) pts.push(...(polys.get(w.id)?.poly ?? [w.a, w.b]));
    }
  }
  s.box = boxOf(pts);
  return s;
}

export function summaryLines(s: Summary): { main: string; subs: string[] } {
  const parts: string[] = [];
  if (s.wallsN) parts.push(`paredes: ${fmtN(s.wallsCm)} cm`);
  if (s.roomsN) parts.push(`cômodos: ${m2(s.areaCm2)} m²`);
  if (s.cubes) parts.push(`cubos: ${s.cubes}`);
  const subs = [parts.join(" · ")];
  if (s.box) subs.push(`Envolvente: ${fmtN(s.box.x1 - s.box.x0)} x ${fmtN(s.box.z1 - s.box.z0)} cm`);
  return { main: `${s.n} itens selecionados`, subs: subs.filter(Boolean) };
}
