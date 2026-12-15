// Conversões de cor puras (sem React) usadas pelo seletor de cor.
export type Rgb = { r: number; g: number; b: number };
export type Hsv = { h: number; s: number; v: number }; // h 0-360, s/v 0-1

const clamp = (n: number, a: number, b: number) => Math.min(b, Math.max(a, n));

// Aceita "#rgb", "#rrggbb", com ou sem "#". Devolve "#rrggbb" minúsculo ou null.
export function parseHex(raw: string): string | null {
  const t = raw.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{3}$/.test(t)) return "#" + t.split("").map((c) => c + c).join("").toLowerCase();
  if (/^[0-9a-fA-F]{6}$/.test(t)) return "#" + t.toLowerCase();
  return null;
}

// Canal 0-255 inteiro; vazio/inválido/fora da faixa = null.
export function parseChannel(raw: string): number | null {
  const t = raw.trim();
  if (!/^\d{1,3}$/.test(t)) return null;
  const n = Number(t);
  return n >= 0 && n <= 255 ? n : null;
}

export function hexToRgb(hex: string): Rgb {
  const h = parseHex(hex) ?? "#000000";
  return { r: parseInt(h.slice(1, 3), 16), g: parseInt(h.slice(3, 5), 16), b: parseInt(h.slice(5, 7), 16) };
}

export function rgbToHex({ r, g, b }: Rgb): string {
  const x = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, "0");
  return "#" + x(r) + x(g) + x(b);
}

export function rgbToHsv({ r, g, b }: Rgb): Hsv {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), d = max - Math.min(R, G, B);
  let h = 0;
  if (d) {
    if (max === R) h = ((G - B) / d) % 6;
    else if (max === G) h = (B - R) / d + 2;
    else h = (R - G) / d + 4;
    h = (h * 60 + 360) % 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}

export function hsvToRgb({ h, s, v }: Hsv): Rgb {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255;
  };
  return { r: Math.round(f(5)), g: Math.round(f(3)), b: Math.round(f(1)) };
}

export const hsvToHex = (c: Hsv) => rgbToHex(hsvToRgb(c));
export const hexToHsv = (hex: string) => rgbToHsv(hexToRgb(hex));
