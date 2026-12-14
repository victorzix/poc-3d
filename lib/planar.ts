// Geometria planar pura (cm). Sem React/three.
// 1) wallPolys: contorno de cada parede com cantos fechados (mitra ou extensão).
// 2) buildFaces/roomGeom: grafo das linhas de centro -> faces fechadas -> piso do cômodo.
import type { Pt, Room, Wall } from "@/store/useScene";

// Tolerância de junção (cm): ~ meia espessura (7.5) + folga. O imã já grava pontas coincidentes,
// então na prática as junções são exatas; isto só cobre pontas "quase" juntas.
export const TOL = 8;

const sub = (a: Pt, b: Pt): Pt => ({ x: a.x - b.x, z: a.z - b.z });
const add = (a: Pt, b: Pt): Pt => ({ x: a.x + b.x, z: a.z + b.z });
const mul = (a: Pt, k: number): Pt => ({ x: a.x * k, z: a.z * k });
const dot = (a: Pt, b: Pt) => a.x * b.x + a.z * b.z;
const cross = (a: Pt, b: Pt) => a.x * b.z - a.z * b.x;
const left = (d: Pt): Pt => ({ x: -d.z, z: d.x });
const len = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.z - a.z);
const unit = (a: Pt, b: Pt): Pt => {
  const l = len(a, b);
  return { x: (b.x - a.x) / l, z: (b.z - a.z) / l };
};
const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

export const fmtN = (n: number) => String(Math.round(n * 10) / 10);
export const m2 = (areaCm2: number) => (areaCm2 / 10000).toFixed(1);

function lineInt(p1: Pt, d1: Pt, p2: Pt, d2: Pt): Pt | null {
  const c = cross(d1, d2);
  if (Math.abs(c) < 1e-9) return null;
  const t = cross(sub(p2, p1), d2) / c;
  return add(p1, mul(d1, t));
}
function closest(p: Pt, a: Pt, b: Pt): { q: Pt; t: number } {
  const d = sub(b, a);
  const l2 = dot(d, d);
  const t = l2 === 0 ? 0 : dot(sub(p, a), d) / l2;
  const c = Math.max(0, Math.min(1, t));
  return { q: add(a, mul(d, c)), t };
}
function cluster(pts: Pt[], tol: number): number[] {
  const par = pts.map((_, i) => i);
  const find = (i: number): number => (par[i] === i ? i : (par[i] = find(par[i])));
  for (let i = 0; i < pts.length; i++)
    for (let j = i + 1; j < pts.length; j++) if (len(pts[i], pts[j]) <= tol) par[find(i)] = find(j);
  return pts.map((_, i) => find(i));
}

export function pointInPoly(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}
const shoelace = (poly: Pt[]) => {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    s += a.x * b.z - b.x * a.z;
  }
  return s / 2;
};

// ---------------- 1) Contorno das paredes com cantos fechados ----------------
export type WallPoly = { poly: Pt[]; ext: boolean };
type End = { w: Wall; e: 0 | 1; p: Pt; u: Pt; h: number; l: Pt; r: Pt; ext: boolean };

// Em cada nó com 2 pontas: mitra (interseção das bordas). Colinear (>~170°) fica reto, sem
// extensão (as pontas já se encostam). Ângulo agudo (<~25°) ou 3+ pontas: estende em meia espessura.
// Ponta livre ou em T: reta. poly = [a.esq, b.esq, b.dir, a.dir] (esq/dir relativos a a->b).
// Retângulo reto da parede (fallback se a mitra falhar).
function boxPoly(w: Wall): Pt[] {
  const d = unit(w.a, w.b);
  const n = mul(left(d), w.espessura / 2);
  return [add(w.a, n), add(w.b, n), sub(w.b, n), sub(w.a, n)];
}
export function wallPolys(walls: Wall[], tol = TOL): Map<string, WallPoly> {
  const ends: End[] = [];
  for (const w of walls) {
    if (!(len(w.a, w.b) > 0)) continue; // zero ou NaN
    const d = unit(w.a, w.b);
    const h = w.espessura / 2;
    for (const e of [0, 1] as const) {
      const p = e === 0 ? w.a : w.b;
      const u = e === 0 ? d : mul(d, -1); // sentido "saindo do nó"
      const ul = add(p, mul(left(u), h));
      const ur = sub(p, mul(left(u), h));
      ends.push({ w, e, p, u, h, l: e === 0 ? ul : ur, r: e === 0 ? ur : ul, ext: false });
    }
  }
  const lab = cluster(ends.map((x) => x.p), tol);
  const groups = new Map<number, End[]>();
  ends.forEach((x, i) => {
    const g = groups.get(lab[i]);
    if (g) g.push(x);
    else groups.set(lab[i], [x]);
  });
  const setEnd = (x: End, ul: Pt, ur: Pt) => {
    x.l = x.e === 0 ? ul : ur;
    x.r = x.e === 0 ? ur : ul;
  };
  for (const g of groups.values()) {
    if (g.length === 1 || (g.length === 2 && g[0].w === g[1].w)) continue;
    let mitre = false;
    if (g.length === 2) {
      const c = dot(g[0].u, g[1].u);
      if (c < -0.985) continue; // colinear
      mitre = c <= 0.906;
    }
    if (mitre) {
      const [A, B] = g;
      const al = lineInt(add(A.p, mul(left(A.u), A.h)), A.u, sub(B.p, mul(left(B.u), B.h)), B.u);
      const ar = lineInt(sub(A.p, mul(left(A.u), A.h)), A.u, add(B.p, mul(left(B.u), B.h)), B.u);
      if (al && ar) {
        setEnd(A, al, ar);
        setEnd(B, ar, al);
        continue;
      }
    }
    for (const x of g) {
      const s = mul(x.u, -x.h);
      x.l = add(x.l, s);
      x.r = add(x.r, s);
      x.ext = true;
    }
  }
  const out = new Map<string, WallPoly>();
  for (let i = 0; i < ends.length; i += 2) {
    const A = ends[i];
    const B = ends[i + 1];
    let poly = [A.l, B.l, B.r, A.r];
    if (!poly.every((p) => Number.isFinite(p.x) && Number.isFinite(p.z))) poly = boxPoly(A.w);
    out.set(A.w.id, { poly, ext: A.ext || B.ext });
  }
  return out;
}

// ---------------- 2) Grafo planar e faces ----------------
// poly: linha de centro, anti-horária (área > 0). src: parede mais grossa de cada aresta; srcs: TODAS as paredes que cobrem a aresta.
export type Face = { poly: Pt[]; thick: number[]; area: number; src?: (string | undefined)[]; srcs?: string[][] };

export function buildFaces(walls: Wall[], tol = TOL): Face[] {
  const ws = walls.filter((w) => len(w.a, w.b) > 0); // exclui zero e NaN
  const ends = ws.flatMap((w) => [w.a, w.b]);
  const lab = cluster(ends, tol);
  const idOf = new Map<number, number>();
  const sums: { x: number; z: number; n: number }[] = [];
  const members: Set<number>[] = [];
  ends.forEach((p, i) => {
    let k = idOf.get(lab[i]);
    if (k === undefined) {
      k = sums.length;
      idOf.set(lab[i], k);
      sums.push({ x: 0, z: 0, n: 0 });
      members.push(new Set());
    }
    sums[k].x += p.x;
    sums[k].z += p.z;
    sums[k].n++;
    members[k].add(Math.floor(i / 2));
  });
  const nodes: Pt[] = sums.map((s) => ({ x: s.x / s.n, z: s.z / s.n }));
  // Cruzamentos em X (interior com interior) viram nós.
  for (let i = 0; i < ws.length; i++)
    for (let j = i + 1; j < ws.length; j++) {
      const d1 = sub(ws[i].b, ws[i].a);
      const d2 = sub(ws[j].b, ws[j].a);
      const c = cross(d1, d2);
      if (Math.abs(c) < 1e-9) continue;
      const t = cross(sub(ws[j].a, ws[i].a), d2) / c;
      const u = cross(sub(ws[j].a, ws[i].a), d1) / c;
      if (t <= 0 || t >= 1 || u <= 0 || u >= 1) continue;
      const X = add(ws[i].a, mul(d1, t));
      if (nodes.some((n) => len(n, X) <= tol)) continue;
      nodes.push(X);
      members.push(new Set());
    }
  // Ponta que cai no meio de outra parede (T): o nó vai para a linha de centro dela.
  nodes.forEach((n, k) => {
    if (!members[k].size) return;
    let best = tol + 1e-9;
    let bp: Pt | null = null;
    ws.forEach((w, wi) => {
      if (members[k].has(wi)) return;
      const { q } = closest(n, w.a, w.b);
      const d = len(n, q);
      if (d < best) {
        best = d;
        bp = q;
      }
    });
    if (bp) nodes[k] = bp;
  });
  // Arestas: cada parede é dividida nos nós que ficam sobre ela.
  const edgeThick = new Map<string, number>();
  const edgeSrc = new Map<string, string>(); // parede de origem (a mais grossa) de cada aresta
  const edgeSrcs = new Map<string, Set<string>>(); // todas as paredes que cobrem a aresta (sobrepostas)
  const key = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  ws.forEach((w) => {
    const on = nodes
      .map((n, k) => ({ k, ...closest(n, w.a, w.b), n }))
      .filter((c) => len(c.n, c.q) <= tol + 1e-6)
      .sort((p, q) => p.t - q.t);
    for (let i = 0; i + 1 < on.length; i++) {
      if (on[i].k === on[i + 1].k) continue;
      const kk = key(on[i].k, on[i + 1].k);
      (edgeSrcs.get(kk) ?? edgeSrcs.set(kk, new Set()).get(kk)!).add(w.id);
      if (w.espessura > (edgeThick.get(kk) ?? 0)) {
        edgeThick.set(kk, w.espessura);
        edgeSrc.set(kk, w.id);
      } else if (!edgeSrc.has(kk)) edgeSrc.set(kk, w.id);
    }
  });
  const adj = new Map<number, number[]>();
  for (const kk of edgeThick.keys()) {
    const [a, b] = kk.split("-").map(Number);
    adj.set(a, [...(adj.get(a) ?? []), b]);
    adj.set(b, [...(adj.get(b) ?? []), a]);
  }
  // Poda pontas soltas (grau 1): não fecham face.
  for (let changed = true; changed; ) {
    changed = false;
    for (const k of [...adj.keys()]) {
      const nb = adj.get(k); // lista atual (pode ter encolhido nesta passada; nó pode já ter sido removido)
      if (!nb || nb.length >= 2) continue;
      for (const o of nb) {
        const lo = adj.get(o);
        if (lo) adj.set(o, lo.filter((x) => x !== k));
      }
      adj.delete(k);
      changed = true;
    }
  }
  const ang = (a: number, b: number) => Math.atan2(nodes[b].z - nodes[a].z, nodes[b].x - nodes[a].x);
  for (const [k, nb] of adj) nb.sort((p, q) => ang(k, p) - ang(k, q));
  const seen = new Set<string>();
  const faces: Face[] = [];
  for (const [u, nb] of adj)
    for (const v of nb) {
      if (seen.has(`${u}>${v}`)) continue;
      const cyc: number[] = [];
      let a = u;
      let b = v;
      for (let guard = 0; !seen.has(`${a}>${b}`) && guard < 10000; guard++) {
        seen.add(`${a}>${b}`);
        cyc.push(a);
        const l = adj.get(b);
        const ia = l ? l.indexOf(a) : -1;
        if (!l || ia < 0) break;
        const c = l[(ia - 1 + l.length) % l.length];
        a = b;
        b = c;
      }
      if (cyc.length < 3) continue;
      const poly = cyc.map((k) => nodes[k]);
      const area = shoelace(poly);
      if (area <= 1e-6) continue; // face externa (negativa)
      faces.push({ poly, thick: cyc.map((k, i) => edgeThick.get(key(k, cyc[(i + 1) % cyc.length])) ?? 15), area, src: cyc.map((k, i) => edgeSrc.get(key(k, cyc[(i + 1) % cyc.length]))),
        srcs: cyc.map((k, i) => [...(edgeSrcs.get(key(k, cyc[(i + 1) % cyc.length])) ?? [])]),
      });
    }
  return faces;
}

// ---------------- 3) Piso do cômodo ----------------
export type RoomGeom = {
  poly: Pt[]; // piso: face inset em meia espessura (borda interna das paredes)
  area: number; // cm²
  perimeter: number; // cm
  rect: { x: number; z: number; l: number; c: number } | null; // piso retângulo alinhado aos eixos (tolera RECT_TOL cm de desalinho; medidas = bbox)
  exact: boolean; // arestas exatamente alinhadas aos eixos (false = pontas quase coincidentes deixaram o piso levemente torto)
  why: string | null; // quando rect é null: motivo (para a UI)
  label: Pt;
  bbox: { x0: number; x1: number; z0: number; z1: number };
};

function inset(face: Face): Pt[] | null {
  const P = face.poly;
  const n = P.length;
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const prev = P[(i + n - 1) % n];
    const cur = P[i];
    const next = P[(i + 1) % n];
    const h1 = face.thick[(i + n - 1) % n] / 2;
    const h2 = face.thick[i] / 2;
    const d1 = unit(prev, cur);
    const d2 = unit(cur, next);
    const fb = add(cur, mul(left(d1), h1));
    let q = lineInt(fb, d1, add(cur, mul(left(d2), h2)), d2);
    if (!q || len(q, cur) > 6 * Math.max(h1, h2)) q = fb;
    out.push({ x: r4(q.x), z: r4(q.z) });
  }
  // remove vértices colineares (nós de T, junções retas)
  const simp = out.filter((c, i) => {
    const a = unit(out[(i + n - 1) % n], c);
    const b = unit(c, out[(i + 1) % n]);
    return !(Math.abs(cross(a, b)) < 1e-6 && dot(a, b) > 0);
  });
  if (simp.length < 3 || shoelace(simp) <= 1e-6) return null;
  return simp;
}

// Desalinho máximo (cm) de uma aresta do piso em relação ao eixo para ainda contar como retângulo.
// Pontas de parede que quase coincidem (até TOL) viram um nó médio e deixam arestas ligeiramente inclinadas.
export const RECT_TOL = 6;

function faceGeom(face: Face, seed: Pt): RoomGeom | null {
  const poly = inset(face);
  if (!poly) return null;
  const area = shoelace(poly);
  if (!(area > 1e-6)) return null;
  let perimeter = 0;
  let cx = 0;
  let cz = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    perimeter += len(a, b);
    const w = a.x * b.z - b.x * a.z;
    cx += (a.x + b.x) * w;
    cz += (a.z + b.z) * w;
  }
  const xs = poly.map((p) => p.x);
  const zs = poly.map((p) => p.z);
  const bbox = { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
  let label: Pt = { x: cx / (6 * area), z: cz / (6 * area) };
  if (!pointInPoly(label, poly)) label = pointInPoly(seed, poly) ? seed : { x: (bbox.x0 + bbox.x1) / 2, z: (bbox.z0 + bbox.z1) / 2 };
  const near = (t: number) =>
    poly.every((a, i) => {
      const b = poly[(i + 1) % poly.length];
      return Math.abs(a.x - b.x) <= t || Math.abs(a.z - b.z) <= t;
    });
  const rect =
    poly.length === 4 && near(RECT_TOL)
      ? { x: bbox.x0, z: bbox.z0, l: r4(bbox.x1 - bbox.x0), c: r4(bbox.z1 - bbox.z0) }
      : null;
  const why = rect
    ? null
    : poly.length === 4
      ? "piso inclinado (diagonal ou pontas muito desalinhadas): use Alinhar pontas no painel ?"
      : poly.length === 6 && near(RECT_TOL)
        ? "piso em L"
        : near(RECT_TOL)
          ? `piso com ${poly.length} cantos (recortes ou degraus), não é retângulo`
          : "piso não retangular (lados inclinados)";
  return { poly, area, perimeter, rect, exact: near(1e-3), why, label, bbox };
}

const facesCache = new WeakMap<Wall[], Face[]>();
// Índice de cômodos (por par paredes+cômodos): piso, paredes de cada cômodo e cômodos de cada parede.
type RoomIndex = { geoms: Map<string, RoomGeom | null>; walls: Map<string, string[]>; wallRooms: Map<string, string[]> };
const geomCache = new WeakMap<Wall[], WeakMap<Room[], RoomIndex>>();

function getFaces(walls: Wall[]): Face[] {
  let faces = facesCache.get(walls);
  if (!faces) {
    try {
      faces = buildFaces(walls);
    } catch {
      faces = [];
    }
    facesCache.set(walls, faces);
  }
  return faces;
}

const smallestAt = (faces: Face[], p: Pt): Face | null => {
  let best: Face | null = null;
  for (const f of faces) if ((!best || f.area < best.area) && pointInPoly(p, f.poly)) best = f;
  return best;
};

// Face que cada cômodo reivindica (mesma ordem de `rooms`). Regras, determinísticas:
// 1) seed dentro da face tem prioridade; na ordem do array (criação), o primeiro leva a face;
// 2) quem ficou sem face tenta o FALLBACK (centro do bbox das paredes vinculadas), mas só em face ainda livre;
// 3) senão fica aberto (null). Uma face nunca pertence a 2 cômodos.
export function claimFaces(faces: Face[], rooms: Room[], walls: Wall[]): (Face | null)[] {
  const out: (Face | null)[] = rooms.map(() => null);
  const taken = new Set<Face>();
  rooms.forEach((r, i) => {
    const f = smallestAt(faces, r.seed);
    if (f && !taken.has(f)) {
      taken.add(f);
      out[i] = f;
    }
  });
  rooms.forEach((r, i) => {
    if (out[i]) return;
    const mine = walls.filter((w) => w.roomId === r.id);
    if (!mine.length) return;
    const xs = mine.flatMap((w) => [w.a.x, w.b.x]);
    const zs = mine.flatMap((w) => [w.a.z, w.b.z]);
    const f = smallestAt(faces, { x: (Math.min(...xs) + Math.max(...xs)) / 2, z: (Math.min(...zs) + Math.max(...zs)) / 2 });
    if (f && !taken.has(f)) {
      taken.add(f);
      out[i] = f;
    }
  });
  return out;
}

function roomIndex(rooms: Room[], walls: Wall[]): RoomIndex {
  let byRooms = geomCache.get(walls);
  if (!byRooms) geomCache.set(walls, (byRooms = new WeakMap()));
  const hit = byRooms.get(rooms);
  if (hit) return hit;
  const geoms = new Map<string, RoomGeom | null>();
  const wallsOf = new Map<string, string[]>();
  const roomsOf = new Map<string, string[]>();
  const claimed = claimFaces(getFaces(walls), rooms, walls);
  rooms.forEach((r, i) => {
    let g: RoomGeom | null = null;
    try {
      g = claimed[i] ? faceGeom(claimed[i]!, r.seed) : null;
    } catch {
      g = null; // geometria degenerada: cômodo sem piso, mas a cena não cai
    }
    geoms.set(r.id, g);
    // Pertencimento por GEOMETRIA: paredes da fronteira da face (inclui trechos de parede dividida em T e paredes
    // sobrepostas), unidas às paredes com roomId (cômodo aberto / parede ainda vinculada).
    const ids = new Set<string>();
    for (const list of claimed[i]?.srcs ?? []) for (const id of list) ids.add(id);
    for (const w of walls) if (w.roomId === r.id) ids.add(w.id);
    const ordered = walls.filter((w) => ids.has(w.id)).map((w) => w.id);
    wallsOf.set(r.id, ordered);
    for (const id of ordered) roomsOf.set(id, [...(roomsOf.get(id) ?? []), r.id]);
  });
  const idx = { geoms, walls: wallsOf, wallRooms: roomsOf };
  byRooms.set(rooms, idx);
  return idx;
}

// Geometria de TODOS os cômodos de uma vez (1 resolução por par paredes+cômodos, com cache).
// null = cômodo aberto (sem piso: a UI mostra o indicador "(aberto)"; o cômodo continua existindo).
export function allRoomGeoms(rooms: Room[], walls: Wall[]): Map<string, RoomGeom | null> {
  return roomIndex(rooms, walls).geoms;
}

export function roomGeom(room: { id: string }, walls: Wall[], rooms: Room[]): RoomGeom | null {
  return roomIndex(rooms, walls).geoms.get(room.id) ?? null;
}

// Ids das paredes do cômodo: fronteira da face (geometria) UNIDA às paredes com wall.roomId === room.id.
export function roomWalls(room: { id: string }, rooms: Room[], walls: Wall[]): string[] {
  return roomIndex(rooms, walls).walls.get(room.id) ?? [];
}
// Cômodos que a parede cerca (ou a que está vinculada por roomId).
export function wallRooms(wallId: string, rooms: Room[], walls: Wall[]): string[] {
  return roomIndex(rooms, walls).wallRooms.get(wallId) ?? [];
}
// Parede compartilhada: cerca 2 ou mais cômodos.
export function sharedWall(wallId: string, rooms: Room[], walls: Wall[]): boolean {
  return wallRooms(wallId, rooms, walls).length >= 2;
}
// Remove cômodos (ids) e as paredes EXCLUSIVAS deles (paredes que só cercam cômodos removidos). Paredes compartilhadas
// com um cômodo que fica permanecem e, se apontavam para um cômodo removido, passam para um cômodo que as cerca.
export function dropRooms(rooms: Room[], walls: Wall[], gone: Set<string>, extraWalls: Set<string> = new Set()) {
  const keepWalls: Wall[] = [];
  for (const w of walls) {
    if (extraWalls.has(w.id)) continue;
    const rs = wallRooms(w.id, rooms, walls);
    const owned = rs.length > 0 && rs.every((id) => gone.has(id));
    if (owned || (w.roomId && gone.has(w.roomId) && !rs.length)) continue;
    if (w.roomId && gone.has(w.roomId)) keepWalls.push({ ...w, roomId: rs.find((id) => !gone.has(id)) });
    else keepWalls.push(w);
  }
  return { walls: keepWalls, rooms: rooms.filter((r) => !gone.has(r.id)) };
}

// Caixa do cômodo: do piso; se aberto, das pontas (linha de centro) das paredes que ainda possui.
export function roomBox(room: { id: string }, rooms: Room[], walls: Wall[]): { x0: number; x1: number; z0: number; z1: number } | null {
  const g = roomGeom(room, walls, rooms);
  if (g) return g.bbox;
  const ids = new Set(roomWalls(room, rooms, walls));
  const pts = walls.filter((w) => ids.has(w.id)).flatMap((w) => [w.a, w.b]).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.z));
  if (!pts.length) return null;
  const xs = pts.map((p) => p.x);
  const zs = pts.map((p) => p.z);
  return { x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
}

// ---------------- 4) Criação automática de cômodo ----------------
export const MIN_AUTO_AREA = 10000; // 1 m²

// Ponto garantidamente dentro do piso da face: centroide; senão o meio do maior trecho interno
// de uma varredura horizontal no meio do bbox.
function faceSeed(face: Face): Pt | null {
  const poly = inset(face);
  if (!poly) return null;
  const g = faceGeom(face, { x: NaN, z: NaN });
  if (g && pointInPoly(g.label, poly) && Number.isFinite(g.label.x) && Number.isFinite(g.label.z)) return g.label;
  const zs = poly.map((p) => p.z);
  const z0 = Math.min(...zs);
  const z1 = Math.max(...zs);
  for (const f of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
    const z = z0 + (z1 - z0) * f;
    const xs: number[] = [];
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i];
      const b = poly[j];
      if (a.z > z !== b.z > z) xs.push(a.x + ((z - a.z) * (b.x - a.x)) / (b.z - a.z));
    }
    xs.sort((p, q) => p - q);
    let best: Pt | null = null;
    let bw = 0;
    for (let i = 0; i + 1 < xs.length; i += 2)
      if (xs[i + 1] - xs[i] > bw) {
        bw = xs[i + 1] - xs[i];
        best = { x: (xs[i] + xs[i + 1]) / 2, z };
      }
    if (best && pointInPoly(best, poly)) return best;
  }
  return null;
}

// Depois de fixar a parede newWallId: para cada face fechada que usa essa parede e ainda não tem
// cômodo (nenhum seed dentro), cria o cômodo e vincula as paredes da fronteira sem roomId.
// Idempotente: depois de criado, o seed cai na face. Retorna null se nada mudou.
export function autoRooms(
  walls: Wall[],
  rooms: Room[],
  newWallId: string,
  mk: { id: () => string; pisoCor: string },
): { walls: Wall[]; rooms: Room[] } | null {
  let faces: Face[];
  try {
    faces = getFaces(walls);
  } catch {
    return null;
  }
  let outRooms = rooms;
  let outWalls = walls;
  for (const f of faces) {
    if (f.poly.length < 3 || !(f.area >= MIN_AUTO_AREA) || !f.src?.includes(newWallId)) continue;
    // já reivindicada por um cômodo (seed dentro OU fallback de cômodo aberto): não cria por cima
    if (claimFaces(faces, outRooms, outWalls).includes(f)) continue;
    let seed: Pt | null = null;
    try {
      seed = faceSeed(f);
    } catch {
      seed = null;
    }
    if (!seed) continue;
    const ids = new Set(f.src.filter((x): x is string => !!x));
    const free = outWalls.filter((w) => ids.has(w.id) && !w.roomId);
    if (!free.length) continue; // sem parede livre para vincular: o cômodo seria podado depois
    let n = 1;
    const used = new Set(outRooms.map((r) => r.nome));
    while (used.has(`Cômodo ${n}`)) n++;
    const room: Room = { id: mk.id(), nome: `Cômodo ${n}`, pisoCor: mk.pisoCor, seed };
    const fid = new Set(free.map((w) => w.id));
    outRooms = [...outRooms, room];
    outWalls = outWalls.map((w) => (fid.has(w.id) ? { ...w, roomId: room.id } : w));
  }
  return outRooms === rooms ? null : { walls: outWalls, rooms: outRooms };
}

// ---- União de duas paredes alinhadas ----
export type MergeCheck =
  | { ok: true; a: Pt; b: Pt; length: number; gap: number; roomId?: string }
  | { ok: false; reason: string };

const half = (v: number) => Math.round(v * 2) / 2; // cm inteiro ou meio cm (linha de centro dos cômodos tem .5)

// Valida e calcula a união de A e B (função pura). Extremos = os 2 pontos mais distantes entre os 4, projetados na
// linha de centro de A (união exatamente reta). Id/espessura/altura de A; roomId herdado se só um tem.
export function canMerge(wa: Wall, wb: Wall): MergeCheck {
  const la = Math.hypot(wa.b.x - wa.a.x, wa.b.z - wa.a.z);
  const lb = Math.hypot(wb.b.x - wb.a.x, wb.b.z - wb.a.z);
  if (!(la > 0) || !(lb > 0)) return { ok: false, reason: "Não alinhadas" };
  const d = { x: (wa.b.x - wa.a.x) / la, z: (wa.b.z - wa.a.z) / la };
  const e = { x: (wb.b.x - wb.a.x) / lb, z: (wb.b.z - wb.a.z) / lb };
  const sin = Math.abs(d.x * e.z - d.z * e.x);
  const perp = (p: Pt) => Math.abs((p.x - wa.a.x) * -d.z + (p.z - wa.a.z) * d.x);
  const mid = { x: (wb.a.x + wb.b.x) / 2, z: (wb.a.z + wb.b.z) / 2 };
  if (sin > Math.sin((0.5 * Math.PI) / 180) || perp(mid) > 2) return { ok: false, reason: "Não alinhadas" };
  if (wa.espessura !== wb.espessura || wa.altura !== wb.altura) return { ok: false, reason: "Espessura/altura diferentes" };
  if (wa.roomId && wb.roomId && wa.roomId !== wb.roomId) return { ok: false, reason: "De cômodos diferentes" };
  if (wa.locked || wb.locked) return { ok: false, reason: "Bloqueada" };
  const t = (p: Pt) => (p.x - wa.a.x) * d.x + (p.z - wa.a.z) * d.z;
  const tb = [t(wb.a), t(wb.b)];
  const lo = Math.min(0, la, ...tb);
  const hi = Math.max(0, la, ...tb);
  const at = (s: number): Pt => ({ x: half(wa.a.x + d.x * s), z: half(wa.a.z + d.z * s) });
  const gap = Math.max(0, Math.min(...tb) - la, -Math.max(...tb));
  return { ok: true, a: at(lo), b: at(hi), length: hi - lo, gap, roomId: wa.roomId ?? wb.roomId };
}

// ---- Paredes duplicadas ----
// Projeta o segmento b-b' na reta de `e`: distância perpendicular máxima das pontas e intervalo t (cm ao longo de e).
function projectOn(e: { a: Pt; b: Pt }, p: Pt, q: Pt) {
  const L = len(e.a, e.b);
  const d = { x: (e.b.x - e.a.x) / L, z: (e.b.z - e.a.z) / L };
  const perp = (r: Pt) => Math.abs((r.x - e.a.x) * -d.z + (r.z - e.a.z) * d.x);
  const t = (r: Pt) => (r.x - e.a.x) * d.x + (r.z - e.a.z) * d.z;
  const tp = t(p);
  const tq = t(q);
  return { L, d, perp: Math.max(perp(p), perp(q)), t0: Math.min(tp, tq), t1: Math.max(tp, tq) };
}

// A parede a-b está 100% contida (colinear, tolerância tol cm) numa parede existente? Devolve a existente.
export function wallCovered(a: Pt, b: Pt, walls: Wall[], tol = 2): Wall | null {
  if (!(len(a, b) > 0)) return null;
  for (const e of walls) {
    if (!(len(e.a, e.b) > 0)) continue;
    const p = projectOn(e, a, b);
    if (p.perp <= tol && p.t0 >= -tol && p.t1 <= p.L + tol) return e;
  }
  return null;
}

// Limpeza de dados antigos. Cômodos que reivindicam a mesma face (seed ou fallback): fica o que tem seed na face
// (depois o mais antigo); os outros são removidos e suas paredes viram paredes livres. Depois, paredes colineares
// sobrepostas de mesma espessura e deslocamento <= 4 cm viram uma só (prefere a que tem cômodo; depois a mais antiga).
// Travados não são tocados.
export function cleanDuplicates(
  walls: Wall[],
  rooms: Room[],
): { walls: Wall[]; rooms: Room[]; removedWalls: number; removedRooms: number } {
  const faces = getFaces(walls);
  // 1) cômodos
  const byFace = new Map<Face, { i: number; seeded: boolean }[]>();
  rooms.forEach((r, i) => {
    let f = smallestAt(faces, r.seed);
    const seeded = !!f;
    if (!f) {
      const mine = walls.filter((w) => w.roomId === r.id);
      if (mine.length) {
        const xs = mine.flatMap((w) => [w.a.x, w.b.x]);
        const zs = mine.flatMap((w) => [w.a.z, w.b.z]);
        f = smallestAt(faces, { x: (Math.min(...xs) + Math.max(...xs)) / 2, z: (Math.min(...zs) + Math.max(...zs)) / 2 });
      }
    }
    if (f) byFace.set(f, [...(byFace.get(f) ?? []), { i, seeded }]);
  });
  const dropIds = new Set<string>();
  for (const g of byFace.values()) {
    if (g.length < 2) continue;
    const win = g.find((x) => x.seeded) ?? g[0];
    for (const x of g) if (x !== win && !rooms[x.i].locked) dropIds.add(rooms[x.i].id);
  }
  let ws = walls.map((w) => (w.roomId && dropIds.has(w.roomId) ? { ...w, roomId: undefined } : w));
  const keepRooms = rooms.filter((r) => !dropIds.has(r.id));
  // 2) paredes
  const gone = new Set<number>();
  for (let i = 0; i < ws.length; i++) {
    if (gone.has(i)) continue;
    for (let j = i + 1; j < ws.length; j++) {
      if (gone.has(j) || gone.has(i)) continue;
      const A = ws[i];
      const B = ws[j];
      if (A.locked || B.locked || A.espessura !== B.espessura) continue;
      if (!(len(A.a, A.b) > 0) || !(len(B.a, B.b) > 0)) continue;
      const p = projectOn(A, B.a, B.b);
      if (p.perp > 4 || Math.min(p.t1, p.L) - Math.max(p.t0, 0) <= 1) continue; // sem sobreposição real
      if (A.roomId && B.roomId && A.roomId !== B.roomId) continue; // parede de 2 cômodos vivos: não mexe
      const keepIdx = !A.roomId && B.roomId ? j : i;
      const K = ws[keepIdx];
      const O = keepIdx === i ? B : A;
      const q = projectOn(K, O.a, O.b);
      const lo = Math.min(0, q.t0);
      const hi = Math.max(q.L, q.t1);
      const at = (t: number): Pt => ({ x: half(K.a.x + q.d.x * t), z: half(K.a.z + q.d.z * t) });
      const merged: Wall = { ...K, roomId: K.roomId ?? O.roomId };
      if (lo < 0 || hi > q.L) {
        merged.a = lo < 0 ? at(lo) : K.a;
        merged.b = hi > q.L ? at(hi) : K.b;
      }
      ws = ws.map((w, k) => (k === keepIdx ? merged : w));
      gone.add(keepIdx === i ? j : i);
    }
  }
  const outWalls = ws.filter((_, k) => !gone.has(k));
  // só se desfaz o cômodo que ficou sem NENHUMA parede (vínculo roomId ou fronteira do piso): nunca some um cômodo fechado
  const outRooms = keepRooms.filter((r) => roomWalls(r, keepRooms, outWalls).length > 0);
  // cômodo fantasma (sem piso, todas as paredes de outros cômodos)
  const ghost = pruneGhostRooms(outRooms, outWalls);
  return {
    walls: ghost.walls,
    rooms: ghost.rooms,
    removedWalls: walls.length - ghost.walls.length,
    removedRooms: rooms.length - ghost.rooms.length,
  };
}

// ---- Cômodo fantasma ----
// Sem piso próprio (face reivindicada por outro) e TODAS as paredes dele cercam também um cômodo com piso.
// Cômodo aberto com parede exclusiva (ou em desenho), cômodo com piso e cômodo travado nunca entram.
// Remove um por vez (mais novo primeiro) e recalcula: dois fantasmas que só se apoiam entre si não somem juntos.
// As paredes ficam; as que apontavam para o fantasma passam para um cômodo que as cerca (dropRooms).
export function pruneGhostRooms(rooms: Room[], walls: Wall[]): { rooms: Room[]; walls: Wall[]; removed: number } {
  let rs = rooms;
  let ws = walls;
  let removed = 0;
  for (let guard = 0; guard < rooms.length; guard++) {
    const idx = roomIndex(rs, ws);
    const ghost = [...rs].reverse().find((r) => {
      if (r.locked || idx.geoms.get(r.id)) return false;
      const mine = idx.walls.get(r.id) ?? [];
      return mine.length > 0 && mine.every((id) => (idx.wallRooms.get(id) ?? []).some((o) => o !== r.id && !!idx.geoms.get(o)));
    });
    if (!ghost) break;
    const d = dropRooms(rs, ws, new Set([ghost.id]));
    rs = d.rooms;
    ws = d.walls;
    removed++;
  }
  return { rooms: rs, walls: ws, removed };
}

// ---- Alinhar pontas ----
// Pontas que quase coincidem (<= TOL) viram um ponto exato. Só por ação explícita do usuário.
// Regras: não cria nem remove paredes (exceto comprimento nulo); ponta de parede travada não move (as outras vão até ela;
// 2 travadas em pontos diferentes = ambíguo, ignora); prefere valores inteiros/meio-cm e o mais frequente; parede
// ortogonal (desvio <= ~1 grau e <= TOL) continua exatamente ortogonal; parede inclinada só move as pontas; nó com
// diâmetro > TOL (corrente) ou com as duas pontas da mesma parede = ambíguo, ignora e conta.
export type AlignResult = { walls: Wall[]; aligned: number; ignored: number; removedWalls: number };

export function alignEnds(walls: Wall[]): AlignResult {
  type E = { wi: number; e: 0 | 1; p: Pt };
  const ends: E[] = [];
  walls.forEach((w, wi) => {
    if (!(len(w.a, w.b) > 0)) return;
    ends.push({ wi, e: 0, p: w.a }, { wi, e: 1, p: w.b });
  });
  const n = ends.length;
  const lab = cluster(ends.map((x) => x.p), TOL);
  const members = new Map<number, number[]>();
  lab.forEach((c, i) => members.set(c, [...(members.get(c) ?? []), i]));
  // variável 2*c = x do nó c, 2*c+1 = z; união por parede ortogonal
  const par = Array.from({ length: 2 * n }, (_, i) => i);
  const find = (i: number): number => (par[i] === i ? i : (par[i] = find(par[i])));
  const union = (a: number, b: number) => void (par[find(a)] = find(b));
  const wEnds = new Map<number, number[]>();
  ends.forEach((x, i) => wEnds.set(x.wi, [...(wEnds.get(x.wi) ?? []), i]));
  for (const [wi, [i0, i1]] of wEnds) {
    const w = walls[wi];
    const dx = Math.abs(w.b.x - w.a.x);
    const dz = Math.abs(w.b.z - w.a.z);
    const ortho = (small: number, big: number) => small <= TOL && small <= 0.02 * big; // desvio <= ~1 grau
    if (dx > dz && ortho(dz, dx)) union(2 * lab[i0] + 1, 2 * lab[i1] + 1); // horizontal: mesmo z
    else if (dz > dx && ortho(dx, dz)) union(2 * lab[i0], 2 * lab[i1]); // vertical: mesmo x
  }
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  // nós sujos: >1 ponta e pontos não idênticos
  const dirty = new Set<number>();
  const badCluster = new Set<number>();
  for (const [c, ms] of members) {
    if (ms.length < 2) continue;
    const p0 = ends[ms[0]].p;
    if (ms.every((i) => same(ends[i].p.x, p0.x) && same(ends[i].p.z, p0.z))) continue;
    dirty.add(c);
    let diam = 0;
    for (const i of ms) for (const j of ms) diam = Math.max(diam, len(ends[i].p, ends[j].p));
    const ws = ms.map((i) => ends[i].wi);
    if (diam > TOL || new Set(ws).size < ws.length) badCluster.add(c);
  }
  const vars = (c: number) => [find(2 * c), find(2 * c + 1)];
  const lockedOf = (c: number) => (members.get(c) ?? []).filter((i) => walls[ends[i].wi].locked);
  const badGroup = new Set<number>();
  // propaga ambiguidade e conflito de travadas até estabilizar
  for (let changed = true; changed; ) {
    changed = false;
    const mark = (g: number) => {
      if (!badGroup.has(g)) {
        badGroup.add(g);
        changed = true;
      }
    };
    for (const c of members.keys()) {
      if (badCluster.has(c)) vars(c).forEach(mark);
      if (vars(c).some((g) => badGroup.has(g)) && !badCluster.has(c)) {
        badCluster.add(c);
        changed = true;
      }
    }
    for (const axis of ["x", "z"] as const) {
      const lockedVal = new Map<number, number>();
      for (const c of members.keys())
        for (const i of lockedOf(c)) {
          const g = find(axis === "x" ? 2 * c : 2 * c + 1);
          const v = ends[i].p[axis];
          if (lockedVal.has(g) && !same(lockedVal.get(g)!, v)) mark(g);
          else lockedVal.set(g, v);
        }
    }
  }
  // valor de cada grupo tocado (tem nó sujo) e sem ambiguidade
  const touched = new Set<number>();
  for (const c of dirty) if (!badCluster.has(c)) vars(c).forEach((g) => touched.add(g));
  const value = new Map<number, number>();
  const valOf = (g: number, axis: "x" | "z") => {
    const key = g * 2 + (axis === "x" ? 0 : 1);
    if (value.has(key)) return value.get(key)!;
    const vals: number[] = [];
    let locked: number | undefined;
    for (const c of members.keys()) {
      if (find(axis === "x" ? 2 * c : 2 * c + 1) !== g) continue;
      for (const i of members.get(c)!) {
        vals.push(ends[i].p[axis]);
        if (walls[ends[i].wi].locked) locked = ends[i].p[axis];
      }
    }
    let v: number;
    if (locked !== undefined) v = locked;
    else if (vals.every((x) => same(x, vals[0]))) v = vals[0];
    else {
      const mean = vals.reduce((s, x) => s + x, 0) / vals.length;
      const isRound = (x: number) => same(x, Math.round(x * 2) / 2);
      const cnt = new Map<number, number>();
      for (const x of vals) cnt.set(r4(x), (cnt.get(r4(x)) ?? 0) + 1);
      const cands = [...cnt.keys()].filter(isRound);
      if (!cands.length) v = Math.round(mean);
      else {
        cands.sort((p, q) => cnt.get(q)! - cnt.get(p)! || Number(Number.isInteger(q)) - Number(Number.isInteger(p)) || Math.abs(p - mean) - Math.abs(q - mean));
        v = cands[0];
      }
    }
    value.set(key, v);
    return v;
  };
  const out = walls.map((w) => ({ ...w, a: { ...w.a }, b: { ...w.b } }));
  let aligned = 0;
  let ignored = 0;
  ends.forEach((x, i) => {
    const c = lab[i];
    if (badCluster.has(c)) {
      if (dirty.has(c)) ignored++;
      return;
    }
    const gx = find(2 * c);
    const gz = find(2 * c + 1);
    const q = { x: touched.has(gx) ? valOf(gx, "x") : x.p.x, z: touched.has(gz) ? valOf(gz, "z") : x.p.z };
    if (same(q.x, x.p.x) && same(q.z, x.p.z)) return;
    out[x.wi][x.e === 0 ? "a" : "b"] = q;
    aligned++;
  });
  const kept = out.filter((w, k) => walls[k].locked || len(w.a, w.b) > 0 || !(len(walls[k].a, walls[k].b) > 0));
  return { walls: aligned ? kept : walls, aligned, ignored, removedWalls: aligned ? out.length - kept.length : 0 };
}
