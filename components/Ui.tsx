"use client";

import { useEffect, useMemo, useState } from "react";
import { canMerge, fmtN, m2, roomGeom, roomWalls, wallPolys, wallRooms } from "@/lib/planar";
import { parallelInfo, type Anchor, type RoomAnchor } from "@/lib/stretch";
import { frameSelection } from "@/lib/frame";
import { summarize, summaryLines } from "@/lib/measure";
import { getMaterial } from "@/lib/material";
import { ColorPicker } from "./ColorPicker";
import { hiddenCount, hiddenState, itemSize, lockState, sceneJson, useScene, wallLength } from "@/store/useScene";

// Paleta simples de cores para paredes/itens (mesmo padrão dos pisos). Cadeado não impede alterar a aparência.
const CORES = [
  { nome: "Branco", cor: "#f5f5f4" },
  { nome: "Cinza", cor: "#9ca3af" },
  { nome: "Preto", cor: "#262626" },
  { nome: "Vermelho", cor: "#c0392b" },
  { nome: "Laranja", cor: "#e67e22" },
  { nome: "Amarelo", cor: "#f1c40f" },
  { nome: "Verde", cor: "#27ae60" },
  { nome: "Azul petróleo", cor: "#1f6f78" },
  { nome: "Azul", cor: "#2980b9" },
  { nome: "Roxo", cor: "#8e44ad" },
  { nome: "Rosa", cor: "#e84393" },
  { nome: "Bege", cor: "#e8d8b9" },
];

// Seletor de material da seleção. Hoje só cores lisas.
// FUTURO: aqui entra o seletor de texturas (biblioteca/upload) chamando setMaterial({ tipo: "textura", ref, escala }).
// cor lisa atual (textura = nenhuma cor)
const curCor = (e: Parameters<typeof getMaterial>[0]) => {
  const m = getMaterial(e);
  return m?.tipo === "cor" ? m.cor : null;
};

// Cor da seleção atual: uma cor, "misto" (materiais diferentes) ou nenhuma/textura.
function MaterialPicker() {
  const setMaterial = useScene((s) => s.setMaterial);
  const setDragging = useScene((s) => s.setDragging);
  const cur = useScene((s) => {
    const all = [...s.items, ...s.walls, ...s.rooms];
    const keys = s.selected.map((x) => {
      const e = all.find((o) => o.id === x.id);
      return e ? (curCor(e) ?? "") : "";
    });
    return keys.length && keys.every((k) => k === keys[0]) ? keys[0] : keys.length ? "\0mixed" : "";
  });
  return (
    <ColorPicker
      value={cur && cur !== "\0mixed" ? cur : null}
      mixed={cur === "\0mixed"}
      swatches={CORES}
      onApply={(cor) => setMaterial({ tipo: "cor", cor })}
      onRemove={() => setMaterial(null)}
      onInteractionStart={() => setDragging(true)}
      onInteractionEnd={() => setDragging(false)}
    />
  );
}

const btn = (on: boolean) =>
  `rounded px-3 py-1.5 text-sm font-medium shadow ${on ? "bg-blue-600 text-white" : "bg-white text-neutral-900 hover:bg-neutral-100"}`;

// Campo numérico: aplica com Enter/blur; inválido (ou fora de min/max) volta ao valor anterior.
// value null = valores diferentes ("misto"). decimals: aceita 1 casa (área).
function Num({
  label, value, onCommit, disabled, min = 1, max, unit = "cm", decimals, hint,
}: {
  label: string; value: number | null; onCommit: (n: number) => void; disabled?: boolean; hint?: string;
  min?: number; max?: number; unit?: string; decimals?: boolean;
}) {
  const [v, setV] = useState(0);
  const shown = value === null ? "" : String(value);
  const commit = (el: HTMLInputElement) => {
    const raw = el.value.trim();
    const n = decimals ? Math.round(Number(raw) * 10) / 10 : Math.round(Number(raw));
    const ok = raw !== "" && Number.isFinite(n) && n >= min && (max === undefined || n <= max);
    if (ok && n !== value) onCommit(n);
    else el.value = shown;
    setV((x) => x + 1); // reaplica o valor real do store (ex.: área depois do arredondamento)
  };
  return (
    <label className="flex items-center justify-between gap-2 text-sm text-neutral-800">
      {label}
      <span>
        <input
          key={`${shown}|${v}`}
          type="number"
          min={min}
          step={decimals ? 0.1 : 1}
          defaultValue={shown}
          placeholder={value === null ? "misto" : undefined}
          disabled={disabled}
          title={disabled ? (hint ?? "Item bloqueado") : undefined}
          className="w-24 rounded border border-neutral-400 bg-white px-2 py-1 text-right text-neutral-900 disabled:cursor-not-allowed disabled:bg-neutral-200 disabled:text-neutral-600"
          onBlur={(e) => commit(e.currentTarget)}
          onKeyDown={(e) => e.key === "Enter" && commit(e.currentTarget)}
        />{" "}
        {unit}
      </span>
    </label>
  );
}

// Cadeado da seleção (1 ou vários): alterna todos; "parcial" quando há mistura.
function LockButton() {
  const st = useScene(lockState);
  const toggleLock = useScene((s) => s.toggleLock);
  const all = st === "all";
  return (
    <button
      className={`flex w-full items-center justify-center gap-2 rounded border py-1.5 text-sm font-medium ${
        all ? "border-amber-500 bg-amber-100 text-neutral-900" : "border-neutral-400 bg-white text-neutral-900 hover:bg-neutral-100"
      }`}
      title={all ? "Desbloquear (L)" : "Bloquear movimento (L)"}
      aria-pressed={all}
      onClick={toggleLock}
    >
      <span aria-hidden>{all ? "🔒" : st === "mixed" ? "🔐" : "🔓"}</span>
      {all ? "Bloqueado" : st === "mixed" ? "Parcial (clique p/ bloquear todos)" : "Bloquear movimento"}
    </button>
  );
}

// Olho da seleção (1 ou vários): oculta/mostra no 3D. Riscado = oculto; "parcial" quando há mistura.
// Só aparência: cadeado não impede, geometria/medidas/cômodo não mudam. Na planta o oculto vira fantasma.
function EyeIcon({ off }: { off: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
      {off && <path d="M3 3l18 18" />}
    </svg>
  );
}
function HideButton({ label }: { label?: string }) {
  const st = useScene(hiddenState);
  const toggleHidden = useScene((s) => s.toggleHidden);
  const all = st === "all";
  const text = label ?? "";
  return (
    <button
      className={`flex w-full items-center justify-center gap-2 rounded border py-1.5 text-sm font-medium ${
        all ? "border-neutral-600 bg-neutral-200 text-neutral-900" : "border-neutral-400 bg-white text-neutral-900 hover:bg-neutral-100"
      }`}
      title={all ? "Mostrar (H)" : "Ocultar no 3D (H)"}
      aria-pressed={all}
      onClick={toggleHidden}
    >
      <EyeIcon off={all} />
      {all ? (text ? "Piso oculto: mostrar" : "Oculto: mostrar") : st === "mixed" ? "Parcial (clique p/ ocultar todos)" : `Ocultar ${text}no 3D`}
    </button>
  );
}

function FrameButton() {
  return (
    <button
      className="w-full rounded border border-neutral-400 bg-white py-1.5 text-sm font-medium text-neutral-900 hover:bg-neutral-100"
      title="Atalho: F. Centraliza a câmera na seleção"
      onClick={frameSelection}
    >
      Enquadrar (F)
    </button>
  );
}

const ATALHOS: [string, string][] = [
  ["V", "Selecionar"],
  ["P", "Desenhar parede (liga/desliga)"],
  ["C", "Criar cômodo (só na planta; liga/desliga)"],
  ["1 / 2", "Vista Planta / 3D"],
  ["Tab", "Alterna Planta e 3D"],
  ["L", "Bloqueia/desbloqueia o movimento da seleção"],
  ["H", "Oculta/mostra a seleção no 3D (some do 3D, continua existindo; na planta fica tracejada)"],
  ["F", "Enquadra a seleção (planta: centro + zoom; 3D: alvo + distância)"],
  ["M", "Liga/desliga as cotas externas automáticas (planta); a seleção sempre mostra as suas"],
  ["K", "Tamanho das cotas: P → M → G (fonte e afastamento)"],
  ["U", "Unidade das cotas: cm <-> m (campos do painel seguem em cm)"],
  ["G", "Snap 1 → 5 → 10 → 50 cm"],
  ["Esc", "Cancela / volta para Selecionar / limpa seleção"],
  ["Delete / Backspace", "Remove a seleção"],
  ["Ctrl+Z", "Desfazer"],
  ["Ctrl+Shift+Z / Ctrl+Y", "Refazer"],
  ["Ctrl + arrastar", "Seleção múltipla (planta)"],
  ["W A S D", "Navega: planta move a vista; 3D avança/recua e desloca de lado (contínuo)"],
  ["Shift + WASD", "Navegação 3x mais rápida (velocidade escala com o zoom)"],
  ["Setas", "Movem a seleção (planta: direção da tela; 3D: eixo mais alinhado à câmera). Travados não movem"],
  ["Shift + Setas", "Passo x10. Passo base por zoom: perto 1 cm, médio 5, longe 10, muito longe 50 (sem snap do grid)"],
  ["Shift", "Trava ângulo 0/45/90 ao desenhar parede"],
  ["Botão direito", "Encerra a cadeia de paredes"],
  ["?", "Abre/fecha esta ajuda"],
];

export default function Ui() {
  const [help, setHelp] = useState(false);
  const [paste, setPaste] = useState<string | null>(null); // texto do JSON colado (null = fechado)
  const [pasteErr, setPasteErr] = useState("");
  const notice = useScene((s) => s.notice);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => useScene.getState().setNotice(null), 2500);
    return () => clearTimeout(t);
  }, [notice]);
  const copyScene = async () => {
    const txt = sceneJson();
    try {
      await navigator.clipboard.writeText(txt);
    } catch {
      const ta = document.createElement("textarea"); // fallback sem permissão de clipboard
      ta.value = txt;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    useScene.getState().setNotice("Copiado");
  };
  const loadPasted = () => {
    let raw: unknown;
    try {
      raw = JSON.parse(paste ?? "");
    } catch {
      setPasteErr("JSON inválido (não foi possível ler)");
      return;
    }
    const err = useScene.getState().loadScene(raw);
    if (err) setPasteErr(err);
    else {
      setPaste(null);
      setPasteErr("");
      useScene.getState().setNotice("Cena carregada");
    }
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (e.key === "Escape" && help) {
        e.stopImmediatePropagation();
        setHelp(false);
      } else if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey && !["INPUT", "TEXTAREA", "SELECT"].includes(tag)) {
        setHelp((h) => !h);
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [help]);
  const view = useScene((s) => s.view);
  const tool = useScene((s) => s.tool);
  const gridSnap = useScene((s) => s.gridSnap);
  const showDims = useScene((s) => s.showDims);
  const unit = useScene((s) => s.unit);
  const dimSize = useScene((s) => s.dimSize);
  const zoom = useScene((s) => s.zoom);
  const cursor = useScene((s) => s.cursor);
  const arrowStep = useScene((s) => s.arrowStep);
  const canUndo = useScene((s) => s.canUndo);
  const canRedo = useScene((s) => s.canRedo);
  const nHidden = useScene(hiddenCount);
  const count = useScene((s) => s.selected.length);
  const wall = useScene((s) => (s.selected.length === 1 ? s.walls.find((w) => w.id === s.selected[0].id) : undefined));
  const room = useScene((s) => (s.selected.length === 1 ? s.rooms.find((r) => r.id === s.selected[0].id) : undefined));
  const item = useScene((s) => (s.selected.length === 1 ? s.items.find((i) => i.id === s.selected[0].id) : undefined));
  const walls = useScene((s) => s.walls);
  const sel = useScene((s) => s.selected);
  const allItems = useScene((s) => s.items);
  const allRooms = useScene((s) => s.rooms);
  const multi = useMemo(
    () => (sel.length > 1 ? summaryLines(summarize(sel, allItems, walls, allRooms, wallPolys(walls))) : null),
    [sel, allItems, walls, allRooms],
  );
  // união de 2 paredes: só com a seleção sendo exatamente 2 paredes
  const merge = useMemo(() => {
    if (sel.length !== 2 || sel.some((x) => x.kind !== "wall")) return null;
    const wa = walls.find((w) => w.id === sel[0].id);
    const wb = walls.find((w) => w.id === sel[1].id);
    return wa && wb ? { ids: [wa.id, wb.id] as const, res: canMerge(wa, wb) } : null;
  }, [sel, walls]);
  // alongar paredes paralelas juntas: seleção só de paredes (2+) e paralelas
  const [anchor, setAnchor] = useState<Anchor>("start");
  const [ra, setRa] = useState<RoomAnchor>({ h: "l", v: "t" }); // âncora da edição de medidas do cômodo
  const par = useMemo(
    () => (sel.length > 1 && sel.every((x) => x.kind === "wall") ? parallelInfo(walls, sel.map((x) => x.id)) : null),
    [sel, walls],
  );
  const g = room ? roomGeom(room, walls, allRooms) : null;
  // Paredes do cômodo por GEOMETRIA (fronteira do piso + vínculo roomId). Compartilhada = cerca 2+ cômodos.
  const mineIds = room ? new Set(roomWalls(room, allRooms, walls)) : new Set<string>();
  const mine = walls.filter((w) => mineIds.has(w.id));
  const sharedN = room ? mine.filter((w) => wallRooms(w.id, allRooms, walls).length > 1).length : 0;
  const excl = room ? mine.filter((w) => wallRooms(w.id, allRooms, walls).length < 2) : [];
  const locked = !!room?.locked || mine.some((w) => w.locked);
  const uni = (f: (w: (typeof walls)[number]) => number) => (excl.length && excl.every((w) => f(w) === f(excl[0])) ? f(excl[0]) : null);
  const altura = uni((w) => w.altura);
  const esp = uni((w) => w.espessura);
  const rect4 = g?.rect ?? null; // piso retangular (paredes compartilhadas ou extras: o motor de stretch aplica)
  const rc = rect4 && sharedN === 0 && mine.length === 4 ? rect4 : null; // 4 paredes exclusivas: reconstrução direta
  const { toggleDims, toggleUnit, cycleDimSize, setView, setTool, setGridSnap, updateWall, removeWall, updateRoom, editRoom, removeRoom, removeSelected, mergeWalls, stretchSelected, setItemSize, undo, redo } = useScene.getState();

  const wallOwners = wall ? wallRooms(wall.id, allRooms, walls).map((id) => allRooms.find((r) => r.id === id)?.nome ?? id) : [];
  const len = wall ? Math.round(wallLength(wall)) : 0;
  const setLength = (n: number) => {
    if (!wall || len === 0) return;
    const dx = (wall.b.x - wall.a.x) / len;
    const dz = (wall.b.z - wall.a.z) / len;
    updateWall(wall.id, { b: { x: Math.round(wall.a.x + dx * n), z: Math.round(wall.a.z + dz * n) } });
  };

  return (
    <>
      <div className="absolute left-3 top-3 flex flex-wrap items-center gap-2">
        <button className={btn(view === "plan")} title="Atalho: 1 (Tab alterna)" onClick={() => setView("plan")}>Planta (1)</button>
        <button className={btn(view === "3d")} title="Atalho: 2 (Tab alterna)" onClick={() => setView("3d")}>3D (2)</button>
        <button className={btn(tool === "select")} title="Atalho: V" onClick={() => setTool("select")}>Selecionar (V)</button>
        <button className={btn(tool === "wall")} title="Atalho: P" onClick={() => setTool(tool === "wall" ? "select" : "wall")}>
          Desenhar parede (P)
        </button>
        <button
          className={`${btn(tool === "room")} disabled:cursor-not-allowed disabled:opacity-50`}
          disabled={view !== "plan"}
          title={view !== "plan" ? "Use a planta para criar cômodos" : "Atalho: C"}
          onClick={() => setTool(tool === "room" ? "select" : "room")}
        >
          Criar cômodo (C)
        </button>
        <button className={`${btn(false)} disabled:cursor-not-allowed disabled:opacity-50`} disabled={!canUndo} title="Ctrl+Z" onClick={undo}>
          Desfazer
        </button>
        <button className={`${btn(false)} disabled:cursor-not-allowed disabled:opacity-50`} disabled={!canRedo} title="Ctrl+Shift+Z / Ctrl+Y" onClick={redo}>
          Refazer
        </button>
        <select
          className="rounded bg-white px-2 py-1.5 text-sm text-neutral-900 shadow"
          value={gridSnap}
          title="Atalho: G (alterna)"
          onChange={(e) => setGridSnap(Number(e.target.value))}
        >
          {[1, 5, 10, 50].map((n) => (
            <option key={n} value={n}>Snap {n} cm (G)</option>
          ))}
        </select>
        <button className={btn(showDims)} title="Atalho: M. Cotas externas automáticas (planta); a seleção sempre mostra as suas" aria-pressed={showDims} onClick={toggleDims}>
          Cotas (M)
        </button>
        <button className={btn(false)} title="Atalho: K. Tamanho das cotas: P, M ou G (cicla)" onClick={cycleDimSize}>
          Cotas: {dimSize} (K)
        </button>
        <button className={btn(false)} title="Atalho: U. Alterna a unidade das cotas (cm / m)" onClick={toggleUnit}>
          Unidade: {unit} (U)
        </button>
        {nHidden > 0 && (
          <button className={`${btn(false)} flex items-center gap-1.5`} title="Reexibe tudo que está oculto (1 passo de undo)" onClick={() => useScene.getState().showAll()}>
            <EyeIcon off={false} />
            Mostrar tudo ({nHidden} {nHidden === 1 ? "oculto" : "ocultos"})
          </button>
        )}
        <button className={btn(help)} title="Atalho: ?" onClick={() => setHelp((h) => !h)}>Atalhos (?)</button>
        {tool === "room" && (
          <span className="rounded bg-white/90 px-2 py-1 text-xs text-neutral-900 shadow">
            Arraste (ou clique 2 cantos) p/ definir o vão interno, Esc cancela. Pan: botão direito/meio
          </span>
        )}
        {tool === "wall" && (
          <span className="rounded bg-white/90 px-2 py-1 text-xs text-neutral-900 shadow">
            Clique p/ fixar, Shift trava 0/45/90, duplo clique ou Esc encerra
          </span>
        )}
      </div>

      {help && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setHelp(false)}>
          <div className="w-96 max-w-[90vw] rounded bg-white p-4 text-neutral-900 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-semibold">Atalhos de teclado</span>
              <button className="rounded px-2 text-neutral-900 hover:bg-neutral-100" aria-label="Fechar" onClick={() => setHelp(false)}>✕</button>
            </div>
            <ul className="space-y-1 text-sm">
              {ATALHOS.map(([k, d]) => (
                <li key={k} className="flex gap-2">
                  <kbd className="min-w-24 shrink-0 rounded border border-neutral-400 bg-neutral-100 px-1.5 text-xs leading-5 text-neutral-900">{k}</kbd>
                  <span>{d}</span>
                </li>
              ))}
            </ul>
            <div className="mt-3 flex flex-wrap gap-2 border-t border-neutral-200 pt-3">
              <button className={btn(false)} title="Remove paredes sobrepostas, cômodos que disputam a mesma face e cômodos fantasma (sem piso) (1 passo de undo)" onClick={() => useScene.getState().limparDuplicatas()}>
                Limpar duplicatas
              </button>
              <button className={btn(false)} title="Une pontas de paredes que quase coincidem (até 8 cm) num ponto exato, corrigindo medidas quebradas. Não move parede travada (1 passo de undo)" onClick={() => useScene.getState().alinharPontas()}>
                Alinhar pontas
              </button>
              <button className={btn(false)} title="Copia o estado salvo (itens, paredes, cômodos...) como JSON" onClick={copyScene}>
                Copiar cena (JSON)
              </button>
              <button className={btn(false)} title="Carrega uma cena a partir de JSON (1 passo de undo)" onClick={() => { setPaste(""); setPasteErr(""); setHelp(false); }}>
                Colar cena (JSON)
              </button>
            </div>
          </div>
        </div>
      )}

      {paste !== null && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/40" onClick={() => setPaste(null)}>
          <div className="w-[32rem] max-w-[90vw] space-y-2 rounded bg-white p-4 text-neutral-900 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="text-sm font-semibold">Colar cena (JSON)</div>
            <textarea
              className="h-64 w-full rounded border border-neutral-400 p-2 font-mono text-xs"
              autoFocus onKeyDown={(e) => { if (e.key === "Escape") setPaste(null); }}
              value={paste}
              placeholder="Cole aqui o JSON copiado por 'Copiar cena (JSON)'"
              onChange={(e) => { setPaste(e.target.value); setPasteErr(""); }}
            />
            {pasteErr && <div className="text-xs text-red-700">{pasteErr}</div>}
            <div className="flex justify-end gap-2">
              <button className={btn(false)} onClick={() => setPaste(null)}>Cancelar</button>
              <button className={btn(true)} onClick={loadPasted}>Carregar</button>
            </div>
          </div>
        </div>
      )}

      {notice && (
        <div className="pointer-events-none absolute bottom-3 left-1/2 z-50 -translate-x-1/2 rounded bg-neutral-900 px-3 py-1.5 text-sm text-white shadow" role="status">
          {notice.text}
        </div>
      )}

      <div className="pointer-events-none absolute bottom-3 left-3 space-y-1 text-xs text-neutral-900">
        {view === "plan" && (
          <div className="w-fit rounded bg-white/90 px-2 py-1 shadow">
            <div className="h-2 border-x-2 border-b-2 border-neutral-900" style={{ width: 100 * zoom }} />
            100 cm
          </div>
        )}
        <div className="rounded bg-white/90 px-2 py-1 font-mono text-neutral-900 shadow">
          {cursor ? `x ${cursor.x} cm, z ${cursor.z} cm` : "x -, z -"}
        </div>
        <div className="rounded bg-white/90 px-2 py-1 font-mono text-neutral-900 shadow">
          Setas: {arrowStep} cm | Shift: {arrowStep * 10} cm
        </div>
      </div>

      {count > 1 && (
        <div className="absolute right-3 top-3 w-64 space-y-3 rounded bg-white p-3 text-neutral-900 shadow">
          <div className="text-sm font-semibold text-neutral-900">{count} itens selecionados</div>
          {multi && (
            <div className="space-y-0.5 text-xs text-neutral-800">
              {multi.subs.map((t) => (
                <div key={t}>{t}</div>
              ))}
            </div>
          )}
          {merge && (
            <div className="space-y-1">
              <button
                className="w-full rounded border border-neutral-400 bg-white py-1.5 text-sm font-medium text-neutral-900 hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-50"
                disabled={!merge.res.ok}
                onClick={() => mergeWalls(merge.ids[0], merge.ids[1])}
              >
                Unir em uma parede
              </button>
              <div className="text-xs text-neutral-800">
                {merge.res.ok
                  ? `resultado: ${fmtN(merge.res.length)} cm${merge.res.gap > 0.05 ? ` · vão de ${fmtN(merge.res.gap)} cm será preenchido` : ""}`
                  : merge.res.reason}
              </div>
            </div>
          )}
          {par && (
            <div className="space-y-1.5 border-t border-neutral-200 pt-2">
              <Num label="Comprimento" min={10} max={99999} value={par.common} onCommit={(n) => stretchSelected(n, anchor)} />
              <div className="flex gap-1" role="group" aria-label="Âncora">
                {(["start", "center", "end"] as const).map((a) => (
                  <button
                    key={a}
                    aria-pressed={anchor === a}
                    className={`flex-1 rounded border px-1 py-1 text-xs ${anchor === a ? "border-blue-600 bg-blue-600 text-white" : "border-neutral-400 bg-white text-neutral-900 hover:bg-neutral-100"}`}
                    onClick={() => setAnchor(a)}
                  >
                    {a === "center" ? "Centro" : par.axis === "h" ? (a === "start" ? "Esquerda" : "Direita") : par.axis === "v" ? (a === "start" ? "Topo" : "Base") : a === "start" ? "Início" : "Fim"}
                  </button>
                ))}
              </div>
              <div className="text-xs text-neutral-700">Mantém a ponta escolhida. Paredes e cômodos colados acompanham.</div>
            </div>
          )}
          <MaterialPicker />
          <HideButton />
          <LockButton />
          <FrameButton />
          <button className="w-full rounded bg-red-600 py-1.5 text-sm text-white" onClick={removeSelected}>
            Remover (Delete)
          </button>
        </div>
      )}

      {item && (
        <div className="absolute right-3 top-3 w-64 space-y-3 rounded bg-white p-3 text-neutral-900 shadow">
          <div className="text-sm font-semibold text-neutral-900">Item selecionado</div>
          <Num label="Largura" min={10} max={5000} disabled={!!item.locked} value={itemSize(item)[0]} onCommit={(n) => setItemSize(item.id, { x: n })} />
          <Num label="Profundidade" min={10} max={5000} disabled={!!item.locked} value={itemSize(item)[2]} onCommit={(n) => setItemSize(item.id, { z: n })} />
          <Num label="Altura" min={10} max={5000} disabled={!!item.locked} value={itemSize(item)[1]} onCommit={(n) => setItemSize(item.id, { y: n })} />
          <MaterialPicker />
          <HideButton />
          <LockButton />
          <FrameButton />
          <button className="w-full rounded bg-red-600 py-1.5 text-sm text-white" onClick={removeSelected}>
            Remover (Delete)
          </button>
        </div>
      )}

      {room && (
        <div className="absolute right-3 top-3 w-64 space-y-3 rounded bg-white p-3 text-neutral-900 shadow">
          <div className="text-sm font-semibold text-neutral-900">Cômodo</div>
          <input
            key={room.nome}
            defaultValue={room.nome}
            className="w-full rounded border border-neutral-400 bg-white px-2 py-1 text-neutral-900"
            onBlur={(e) => updateRoom(room.id, { nome: e.currentTarget.value.trim() || room.nome })}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
          />
          <LockButton />
          <HideButton label="piso " />
          <button
            className="w-full rounded border border-neutral-400 bg-white py-1.5 text-sm font-medium text-neutral-900 hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={!excl.length}
            title="Oculta/mostra no 3D as paredes só deste cômodo (as compartilhadas não mudam). Nada é apagado: piso, área e cotas continuam"
            onClick={() => useScene.getState().toggleRoomWalls(room.id)}
          >
            {excl.length > 0 && excl.every((w) => w.hidden) ? "Mostrar paredes do cômodo" : "Ocultar paredes do cômodo"}
          </button>
          {sharedN > 0 && <div className="text-xs text-neutral-700">As {sharedN} parede(s) compartilhada(s) não mudam: selecione-as e use o olho.</div>}
          <FrameButton />
          {locked && <div className="text-xs font-medium text-amber-800">Item bloqueado: destrave para editar medidas</div>}
          {rect4 ? (
            <>
              <Num label="Área" unit="m²" decimals min={0.1} disabled={locked} value={Number(m2(g!.area))} onCommit={(a) => editRoom(room.id, { c: Math.max(10, Math.round((a * 10000) / rect4.l)) }, ra)} />
              <Num label="Largura" min={10} max={99999} disabled={locked} value={rect4.l} onCommit={(n) => n > (esp ?? 0) && editRoom(room.id, { l: n }, ra)} />
              <Num label="Comprimento" min={10} max={99999} disabled={locked} value={rect4.c} onCommit={(n) => n > (esp ?? 0) && editRoom(room.id, { c: n }, ra)} />
              <Num label="Altura paredes" min={10} max={10000} disabled={locked || !excl.length} value={altura} onCommit={(n) => editRoom(room.id, { h: n })} />
              <Num label="Espessura paredes" min={1} max={rc ? Math.ceil(Math.min(rc.l, rc.c)) - 1 : 200} disabled={locked || !excl.length} value={esp} onCommit={(n) => editRoom(room.id, { t: n })} />
              <div className="space-y-1">
                <div className="text-xs font-medium text-neutral-800">Lado que fica parado</div>
                {([["h", [["l", "Esq"], ["c", "Centro"], ["r", "Dir"]]], ["v", [["t", "Topo"], ["c", "Centro"], ["b", "Base"]]]] as const).map(([axis, opts]) => (
                  <div key={axis} className="flex gap-1">
                    {opts.map(([val, label]) => (
                      <button key={val} className={`${btn((ra[axis] as string) === val)} flex-1 !px-1 !py-0.5 text-xs`} onClick={() => setRa({ ...ra, [axis]: val })}>
                        {label}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
              {g && !g.exact && (
                <div className="text-xs font-medium text-amber-800">
                  Pontas das paredes desalinhadas por poucos cm (piso levemente torto): medidas aproximadas. Se a edição falhar, use Alinhar pontas no painel ?
                </div>
              )}
              <div className="text-xs text-neutral-700">
                {rc
                  ? "Medidas internas (vão). Área mantém a largura e ajusta o comprimento. O lado escolhido fica parado; alterar reposiciona as 4 paredes e sobrescreve ajustes manuais."
                  : `Paredes compartilhadas (${sharedN}): o lado escolhido fica parado; as paredes coladas acompanham (podem deformar o cômodo vizinho). Se não der, aparece um aviso e nada muda.`}
              </div>
            </>
          ) : g ? (
            <div className="space-y-1 text-sm text-neutral-800">
              <div>Área: {m2(g.area)} m²</div>
              <div>Perímetro interno: {fmtN(g.perimeter)} cm</div>
              <Num label="Largura" disabled hint={g.why ?? undefined} value={Math.round(g.bbox.x1 - g.bbox.x0)} onCommit={() => {}} />
              <Num label="Comprimento" disabled hint={g.why ?? undefined} value={Math.round(g.bbox.z1 - g.bbox.z0)} onCommit={() => {}} />
              <div className="text-xs font-medium text-amber-800">Edição de medidas indisponível: {g.why}.</div>
            </div>
          ) : (
            <div className="text-xs text-neutral-700">Cômodo aberto: sem região fechada pelas paredes, sem piso.</div>
          )}
          {!rect4 && mine.length > 0 && (
            <>
              <Num label="Altura paredes" min={10} max={10000} disabled={locked || !excl.length} value={altura} onCommit={(n) => editRoom(room.id, { h: n })} />
              <Num label="Espessura paredes" min={1} max={200} disabled={locked || !excl.length} value={esp} onCommit={(n) => editRoom(room.id, { t: n })} />
              {sharedN > 0 && <div className="text-xs text-neutral-700">Paredes compartilhadas com outro cômodo ({sharedN}): altura e espessura valem só para as exclusivas.</div>}
            </>
          )}
          <MaterialPicker />
          {sharedN > 0 && <div className="text-xs text-neutral-700">Remover mantém as {sharedN} parede(s) compartilhada(s); só as exclusivas saem.</div>}
          <button className="w-full rounded bg-red-600 py-1.5 text-sm text-white" onClick={() => removeRoom(room.id)}>
            Remover (Delete)
          </button>
        </div>
      )}

      {wall && (
        <div className="absolute right-3 top-3 w-64 space-y-3 rounded bg-white p-3 text-neutral-900 shadow">
          <div className="text-sm font-semibold text-neutral-900">Parede</div>
          {wallOwners.length > 0 && <div className="text-xs text-neutral-800">Pertence a: {wallOwners.join(", ")}</div>}
          <HideButton />
          <LockButton />
          <FrameButton />
          <Num label="Comprimento" disabled={!!wall.locked} value={len} onCommit={setLength} />
          <Num label="Espessura" value={wall.espessura} onCommit={(n) => updateWall(wall.id, { espessura: n })} />
          <Num label="Altura" value={wall.altura} onCommit={(n) => updateWall(wall.id, { altura: n })} />
          <MaterialPicker />
          <button className="w-full rounded bg-red-600 py-1.5 text-sm text-white" onClick={() => removeWall(wall.id)}>
            Remover (Delete)
          </button>
        </div>
      )}
    </>
  );
}
