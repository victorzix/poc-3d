"use client";

import { useMemo } from "react";
import { Html, Line } from "@react-three/drei";
import { useScene, type Pt } from "@/store/useScene";
import { DIM_SIZES } from "@/lib/dims";

export const DIM_GRAY = "#475569"; // azul-acinzentado: distinto das paredes e dos rótulos de cômodo
export const DIM_AMBER = "#92400e";
const Y = 300; // acima das paredes na planta (depthTest desligado de qualquer forma)
const GAP = 6; // vão padrão da linha de chamada perto do ponto medido (px)
const DASH = 4; // tracejado da chamada (px de tela)
const DASH_GAP = 3;
const OVER = 4; // excesso da linha de chamada além da linha de cota (px)
const TICK = 7; // tick 45°: 7 px para cada lado do ponto (px)
export const NOFIT = 6; // folga mínima do texto no trecho (px)
// largura estimada do texto (px): ~0.62 da fonte por caractere + padding 2x4 e borda
export const textPx = (t: string, font: number) => t.length * font * 0.62 + 10;

type Props = {
  a: Pt;
  b: Pt;
  off: number; // px de tela entre a medida e a linha de cota
  toward?: Pt; // lado do deslocamento (vetor qualquer); sem ele: esquerda de a->b (x,z)
  text: string;
  zoom: number; // px por cm (planta)
  tone?: "gray" | "amber";
  force?: boolean; // mostra o texto mesmo se não couber
  bold?: boolean; // total / cota da seleção: fonte maior e peso 700
  strong?: boolean; // linha TOTAL: traço mais forte
  hideText?: boolean; // esconde só o texto (colisão de rótulos); linha e ticks ficam
  start?: number; // px (a partir de a/b, no sentido do deslocamento) onde a linha de chamada começa; padrão GAP
};

// Cota arquitetônica: linha paralela a A-B, chamadas, ticks 45° e texto centrado. Tudo em px constantes na tela;
// pointer-events none (Line sem raycast, Html sem eventos).
export default function DimLine({ a, b, off, toward, text, zoom, tone = "gray", force, bold, strong, hideText, start = GAP }: Props) {
  const sz = DIM_SIZES[useScene((s) => s.dimSize)];
  const font = bold ? sz.fontB : sz.font;
  const color = tone === "amber" ? DIM_AMBER : DIM_GRAY;
  const g = useMemo(() => {
    const L = Math.hypot(b.x - a.x, b.z - a.z);
    if (!(L > 0) || !(zoom > 0)) return null;
    const d = { x: (b.x - a.x) / L, z: (b.z - a.z) / L };
    let n = { x: -d.z, z: d.x };
    if (toward && n.x * toward.x + n.z * toward.z < 0) n = { x: -n.x, z: -n.z };
    const k = 1 / zoom; // cm por px
    const P = (p: Pt, o: number, t = 0): [number, number, number] => [p.x + (n.x * o + d.x * t) * k, Y, p.z + (n.z * o + d.z * t) * k];
    const tk = (p: Pt): [number, number, number][] => {
      // diagonal a 45° entre d e n
      const s = TICK / Math.SQRT2;
      return [P(p, off - s, -s), P(p, off + s, s)];
    };
    const main = [P(a, off, 0), P(b, off, 0)]; // linha de cota
    const ticks = [...tk(a), ...tk(b)];
    const callouts = off + OVER > start ? [P(a, start), P(a, off + OVER), P(b, start), P(b, off + OVER)] : [];
    let ang = (Math.atan2(d.z, d.x) * 180) / Math.PI; // planta: x à direita, z para baixo
    if (ang > 89.9) ang -= 180;
    else if (ang <= -90) ang += 180;
    const mid = P({ x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }, off);
    return { main, ticks, callouts, ang, mid, px: L * zoom };
  }, [a, b, off, toward, zoom, start]);
  if (!g) return null;
  const show = !hideText && !!text && (force || g.px >= textPx(text, font) + NOFIT);
  return (
    <>
      {g.callouts.length > 0 && (
        <Line points={g.callouts} segments dashed dashSize={DASH / zoom} gapSize={DASH_GAP / zoom} color={color} lineWidth={1} transparent opacity={tone === "amber" ? 0.5 : 0.35} depthTest={false} renderOrder={30} raycast={() => null} />
      )}
      <Line points={g.main} segments color={color} lineWidth={strong ? 1.5 : 1} transparent opacity={strong ? 0.9 : 0.75} depthTest={false} renderOrder={31} raycast={() => null} />
      <Line points={g.ticks} segments color={color} lineWidth={strong ? 1.5 : 1} transparent opacity={0.9} depthTest={false} renderOrder={31} raycast={() => null} />
      {show && (
        <Html position={g.mid} center zIndexRange={[15, 0]} style={{ pointerEvents: "none" }}>
          <div
            className="whitespace-nowrap rounded-sm"
            style={{
              transform: `rotate(${g.ang}deg)`,
              color,
              background: "#fff",
              border: "1px solid rgba(17,24,39,0.25)",
              padding: "2px 4px",
              fontSize: font,
              lineHeight: `${font + 2}px`,
              fontWeight: bold ? 700 : 600,
              pointerEvents: "none",
            }}
          >
            {text}
          </div>
        </Html>
      )}
    </>
  );
}
