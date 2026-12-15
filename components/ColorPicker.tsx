"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { createPortal } from "react-dom";
import { hexToHsv, hexToRgb, hsvToHex, parseChannel, parseHex, rgbToHex, type Hsv } from "@/lib/color-math";

const RECENT_KEY = "td.recentColors";
const MAX_RECENT = 8;
const W = 232;

function loadRecent(): string[] {
  try {
    const a = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === "string" && parseHex(x) === x).slice(0, MAX_RECENT) : [];
  } catch {
    return [];
  }
}
function pushRecent(hex: string): string[] {
  const next = [hex, ...loadRecent().filter((c) => c !== hex)].slice(0, MAX_RECENT);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {}
  return next;
}

const fieldCls = "w-full rounded border border-neutral-400 bg-white px-1.5 py-1 text-xs text-neutral-900";
const smallBtn = "rounded border border-neutral-400 bg-white px-2 py-1 text-xs text-neutral-900 hover:bg-neutral-100";

// Campo de texto que aplica com Enter/blur; inválido volta ao valor atual.
function Field({ label, value, onCommit, className }: { label: string; value: string; onCommit: (raw: string) => boolean; className?: string }) {
  const [v, setV] = useState(0);
  const commit = (el: HTMLInputElement) => {
    if (!onCommit(el.value)) el.value = value;
    setV((x) => x + 1);
  };
  return (
    <label className={`block text-[10px] font-medium text-neutral-700 ${className ?? ""}`}>
      {label}
      <input
        key={`${value}|${v}`}
        defaultValue={value}
        spellCheck={false}
        className={fieldCls}
        onBlur={(e) => commit(e.currentTarget)}
        onKeyDown={(e) => e.key === "Enter" && commit(e.currentTarget)}
      />
    </label>
  );
}

// Área arrastável: devolve posição normalizada (0-1) com captura de ponteiro.
function Track({ className, style, onStart, onChange, onEnd, children }: {
  className: string; style: React.CSSProperties; onStart: () => void; onChange: (x: number, y: number) => void; onEnd: () => void; children: React.ReactNode;
}) {
  const pos = (e: RPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    onChange(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)));
  };
  return (
    <div
      className={className}
      style={style}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        onStart();
        pos(e);
      }}
      onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && pos(e)}
      onPointerUp={() => onEnd()}
      onPointerCancel={() => onEnd()}
    >
      {children}
    </div>
  );
}

type Props = {
  value: string | null; // cor atual (#rrggbb) ou null (sem cor / textura)
  mixed?: boolean; // seleção com materiais diferentes
  swatches: { nome: string; cor: string }[];
  onApply: (hex: string) => void; // aplica (prévia ou definitivo)
  onRemove: () => void;
  onInteractionStart: () => void; // início de arrasto (agrupa 1 passo de undo)
  onInteractionEnd: () => void;
};

export function ColorPicker({ value, mixed, swatches, onApply, onRemove, onInteractionStart, onInteractionEnd }: Props) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value ?? "#ffffff"));
  const [recent, setRecent] = useState<string[]>([]);
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const active = useRef(false);
  const endRef = useRef(onInteractionEnd);
  const hsvRef = useRef(hsv);
  useEffect(() => {
    endRef.current = onInteractionEnd;
    hsvRef.current = hsv;
  });

  const hex = hsvToHex(hsv);
  const rgb = hexToRgb(hex);

  // sincroniza com mudanças externas (undo, troca de seleção); durante arrasto o valor já é o nosso
  const [prevValue, setPrevValue] = useState(value);
  if (value !== prevValue) {
    setPrevValue(value);
    if (value && value !== hsvToHex(hsv)) setHsv(hexToHsv(value));
  }

  const place = useCallback(() => {
    const b = btnRef.current?.getBoundingClientRect();
    if (!b) return;
    const h = popRef.current?.offsetHeight ?? 340;
    const left = b.left - W - 8 >= 8 ? b.left - W - 8 : Math.min(Math.max(8, b.left), window.innerWidth - W - 8);
    const top = Math.min(Math.max(8, b.top), Math.max(8, window.innerHeight - h - 8));
    setPos({ left, top });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (popRef.current?.contains(t) || btnRef.current?.contains(t)) return;
      setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key, true);
    };
  }, [open]);

  // nunca deixa o "dragging" do store preso (ex.: desmontou no meio do arrasto)
  useEffect(
    () => () => {
      if (active.current) {
        active.current = false;
        endRef.current();
      }
    },
    [],
  );

  const begin = () => {
    if (active.current) return;
    active.current = true;
    onInteractionStart();
  };
  const finish = () => {
    if (!active.current) return;
    active.current = false;
    onInteractionEnd();
    setRecent(pushRecent(hsvToHex(hsvRef.current)));
  };
  const change = (apply: (x: number, y: number) => Hsv) => (x: number, y: number) => {
    const next = apply(x, y);
    hsvRef.current = next;
    setHsv(next);
    onApply(hsvToHex(next));
  };

  // valor digitado (hex/RGB): 1 aplicação = 1 passo de undo
  const applyHex = (h: string) => {
    setHsv(hexToHsv(h));
    onApply(h);
    setRecent(pushRecent(h));
  };
  const channel = (k: "r" | "g" | "b") => ({
    label: k.toUpperCase(),
    value: String(rgb[k]),
    onCommit: (raw: string) => {
      const n = parseChannel(raw);
      if (n === null) return false;
      if (n !== rgb[k]) applyHex(rgbToHex({ ...rgb, [k]: n }));
      return true;
    },
  });

  const shown = mixed ? null : value;
  const hueColor = `hsl(${hsv.h}, 100%, 50%)`;

  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium text-neutral-800">Cor</div>
      <button
        ref={btnRef}
        aria-expanded={open}
        onClick={() => {
          if (!open) setRecent(loadRecent());
          setOpen((o) => !o);
        }}
        className="flex w-full items-center gap-2 rounded border border-neutral-400 bg-white px-2 py-1 text-left text-xs text-neutral-900 hover:bg-neutral-100"
      >
        <span
          className="h-5 w-5 shrink-0 rounded border border-neutral-400"
          style={shown ? { background: shown } : { background: "repeating-conic-gradient(#d4d4d4 0% 25%, #fff 0% 50%) 50% / 8px 8px" }}
        />
        <span className="flex-1">{mixed ? "misto" : value ? value : "sem cor"}</span>
        <span aria-hidden>▾</span>
      </button>
      {open &&
        createPortal(
          <div
            ref={popRef}
            role="dialog"
            aria-label="Seletor de cor"
            style={{ left: pos?.left ?? -9999, top: pos?.top ?? 0, width: W }}
            className="fixed z-50 space-y-2 rounded bg-white p-3 text-neutral-900 shadow-lg ring-1 ring-neutral-300"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
            onKeyUp={(e) => e.stopPropagation()}
          >
            <Track
              className="relative h-36 w-full cursor-crosshair touch-none rounded"
              style={{ background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, ${hueColor})` }}
              onStart={() => begin()}
              onChange={(x, y) => change((a, b) => ({ h: hsv.h, s: a, v: 1 - b }))(x, y)}
              onEnd={() => finish()}
            >
              <span
                className="pointer-events-none absolute h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow ring-1 ring-black/50"
                style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }}
              />
            </Track>
            <Track
              className="relative h-3 w-full cursor-pointer touch-none rounded"
              style={{ background: "linear-gradient(to right, #f00, #ff0, #0f0, #0ff, #00f, #f0f, #f00)" }}
              onStart={() => begin()}
              onChange={(x, y) => change((a) => ({ h: a * 360, s: hsv.s, v: hsv.v }))(x, y)}
              onEnd={() => finish()}
            >
              <span
                className="pointer-events-none absolute top-1/2 h-4 w-2 -translate-x-1/2 -translate-y-1/2 rounded-sm border-2 border-white shadow ring-1 ring-black/50"
                style={{ left: `${(hsv.h / 360) * 100}%` }}
              />
            </Track>
            <div className="flex items-end gap-2">
              <span className="h-7 w-7 shrink-0 rounded border border-neutral-400" style={{ background: hex }} />
              <Field
                label="HEX"
                value={hex}
                className="flex-1"
                onCommit={(raw) => {
                  const h = parseHex(raw);
                  if (!h) return false;
                  if (h !== hex || mixed || !value) applyHex(h);
                  return true;
                }}
              />
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <Field {...channel("r")} />
              <Field {...channel("g")} />
              <Field {...channel("b")} />
            </div>
            {recent.length > 0 && (
              <div>
                <div className="mb-1 text-[10px] font-medium text-neutral-700">Recentes</div>
                <div className="flex flex-wrap gap-1">
                  {recent.map((c) => (
                    <button key={c} title={c} aria-label={c} onClick={() => applyHex(c)} className="h-5 w-5 rounded border border-neutral-400" style={{ background: c }} />
                  ))}
                </div>
              </div>
            )}
            <div>
              <div className="mb-1 text-[10px] font-medium text-neutral-700">Atalhos</div>
              <div className="flex flex-wrap gap-1">
                {swatches.map((p) => (
                  <button key={p.cor} title={p.nome} aria-label={p.nome} onClick={() => applyHex(p.cor)} className="h-5 w-5 rounded border border-neutral-400" style={{ background: p.cor }} />
                ))}
              </div>
            </div>
            <button className={smallBtn} onClick={onRemove}>
              Remover cor
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}
