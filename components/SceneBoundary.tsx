"use client";

import { Component, type ReactNode } from "react";

// Rede de segurança do POC: se a cena lançar erro, mostra botões em vez de tela branca.
export default class SceneBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    console.error("Erro na cena:", error);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="absolute inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-gray-100 p-4 text-center text-sm text-gray-900">
        <div className="font-semibold">A cena travou: {this.state.error.message}</div>
        <div className="flex gap-2">
          <button className="rounded bg-blue-600 px-3 py-1.5 text-white" onClick={() => this.setState({ error: null })}>
            Recarregar cena
          </button>
          <button
            className="rounded bg-red-600 px-3 py-1.5 text-white"
            onClick={() => {
              localStorage.removeItem("td-scene");
              location.reload();
            }}
          >
            Limpar dados salvos e recarregar
          </button>
        </div>
      </div>
    );
  }
}
