"use client";

import { useEffect, useRef, useState } from "react";
import { getSceneContext } from "@/lib/ai-context";
import { useScene } from "@/store/useScene";
import type { ActionResult, ChatResponse } from "@/lib/ai/types";

// results = resultado de cada ação aplicada na cena (feito ou falhou, com o motivo); debug = route/intent/decisão (colapsável).
type Msg = { id: number; role: "user" | "ai"; text: string; results?: ActionResult[]; route?: string; debug?: ChatResponse["debug"] };

const HISTORY = 30; // mensagens enviadas ao backend

let nextId = 1;

export default function AiChat() {
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [debugErro, setDebugErro] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [msgs, busy, error, open]);
  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const call = async (history: Msg[]) => {
    setBusy(true);
    setError("");
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: ac.signal,
        body: JSON.stringify({
          context: getSceneContext(),
          messages: history.slice(-HISTORY).map((m) => ({ role: m.role, text: m.text })),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setDebugErro(typeof data?.debugErro === "string" ? data.debugErro : "");
        throw new Error(data?.error || `Erro ${res.status} no servidor.`);
      }
      const r = data as ChatResponse;
      // Ações são dados do servidor; quem altera a cena é o store (revalida ids e medidas; o lote é 1 passo de undo).
      const results = Array.isArray(r.actions) && r.actions.length ? useScene.getState().applyAiActions(r.actions) : undefined;
      setMsgs((p) => [...p, { id: nextId++, role: "ai", text: r.text ?? "", results, route: r.route, debug: r.debug }]);
    } catch (e) {
      if (!ac.signal.aborted) setError(e instanceof Error ? e.message : "Falha de rede.");
    } finally {
      setBusy(false);
    }
  };

  const send = () => {
    const text = input.trim();
    if (!text || busy) return;
    const next = [...msgs, { id: nextId++, role: "user" as const, text }];
    setMsgs(next);
    setInput("");
    void call(next);
  };
  const retry = () => {
    if (!busy && msgs.length) void call(msgs);
  };

  const field = "rounded border border-gray-300 bg-white px-2 py-1 text-sm text-gray-900";

  return (
    <div
      className="absolute bottom-3 right-3 z-30 flex flex-col items-end gap-2"
      // o chat não pode disparar atalhos do app (inclui foco em botões)
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
    >
      {open && (
        <div className="flex h-[28rem] w-80 flex-col rounded-lg border border-gray-300 bg-white text-gray-900 shadow-xl">
          <div className="flex items-center justify-between border-b border-gray-200 p-2">
            <span className="text-xs text-gray-500">Modelo definido no servidor</span>
            <button className="text-sm text-gray-600 hover:text-gray-900" onClick={() => setMsgs([])} title="Limpar conversa">Limpar</button>
          </div>
          <div className="flex-1 space-y-2 overflow-y-auto p-2 text-sm">
            {!msgs.length && <p className="text-gray-500">Converse com a IA.</p>}
            {msgs.map((m) => (
              <div key={m.id} className={m.role === "user" ? "text-right" : ""}>
                <div className={`inline-block max-w-[90%] whitespace-pre-wrap break-words rounded-lg px-2 py-1 text-left ${m.role === "user" ? "bg-blue-100 text-gray-900" : "bg-gray-100 text-gray-900"}`}>
                  {m.text}
                  {m.results && (
                    <ul className="mt-1 space-y-0.5 border-t border-gray-300 pt-1 text-xs font-medium">
                      {m.results.map((x, i) => (
                        <li key={i} className={x.ok ? "text-green-800" : "text-red-800"}>
                          {x.ok ? x.texto : `Não consegui: ${x.motivo}`}
                        </li>
                      ))}
                      {m.results.some((x) => x.ok) && <li className="font-normal text-gray-600">Ctrl+Z desfaz as alterações.</li>}
                    </ul>
                  )}
                  {m.route && (
                    <details className="mt-1 text-xs text-gray-600">
                      <summary className="cursor-pointer">ver detalhes ({m.route})</summary>
                      <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all rounded bg-white p-1 text-[10px]">{JSON.stringify(m.debug ?? {}, null, 1)}</pre>
                    </details>
                  )}
                </div>
              </div>
            ))}
            {busy && <p className="text-gray-500">Pensando...</p>}
            {error && (
              <div className="rounded border border-red-300 bg-red-50 p-2 text-red-800">
                <p>{error}</p>
                {debugErro && <p className="mt-1 break-all text-[10px] text-red-700">dev: {debugErro}</p>}
                <button className="mt-1 rounded border border-red-300 bg-white px-2 py-0.5 text-red-800 hover:bg-red-100" onClick={retry}>Tentar de novo</button>
              </div>
            )}
            <div ref={endRef} />
          </div>
          <div className="flex gap-2 border-t border-gray-200 p-2">
            <textarea
              className={`${field} flex-1 resize-none`}
              rows={2}
              placeholder="Mensagem (Enter envia, Shift+Enter quebra linha)"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <button className="rounded bg-blue-600 px-3 text-sm text-white disabled:opacity-50" disabled={busy || !input.trim()} onClick={send}>Enviar</button>
          </div>
        </div>
      )}
      <button className="rounded-full bg-blue-600 px-4 py-2 text-sm text-white shadow-lg hover:bg-blue-700" onClick={() => setOpen((o) => !o)}>
        {open ? "Fechar IA" : "IA"}
      </button>
    </div>
  );
}
