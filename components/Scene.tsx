"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { Grid, Html, Line, OrbitControls, OrthographicCamera, PerspectiveCamera } from "@react-three/drei";
import { DoubleSide, MOUSE, Plane, Raycaster, Shape, Vector2, Vector3 } from "three";
import { commitCam, groupSnapshot, itemSize, registerCam, snapEmpty, useScene, wallLength, type Pt, type Room, type Sel, type Snap, type Wall } from "@/store/useScene";
import { fmtN, m2, pointInPoly, roomBox, roomGeom, roomWalls, wallPolys, wallRooms, type WallPoly } from "@/lib/planar";
import { roomOuterBox, summarize, summaryLines, wallMeasure, type Box } from "@/lib/measure";
import { chains, DIM_SIZES, fmtDim, outerBox, segments, totalOf } from "@/lib/dims";
import DimLine, { NOFIT, textPx } from "./DimLine";
import { DIST_MAX, DIST_MIN, FOV, ZOOM_MAX, ZOOM_MIN, pos3d } from "@/lib/cam";
import { frameSelection, registerFrame } from "@/lib/frame";
import Ui from "./Ui";
import AiChat from "./AiChat";
import { getMaterial, tint, type Material } from "@/lib/material";
import { useSurfaceLook } from "@/lib/textures";
import SceneBoundary from "./SceneBoundary";

const snapTo = (v: number, g: number) => Math.round(v / g) * g;

// Cômodo "pequeno" na tela (menor lado do piso, px): cartão sai para fora; "minúsculo": no máximo 2 textos por dentro.
const SMALL_PX = 260;
const TINY_PX = 120;
const SHARED_MSG = "Cômodo com parede compartilhada: selecione as paredes (Ctrl+arrastar) para mover";
type SceneState = ReturnType<typeof useScene.getState>;
// A parede faz parte de algum cômodo selecionado (fronteira do piso OU vínculo roomId): realce por pertencimento.
const wallInSelectedRoom = (s: SceneState, wallId: string) =>
  s.selected.some((x) => {
    if (x.kind !== "room") return false;
    const r = s.rooms.find((o) => o.id === x.id);
    return !!r && roomWalls(r, s.rooms, s.walls).includes(wallId);
  });

// Aplica Shift (0/45/90 a partir de `from`), snap de grid e imã nas pontas.
function resolvePoint(raw: Pt, opts: { from: Pt | null; shift: boolean; magnet: boolean }): Pt {
  const { gridSnap, walls, view, zoom } = useScene.getState();
  let p: Pt;
  if (opts.shift && opts.from) {
    const dx = raw.x - opts.from.x;
    const dz = raw.z - opts.from.z;
    const ang = Math.round(Math.atan2(dz, dx) / (Math.PI / 4)) * (Math.PI / 4);
    const len = snapTo(Math.hypot(dx, dz), gridSnap);
    p = { x: Math.round(opts.from.x + Math.cos(ang) * len), z: Math.round(opts.from.z + Math.sin(ang) * len) };
  } else {
    p = { x: snapTo(raw.x, gridSnap), z: snapTo(raw.z, gridSnap) };
    if (opts.magnet) {
      const r = view === "plan" ? 12 / zoom : 15;
      let best = r;
      for (const w of walls)
        for (const e of [w.a, w.b]) {
          const d = Math.hypot(e.x - raw.x, e.z - raw.z);
          if (d <= best) {
            best = d;
            p = { ...e };
          }
        }
    }
  }
  return p;
}

// Arrasto de grupo (fora do React: só interessa durante o gesto).
let groupDrag: { snap: Snap; grab: Pt | null; cx: number; cy: number; moved: boolean; collapse: Sel | null; noticed: boolean } | null = null;

// ---- Teclado: navegação (WASD) e setas (mover seleção) ----
const NAV_CODES = ["KeyW", "KeyA", "KeyS", "KeyD"];
const ARROW_CODES = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
const navKeys = new Set<string>();
let navShift = false;
const arrowsDown = new Set<string>();
// Movimento por setas: dragging=true do 1o toque até soltar todas as setas = 1 passo de undo (auto-repeat incluso).
let kbd: { snap: Snap; dx: number; dz: number } | null = null;
let groundFwd: (() => Pt) | null = null; // direção da câmera projetada no chão (unitária)
let lastPtr: { x: number; y: number } | null = null; // último ponteiro sobre o canvas
let lastPtrShift = false;
let refreshPreview: (() => void) | null = null;

function endKbd() {
  arrowsDown.clear();
  if (kbd) {
    kbd = null;
    useScene.getState().setDragging(false);
  }
}
function resetKeys() {
  navKeys.clear();
  navShift = false;
  endKbd();
}
function arrowDir(code: string): Pt {
  const up = code === "ArrowUp";
  const down = code === "ArrowDown";
  const right = code === "ArrowRight";
  if (useScene.getState().view === "plan") return { x: right ? 1 : code === "ArrowLeft" ? -1 : 0, z: up ? -1 : down ? 1 : 0 };
  // 3D: eixo do mundo mais alinhado com a câmera ("cima" = para frente), mantém cm inteiros
  const f = groundFwd?.() ?? { x: 0, z: -1 };
  const fx = Math.abs(f.x) > Math.abs(f.z) ? Math.sign(f.x) : 0;
  const fz = fx ? 0 : Math.sign(f.z) || -1;
  const rx = -fz;
  const rz = fx;
  if (up) return { x: fx, z: fz };
  if (down) return { x: -fx, z: -fz };
  return right ? { x: rx, z: rz } : { x: -rx, z: -rz };
}
function arrowPress(code: string, shift: boolean) {
  const st = useScene.getState();
  if (!kbd) {
    if (st.dragging || !st.selected.length) return;
    const snap = groupSnapshot();
    if (snap.shared) st.setNotice(SHARED_MSG);
    if (snapEmpty(snap)) return; // tudo travado (ou cômodo com parede compartilhada): ignora, sem passo de undo
    kbd = { snap, dx: 0, dz: 0 };
    st.setDragging(true);
  }
  arrowsDown.add(code);
  const step = shift ? st.arrowStep * 10 : st.arrowStep;
  const d = arrowDir(code);
  kbd.dx += d.x * step;
  kbd.dz += d.z * step;
  st.moveGroup(kbd.snap, kbd.dx, kbd.dz);
}

// Pressionar item/parede/cômodo com a ferramenta select. Ctrl alterna na seleção.
function press(sel: Sel, e: ThreeEvent<PointerEvent>, drag: boolean) {
  e.stopPropagation();
  const st = useScene.getState();
  const ne = e.nativeEvent;
  if (ne.ctrlKey) {
    if (ne.button === 0) st.toggleSelect(sel);
    return;
  }
  const multi = st.selected.length > 1 && st.selected.some((x) => x.id === sel.id);
  if (!multi) st.select(sel);
  if (!drag && !multi) return;
  const snap = groupSnapshot();
  const empty = snapEmpty(snap); // tudo travado: não inicia arrasto (sem passo de undo), mas o clique ainda seleciona
  if (empty && !multi && !snap.shared) return;
  // cômodo com parede compartilhada: sem movimento, mas o arrasto avisa (1x) o que fazer
  groupDrag = { snap, grab: null, cx: ne.clientX, cy: ne.clientY, moved: false, collapse: multi ? sel : null, noticed: false };
  if (!empty) st.setDragging(true);
}

// Conversão tela -> mundo (planta), registrada pelo Bridge dentro do Canvas.
let toWorld: ((cx: number, cy: number) => Pt) | null = null;
function Bridge() {
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const get = useThree((s) => s.get);
  useEffect(() => {
    // Enquadrar (F): planta = centro + zoom; 3D = alvo no centro + distância (mesma direção). Margem ~15% por lado.
    registerFrame((b: Box) => {
      const { camera: cam, controls, size } = get();
      const ctl = controls as unknown as { target: Vector3; update: () => void } | null;
      const cx = (b.x0 + b.x1) / 2;
      const cz = (b.z0 + b.z1) / 2;
      const w = Math.max(b.x1 - b.x0, 20) * 1.3;
      const h = Math.max(b.z1 - b.z0, 20) * 1.3;
      if ((cam as { isOrthographicCamera?: boolean }).isOrthographicCamera) {
        const o = cam as unknown as { zoom: number; updateProjectionMatrix: () => void };
        o.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.min(size.width / w, size.height / h)));
        cam.position.x = cx;
        cam.position.z = cz;
        o.updateProjectionMatrix();
      } else {
        if (!ctl) return;
        const dir = cam.position.clone().sub(ctl.target).normalize();
        const tan = Math.tan((FOV * Math.PI) / 360);
        const dist = Math.min(DIST_MAX, Math.max(DIST_MIN, (Math.hypot(w, h) / 2) / (tan * Math.min(1, size.width / size.height))));
        ctl.target.set(cx, 0, cz);
        cam.position.copy(ctl.target).addScaledVector(dir, dist);
      }
      ctl?.target.set(cx, 0, cz);
      cam.updateMatrixWorld();
      ctl?.update();
      commitCam(); // câmera lembrada; o ZoomWatch atualiza zoom e passo das setas no próximo frame
    });
    const ray = new Raycaster();
    const plane = new Plane(new Vector3(0, 1, 0), 0);
    const v = new Vector3();
    const dir = new Vector3();
    groundFwd = () => {
      camera.getWorldDirection(dir);
      const l = Math.hypot(dir.x, dir.z);
      return l < 1e-6 ? { x: 0, z: -1 } : { x: dir.x / l, z: dir.z / l };
    };
    toWorld = (cx, cy) => {
      const r = gl.domElement.getBoundingClientRect();
      ray.setFromCamera(new Vector2(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1), camera);
      ray.ray.intersectPlane(plane, v);
      return { x: v.x, z: v.z };
    };
    return () => {
      toWorld = null;
      groundFwd = null;
      registerFrame(null);
    };
  }, [camera, gl, get]);
  return null;
}

type Rect = { x0: number; x1: number; z0: number; z1: number };
function segHitsRect(a: Pt, b: Pt, r: Rect) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const p = [-dx, dx, -dz, dz];
  const q = [a.x - r.x0, r.x1 - a.x, a.z - r.z0, r.z1 - a.z];
  let t0 = 0;
  let t1 = 1;
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return false;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return false;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return false;
        if (t < t1) t1 = t;
      }
    }
  }
  return true;
}
function distSeg(p: Pt, a: Pt, b: Pt) {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const l2 = dx * dx + dz * dz;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.z - (a.z + t * dz));
}
function inRect(a: Pt, b: Pt): Sel[] {
  const st = useScene.getState();
  const r: Rect = { x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), z0: Math.min(a.z, b.z), z1: Math.max(a.z, b.z) };
  const out: Sel[] = [];
  for (const i of st.items) {
    const [x, , z] = i.position;
    const [sx, , sz] = itemSize(i);
    if (x + sx / 2 >= r.x0 && x - sx / 2 <= r.x1 && z + sz / 2 >= r.z0 && z - sz / 2 <= r.z1) out.push({ id: i.id, kind: "item" });
  }
  for (const w of st.walls) if (segHitsRect(w.a, w.b, r)) out.push({ id: w.id, kind: "wall" });
  for (const m of st.rooms) {
    const q = roomBox(m, st.rooms, st.walls); // cômodo aberto: caixa das paredes que ele ainda possui
    if (q && q.x1 >= r.x0 && q.x0 <= r.x1 && q.z1 >= r.z0 && q.z0 <= r.z1) out.push({ id: m.id, kind: "room" });
  }
  return out;
}
// Ctrl+clique na planta: item > parede > cômodo sob o ponto.
function hitAt(p: Pt): Sel | null {
  const st = useScene.getState();
  const i = st.items.find((i) => {
    const [sx, , sz] = itemSize(i);
    return Math.abs(p.x - i.position[0]) <= sx / 2 && Math.abs(p.z - i.position[2]) <= sz / 2;
  });
  if (i) return { id: i.id, kind: "item" };
  const w = st.walls.find((w) => distSeg(p, w.a, w.b) <= Math.max(w.espessura / 2, 6 / st.zoom));
  if (w) return { id: w.id, kind: "wall" };
  const m = st.rooms.find((m) => {
    const q = roomGeom(m, st.walls, st.rooms);
    return !!q && pointInPoly(p, q.poly);
  });
  return m ? { id: m.id, kind: "room" } : null;
}

function WallMesh({ wall, poly, preview }: { wall: Wall; poly?: { poly: Pt[]; ext: boolean }; preview?: boolean }) {
  const selected = useScene((s) => s.selected.some((x) => x.id === wall.id) || wallInSelectedRoom(s, wall.id));
  const roomLocked = useScene((s) => wallRooms(wall.id, s.rooms, s.walls).some((id) => !!s.rooms.find((r) => r.id === id)?.locked));
  const tool = useScene((s) => s.tool);
  const view = useScene((s) => s.view);
  const { altura } = wall;
  const wp = poly ?? wallPolys([wall]).get(wall.id);
  // Contorno com cantos fechados (mitra/extensão) extrudado em y. Shape em (x,-z) + rotação -90° em X.
  const shape = useMemo(() => (wp ? new Shape(wp.poly.map((p) => new Vector2(p.x, -p.z))) : null), [wp]);
  // paredes com pontas estendidas se sobrepõem em planta: topo 0.02 cm diferente evita z-fighting
  const rank = wp?.ext ? 0.02 * (1 + (wall.id.charCodeAt(0) % 7)) : 0;
  const opts = useMemo(() => ({ depth: altura + rank, bevelEnabled: false }), [altura, rank]);
  const look = useSurfaceLook(getMaterial(wall));
  if (!shape || !(wallLength(wall) > 0)) return null;
  const mid: [number, number, number] = [(wall.a.x + wall.b.x) / 2, altura + 10, (wall.a.z + wall.b.z) / 2];
  // Oculta: some do 3D (sem desenho e sem raycast). Na planta vira fantasma (translúcida + contorno tracejado) e segue selecionável.
  if (wall.hidden && !preview) {
    if (view !== "plan" || !wp) return null;
    const y = altura + 0.5;
    const pts = [...wp.poly, wp.poly[0]].map((p) => [p.x, y + 0.5, p.z] as [number, number, number]);
    return (
      <>
        {wall.locked && !roomLocked && <LockBadge at={mid} />}
        <mesh
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, y, 0]}
          onPointerDown={tool !== "select" ? undefined : (e) => { if (e.button === 0) press({ id: wall.id, kind: "wall" }, e, true); }}
          raycast={tool !== "select" ? () => null : undefined}
        >
          <shapeGeometry args={[shape]} />
          <meshBasicMaterial color={selected ? "#f59e0b" : "#9ca3af"} transparent opacity={selected ? 0.35 : 0.18} depthWrite={false} side={DoubleSide} />
        </mesh>
        <Line points={pts} color={selected ? "#d97706" : "#6b7280"} lineWidth={1.5} dashed dashSize={12} gapSize={8} raycast={() => null} />
      </>
    );
  }
  return (
    <>
    {wall.locked && !roomLocked && !preview && <LockBadge at={mid} />}
    <mesh
      rotation={[-Math.PI / 2, 0, 0]}
      onPointerDown={
        preview || tool !== "select"
          ? undefined
          : (e) => {
              if (e.button !== 0) return;
              press({ id: wall.id, kind: "wall" }, e, true);
            }
      }
      raycast={preview ? () => null : undefined}
    >
      <extrudeGeometry args={[shape, opts]} />
      <meshStandardMaterial
        key={look.map ? "tex" : "flat"}
        map={look.map}
        color={look.color ? (selected ? tint(look.color) : look.color) : selected ? "#f59e0b" : "#d1d5db"}
        transparent={preview}
        opacity={preview ? 0.5 : 1}
      />
    </mesh>
    </>
  );
}
// Medida discreta (itens não selecionados); `strong` = prévia de desenho (destaque normal).
function Label({ at, text, strong }: { at: [number, number, number]; text: string; strong?: boolean }) {
  return (
    <Html position={at} center zIndexRange={[10, 0]} style={{ pointerEvents: "none" }}>
      <div
        className={
          strong
            ? "whitespace-nowrap rounded bg-white/90 px-1.5 py-0.5 text-xs font-semibold text-gray-900 shadow"
            : "whitespace-nowrap rounded bg-white/70 px-1 text-[10px] font-medium leading-4 text-gray-900 opacity-[0.55]"
        }
      >
        {text}
      </div>
    </Html>
  );
}

// Parâmetros do item selecionado: destaque âmbar, 1 linha forte + linhas secundárias.
function SelLabel({ at, main, subs }: { at: [number, number, number]; main: string; subs: string[] }) {
  return (
    <Html position={at} center zIndexRange={[20, 0]} style={{ pointerEvents: "none" }}>
      <div className="whitespace-nowrap rounded border-2 border-amber-500 bg-white px-2 py-1 text-center text-gray-900 shadow-md">
        <div className="text-xs font-bold">{main}</div>
        {subs.map((s) => (
          <div key={s} className="text-[10px] leading-tight text-gray-700">
            {s}
          </div>
        ))}
      </div>
    </Html>
  );
}

// Cotas da seleção na planta (sempre visíveis, tom âmbar): 1 parede / 1 cômodo / 1 cubo / resumo da múltipla.
function SelectionLabels({ polys }: { polys: Map<string, WallPoly> }) {
  const selected = useScene((s) => s.selected);
  const walls = useScene((s) => s.walls);
  const rooms = useScene((s) => s.rooms);
  const items = useScene((s) => s.items);
  const zoom = useScene((s) => s.zoom);
  const unit = useScene((s) => s.unit);
  const showDims = useScene((s) => s.showDims);
  const sz = DIM_SIZES[useScene((s) => s.dimSize)];
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const plan = useMemo(() => outerBox(polys), [polys]);
  const m = useMemo(() => {
    if (selected.length === 1) {
      const s = selected[0];
      if (s.kind === "wall") {
        const w = walls.find((o) => o.id === s.id);
        if (!w || !(wallLength(w) > 0)) return null;
        return { kind: "wall" as const, w, ms: wallMeasure(w, rooms, walls, polys) };
      }
      if (s.kind === "item") {
        const i = items.find((o) => o.id === s.id);
        return i ? { kind: "item" as const, i } : null;
      }
      const r = rooms.find((o) => o.id === s.id);
      const g = r ? roomGeom(r, walls, rooms) : null;
      return r && g ? { kind: "room" as const, r, g, box: roomOuterBox(r, walls, rooms, polys) } : null;
    }
    if (selected.length > 1) {
      const sm = summarize(selected, items, walls, rooms, polys);
      return sm.box ? { kind: "multi" as const, sm } : null;
    }
    return null;
  }, [selected, walls, rooms, items, polys]);
  if (!m) return null;
  const f = (cm: number) => fmtDim(cm, unit);
  // cota da seleção: off px da face da peça. Se a linha cair a menos de 14 px de uma linha automática (fileira/total,
  // medidas a partir da borda externa da planta), vai para além da linha TOTAL.
  const place = (p: Pt, n: Pt, off: number) => {
    if (!plan || !showDims) return off;
    const inward = Math.abs(n.z) > 0.9 ? (n.z < 0 ? p.z - plan.z0 : plan.z1 - p.z) : Math.abs(n.x) > 0.9 ? (n.x < 0 ? p.x - plan.x0 : plan.x1 - p.x) : null;
    if (inward === null || inward < -2) return off;
    const coord = off - inward * zoom; // px a partir da borda externa da planta
    return Math.abs(coord - sz.row) < 14 || Math.abs(coord - sz.total) < 14 ? sz.total + sz.sel + 8 + inward * zoom : off;
  };
  const dim = (key: string, a: Pt, b: Pt, toward: Pt, text: string, off = sz.sel, start?: number) => (
    <DimLine key={key} a={a} b={b} off={place(a, toward, off)} toward={toward} text={text} zoom={zoom} tone="amber" force bold start={start} />
  );
  if (m.kind === "item") {
    const [x, , z] = m.i.position;
    const [tx, ty, tz] = itemSize(m.i);
    const hx = tx / 2;
    const hz = tz / 2;
    return (
      <>
        {dim("t", { x: x - hx, z: z - hz }, { x: x + hx, z: z - hz }, { x: 0, z: -1 }, fmtDim(tx, unit, false))}
        {dim("l", { x: x - hx, z: z - hz }, { x: x - hx, z: z + hz }, { x: -1, z: 0 }, fmtDim(tz, unit, false))}
        <SelLabel at={[x + hx + (sz.sel + 100) / zoom, 60, z]} main={`A ${f(ty)}`} subs={[`L ${f(tx)} · P ${f(tz)}`, `centro x ${fmtN(x)}, z ${fmtN(z)} cm`]} />
      </>
    );
  }
  if (m.kind === "wall") {
    const { w, ms } = m;
    if (ms.extPts && ms.intPts) {
      const out = { x: ms.nx, z: ms.nz };
      return (
        <>
          {dim("e", ms.extPts[0], ms.extPts[1], out, f(ms.ext!))}
          {dim("i", ms.intPts[0], ms.intPts[1], { x: -ms.nx, z: -ms.nz }, f(ms.int!), sz.inner)}
        </>
      );
    }
    const L = ms.center;
    const mid = { x: (w.a.x + w.b.x) / 2, z: (w.a.z + w.b.z) / 2 };
    const tag = w.espessura / 2 + (sz.sel + 4) / zoom; // do lado oposto às cotas
    return (
      <>
        {dim("c", w.a, w.b, { x: ms.nx, z: ms.nz }, f(L), sz.sel + (w.espessura / 2) * zoom, (w.espessura / 2) * zoom + 6)}
        <Label strong at={[mid.x - ms.nx * tag, w.altura, mid.z - ms.nz * tag]} text={`Esp. ${fmtN(w.espessura)} · Alt. ${fmtN(w.altura)}`} />
      </>
    );
  }
  if (m.kind === "room") {
    const { r, g, box } = m;
    const bb = g.bbox;
    const minPx = Math.min(bb.x1 - bb.x0, bb.z1 - bb.z0) * zoom;
    const small = minPx < SMALL_PX; // cartão sai do cômodo; cotas internas = só largura e comprimento
    const tiny = minPx < TINY_PX; // no máximo 2 textos por dentro
    type D = { key: string; a: Pt; b: Pt; toward: Pt; text: string; off: number; role: 0 | 1 | 2; len: number };
    const ds: D[] = [];
    const up = { x: 0, z: -1 };
    const down = { x: 0, z: 1 };
    const lf = { x: -1, z: 0 };
    const rt = { x: 1, z: 0 };
    if (g.rect || small) {
      const R = g.rect ?? { x: bb.x0, z: bb.z0, l: bb.x1 - bb.x0, c: bb.z1 - bb.z0 };
      const a = { x: R.x, z: R.z };
      ds.push({ key: "it", a, b: { x: R.x + R.l, z: R.z }, toward: down, text: f(R.l), off: place(a, down, sz.inner), role: 0, len: R.l });
      ds.push({ key: "il", a, b: { x: R.x, z: R.z + R.c }, toward: rt, text: f(R.c), off: place(a, rt, sz.inner), role: 0, len: R.c });
    } else {
      // em L / não retangular: uma cota por aresta do piso (lado de dentro)
      g.poly.forEach((p, i) => {
        const q = g.poly[(i + 1) % g.poly.length];
        const len = Math.hypot(q.x - p.x, q.z - p.z);
        if (len < 1) return;
        const n = { x: -(q.z - p.z) / len, z: (q.x - p.x) / len };
        const inward = pointInPoly({ x: (p.x + q.x) / 2 + n.x, z: (p.z + q.z) / 2 + n.z }, g.poly) ? n : { x: -n.x, z: -n.z };
        ds.push({ key: "p" + i, a: p, b: q, toward: inward, text: f(len), off: sz.inner, role: 1, len });
      });
    }
    if (box) {
      const o = place({ x: box.x0, z: box.z0 }, up, sz.sel);
      ds.push({ key: "et", a: { x: box.x0, z: box.z0 }, b: { x: box.x1, z: box.z0 }, toward: up, text: f(box.x1 - box.x0), off: o, role: 2, len: box.x1 - box.x0 });
      ds.push({ key: "el", a: { x: box.x0, z: box.z0 }, b: { x: box.x0, z: box.z1 }, toward: lf, text: f(box.z1 - box.z0), off: place({ x: box.x0, z: box.z0 }, lf, sz.sel), role: 2, len: box.z1 - box.z0 });
    }
    // Cartão do cômodo: fora (acima/abaixo, no lado com espaço) se pequeno; senão no centro, afastado das cotas.
    const title = `${r.nome} (${m2(g.area)} m²)`;
    const sub = g.rect ? `${fmtDim(g.rect.l, unit, false)} x ${fmtDim(g.rect.c, unit)}` : `perímetro ${fmtDim(g.perimeter, unit)}`;
    const cardW = Math.max(title.length * 13 * 0.6, sub.length * 11 * 0.55) + 22;
    const cardH = 48;
    const cx = (bb.x0 + bb.x1) / 2;
    let cardBox: { cx: number; cy: number; w: number; h: number };
    let outside: { at: [number, number, number]; line: [number, number, number][] } | null = null;
    if (small) {
      const top = box?.z0 ?? bb.z0;
      const bot = box?.z1 ?? bb.z1;
      const offUp = place({ x: bb.x0, z: top }, up, sz.sel) + sz.fontB + 14;
      const offDn = place({ x: bb.x0, z: bot }, down, sz.sel) + 12;
      const sy = (z: number) => (z - camera.position.z) * zoom + size.height / 2; // z do mundo -> y de tela
      const roomUp = sy(top) - (offUp + cardH) >= 56; // 56 px: faixa dos botões no topo
      const roomDn = size.height - (sy(bot) + offDn + cardH) >= 8;
      const above = roomUp || !roomDn;
      const cz = above ? top - (offUp + cardH / 2) / zoom : bot + (offDn + cardH / 2) / zoom;
      const lx = bb.x0 + (bb.x1 - bb.x0) * 0.15;
      outside = {
        at: [cx, 3, cz],
        line: above ? [[lx, 3, bb.z0], [lx, 3, cz + cardH / 2 / zoom]] : [[lx, 3, bb.z1], [lx, 3, cz - cardH / 2 / zoom]],
      };
      cardBox = { cx: cx * zoom, cy: cz * zoom, w: cardW, h: cardH };
    } else {
      cardBox = { cx: g.label.x * zoom + sz.inner - 4, cy: g.label.z * zoom + sz.inner - 8, w: cardW, h: cardH };
    }
    // Colisão de textos em px (prioridade: cartão > cota interna maior > menores > externas). Esconde só o texto.
    const boxOfDim = (d: D) => {
      const L = Math.hypot(d.b.x - d.a.x, d.b.z - d.a.z);
      const ux = (d.b.x - d.a.x) / L;
      const uz = (d.b.z - d.a.z) / L;
      let nx = -uz;
      let nz = ux;
      if (nx * d.toward.x + nz * d.toward.z < 0) {
        nx = -nx;
        nz = -nz;
      }
      const w = textPx(d.text, sz.fontB) + 2;
      const h = sz.fontB + 10;
      return {
        cx: ((d.a.x + d.b.x) / 2) * zoom + nx * d.off,
        cy: ((d.a.z + d.b.z) / 2) * zoom + nz * d.off,
        w: Math.abs(ux) * w + Math.abs(uz) * h,
        h: Math.abs(uz) * w + Math.abs(ux) * h,
      };
    };
    const hit = (p: { cx: number; cy: number; w: number; h: number }, q: typeof p) =>
      Math.abs(p.cx - q.cx) * 2 < p.w + q.w + 2 && Math.abs(p.cy - q.cy) * 2 < p.h + q.h + 2;
    const placed = [cardBox];
    const shown = new Set<string>();
    const hide = new Set<string>();
    for (const d of [...ds].sort((p, q) => p.role - q.role || q.len - p.len)) {
      const bx = boxOfDim(d);
      const dup = small && d.role === 0 && shown.has(d.text); // valor igual (ex.: sala quadrada): só um texto
      if ((tiny && d.role === 2) || dup || placed.some((p) => hit(p, bx))) {
        hide.add(d.key);
        continue;
      }
      placed.push(bx);
      if (d.role === 0) shown.add(d.text);
    }
    return (
      <>
        {ds.map((d) => (
          <DimLine key={d.key} a={d.a} b={d.b} off={d.off} toward={d.toward} text={d.text} zoom={zoom} tone="amber" force={d.role !== 1} bold hideText={hide.has(d.key)} />
        ))}
        {outside && (
          <>
            <Line points={outside.line} color="#f59e0b" lineWidth={1.5} raycast={() => null} />
            <Html position={outside.at} center zIndexRange={[20, 0]} style={{ pointerEvents: "none" }}>
              <div data-room-label={r.id} className="whitespace-nowrap rounded border-2 border-amber-500 bg-white px-2 py-1 text-center text-[13px] leading-tight text-gray-900 shadow-md">
                <div className="font-bold">{title}</div>
                <div className="text-[11px] text-gray-700">{sub}</div>
              </div>
            </Html>
          </>
        )}
      </>
    );
  }
  const { sm } = m;
  const { main, subs } = summaryLines(sm);
  const b = sm.box!;
  const y = 3;
  // cartão acima da caixa; se cair na faixa das cotas automáticas do topo da planta, sobe para além delas
  const CARD = 36; // meia altura estimada do cartão (px)
  let cardUp = 40 + CARD / 2; // px acima do topo da seleção
  if (plan && showDims) {
    const bandTop = plan.z0 - (sz.total + sz.fontB + 10) / zoom; // limite externo da faixa das cotas (cm)
    const cardTopZ = b.z0 - (cardUp + CARD) / zoom;
    const cardBotZ = b.z0 - (cardUp - CARD) / zoom;
    if (cardBotZ > bandTop && cardTopZ < plan.z0) cardUp = (b.z0 - bandTop) * zoom + CARD + 6;
  }
  const pts: [number, number, number][] = [
    [b.x0, y, b.z0],
    [b.x1, y, b.z0],
    [b.x1, y, b.z1],
    [b.x0, y, b.z1],
    [b.x0, y, b.z0],
  ];
  return (
    <>
      <Line points={pts} color="#f59e0b" lineWidth={1.5} dashed dashSize={12} gapSize={8} raycast={() => null} />
      <SelLabel at={[(b.x0 + b.x1) / 2, 280, b.z0 - cardUp / zoom]} main={main} subs={subs} />
    </>
  );
}

// Cotas externas automáticas (planta): 4 lados do bounding box das linhas de centro, fileira encadeada + total.
function AutoDims({ polys }: { polys: Map<string, WallPoly> }) {
  const walls = useScene((s) => s.walls);
  const zoom = useScene((s) => s.zoom);
  const unit = useScene((s) => s.unit);
  const sz = DIM_SIZES[useScene((s) => s.dimSize)];
  const cs = useMemo(() => chains(walls), [walls]); // só recalcula quando as paredes mudam
  const box = useMemo(() => outerBox(polys), [polys]);
  const halfT = useMemo(() => Math.max(0, ...walls.map((w) => w.espessura / 2)), [walls]);
  return (
    <>
      {cs.map((c) => {
        const P = (v: number): Pt => (c.axis === "x" ? { x: v, z: c.fixed } : { x: c.fixed, z: v });
        // quebras que não cabem (texto) no zoom atual são agrupadas: o que aparece sempre soma o TOTAL
        const need = (cm: number) => textPx(fmtDim(cm, unit, false), sz.font) + NOFIT;
        const kept = [c.pts[0]];
        const last = c.pts[c.pts.length - 1];
        for (const v of c.pts.slice(1, -1))
          if ((v - kept[kept.length - 1]) * zoom >= need(v - kept[kept.length - 1]) && (last - v) * zoom >= need(last - v)) kept.push(v);
        kept.push(last);
        const segs = kept.length > 2 ? segments({ ...c, pts: kept }) : [];
        // distância (cm) do eixo até a face externa da parede nesse lado (fallback: meia espessura máxima)
        const face = !box
          ? halfT
          : Math.max(0, c.side === "top" ? c.fixed - box.z0 : c.side === "bottom" ? box.z1 - c.fixed : c.side === "left" ? c.fixed - box.x0 : box.x1 - c.fixed);
        const base = face * zoom;
        const lo = c.pts[0];
        const hi = c.pts[c.pts.length - 1];
        return (
          <Fragment key={c.side}>
            {segs.map((sg, i) => (
              <DimLine key={i} a={P(sg.a)} b={P(sg.b)} off={base + sz.row} start={base + 6} toward={c.out} text={fmtDim(sg.cm, unit, false)} zoom={zoom} />
            ))}
            <DimLine
              a={P(lo)}
              b={P(hi)}
              off={base + (segs.length ? sz.total : sz.row)}
              start={base + 6}
              toward={c.out}
              text={fmtDim(totalOf(c), unit)}
              zoom={zoom}
              force
              bold
              strong
            />
          </Fragment>
        );
      })}
    </>
  );
}

// Indicador discreto de item/parede/cômodo travado.
function LockBadge({ at }: { at: [number, number, number] }) {
  return (
    <Html position={at} center zIndexRange={[10, 0]} style={{ pointerEvents: "none" }}>
      <div className="rounded bg-white/90 px-1 text-xs leading-4 text-gray-900 shadow" title="Bloqueado">
        🔒
      </div>
    </Html>
  );
}

const area = (l: number, c: number) => ((l * c) / 10000).toFixed(1);

function RoomMesh({ room }: { room: Room }) {
  const tool = useScene((s) => s.tool);
  const view = useScene((s) => s.view);
  const unit = useScene((s) => s.unit);
  const inner = DIM_SIZES[useScene((s) => s.dimSize)].inner;
  const walls = useScene((s) => s.walls);
  const rooms = useScene((s) => s.rooms);
  const g = roomGeom(room, walls, rooms);
  const shape = useMemo(() => (g ? new Shape(g.poly.map((p) => new Vector2(p.x, -p.z))) : null), [g]);
  const picked = useScene((s) => s.selected.some((x) => x.id === room.id));
  const floor = useSurfaceLook(getMaterial(room));
  // pequeno e selecionado sozinho: o cartão sai para fora do cômodo (SelectionLabels)
  const outsideCard = useScene(
    (s) => !!g && s.selected.length === 1 && s.selected[0].id === room.id && Math.min(g.bbox.x1 - g.bbox.x0, g.bbox.z1 - g.bbox.z0) * s.zoom < SMALL_PX,
  );
  const ob = !g ? roomBox(room, rooms, walls) : null;
  if (!g || !shape) {
    // Cômodo ABERTO (sem face fechada): nunca some sem sinal. Indicador discreto, em alerta, no centro das paredes dele.
    if (!ob || view !== "plan") return null;
    return (
      <Html position={[(ob.x0 + ob.x1) / 2, 2, (ob.z0 + ob.z1) / 2]} center zIndexRange={[10, 0]} style={{ pointerEvents: "none" }}>
        <div
          data-room-label={room.id}
          title="Cômodo aberto: sem região fechada pelas paredes"
          className={`whitespace-nowrap rounded border bg-amber-100 px-2 py-0.5 text-[12px] font-semibold text-amber-900 shadow ${
            picked ? "border-2 border-amber-700" : "border-amber-700/70"
          }`}
        >
          {room.locked ? "🔒 " : ""}
          {room.nome} (aberto)
        </div>
      </Html>
    );
  }
  const { rect, label } = g;
  if (room.hidden && view !== "plan") return null; // piso oculto no 3D (as paredes seguem); na planta continua, mais claro
  return (
    <>
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, 1, 0]}
        renderOrder={1}
        onPointerDown={
          tool !== "select"
            ? undefined
            : (e) => {
                if (e.button !== 0) return;
                press({ id: room.id, kind: "room" }, e, view === "plan");
              }
        }
        raycast={tool !== "select" ? () => null : undefined}
      >
        <shapeGeometry args={[shape]} />
        {/* translúcido e sem depthWrite: o grid (y=0) continua visível por baixo */}
        <meshBasicMaterial key={floor.map ? "tex" : "flat"} map={floor.map} color={floor.color ?? room.pisoCor} transparent opacity={room.hidden ? 0.3 : 0.75} depthWrite={false} side={DoubleSide} />
      </mesh>
      {room.locked && <LockBadge at={[label.x, view === "plan" ? 2 : 10, label.z + (view === "plan" ? 30 : 0)]} />}
      {view === "plan" && !outsideCard && (
        <>
          <Html position={[label.x, 2, label.z]} center zIndexRange={[10, 0]} style={{ pointerEvents: "none" }}>
            <div
              data-room-label={room.id}
              className={`whitespace-nowrap rounded px-2 py-1 text-center text-[13px] leading-tight text-gray-900 ${
                picked ? "border-2 border-amber-500 bg-white shadow-md" : "bg-white/90 shadow"
              }`}
              // selecionado: afasta o rótulo das cotas internas (topo/esquerda) que ficam a `inner` px das faces
              style={picked ? { transform: `translate(${inner - 4}px, ${inner - 8}px)` } : undefined}
            >
              <div className="font-bold">
                {room.nome} ({m2(g.area)} m²)
              </div>
              {room.hidden && <div className="text-[11px] text-gray-600">piso oculto no 3D</div>}
              <div className="text-[11px] text-gray-700">
                {rect ? `${fmtDim(rect.l, unit, false)} x ${fmtDim(rect.c, unit)}` : `perímetro ${fmtDim(g.perimeter, unit)}`}
              </div>
            </div>
          </Html>
        </>
      )}
    </>
  );
}

function Cube({ id, position, locked, hidden, cor, material, size }: { id: string; position: [number, number, number]; locked?: boolean; hidden?: boolean; cor?: string; material?: Material; size?: [number, number, number] }) {
  const [sx, sy, sz] = itemSize({ size });
  const look = useSurfaceLook(getMaterial({ cor, material }), sx);
  const selected = useScene((s) => s.selected.some((x) => x.id === id));
  const tool = useScene((s) => s.tool);
  const [hover, setHover] = useState(false);
  const view = useScene((s) => s.view);
  if (hidden) {
    // fantasma só na planta (selecionável); no 3D não é desenhado nem recebe raycast
    if (view !== "plan") return null;
    const top = position[1] + sy / 2 + 1;
    const [hx, hz] = [sx / 2, sz / 2];
    const pts = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz], [-hx, -hz]].map(([dx, dz]) => [position[0] + dx, top, position[2] + dz] as [number, number, number]);
    return (
      <>
        {locked && <LockBadge at={[position[0], position[1] + sy / 2 + 12, position[2]]} />}
        <mesh
          position={position}
          onPointerDown={tool !== "select" ? undefined : (e) => { if (e.button === 0) press({ id, kind: "item" }, e, true); }}
          raycast={tool !== "select" ? () => null : undefined}
        >
          <boxGeometry args={[sx, sy, sz]} />
          <meshBasicMaterial color={selected ? "#f59e0b" : "#9ca3af"} transparent opacity={selected ? 0.35 : 0.18} depthWrite={false} />
        </mesh>
        <Line points={pts} color={selected ? "#d97706" : "#6b7280"} lineWidth={1.5} dashed dashSize={8} gapSize={6} raycast={() => null} />
      </>
    );
  }
  return (
    <>
    {locked && <LockBadge at={[position[0], position[1] + sy / 2 + 12, position[2]]} />}
    <mesh
      position={position}
      onPointerDown={
        tool !== "select"
          ? undefined
          : (e) => {
              press({ id, kind: "item" }, e, true);
            }
      }
      onPointerOver={() => setHover(true)}
      onPointerOut={() => setHover(false)}
    >
      <boxGeometry args={[sx, sy, sz]} />
      <meshStandardMaterial key={look.map ? "tex" : "flat"} map={look.map} color={look.color ? (selected ? tint(look.color) : hover ? tint(look.color, 0.25, "#60a5fa") : look.color) : selected ? "#f59e0b" : hover ? "#60a5fa" : "#3b82f6"} />
    </mesh>
    </>
  );
}

// Plano de captura: arrasto do cubo, cursor, desenho de paredes.
function Floor() {
  const [preview, setPreview] = useState<Pt | null>(null);
  const [shift, setShift] = useState(false);
  const tool = useScene((s) => s.tool);
  const draft = useScene((s) => s.draft);

  const point = (e: ThreeEvent<PointerEvent | MouseEvent>) =>
    resolvePoint(
      { x: e.point.x, z: e.point.z },
      { from: useScene.getState().draft, shift: e.nativeEvent.shiftKey, magnet: useScene.getState().tool === "wall" },
    );

  const downRef = useRef<{ x: number; y: number } | null>(null);
  const hadDraft = useRef(false);

  const roomPreview = useScene((s) => s.roomDraft);
  const confirmRoom = (a: Pt, b: Pt) => {
    const l = Math.abs(b.x - a.x);
    const c = Math.abs(b.z - a.z);
    const st = useScene.getState();
    if (l > 0 && c > 0) st.addRoom(Math.min(a.x, b.x), Math.min(a.z, b.z), l, c);
    else st.setRoomDraft(null);
  };

  const finish = () => useScene.getState().setDraft(null);

  // Vista mexeu (WASD) com o cursor parado: recalcula cursor e prévia no ponto sob o ponteiro.
  useEffect(() => {
    refreshPreview = () => {
      if (!toWorld || !lastPtr) return;
      const st = useScene.getState();
      const r = toWorld(lastPtr.x, lastPtr.y);
      const p = resolvePoint(r, { from: st.draft, shift: lastPtrShift, magnet: st.tool === "wall" });
      st.setCursor(p);
      if (st.tool === "wall" || st.tool === "room") setPreview(p);
    };
    return () => {
      refreshPreview = null;
    };
  });

  return (
    <>
      <mesh
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, -2, 0]}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          downRef.current = { x: e.nativeEvent.clientX, y: e.nativeEvent.clientY };
          const st = useScene.getState();
          if (st.tool === "room") {
            hadDraft.current = !!st.roomDraft;
            if (!st.roomDraft) st.setRoomDraft(point(e));
          }
        }}
        onPointerUp={(e) => {
          if (e.button !== 0) return;
          const d = downRef.current;
          downRef.current = null;
          // Arrasto (câmera) não é clique: só conta se moveu < 5 px.
          const moved = !!d && Math.hypot(e.nativeEvent.clientX - d.x, e.nativeEvent.clientY - d.y) >= 5;
          const st = useScene.getState();
          if (st.tool === "room" && d) {
            // arrastou: confirma no 2o canto; clicou: o 1o clique já fixou o canto, o 2o confirma
            if (st.roomDraft && (moved || hadDraft.current)) confirmRoom(st.roomDraft, point(e));
            return;
          }
          if (!d || moved) return;
          if (st.tool === "wall") {
            const p = point(e);
            if (st.draft && (st.draft.x !== p.x || st.draft.z !== p.z)) st.addWall(st.draft, p);
            if (!st.draft || st.draft.x !== p.x || st.draft.z !== p.z) st.setDraft(p);
          } else if (!e.nativeEvent.ctrlKey) st.select(null);
        }}
        onDoubleClick={() => useScene.getState().tool === "wall" && finish()}
        onPointerMove={(e) => {
          const st = useScene.getState();
          const p = point(e);
          st.setCursor(p);
          lastPtrShift = e.nativeEvent.shiftKey;
          setShift(e.nativeEvent.shiftKey);
          if (st.tool === "wall" || st.tool === "room") setPreview(p);
          const gd = groupDrag;
          if (gd && gd.snap.shared && !gd.noticed && Math.hypot(e.nativeEvent.clientX - gd.cx, e.nativeEvent.clientY - gd.cy) >= 5) {
            gd.noticed = true;
            st.setNotice(SHARED_MSG);
          }
          if (st.dragging && gd) {
            if (!gd.grab) gd.grab = { x: e.point.x, z: e.point.z };
            if (!gd.moved && Math.hypot(e.nativeEvent.clientX - gd.cx, e.nativeEvent.clientY - gd.cy) >= 5) gd.moved = true;
            if (gd.moved) st.moveGroup(gd.snap, snapTo(e.point.x - gd.grab.x, st.gridSnap), snapTo(e.point.z - gd.grab.z, st.gridSnap));
          }
        }}
      >
        <planeGeometry args={[200000, 200000]} />
        <meshBasicMaterial color="#e5e7eb" polygonOffset polygonOffsetFactor={4} polygonOffsetUnits={4} />
      </mesh>
      {tool === "room" && roomPreview && preview && (
        <>
          <mesh
            rotation={[-Math.PI / 2, 0, 0]}
            position={[(roomPreview.x + preview.x) / 2, 1.5, (roomPreview.z + preview.z) / 2]}
            renderOrder={2}
            raycast={() => null}
          >
            <planeGeometry args={[Math.max(Math.abs(preview.x - roomPreview.x), 0.01), Math.max(Math.abs(preview.z - roomPreview.z), 0.01)]} />
            <meshBasicMaterial color="#2563eb" transparent opacity={0.35} depthWrite={false} />
          </mesh>
          <Label
            strong
            at={[(roomPreview.x + preview.x) / 2, 280, (roomPreview.z + preview.z) / 2]}
            text={`${Math.abs(preview.x - roomPreview.x)} x ${Math.abs(preview.z - roomPreview.z)} cm · ${area(
              Math.abs(preview.x - roomPreview.x),
              Math.abs(preview.z - roomPreview.z),
            )} m²`}
          />
        </>
      )}
      {tool === "wall" && draft && preview && (preview.x !== draft.x || preview.z !== draft.z) && (
        <>
          <WallMesh wall={{ id: "preview", a: draft, b: preview, espessura: 15, altura: 270 }} preview />
          <Label
            strong
            at={[(draft.x + preview.x) / 2, 280, (draft.z + preview.z) / 2]}
            text={`${Math.round(Math.hypot(preview.x - draft.x, preview.z - draft.z))} cm · ${Math.round(
              (Math.atan2(-(preview.z - draft.z), preview.x - draft.x) * 180) / Math.PI,
            )}°${shift ? " (Shift)" : ""}`}
          />
        </>
      )}
    </>
  );
}

type Ctl = { target: Vector3 };

// Registra no store a leitura da câmera atual (direto das refs do three) e a altura do canvas.
function CamBridge() {
  const get = useThree((s) => s.get);
  const h = useThree((s) => s.size.height);
  useEffect(() => {
    registerCam(() => {
      const { camera, controls } = get();
      if ((camera as { isOrthographicCamera?: boolean }).isOrthographicCamera)
        return { cam2d: { x: camera.position.x, z: camera.position.z, zoom: (camera as { zoom: number }).zoom } };
      const t = (controls as unknown as Ctl | null)?.target;
      if (!t) return null;
      const dx = camera.position.x - t.x;
      const dy = camera.position.y - t.y;
      const dz = camera.position.z - t.z;
      const d = Math.hypot(dx, dy, dz);
      if (d < 1e-6) return null;
      return { cam3d: { alvo: { x: t.x, z: t.z }, azimute: Math.atan2(dx, dz), polar: Math.acos(Math.max(-1, Math.min(1, dy / d))), distancia: d } };
    }, h);
    return () => registerCam(null, 0);
  }, [get, h]);
  return null;
}

// Passo das setas por px/cm da vista: >=2 -> 1 cm; >=0.5 -> 5; >=0.15 -> 10; menos -> 50 (Shift = x10).
const stepFor = (px: number) => (px >= 2 ? 1 : px >= 0.5 ? 5 : px >= 0.15 ? 10 : 50);

function ZoomWatch() {
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const controls = useThree((s) => s.controls) as unknown as Ctl | null;
  useFrame(() => {
    const z = (camera as { zoom?: number }).zoom ?? 1;
    const st = useScene.getState();
    const target = st.view === "plan" ? z : 1;
    if (st.zoom !== target) st.setZoom(target);
    let px = z; // planta: px/cm = zoom da ortográfica
    if (!(camera as { isOrthographicCamera?: boolean }).isOrthographicCamera) {
      const dist = Math.max(controls ? camera.position.distanceTo(controls.target) : camera.position.length(), 1);
      px = size.height / (2 * dist * Math.tan(((camera as { fov?: number }).fov ?? 50) * Math.PI / 360));
    }
    const step = stepFor(px);
    if (st.arrowStep !== step) st.setArrowStep(step);
  });
  return null;
}

// WASD: pan contínuo da vista (planta) ou deslocamento horizontal da câmera+alvo (3D).
function Nav() {
  useFrame((state, delta) => {
    const { camera, size } = state;
    const controls = state.controls as unknown as Ctl | null;
    if (!navKeys.size || !controls) return;
    const fx = (navKeys.has("KeyD") ? 1 : 0) - (navKeys.has("KeyA") ? 1 : 0);
    const fy = (navKeys.has("KeyW") ? 1 : 0) - (navKeys.has("KeyS") ? 1 : 0);
    if (!fx && !fy) return;
    const l = Math.hypot(fx, fy);
    const dt = Math.min(delta, 0.1) * (navShift ? 3 : 1);
    const ax = fx / l;
    const ay = fy / l;
    let mx: number;
    let mz: number;
    if ((camera as { isOrthographicCamera?: boolean }).isOrthographicCamera) {
      const speed = (0.5 * size.width) / ((camera as { zoom?: number }).zoom ?? 1); // ~50% da largura visível por s
      mx = ax * speed * dt;
      mz = -ay * speed * dt;
    } else {
      const f = groundFwd?.() ?? { x: 0, z: -1 };
      const speed = 0.6 * camera.position.distanceTo(controls.target); // 60% da distância ao alvo por s
      mx = (f.x * ay - f.z * ax) * speed * dt;
      mz = (f.z * ay + f.x * ax) * speed * dt;
    }
    camera.position.x += mx;
    camera.position.z += mz;
    controls.target.x += mx;
    controls.target.z += mz;
    camera.updateMatrixWorld();
    refreshPreview?.();
  });
  return null;
}

export default function Scene() {
  const walls = useScene((s) => s.walls);
  const rooms = useScene((s) => s.rooms);
  const polys = useMemo(() => wallPolys(walls), [walls]);
  const tool = useScene((s) => s.tool);
  const items = useScene((s) => s.items);
  const dragging = useScene((s) => s.dragging);
  const view = useScene((s) => s.view);
  const gridSnap = useScene((s) => s.gridSnap);
  const showDims = useScene((s) => s.showDims);

  useEffect(() => {
    const stop = () => {
      const gd = groupDrag;
      groupDrag = null;
      // clique simples num item de seleção múltipla: seleciona só ele
      if (gd && !gd.moved && gd.collapse) useScene.getState().select(gd.collapse);
      if (!kbd) useScene.getState().setDragging(false);
    };
    const key = (e: KeyboardEvent) => {
      const st = useScene.getState();
      const typing = ["INPUT", "TEXTAREA", "SELECT"].includes((e.target as HTMLElement)?.tagName);
      navShift = e.shiftKey;
      if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (NAV_CODES.includes(e.code)) navKeys.add(e.code);
        else if (ARROW_CODES.includes(e.code)) {
          e.preventDefault(); // não rola a página
          arrowPress(e.code, e.shiftKey);
          return;
        }
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !typing) {
        const k = e.key.toLowerCase();
        if (k === "z" || k === "y") {
          e.preventDefault();
          if (k === "y" || e.shiftKey) st.redo();
          else st.undo();
          return;
        }
      }
      if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.repeat) {
        const k = e.key.toLowerCase();
        if (k === "v") st.setTool("select");
        else if (k === "p") st.setTool(st.tool === "wall" ? "select" : "wall");
        else if (k === "c") {
          if (st.view === "plan") st.setTool(st.tool === "room" ? "select" : "room");
        } else if (k === "1") st.setView("plan");
        else if (k === "2") st.setView("3d");
        else if (k === "tab") {
          e.preventDefault();
          st.setView(st.view === "plan" ? "3d" : "plan");
        } else if (k === "l") {
          if (st.selected.length) st.toggleLock();
        } else if (k === "h") {
          if (st.selected.length) st.toggleHidden();
        } else if (k === "m") {
          st.toggleDims();
        } else if (k === "f") {
          frameSelection();
        } else if (k === "k") {
          st.cycleDimSize();
        } else if (k === "u") {
          st.toggleUnit();
        } else if (k === "g") {
          const steps = [1, 5, 10, 50];
          st.setGridSnap(steps[(steps.indexOf(st.gridSnap) + 1) % steps.length]);
        }
      }
      if (e.key === "Escape") {
        if (st.draft) st.setDraft(null);
        else if (st.roomDraft) st.setRoomDraft(null);
        else if (st.tool === "wall" || st.tool === "room") st.setTool("select");
        else st.select(null);
      } else if ((e.key === "Delete" || e.key === "Backspace") && !typing) {
        if (st.selected.length) st.removeSelected();
      }
    };
    const keyUp = (e: KeyboardEvent) => {
      navShift = e.shiftKey;
      if (navKeys.delete(e.code) && !navKeys.size) commitCam(); // terminou o WASD
      if (ARROW_CODES.includes(e.code)) {
        arrowsDown.delete(e.code);
        if (!arrowsDown.size) endKbd();
      }
    };
    const ptr = (e: PointerEvent) => {
      lastPtr = (e.target as HTMLElement)?.tagName === "CANVAS" ? { x: e.clientX, y: e.clientY } : null;
    };
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointermove", ptr);
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", keyUp);
    const blur = () => {
      if (navKeys.size) commitCam();
      resetKeys();
    };
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointermove", ptr);
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", keyUp);
      window.removeEventListener("blur", blur);
      resetKeys();
    };
  }, []);

  // trocar de vista: solta teclas presas (nada "anda sozinho")
  useEffect(() => {
    resetKeys();
  }, [view]);

  // câmera inicial de cada vista = estado lembrado (lido ao montar a câmera, antes do 1o frame)
  const init = useMemo(() => {
    const { cam2d, cam3d } = useScene.getState();
    return {
      p2: [cam2d.x, 5000, cam2d.z] as [number, number, number],
      t2: [cam2d.x, 0, cam2d.z] as [number, number, number],
      z2: cam2d.zoom,
      p3: pos3d(cam3d),
      t3: [cam3d.alvo.x, 0, cam3d.alvo.z] as [number, number, number],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  const wrapRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  // Marquee (Ctrl + botão esquerdo, só na planta com select). Captura antes do
  // R3F/OrbitControls, então o pan não se mexe durante o gesto.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const down = (e: PointerEvent) => {
      const st = useScene.getState();
      if (e.button !== 0 || !e.ctrlKey || st.tool !== "select" || st.view !== "plan" || !toWorld) return;
      if ((e.target as HTMLElement).tagName !== "CANVAS") return;
      e.stopPropagation();
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const sx = e.clientX;
      const sy = e.clientY;
      st.setDragging(true);
      const move = (m: PointerEvent) => {
        if (Math.hypot(m.clientX - sx, m.clientY - sy) >= 5)
          setBox({ x0: sx - r.left, y0: sy - r.top, x1: m.clientX - r.left, y1: m.clientY - r.top });
      };
      const up = (u: PointerEvent) => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        setBox(null);
        const s = useScene.getState();
        s.setDragging(false);
        if (!toWorld) return;
        const a = toWorld(sx, sy);
        const b = toWorld(u.clientX, u.clientY);
        if (Math.hypot(u.clientX - sx, u.clientY - sy) < 5) {
          const hit = hitAt(a);
          if (hit) s.toggleSelect(hit);
        } else s.setSelection(inRect(a, b));
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    };
    el.addEventListener("pointerdown", down, true);
    return () => el.removeEventListener("pointerdown", down, true);
  }, []);

  // Clique simples (< 5 px, esquerdo) no cartão do cômodo seleciona o cômodo. O cartão segue com
  // pointer-events none (pan/arrasto passam para o piso/câmera); o clique é detectado pela posição.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    let d: { x: number; y: number } | null = null;
    const down = (e: PointerEvent) => {
      d = e.button === 0 && !e.ctrlKey && (e.target as HTMLElement).tagName === "CANVAS" ? { x: e.clientX, y: e.clientY } : null;
    };
    const up = (e: PointerEvent) => {
      const s = d;
      d = null;
      if (!s || e.button !== 0 || Math.hypot(e.clientX - s.x, e.clientY - s.y) >= 5) return;
      const st = useScene.getState();
      if (st.tool !== "select" || st.view !== "plan") return;
      const cards = Array.from(el.querySelectorAll<HTMLElement>("[data-room-label]"));
      for (let i = cards.length - 1; i >= 0; i--) {
        const r = cards[i].getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
          st.select({ id: cards[i].dataset.roomLabel!, kind: "room" });
          return;
        }
      }
    };
    el.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up);
    return () => {
      el.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up);
    };
  }, []);

  // Botão direito (< 5 px) com parede/cômodo e draft ativo: encerra a cadeia /
  // cancela o retângulo, igual ao 1º Esc. Arrasto com o direito segue sendo pan.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    let rd: { x: number; y: number } | null = null;
    const down = (e: PointerEvent) => {
      rd = e.button === 2 && (e.target as HTMLElement).tagName === "CANVAS" ? { x: e.clientX, y: e.clientY } : null;
      // direito no meio do arrasto do esquerdo (cômodo): cancela já; soltar o esquerdo não cria nada
      const st = useScene.getState();
      if (rd && st.tool === "room" && st.roomDraft && e.buttons & 1) {
        st.setRoomDraft(null);
        rd = null;
      }
    };
    const up = (e: PointerEvent) => {
      if (e.button !== 2 || !rd) return;
      const d = rd;
      rd = null;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) >= 5) return;
      const st = useScene.getState();
      if (st.tool === "wall" && st.draft) st.setDraft(null);
      else if (st.tool === "room" && st.roomDraft) st.setRoomDraft(null);
    };
    const menu = (e: MouseEvent) => {
      const t = useScene.getState().tool;
      if (t === "wall" || t === "room") e.preventDefault();
    };
    el.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up);
    el.addEventListener("contextmenu", menu);
    return () => {
      el.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up);
      el.removeEventListener("contextmenu", menu);
    };
  }, []);

  return (
    <div ref={wrapRef} className="relative h-full w-full">
      <SceneBoundary>
      <Canvas>
        <Bridge />
        <CamBridge />
        <color attach="background" args={["#f3f4f6"]} />
        {view === "plan" ? (
          <OrthographicCamera makeDefault position={init.p2} up={[0, 0, -1]} zoom={init.z2} near={1} far={20000} />
        ) : (
          <PerspectiveCamera makeDefault position={init.p3} fov={FOV} near={10} far={50000} />
        )}
        <ambientLight intensity={0.7} />
        <directionalLight position={[500, 1000, 300]} intensity={1} />
        <Floor />
        <Grid
          position={[0, 0, 0]}
          infiniteGrid
          cellSize={gridSnap < 10 ? 10 : gridSnap}
          sectionSize={100}
          cellColor="#9ca3af"
          sectionColor="#4b5563"
          fadeDistance={view === "plan" ? 100000 : 6000}
          fadeStrength={view === "plan" ? 0 : 1}
          raycast={() => null}
        />
        {rooms.map((r) => (
          <RoomMesh key={r.id} room={r} />
        ))}
        {walls.map((w) => (
          <WallMesh key={w.id} wall={w} poly={polys.get(w.id)} />
        ))}
        {view === "plan" && showDims && <AutoDims polys={polys} />}
        {view === "plan" && <SelectionLabels polys={polys} />}
        {items.map((i) => (
          <Cube key={i.id} {...i} />
        ))}
        <ZoomWatch />
        <Nav />
        {view === "plan" ? (
          <OrbitControls
            key="plan"
            makeDefault
            target={init.t2}
            onEnd={commitCam}
            // sem listenToKeyEvents: as setas ficam livres para mover a seleção
            enabled={!dragging}
            enableRotate={false}
            zoomToCursor
            minZoom={0.05}
            maxZoom={20}
            mouseButtons={{ LEFT: tool === "room" ? (undefined as unknown as MOUSE) : MOUSE.PAN, MIDDLE: MOUSE.PAN, RIGHT: MOUSE.PAN }}
          />
        ) : (
          <OrbitControls
            key="3d"
            makeDefault
            target={init.t3}
            onEnd={commitCam}
            enabled={!dragging}
            minDistance={50}
            maxDistance={20000}
            maxPolarAngle={Math.PI / 2 - 0.05}
            onChange={(e) => {
              // pan: impede o target de descer abaixo do chão
              const c = e?.target as { target: { y: number }; object: { position: { y: number } } } | undefined;
              if (c && c.target.y < 0) {
                c.object.position.y -= c.target.y;
                c.target.y = 0;
              }
            }}
          />
        )}
      </Canvas>
      </SceneBoundary>
      {box && (
        <div
          className="pointer-events-none absolute border border-amber-500 bg-amber-400/20"
          style={{ left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) }}
        />
      )}
      <Ui />
      <AiChat />
    </div>
  );
}
