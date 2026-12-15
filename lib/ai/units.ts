// Unidades de medida ditas pelo usuário. O interpretador (LLM) converte tudo para cm; aqui há uma rede de segurança
// determinística: extrai as medidas COM unidade do texto e corrige valores que o modelo esqueceu de converter.
// Regra para número SEM unidade ("3 de largura"): < 50 = metros, senão cm (o modelo deve avisar "considerei 3 m").

const NUM = "(\\d+(?:[.,]\\d+)?)";
const toNum = (s: string) => Number(s.replace(",", "."));

// Medidas com unidade explícita, em cm: "3m", "2,8 m", "3 metros", "280 cm", "meio metro", "2m80", "1 metro e meio".
export function parseLengthsCm(text: string): number[] {
  let t = text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const out: number[] = [];
  const take = (re: RegExp, f: (m: RegExpMatchArray) => number) => {
    t = t.replace(re, (...args) => {
      const m = args.slice(0, -2) as unknown as RegExpMatchArray;
      const v = f(m);
      if (Number.isFinite(v)) out.push(v);
      return " ";
    });
  };
  take(/\bmeio metro\b/g, () => 50);
  take(new RegExp(`\\b${NUM}\\s*(?:metros?|mts?|m)\\s*e\\s*meio\\b`, "g"), (m) => toNum(m[1]) * 100 + 50);
  take(new RegExp(`\\b(\\d+)\\s*m\\s*(\\d{1,2})\\b(?!\\s*(?:cm|m|metros?))`, "g"), (m) => Number(m[1]) * 100 + Number(m[2].length === 1 ? m[2] + "0" : m[2]));
  take(new RegExp(`\\b${NUM}\\s*(?:centimetros?|cms?)(?![a-z])`, "g"), (m) => toNum(m[1]));
  take(new RegExp(`\\b${NUM}\\s*(?:metros?|mts?|m)(?![a-z0-9\\u00b2])`, "g"), (m) => toNum(m[1]) * 100);
  return out.map((v) => Math.round(v * 100) / 100);
}

type Dims = Record<string, unknown>;
const FIELDS = ["largura", "comprimento", "altura", "espessura"] as const;
const LABELS: Record<string, (typeof FIELDS)[number]> = { largura: "largura", comprimento: "comprimento", profundidade: "comprimento", altura: "altura", espessura: "espessura" };
// Campos que cada tipo de alvo aceita (espelha RESIZE_FIELDS em actions.ts, sem area).
const ALLOWED: Record<string, readonly string[]> = { room: FIELDS, wall: ["comprimento", "altura", "espessura"], item: ["largura", "comprimento", "altura"] };

const MEAS = "(\\d+(?:[.,]\\d+)?)\\s*(metros?|mts?|m|centimetros?|cms?)?(?![a-z0-9\u00b2])";
const toCm = (n: string, unit?: string) => {
  const v = toNum(n);
  const u = unit?.startsWith("c") ? "cm" : unit ? "m" : v < 50 ? "m" : "cm"; // sem unidade: < 50 = metros
  return Math.round(v * (u === "m" ? 100 : 1) * 100) / 100;
};

// Medidas ROTULADAS pelo usuário ("3m de largura", "comprimento de 2,8 m", "80 cm de largura", "1 metro de altura").
// Só serve para completar o que o modelo esqueceu; nunca sobrescreve.
export function labeledMeasures(text: string): Partial<Record<(typeof FIELDS)[number], number>> {
  const t = text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const out: Partial<Record<(typeof FIELDS)[number], number>> = {};
  const L = "(largura|comprimento|profundidade|altura|espessura)";
  for (const m of t.matchAll(new RegExp(`${MEAS}\\s*(?:de\\s+)?${L}\\b`, "g"))) out[LABELS[m[3]]] ??= toCm(m[1], m[2]);
  for (const m of t.matchAll(new RegExp(`\\b${L}\\s*(?:de|=|:|para|com)?\\s*${MEAS}`, "g"))) out[LABELS[m[1]]] ??= toCm(m[2], m[3]);
  return out;
}

// Corrige, nas ações "redimensionar" ainda cruas (vindas do LLM), valores que parecem metros não convertidos:
// - v*100 bate com uma medida dita pelo usuário (ex.: disse "3m", modelo mandou 3) -> usa a medida;
// - v < 10 e o número aparece no texto sem unidade (ex.: "3 de largura") -> metros (v*100).
// Não mexe em valores que já batem com uma medida do texto nem em valores >= 10 (o servidor valida o intervalo depois).
export function fixUnits(raw: unknown, userText: string): unknown {
  if (!Array.isArray(raw)) return raw;
  const measures = parseLengthsCm(userText);
  const plain = userText.replace(/,/g, ".");
  const labeled = labeledMeasures(userText);
  return raw.map((a) => {
    if (!a || typeof a !== "object" || (a as Dims).type !== "redimensionar") return a;
    const o: Dims = { ...(a as Dims) };
    // completa medidas que o usuário rotulou e o modelo esqueceu (só com 1 alvo e campo permitido para o tipo)
    const kind = (o.alvo as { kind?: string } | undefined)?.kind;
    if (kind && ALLOWED[kind] && !Array.isArray(o.alvos)) {
      for (const f of FIELDS) if (o[f] === undefined && labeled[f] !== undefined && ALLOWED[kind].includes(f)) o[f] = labeled[f];
    }
    for (const f of FIELDS) {
      const v = o[f];
      if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) continue;
      if (measures.some((m) => Math.abs(m - v) <= 0.5)) continue;
      const asM = measures.find((m) => Math.abs(m - v * 100) <= 0.5);
      if (asM !== undefined) o[f] = asM;
      else if (v < 10 && new RegExp(`(^|[^\\d.])${String(v).replace(".", "\\.")}(?![\\d.]*\\d)`).test(plain)) o[f] = Math.round(v * 100 * 100) / 100;
    }
    return o;
  });
}
