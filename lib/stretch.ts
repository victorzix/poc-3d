// Alonga/encurta paredes paralelas juntas (cm). Puro, sem React/three.
// Só mexe em pontas de paredes, sempre deslocando ao longo da direção u das paredes selecionadas.
// Regra de propagação (ver stretchWalls):
// 1) Pontas das selecionadas movem (âncora). Paredes não selecionadas coladas nessas pontas (TOL) formam "componentes"
//    (ligados entre si por nós que NÃO são pontas de selecionadas).
// 2) Componente cujos contatos se movem todos com o mesmo delta: translada INTEIRO (rígido). Cobre a parede lateral e
//    qualquer cômodo pequeno cujo canto está no nó que se move.
// 3) Contatos com deltas diferentes (ex.: 1 só parede selecionada, âncora numa ponta): a parede ligada paralela estica;
//    a não paralela translada rígida e passa o delta ao nó da outra ponta (esticando as paralelas ali).
// 4) Ponta de outra parede em T no corpo de uma parede que transladou: acompanha (paralela estica; não paralela leva
//    o componente inteiro, se ele não tocar nada que se mova diferente).
import type { Pt, Room, Wall } from "@/store/useScene";
import { TOL, allRoomGeoms, buildFaces, pointInPoly, roomGeom, roomWalls, type Face } from "./planar";

export type Anchor = "start" | "center" | "end";
export type Parallel = { u: Pt; axis: "h" | "v" | "o"; lengths: number[]; common: number | null };
export type StretchResult = { ok: true; walls: Wall[]; rooms: Room[] } | { ok: false; reason: string };

const SIN = Math.sin(Math.PI / 180); // tolerância de paralelismo: 1 grau
const half = (v: number) => Math.round(v * 2) / 2;
const wlen = (w: Wall) => Math.hypot(w.b.x - w.a.x, w.b.z - w.a.z);
const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.z - b.z);
const dirOf = (w: Wall): Pt => ({ x: (w.b.x - w.a.x) / wlen(w), z: (w.b.z - w.a.z) / wlen(w) });
const crs = (a: Pt, b: Pt) => a.x * b.z - a.z * b.x;

// Eixo canônico: x crescente (horizontal: esquerda->direita); vertical: z crescente (topo->base).
function canon(u: Pt): Pt {
  return u.x > 1e-9 || (Math.abs(u.x) <= 1e-9 && u.z > 0) ? u : { x: -u.x, z: -u.z };
}

export function parallelInfo(walls: Wall[], ids: string[], min = 2): Parallel | null {
  if (ids.length < min) return null;
  const ws: Wall[] = [];
  for (const id of ids) {
    const w = walls.find((x) => x.id === id);
    if (!w || !(wlen(w) > 0)) return null;
    ws.push(w);
  }
  const u = canon(dirOf(ws[0]));
  if (!ws.every((w) => Math.abs(crs(u, dirOf(w))) <= SIN)) return null;
  const lengths = ws.map((w) => Math.round(wlen(w) * 10) / 10);
  const r = Math.round(lengths[0]);
  const common = lengths.every((l) => Math.round(l) === r) ? r : null;
  const axis = Math.abs(u.z) <= 0.02 ? "h" : Math.abs(u.x) <= 0.02 ? "v" : "o";
  return { u, axis, lengths, common };
}

// `uniform` (opcional): deslocamento uniforme em cm (+ cresce) em vez de newLen; aceita 1 parede (uso do cartão do cômodo).
export function stretchWalls(walls: Wall[], rooms: Room[], ids: string[], newLen: number, anchor: Anchor, uniform?: number): StretchResult {
  const fail = (reason: string): StretchResult => ({ ok: false, reason });
  const info = parallelInfo(walls, ids, uniform === undefined ? 2 : 1);
  if (!info) return fail("Selecione 2 ou mais paredes paralelas");
  if (uniform === undefined && (!Number.isFinite(newLen) || newLen < 10)) return fail("Comprimento mínimo: 10 cm");
  if (uniform !== undefined && !Number.isFinite(uniform)) return fail("Medida inválida");
  const { u } = info;
  const t = (p: Pt) => p.x * u.x + p.z * u.z;
  const parallel = (w: Wall) => Math.abs(crs(u, dirOf(w))) <= SIN;
  const sel = new Set(ids);

  // ---- nós: pontas coincidentes (TOL) ----
  type End = { wi: number; e: 0 | 1; p: Pt };
  const ends: End[] = [];
  walls.forEach((w, wi) => {
    if (!(wlen(w) > 0)) return;
    ends.push({ wi, e: 0, p: w.a }, { wi, e: 1, p: w.b });
  });
  const par = ends.map((_, i) => i);
  const find = (i: number): number => (par[i] === i ? i : (par[i] = find(par[i])));
  for (let i = 0; i < ends.length; i++)
    for (let j = i + 1; j < ends.length; j++) if (dist(ends[i].p, ends[j].p) <= TOL) par[find(i)] = find(j);
  const nodeOf = new Map<string, number>(); // `${wi}:${e}` -> nó
  const atNode = new Map<number, End[]>();
  ends.forEach((x, i) => {
    const n = find(i);
    nodeOf.set(`${x.wi}:${x.e}`, n);
    (atNode.get(n) ?? atNode.set(n, []).get(n)!).push(x);
  });
  const key = (wi: number, e: number) => `${wi}:${e}`;

  // ---- deltas das selecionadas ----
  const delta = new Map<string, number>(); // ponta -> deslocamento (cm) ao longo de u
  const contact = new Map<number, number>(); // nó com ponta selecionada -> delta
  for (const id of ids) {
    const wi = walls.findIndex((w) => w.id === id);
    const w = walls[wi];
    const lo: 0 | 1 = t(w.a) <= t(w.b) ? 0 : 1;
    const cur = Math.abs(t(w.b) - t(w.a));
    const d = uniform ?? newLen - cur;
    const dHi = anchor === "start" ? d : anchor === "end" ? 0 : Math.round(d / 2);
    const dLo = dHi - d;
    for (const [e, dd] of [[lo, dLo], [(1 - lo) as 0 | 1, dHi]] as const) {
      const n = nodeOf.get(key(wi, e))!;
      const prev = contact.get(n);
      if (prev !== undefined && Math.abs(prev - dd) > 0.01) return fail("Duas paredes selecionadas se encontram numa ponta: não dá para alongar juntas");
      contact.set(n, dd);
      delta.set(key(wi, e), dd);
    }
  }

  // ---- componentes de paredes não selecionadas (ligados por nós que não são contato) ----
  const cp = walls.map((_, i) => i);
  const cf = (i: number): number => (cp[i] === i ? i : (cp[i] = cf(cp[i])));
  for (const [n, list] of atNode) {
    if (contact.has(n)) continue;
    const ns = list.filter((x) => !sel.has(walls[x.wi].id));
    for (let i = 1; i < ns.length; i++) cp[cf(ns[i].wi)] = cf(ns[0].wi);
  }
  const comps = new Map<number, number[]>();
  walls.forEach((w, wi) => {
    if (sel.has(w.id) || !(wlen(w) > 0)) return;
    const r = cf(wi);
    (comps.get(r) ?? comps.set(r, []).get(r)!).push(wi);
  });
  const contactsOf = (wis: number[]) => {
    const out: { wi: number; e: 0 | 1; d: number }[] = [];
    for (const wi of wis)
      for (const e of [0, 1] as const) {
        const d = contact.get(nodeOf.get(key(wi, e))!);
        if (d !== undefined) out.push({ wi, e, d });
      }
    return out;
  };
  const translate = (wis: number[], d: number) => {
    for (const wi of wis) for (const e of [0, 1]) if (!delta.has(key(wi, e))) delta.set(key(wi, e), d);
  };
  const rigid: number[] = []; // paredes não paralelas transladadas (para a regra do T)
  const markRigid = (wis: number[]) => wis.forEach((wi) => !parallel(walls[wi]) && rigid.push(wi));

  const rootOf = new Map<number, number[]>();
  for (const wis of comps.values()) {
    for (const wi of wis) rootOf.set(wi, wis);
    const cs = contactsOf(wis);
    if (!cs.length) continue;
    if (cs.every((c) => Math.abs(c.d - cs[0].d) <= 0.01)) {
      if (Math.abs(cs[0].d) > 0.01) {
        translate(wis, cs[0].d);
        markRigid(wis);
      }
      continue;
    }
    // contatos com deltas diferentes: paralela estica; não paralela translada e passa adiante
    const q = cs.filter((c) => Math.abs(c.d) > 0.01);
    while (q.length) {
      const { wi, e, d } = q.shift()!;
      if (delta.has(key(wi, e))) continue;
      delta.set(key(wi, e), d);
      if (parallel(walls[wi])) continue;
      const o = (1 - e) as 0 | 1;
      const on = nodeOf.get(key(wi, o))!;
      if (contact.has(on) || delta.has(key(wi, o))) continue;
      delta.set(key(wi, o), d);
      rigid.push(wi);
      for (const x of atNode.get(on)!) if (x.wi !== wi && !sel.has(walls[x.wi].id)) q.push({ wi: x.wi, e: x.e, d });
    }
  }

  // ---- T: ponta de outra parede no corpo de uma parede que transladou ----
  const bodyDist = (p: Pt, X: Wall) => {
    const l2 = wlen(X) ** 2;
    const tt = ((p.x - X.a.x) * (X.b.x - X.a.x) + (p.z - X.a.z) * (X.b.z - X.a.z)) / l2;
    const c = Math.max(0, Math.min(1, tt));
    return { d: dist(p, { x: X.a.x + (X.b.x - X.a.x) * c, z: X.a.z + (X.b.z - X.a.z) * c }), tt };
  };
  const same = (wi: number, d: number) =>
    Math.abs((delta.get(key(wi, 0)) ?? 0) - d) <= 0.01 && Math.abs((delta.get(key(wi, 1)) ?? 0) - d) <= 0.01;
  // O componente pode transladar por d sem soltar de nada? Cada ponta apoiada no corpo de outra parede precisa de
  // apoio que acompanha (translada igual) ou que é paralela ao movimento (desliza; selecionada: ainda cobre o ponto).
  const canTranslate = (comp: number[], d: number) => {
    const inComp = new Set(comp);
    for (const wi of comp)
      for (const p of [walls[wi].a, walls[wi].b])
        for (let xi = 0; xi < walls.length; xi++) {
          const X = walls[xi];
          if (inComp.has(xi) || !(wlen(X) > 0) || bodyDist(p, X).d > TOL) continue;
          if (same(xi, d) && Math.abs(d) > 0.01) continue;
          if (!parallel(X)) return false;
          if (sel.has(X.id)) {
            const na = t(X.a) + (delta.get(key(xi, 0)) ?? 0);
            const nb = t(X.b) + (delta.get(key(xi, 1)) ?? 0);
            const tp = t(p) + d;
            if (tp < Math.min(na, nb) - TOL || tp > Math.max(na, nb) + TOL) return false;
          }
        }
    return true;
  };
  for (let k = 0; k < rigid.length; k++) {
    const W = walls[rigid[k]];
    const d = delta.get(key(rigid[k], 0))!;
    const wd = dirOf(W);
    walls.forEach((V, vi) => {
      if (vi === rigid[k] || sel.has(V.id) || !(wlen(V) > 0)) return;
      if (Math.abs(crs(wd, dirOf(V))) <= SIN) return; // colinear/paralela a W: não é T
      for (const e of [0, 1] as const) {
        if (delta.has(key(vi, e))) continue;
        const p = e === 0 ? V.a : V.b;
        if (dist(p, W.a) <= TOL || dist(p, W.b) <= TOL) continue;
        const bd = bodyDist(p, W);
        if (bd.d > TOL || bd.tt <= 0 || bd.tt >= 1) continue;
        const comp = rootOf.get(vi);
        if (comp && !comp.some((x) => delta.has(key(x, 0)) || delta.has(key(x, 1))) && !contactsOf(comp).length && canTranslate(comp, d)) {
          translate(comp, d);
          markRigid(comp);
        } else if (parallel(V)) delta.set(key(vi, e), d);
      }
    });
  }

  // ---- aplica ----
  const moved = [...delta.entries()].filter(([, d]) => Math.abs(d) > 0.01);
  for (const [k] of moved) {
    const w = walls[Number(k.split(":")[0])];
    if (w.locked) return fail("Há parede bloqueada que precisaria se mover: destrave para alterar o comprimento");
  }
  const out = walls.map((w) => ({ ...w }));
  for (const [k, d] of moved) {
    const [wi, e] = k.split(":").map(Number);
    const p = e === 0 ? walls[wi].a : walls[wi].b;
    const np = { x: half(p.x + u.x * d), z: half(p.z + u.z * d) };
    if (e === 0) out[wi].a = np;
    else out[wi].b = np;
  }
  const changed = new Set(moved.map(([k]) => Number(k.split(":")[0])));
  for (const wi of changed) {
    const o = walls[wi];
    const n = out[wi];
    const nl = wlen(n);
    const dot = (n.b.x - n.a.x) * (o.b.x - o.a.x) + (n.b.z - n.a.z) * (o.b.z - o.a.z);
    if (!(nl >= 1) || dot <= 0) return fail("Alguma parede ligada ficaria com comprimento nulo ou invertido");
  }

  // ---- sementes dos cômodos ----
  // Candidatos: mapa linear pelo intervalo das paredes do cômodo ao longo de u, sem deslocar, e deslocado por cada delta.
  // Vale o candidato que cai na menor face nova com área mais próxima da face antiga (cômodo que translada mantém a
  // área; o que estica muda só o quanto o usuário pediu).
  const oldFaces = buildFaces(walls);
  const newFaces = buildFaces(out);
  const small = (fs: Face[], p: Pt) => {
    let b: Face | null = null;
    for (const f of fs) if ((!b || f.area < b.area) && pointInPoly(p, f.poly)) b = f;
    return b;
  };
  const deltas = [...new Set(moved.map(([, d]) => Math.round(d * 100) / 100))];
  const outRooms = rooms.map((r) => {
    const rw = roomWalls(r, rooms, walls);
    const idx = rw.map((id) => walls.findIndex((w) => w.id === id)).filter((i) => i >= 0);
    if (!idx.some((i) => changed.has(i))) return r;
    const shift = (d: number): Pt => ({ x: half(r.seed.x + u.x * d), z: half(r.seed.z + u.z * d) });
    const cands: Pt[] = [shift(0)];
    const ot = idx.flatMap((i) => [t(walls[i].a), t(walls[i].b)]);
    const nt = idx.flatMap((i) => [t(out[i].a), t(out[i].b)]);
    const o0 = Math.min(...ot);
    const o1 = Math.max(...ot);
    if (o1 - o0 > 1e-6) {
      const ts = t(r.seed);
      cands.push(shift(Math.min(...nt) + ((ts - o0) * (Math.max(...nt) - Math.min(...nt))) / (o1 - o0) - ts));
    }
    cands.push(...deltas.map(shift));
    const oa = small(oldFaces, r.seed)?.area;
    let best = r.seed;
    let score = Infinity;
    for (const c of cands) {
      const f = small(newFaces, c);
      if (!f) continue;
      const sc = oa ? Math.abs(f.area / oa - 1) : 0;
      if (sc < score - 1e-9) {
        score = sc;
        best = c;
      }
    }
    return { ...r, seed: best };
  });
  return { ok: true, walls: out, rooms: outRooms };
}

// ---- redimensionar o cômodo (largura "l" ou comprimento "c", medida interna/vão) pelo cartão ----
// Âncora: lado/centro que fica parado. Reaproveita stretchWalls: estica só as paredes do cômodo paralelas à
// dimensão que TERMINAM no canto que se move (a do lado oposto, que atravessa o canto, não é tocada: a ponta
// da perpendicular desliza nela). A perpendicular que se move translada junto (regra de componentes do motor).
// Aplica só se o cômodo continuar retângulo com a medida pedida e nenhum outro cômodo perder o piso.
export type RoomAnchor = { h: "l" | "c" | "r"; v: "t" | "c" | "b" };

export function resizeRoom(walls: Wall[], rooms: Room[], roomId: string, dim: "l" | "c", newInner: number, ra: RoomAnchor): StretchResult {
  const fail = (reason: string): StretchResult => ({ ok: false, reason });
  const room = rooms.find((r) => r.id === roomId);
  const R = room ? roomGeom(room, walls, rooms)?.rect : null;
  if (!room || !R) return fail("O piso do cômodo não é um retângulo: não dá para redimensionar");
  if (!Number.isFinite(newInner) || newInner < 10) return fail("Medida mínima: 10 cm");
  const horiz = dim === "l";
  const u: Pt = horiz ? { x: 1, z: 0 } : { x: 0, z: 1 };
  const P = (p: Pt) => (horiz ? p.x : p.z);
  const Q = (p: Pt) => (horiz ? p.z : p.x);
  const p0 = horiz ? R.x : R.z;
  const plen = horiz ? R.l : R.c;
  const q0 = horiz ? R.z : R.x;
  const qlen = horiz ? R.c : R.l;
  const an = horiz ? ra.h : ra.v;
  const anchor: Anchor = an === "c" ? "center" : an === "l" || an === "t" ? "start" : "end";
  const d = newInner - plen;
  if (Math.abs(d) < 0.01) return fail("A medida já é essa");

  const mine = roomWalls(room, rooms, walls)
    .map((id) => walls.find((w) => w.id === id))
    .filter((w): w is Wall => !!w && wlen(w) > 0);
  const S = 6; // tolerância de posição das paredes (pontas quase coincidentes viram nós médios)
  const pm = (w: Wall) => (P(w.a) + P(w.b)) / 2;
  const qm = (w: Wall) => (Q(w.a) + Q(w.b)) / 2;
  const prange = (w: Wall) => [Math.min(P(w.a), P(w.b)), Math.max(P(w.a), P(w.b))];
  const qrange = (w: Wall) => [Math.min(Q(w.a), Q(w.b)), Math.max(Q(w.a), Q(w.b))];
  const isPar = (w: Wall) => Math.abs(crs(u, dirOf(w))) <= SIN;
  // lados paralelos a u (estiráveis)
  const sides = mine.filter((w) => {
    if (!isPar(w)) return false;
    const q = qm(w);
    const [a, b] = prange(w);
    return (Math.abs(q - (q0 - w.espessura / 2)) <= S || Math.abs(q - (q0 + qlen + w.espessura / 2)) <= S) && b > p0 + 1 && a < p0 + plen - 1;
  });
  // linhas dos cantos (paredes perpendiculares a u)
  const perp = mine.filter((w) => !isPar(w));
  const line = (hi: boolean) => {
    const w = perp.find((x) => {
      const [a, b] = qrange(x);
      return Math.abs(pm(x) - (hi ? p0 + plen + x.espessura / 2 : p0 - x.espessura / 2)) <= S && b > q0 + 1 && a < q0 + qlen - 1;
    });
    return w ? pm(w) : null;
  };
  const pLo = line(false);
  const pHi = line(true);
  if (pLo === null || pHi === null) return fail("Não identifiquei as paredes dos cantos do cômodo");
  const E = 6;
  const atLo = (w: Wall) => Math.abs(prange(w)[0] - pLo) <= E;
  const atHi = (w: Wall) => Math.abs(prange(w)[1] - pHi) <= E;
  const sel = sides.filter((w) => (anchor === "start" ? atHi(w) : anchor === "end" ? atLo(w) : atLo(w) && atHi(w)));
  if (!sel.length)
    return fail(
      anchor === "center"
        ? "Com o centro fixo, as paredes do cômodo precisam terminar nos dois cantos: use uma âncora de lado"
        : "Nenhuma parede do cômodo termina no canto que se moveria: escolha outra âncora",
    );

  const r = stretchWalls(walls, rooms, sel.map((w) => w.id), 0, anchor, d);
  if (!r.ok) return r;
  // confere o resultado
  const R2 = roomGeom(room, r.walls, r.rooms)?.rect;
  const T = 1.5;
  if (!R2) return fail("Geometria ambígua: o cômodo deixaria de ser um retângulo");
  const np0 = horiz ? R2.x : R2.z;
  const nplen = horiz ? R2.l : R2.c;
  const nq0 = horiz ? R2.z : R2.x;
  const nqlen = horiz ? R2.c : R2.l;
  const fixed = anchor === "start" ? np0 - p0 : anchor === "end" ? np0 + nplen - (p0 + plen) : np0 + nplen / 2 - (p0 + plen / 2);
  if (Math.abs(nplen - newInner) > T || Math.abs(nqlen - qlen) > T || Math.abs(nq0 - q0) > T || Math.abs(fixed) > T)
    return fail("Geometria ambígua: o resultado não ficaria com a medida pedida; nada foi alterado");
  const before = allRoomGeoms(rooms, walls);
  const after = allRoomGeoms(r.rooms, r.walls);
  for (const rm of rooms) if (before.get(rm.id) && !after.get(rm.id)) return fail("Outro cômodo ficaria sem piso; nada foi alterado");
  return r;
}
