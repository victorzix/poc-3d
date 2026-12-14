// Cotas externas automáticas (cm). Funções puras, sem React/three.
import type { Pt, Wall } from "@/store/useScene";

export type Unit = "cm" | "m";

// Tamanho das cotas (px de tela, constantes no zoom). font/fontB: texto normal/destaque; row: 1ª fileira a partir da
// face externa; total: linha TOTAL; sel: cotas da seleção a partir da face da peça; inner: cotas internas do cômodo.
export type DimSize = "P" | "M" | "G";
export const DIM_SIZES: Record<DimSize, { font: number; fontB: number; row: number; total: number; sel: number; inner: number }> = {
  P: { font: 11, fontB: 12, row: 40, total: 80, sel: 22, inner: 18 },
  M: { font: 12, fontB: 13, row: 64, total: 124, sel: 34, inner: 28 },
  G: { font: 15, fontB: 16, row: 84, total: 164, sel: 44, inner: 36 },
};

// Caixa externa (faces) de todas as paredes; null sem paredes.
export function outerBox(polys: Map<string, { poly: Pt[] }>): { x0: number; x1: number; z0: number; z1: number } | null {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const { poly } of polys.values()) for (const p of poly) {
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.z < z0) z0 = p.z;
    if (p.z > z1) z1 = p.z;
  }
  return x0 <= x1 ? { x0, x1, z0, z1 } : null;
}

// cm: sem casas (meio cm só quando existe, ex.: 530.5). m: 2 casas; 3 só se o cm tem meio (2.865), para a soma bater.
export function fmtDim(cm: number, unit: Unit, withUnit = true): string {
  const half = Math.abs(cm * 10 - Math.round(cm * 10)) < 1e-6 && Math.abs(cm - Math.round(cm)) > 1e-6;
  const s = unit === "m" ? (cm / 100).toFixed(half ? 3 : 2) : String(Math.round(cm * 10) / 10);
  return withUnit ? `${s} ${unit}` : s;
}

export type Chain = {
  side: "top" | "bottom" | "left" | "right";
  axis: "x" | "z"; // eixo em que a fileira corre
  fixed: number; // coordenada da linha do lado (z para topo/base, x para esquerda/direita)
  pts: number[]; // quebras ordenadas (cm; inclui as duas pontas do lado). >= 2 itens
  out: Pt; // direção para fora da planta
};

const t10 = (v: number) => Math.round(v * 10) / 10;
export const MIN_SEG = 8; // cm: menor trecho da fileira (= tolerância de junção)

// Quebras por lado do bounding box das linhas de centro: pontas de parede (nós/T) cuja linha de centro toca o lado,
// mais as duas pontas do lado. Soma dos trechos = total (telescópica), por construção.
export function chains(walls: Wall[], tol = 8): Chain[] {
  const ws = walls.filter((w) => Math.hypot(w.b.x - w.a.x, w.b.z - w.a.z) > 0);
  if (!ws.length) return [];
  const ends = ws.flatMap((w) => [w.a, w.b]);
  const xs = ends.map((p) => p.x);
  const zs = ends.map((p) => p.z);
  const x0 = Math.min(...xs);
  const x1 = Math.max(...xs);
  const z0 = Math.min(...zs);
  const z1 = Math.max(...zs);
  // Mesmo conjunto de pontos para quebras e total: extremos = lo/hi. Pontos internos a menos de MIN_SEG de um vizinho
  // (ou de um extremo) são agrupados (descartados): trecho curto some sem texto e a soma visível pararia de bater.
  const mk = (side: Chain["side"], axis: "x" | "z", fixed: number, lo: number, hi: number, out: Pt): Chain => {
    const on = ends.filter((p) => Math.abs((axis === "x" ? p.z : p.x) - fixed) <= tol).map((p) => (axis === "x" ? p.x : p.z));
    const L = t10(lo);
    const H = t10(hi);
    const mid = [...new Set(on.map(t10))].filter((v) => v > L && v < H).sort((a, b) => a - b);
    const pts = [L];
    for (const v of mid) if (v - pts[pts.length - 1] >= MIN_SEG && H - v >= MIN_SEG) pts.push(v);
    pts.push(H);
    return { side, axis, fixed, pts, out };
  };
  return [
    mk("top", "x", z0, x0, x1, { x: 0, z: -1 }),
    mk("bottom", "x", z1, x0, x1, { x: 0, z: 1 }),
    mk("left", "z", x0, z0, z1, { x: -1, z: 0 }),
    mk("right", "z", x1, z0, z1, { x: 1, z: 0 }),
  ];
}

// Trechos consecutivos (em décimos de cm inteiros: soma exata) e total.
export function segments(c: Chain): { a: number; b: number; cm: number }[] {
  const out: { a: number; b: number; cm: number }[] = [];
  for (let i = 0; i + 1 < c.pts.length; i++) out.push({ a: c.pts[i], b: c.pts[i + 1], cm: (Math.round(c.pts[i + 1] * 10) - Math.round(c.pts[i] * 10)) / 10 });
  return out;
}
export const totalOf = (c: Chain) => (Math.round(c.pts[c.pts.length - 1] * 10) - Math.round(c.pts[0] * 10)) / 10;
