// Câmera lembrada entre as vistas (cm). Sem React/three: só conta de enquadramento.
export type Cam2d = { x: number; z: number; zoom: number }; // centro do mundo visível + zoom (px/cm)
export type Cam3d = { alvo: { x: number; z: number }; azimute: number; polar: number; distancia: number };

export const FOV = 50;
export const ZOOM_MIN = 0.05;
export const ZOOM_MAX = 20;
export const DIST_MIN = 50;
export const DIST_MAX = 20000;
export const POLAR_MAX = Math.PI / 2 - 0.05;
export const POLAR_MIN = 0.01;

const TAN = Math.tan((FOV * Math.PI) / 360);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

export const DEFAULT_CAM2D: Cam2d = { x: 0, z: 0, zoom: 0.5 };
// equivale ao padrão antigo: câmera em (600, 600, 600) olhando para a origem
export const DEFAULT_CAM3D: Cam3d = {
  alvo: { x: 0, z: 0 },
  azimute: Math.PI / 4,
  polar: Math.acos(600 / Math.hypot(600, 600, 600)),
  distancia: Math.hypot(600, 600, 600),
};

const fin = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
export function validCam2d(c: unknown): Cam2d | null {
  const o = c as Cam2d | undefined;
  return o && fin(o.x) && fin(o.z) && fin(o.zoom) && o.zoom > 0
    ? { x: o.x, z: o.z, zoom: clamp(o.zoom, ZOOM_MIN, ZOOM_MAX) }
    : null;
}
export function validCam3d(c: unknown): Cam3d | null {
  const o = c as Cam3d | undefined;
  return o && o.alvo && fin(o.alvo.x) && fin(o.alvo.z) && fin(o.azimute) && fin(o.polar) && fin(o.distancia) && o.distancia > 0
    ? {
        alvo: { x: o.alvo.x, z: o.alvo.z },
        azimute: o.azimute,
        polar: clamp(o.polar, POLAR_MIN, POLAR_MAX),
        distancia: clamp(o.distancia, DIST_MIN, DIST_MAX),
      }
    : null;
}

// h = altura do canvas em px. Mesma largura de mundo visível: planta = w/zoom; 3D = 2*dist*tan(fov/2)*(w/h).
export function planTo3d(c2: Cam2d, c3: Cam3d, h: number): Cam3d {
  return {
    alvo: { x: c2.x, z: c2.z },
    azimute: c3.azimute,
    polar: clamp(c3.polar, POLAR_MIN, POLAR_MAX),
    distancia: clamp(h / (2 * c2.zoom * TAN), DIST_MIN, DIST_MAX),
  };
}
export function d3ToPlan(c3: Cam3d, h: number): Cam2d {
  return { x: c3.alvo.x, z: c3.alvo.z, zoom: clamp(h / (2 * c3.distancia * TAN), ZOOM_MIN, ZOOM_MAX) };
}

// posição da câmera 3D (mesma convenção do Spherical do three: theta = atan2(x, z), phi = acos(y/r))
export function pos3d(c: Cam3d): [number, number, number] {
  const s = Math.sin(c.polar);
  return [c.alvo.x + c.distancia * s * Math.sin(c.azimute), c.distancia * Math.cos(c.polar), c.alvo.z + c.distancia * s * Math.cos(c.azimute)];
}
