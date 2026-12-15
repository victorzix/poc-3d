// Coleta a paleta de cores da Suvinil e grava um JSON por família em docs/cores/suvinil/.
// Uso: node scripts/scrape-suvinil.mjs   (precisa de `npm i` e `npx playwright install chromium`)
//
// Conduta: lê o robots.txt antes (aborta se o caminho for proibido), uma única navegação para a página,
// requisições sequenciais com intervalo, usando o JSON que a própria página consome
// (catalog.suvinil.com.br/api/v1/color-palettes/<slug>). Sem login, sem contornar bloqueio (aborta em 403/429/captcha).
// Não é importado pelo app.
import { chromium } from "playwright";
import fs from "node:fs/promises";
import path from "node:path";

const PAGE_URL = "https://www.suvinil.com.br/paleta-de-cores";
const API = "https://catalog.suvinil.com.br/api/v1/color-palettes/";
const OUT = path.resolve(process.cwd(), "docs/cores/suvinil");
const DELAY_MS = 500;
const MAX_PALETTES = 400; // trava de segurança contra loop
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const slugify = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
// rgb em uma linha só (arquivos menores e mais legíveis)
const compact = (j) => j.replace(/\[\s+(\d+),\s+(\d+),\s+(\d+)\s+\]/g, "[$1, $2, $3]");
const titleCase = (s) => s.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");

// 1) robots.txt (grupo "User-agent: *"): aborta se o caminho da página for proibido.
const robots = await (await fetch("https://www.suvinil.com.br/robots.txt")).text();
let star = false;
const disallows = [];
for (const raw of robots.split(/\r?\n/)) {
  const line = raw.split("#")[0].trim();
  const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
  if (!m) continue;
  if (/^user-agent$/i.test(m[1])) star = m[2].trim() === "*";
  else if (star && /^disallow$/i.test(m[1]) && m[2].trim()) disallows.push(m[2].trim());
}
const pathUrl = new URL(PAGE_URL);
const blocked = disallows.find((d) => {
  const re = new RegExp("^" + d.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*"));
  return re.test(pathUrl.pathname + pathUrl.search);
});
if (blocked) { console.error(`robots.txt proíbe ${pathUrl.pathname} (${blocked}). Abortando.`); process.exit(1); }
console.log("robots.txt ok. Disallow para *:", disallows.join(", ") || "(nenhum)");

// 2) Uma navegação. A página dispara as primeiras paletas de cada grupo (Coloridos, Neutros, Brancos & Cinzas).
const browser = await chromium.launch();
const page = await browser.newPage();
const starts = new Set();
page.on("response", (r) => {
  const m = r.url().match(/color-palettes\/([^/?]+)$/);
  if (m && /-1$/.test(m[1])) starts.add(m[1]);
});
const resp = await page.goto(PAGE_URL, { waitUntil: "networkidle" });
if (!resp || resp.status() !== 200) { console.error("Página respondeu", resp?.status(), "- abortando."); await browser.close(); process.exit(1); }
const body = (await page.content()).toLowerCase();
if (/captcha|access denied|are you a robot/.test(body.slice(0, 20000))) { console.error("Possível bloqueio/captcha. Abortando."); await browser.close(); process.exit(1); }
if (!starts.size) { console.error("Nenhuma paleta inicial detectada. Abortando."); await browser.close(); process.exit(1); }
console.log("Paletas iniciais (vistas na rede da página):", [...starts].join(", "));

// 3) Percorre a cadeia previous/next de cada início (fetch dentro da página, sequencial, com intervalo).
const fetched = new Map(); // slug -> content
async function getPalette(slug) {
  await sleep(DELAY_MS);
  const r = await page.evaluate(async (url) => {
    const res = await fetch(url, { headers: { accept: "application/json" } });
    return { status: res.status, text: res.ok ? await res.text() : "" };
  }, API + slug);
  if (r.status === 403 || r.status === 429) { console.error(`HTTP ${r.status} em ${slug}. Parando sem insistir.`); await browser.close(); process.exit(1); }
  if (r.status !== 200) { console.warn(`HTTP ${r.status} em ${slug}, pulando`); return null; }
  return JSON.parse(r.text).content;
}
for (const start of starts) {
  let slug = start;
  while (slug && !fetched.has(slug) && fetched.size < MAX_PALETTES) {
    const content = await getPalette(slug);
    if (!content) break;
    fetched.set(slug, content);
    slug = content.navigation?.next?.slug;
  }
}
await browser.close();
console.log("Paletas lidas:", fetched.size);

// 4) Normaliza: família = prefixo do slug da paleta (mesmo agrupamento das abas do site).
const families = new Map(); // familia -> Map(id -> tom)
const discarded = [];
for (const [slug, p] of fetched) {
  const familia = titleCase(slug.replace(/-\d+$/, ""));
  if (!families.has(familia)) families.set(familia, new Map());
  const bucket = families.get(familia);
  for (const c of p.colors ?? []) {
    const why = (m) => discarded.push({ paleta: slug, nome: c?.name, codigo: c?.code, motivo: m });
    if (c.deletedAt || c.active === false) { why("inativa/removida"); continue; }
    const m = typeof c.rgb === "string" && c.rgb.match(/^\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*$/);
    const rgb = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
    if (!rgb || rgb.some((n) => n > 255)) { why("rgb ausente ou inválido"); continue; }
    if (!c.name || typeof c.name !== "string") { why("sem nome"); continue; }
    if (bucket.has(c.id)) continue; // mesma cor repetida em outra paleta da família
    const hex = "#" + rgb.map((n) => n.toString(16).padStart(2, "0")).join(""); // o site entrega rgb; hex é derivado dele
    const tom = { nome: c.name.trim(), ...(c.code ? { codigo: String(c.code).trim() } : {}), hex, rgb };
    bucket.set(c.id, tom);
  }
}

// 5) Grava.
await fs.mkdir(OUT, { recursive: true });
for (const f of await fs.readdir(OUT)) if (f.endsWith(".json")) await fs.unlink(path.join(OUT, f));
const coletadoEm = new Date().toISOString();
const indice = [];
for (const [familia, bucket] of [...families].sort((a, b) => a[0].localeCompare(b[0]))) {
  const tons = [...bucket.values()].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
  if (!tons.length) continue;
  const arquivo = `${slugify(familia)}.json`;
  await fs.writeFile(path.join(OUT, arquivo), compact(JSON.stringify({ marca: "Suvinil", familia, fonte: PAGE_URL, coletadoEm, tons }, null, 2)) + "\n");
  indice.push({ familia, arquivo, tons: tons.length });
}
const total = indice.reduce((s, i) => s + i.tons, 0);
await fs.writeFile(path.join(OUT, "_indice.json"), JSON.stringify({ marca: "Suvinil", fonte: PAGE_URL, coletadoEm, totalFamilias: indice.length, totalTons: total, familias: indice }, null, 2) + "\n");
console.log(`Gravado: ${indice.length} famílias, ${total} tons, ${discarded.length} descartados.`);
if (discarded.length) console.log("Descartados:", JSON.stringify(discarded.slice(0, 20)));
