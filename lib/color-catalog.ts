import fs from "node:fs";
import path from "node:path";

// Catálogo LOCAL de cores de marca/catálogo (fonte confiável: hex verificado pelo Victor).
// O LLM NÃO conhece hex oficiais de memória; só entra aqui o que foi conferido no catálogo/leque oficial.
//
// COMO ACRESCENTAR UMA COR: adicione um objeto em BRAND_COLORS com { marca, nome, codigo?, hex }.
//   - marca: nome da marca (ex.: "Coral"). nome: nome comercial com acentos. codigo: código do fabricante (opcional).
//   - hex: "#rrggbb" em minúsculas, copiado de fonte oficial. NÃO preencha de memória.
//   - aliases (opcional): outras formas de escrever o nome ("margarida primavera"). Evite aliases genéricos de uma palavra.
//   - Acentos, caixa e espaços são ignorados na busca ("indigo blue" = "Índigo Blue"). Se o código existir,
//     "R085" sozinho já encontra a cor.
// Além do array manual, o catálogo carrega os JSON de docs/cores/** (ex.: coleta da Suvinil feita por scripts/scrape-suvinil.mjs,
// cores básicas em basicas.json). As entradas MANUAIS têm prioridade sobre as coletadas.
// Se a marca ainda não estiver em KNOWN_BRANDS, acrescente também (serve só para não confundir marcas).

export type BrandColor = { marca: string; nome: string; codigo?: string; hex: string; aliases?: string[]; familia?: string; origem?: "manual" | "coletado" };
export type BrandRef = { marca?: string; nome?: string; codigo?: string };

export const BRAND_COLORS: BrandColor[] = [
  { marca: "Suvinil", nome: "Índigo Blue", codigo: "R085", hex: "#3d415f" },
  // Sem código (não informado). rgb(255,204,0) informado pelo Victor.
  { marca: "Suvinil", nome: "Amarelo Margarida Primavera", hex: "#ffcc00", aliases: ["margarida primavera", "amarelo margarida"] },
];

// Marcas/sistemas conhecidos (só nomes): evita casar "indigo blue da coral" com a Suvinil.
export const KNOWN_BRANDS = ["suvinil", "coral", "sherwin williams", "sherwin", "ral", "pantone", "tintas renner", "renner", "lukscolor", "eucatex", "ncs"];

export const norm = (s: string | undefined): string =>
  (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const compact = (s: string | undefined) => norm(s).replace(/ /g, "");
const HEX6 = /^#[0-9a-f]{6}$/;

export type BasicColor = { nome: string; nomeEn?: string; hex: string };

// ---- Carga de docs/cores/** (servidor, sync, cache em memória; pasta ausente ou JSON inválido = ignora) ----
type Loaded = { collected: BrandColor[]; basics: BasicColor[]; families: string[] };
let cache: Loaded | null = null;

function walk(dir: string, out: string[] = []): string[] {
  let items: fs.Dirent[];
  try {
    items = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out; // pasta ausente
  }
  for (const it of items) {
    const p = path.join(dir, it.name);
    if (it.isDirectory()) walk(p, out);
    else if (it.name.endsWith(".json") && !it.name.startsWith("_")) out.push(p);
  }
  return out;
}

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

function load(): Loaded {
  if (cache) return cache;
  const collected: BrandColor[] = [];
  const basics: BasicColor[] = [];
  const families = new Set<string>();
  for (const file of walk(path.join(process.cwd(), "docs", "cores"))) {
    try {
      const j = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
      const marca = str(j.marca);
      if (marca && Array.isArray(j.tons)) {
        const familia = str(j.familia);
        for (const t of j.tons as Record<string, unknown>[]) {
          const nome = str(t?.nome);
          const hex = str(t?.hex)?.toLowerCase();
          if (!nome || !hex || !HEX6.test(hex)) continue;
          collected.push({ marca, nome, codigo: str(t.codigo), hex, familia, origem: "coletado" });
        }
        if (familia) families.add(familia);
      } else if (Array.isArray(j.cores)) {
        for (const t of j.cores as Record<string, unknown>[]) {
          const nome = str(t?.nome);
          const hex = str(t?.hex)?.toLowerCase();
          if (nome && hex && HEX6.test(hex)) basics.push({ nome, nomeEn: str(t.nomeEn), hex });
        }
      }
    } catch {
      // JSON inválido: ignora o arquivo
    }
  }
  return (cache = { collected, basics, families: [...families].sort() });
}

const namesOf = (e: BrandColor): string[] => {
  const base = [e.nome, ...(e.aliases ?? [])];
  if (e.familia) base.push(`${e.familia} ${e.nome}`);
  return base.map(norm);
};

// Todas as entradas de marca: manuais primeiro. Coletada que repete uma manual (mesma marca + código ou nome/alias) é descartada.
let allCache: BrandColor[] | null = null;
let allFor: Loaded | null = null;
function allColors(): BrandColor[] {
  const loaded = load();
  if (allCache && allFor === loaded) return allCache;
  const manual = BRAND_COLORS.map((e) => ({ ...e, origem: "manual" as const }));
  const taken = (c: BrandColor) => {
    const m = manual.find((x) => norm(x.marca) === norm(c.marca) && ((x.codigo && c.codigo && compact(x.codigo) === compact(c.codigo)) || namesOf(x).includes(norm(c.nome))));
    if (m && !m.codigo && c.codigo && m.hex === c.hex) m.codigo = c.codigo; // manual sem código + coletada com o mesmo hex: só completa o código
    return !!m;
  };
  const seen = new Set<string>();
  const extra: BrandColor[] = [];
  for (const c of loaded.collected) {
    if (taken(c)) continue;
    const key = `${norm(c.marca)}|${compact(c.codigo) || compact(c.nome)}|${c.hex}`; // mesma cor listada em duas famílias
    if (seen.has(key)) continue;
    seen.add(key);
    extra.push(c);
  }
  allFor = loaded;
  return (allCache = [...manual, ...extra]);
}

// Nomes de famílias coletadas (lista curta; útil ao interpretador). Nunca o catálogo inteiro.
export const brandFamilies = (): string[] => load().families;

// A marca pedida (se houver) é compatível com a do catálogo?
const brandOk = (entry: BrandColor, marca?: string): boolean => {
  const m = norm(marca);
  if (!m) return true;
  const b = norm(entry.marca);
  return b === m || b.includes(m) || m.includes(b);
};

export type Found = { entry: BrandColor | null; ambiguous: BrandColor[] };
const none: Found = { entry: null, ambiguous: [] };

// Decide entre vários candidatos: manual vence coletada; mais de uma cor distinta = ambíguo (não escolhe).
function pick(cands: BrandColor[]): Found {
  if (!cands.length) return none;
  const manual = cands.filter((c) => c.origem === "manual");
  const list = manual.length ? manual : cands;
  const distinct = new Map<string, BrandColor>();
  for (const c of list) distinct.set(`${norm(c.marca)}|${compact(c.codigo) || compact(c.nome)}|${c.hex}`, c);
  const arr = [...distinct.values()];
  return arr.length === 1 ? { entry: arr[0], ambiguous: [] } : { entry: null, ambiguous: arr };
}

export function findBrandColor(ref: BrandRef | undefined | null): Found {
  if (!ref) return none;
  const code = compact(ref.codigo);
  const name = norm(ref.nome);
  const pool = allColors().filter((e) => brandOk(e, ref.marca));
  if (code) {
    const byCode = pick(pool.filter((e) => e.codigo && compact(e.codigo) === code));
    if (byCode.entry || byCode.ambiguous.length) return byCode;
  }
  return name ? pick(pool.filter((e) => namesOf(e).includes(name))) : none;
}

export function lookupBrandColor(ref: BrandRef | undefined | null): BrandColor | null {
  return findBrandColor(ref).entry;
}

// Marca citada no texto (null se nenhuma). "coral" sozinho é nome de cor: só conta como marca em "da/tinta/marca/linha coral".
export function brandMention(text: string): string | null {
  const t = ` ${norm(text)} `;
  for (const b of KNOWN_BRANDS) {
    if (b === "coral") {
      if (/ (da|tinta|tintas|marca|linha) coral /.test(t)) return b;
    } else if (b === "ral") {
      if (/ ral \d{4} /.test(t)) return b;
    } else if (t.includes(` ${b} `)) return b;
  }
  return null;
}

// Procura no texto do usuário um nome/código do catálogo (rede de segurança se o LLM não preencheu corReferencia).
// Entradas coletadas (milhares de nomes comuns, ex.: "Banana") só valem no texto com o CÓDIGO ou com a MARCA citada.
export function findBrandColorInText(text: string): Found {
  const t = ` ${norm(text)} `;
  const hits: { e: BrandColor; len: number }[] = [];
  for (const e of allColors()) {
    const nameLen = Math.max(0, ...namesOf(e).filter((n) => t.includes(` ${n} `)).map((n) => n.length));
    const codeHit = !!e.codigo && t.includes(` ${norm(e.codigo)} `);
    const brandHit = t.includes(` ${norm(e.marca)} `);
    const ok = e.origem === "manual" ? nameLen > 0 || codeHit : codeHit || (nameLen > 0 && brandHit);
    if (!ok) continue;
    const other = KNOWN_BRANDS.some((b) => t.includes(` ${b} `) && !norm(e.marca).includes(b));
    if (!other) hits.push({ e, len: codeHit ? 1000 : nameLen });
  }
  if (!hits.length) return none;
  const best = Math.max(...hits.map((h) => h.len)); // nome mais longo vence ("azul mineral claro" > "azul mineral")
  return pick(hits.filter((h) => h.len === best).map((h) => h.e));
}

export function lookupBrandColorInText(text: string): BrandColor | null {
  return findBrandColorInText(text).entry;
}

// Cores básicas (CSS) só para nomes genéricos, sem marca/código. Não é "cor de marca": não dispara aviso.
export function lookupBasicColor(nome: string | undefined): BasicColor | null {
  const n = norm(nome);
  if (!n) return null;
  return load().basics.find((b) => norm(b.nome) === n || (b.nomeEn && norm(b.nomeEn) === n)) ?? null;
}

export const brandLabel = (e: BrandColor) => `${e.marca} ${e.nome}${e.codigo ? ` ${e.codigo}` : ""}`;