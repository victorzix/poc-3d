"use client";

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { RepeatWrapping, SRGBColorSpace, TextureLoader, type Texture } from "three";
import { DEFAULT_ESCALA, resolveTextureRef, type Material } from "@/lib/material";

// Cache de texturas por `ref` com contagem de uso: 1 download/decodificação por imagem, mesmo em várias superfícies.
// Cada superfície usa um clone (repeat próprio, compartilha a imagem). Sem uso por 1 s, a textura-base é liberada (dispose).
type Entry = { tex: Texture | null; subs: Set<() => void>; dead: boolean };
const cache = new Map<string, Entry>();
const FALLBACK = "#9ca3af"; // cinza enquanto carrega ou se falhar
const GRACE_MS = 1000;

function acquire(ref: string, cb: () => void): () => void {
  let e = cache.get(ref);
  if (!e) {
    const entry: Entry = { tex: null, subs: new Set(), dead: false };
    e = entry;
    cache.set(ref, entry);
    const url = resolveTextureRef(ref);
    if (url) {
      new TextureLoader().load(
        url,
        (tex) => {
          if (entry.dead) return tex.dispose();
          tex.colorSpace = SRGBColorSpace;
          entry.tex = tex;
          entry.subs.forEach((f) => f());
        },
        undefined,
        () => {}, // falhou: fica sem textura (fallback cinza)
      );
    }
  }
  const entry = e;
  entry.subs.add(cb);
  return () => {
    entry.subs.delete(cb);
    if (entry.subs.size) return;
    setTimeout(() => {
      if (entry.subs.size || cache.get(ref) !== entry) return;
      entry.dead = true;
      entry.tex?.dispose();
      cache.delete(ref);
    }, GRACE_MS);
  };
}

// Aparência pronta para o <material>: `color` (null = usar o padrão da entidade) e `map` (textura ou null).
// `uvSpan` = cm por unidade de UV: 1 para extrude/shape (UV já em cm), lado do cubo para box (UV 0..1 por face).
export function useSurfaceLook(m: Material | null, uvSpan = 1): { color: string | null; map: Texture | null } {
  const ref = m?.tipo === "textura" ? m.ref : null;
  const subscribe = useCallback((cb: () => void) => (ref ? acquire(ref, cb) : () => {}), [ref]);
  const base = useSyncExternalStore(subscribe, () => (ref ? (cache.get(ref)?.tex ?? null) : null), () => null);
  const escala = m?.tipo === "textura" ? (m.escala ?? DEFAULT_ESCALA) : 1;
  const rotacao = m?.tipo === "textura" ? (m.rotacao ?? 0) : 0;
  const map = useMemo(() => {
    if (!base) return null;
    const t = base.clone();
    t.wrapS = t.wrapT = RepeatWrapping;
    t.colorSpace = SRGBColorSpace;
    t.repeat.set(uvSpan / escala, uvSpan / escala);
    t.rotation = (rotacao * Math.PI) / 180;
    t.anisotropy = 4;
    t.needsUpdate = true;
    return t;
  }, [base, escala, rotacao, uvSpan]);
  useEffect(() => () => map?.dispose(), [map]);
  if (!m) return { color: null, map: null };
  if (m.tipo === "cor") return { color: m.cor, map: null };
  return map ? { color: m.cor ?? "#ffffff", map } : { color: FALLBACK, map: null };
}
