// Tasa de cambio USD → moneda de la organización por fecha (la pauta se paga en USD).
// COP: TRM histórica oficial (datos.gov.co). Otras monedas: tasa vigente (open.er-api.com).
// Caché en memoria por moneda y fecha, solo con tasas reales. Si no hay dato se usa la última
// conocida o un respaldo, marcado como "estimado" y sin guardarlo: se vuelve a consultar luego.

const TRM_DATASET = "https://www.datos.gov.co/resource/32sa-8pi3.json";
const LATEST_API = "https://open.er-api.com/v6/latest/USD";
const FALLBACK: Record<string, number> = { COP: 4000, USD: 1 };

const cache = new Map<string, number>();
let latest: { at: number; rates: Record<string, number> } | null = null;

type Fetcher = (url: string, revalidate: number) => Promise<unknown>;

async function networkJson(url: string, revalidate: number): Promise<unknown> {
  try {
    const res = await fetch(url, { next: { revalidate }, signal: AbortSignal.timeout(6000) } as RequestInit);
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

let getJson: Fetcher = networkJson;

/** Solo para pruebas: reemplaza la consulta de red (null = la real) y limpia la caché. */
export function setTrmFetcherForTests(fn: Fetcher | null) {
  getJson = fn ?? networkJson;
  cache.clear();
  latest = null;
}

/** "Hoy" en Colombia como "YYYY-MM-DD" (no la fecha UTC, que a las 7 pm ya es mañana). */
export function bogotaTodayKey(now: Date = new Date()): string {
  return now.toLocaleDateString("en-CA", { timeZone: "America/Bogota" });
}

async function latestRate(currency: string): Promise<number | null> {
  if (!latest || Date.now() - latest.at > 3600_000) {
    const data = (await getJson(LATEST_API, 3600)) as { rates?: Record<string, number> } | null;
    if (data?.rates) latest = { at: Date.now(), rates: data.rates };
  }
  const r = latest?.rates[currency];
  return typeof r === "number" && r > 0 ? r : null;
}

/** TRM COP de un rango, en una sola consulta: cada fecha toma la tasa vigente ese día. */
async function historicalCop(keys: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (keys.length === 0) return out;
  const sorted = [...keys].sort();
  const where = `vigenciahasta>='${sorted[0]}T00:00:00.000' AND vigenciadesde<='${sorted[sorted.length - 1]}T23:59:59.999'`;
  const url = `${TRM_DATASET}?$where=${encodeURIComponent(where)}&$limit=5000&$order=${encodeURIComponent("vigenciadesde ASC")}`;
  const data = (await getJson(url, 86400)) as { valor: string; vigenciadesde: string; vigenciahasta: string }[] | null;
  if (!Array.isArray(data)) return out;
  const spans = data
    .map((d) => ({ from: d.vigenciadesde.slice(0, 10), to: d.vigenciahasta.slice(0, 10), rate: parseFloat(d.valor) }))
    .filter((s) => Number.isFinite(s.rate) && s.rate > 0);
  for (const k of keys) {
    const s = spans.find((x) => x.from <= k && k <= x.to);
    if (s) out.set(k, s.rate);
  }
  return out;
}

export type UsdRatesInfo = {
  rates: Record<string, number>;
  /** Fechas cuya tasa no es la oficial del día (respaldo o última conocida). */
  estimated: Set<string>;
};

/** Tasas USD → `currency` para varias fechas "YYYY-MM-DD", indicando cuáles son estimadas. */
export async function getUsdRatesInfo(currency: string, keys: string[]): Promise<UsdRatesInfo> {
  const cur = (currency || "COP").toUpperCase();
  const rates: Record<string, number> = {};
  const estimated = new Set<string>();
  if (cur === "USD") {
    for (const k of keys) rates[k] = 1;
    return { rates, estimated };
  }
  const missing = [...new Set(keys)].filter((k) => !cache.has(`${cur}|${k}`));
  if (missing.length) {
    const found = cur === "COP" ? await historicalCop(missing) : new Map<string, number>();
    const needsFallback = missing.some((k) => !found.has(k));
    const live = needsFallback ? await latestRate(cur) : null;
    const fallback = live ?? FALLBACK[cur] ?? 1;
    for (const k of missing) {
      const rate = found.get(k);
      if (rate) {
        // Solo lo oficial queda en caché; el respaldo nunca se guarda como si fuera la tasa del día.
        cache.set(`${cur}|${k}`, rate);
        rates[k] = rate;
      } else {
        rates[k] = fallback;
        // En monedas sin histórico la tasa vigente es la fuente prevista; solo el respaldo fijo es estimado.
        if (cur === "COP" || live === null) estimated.add(k);
      }
    }
  }
  for (const k of keys) rates[k] ??= cache.get(`${cur}|${k}`)!;
  return { rates, estimated };
}

/** Tasas USD → `currency` para varias fechas "YYYY-MM-DD". */
export async function getUsdRates(currency: string, keys: string[]): Promise<Record<string, number>> {
  return (await getUsdRatesInfo(currency, keys)).rates;
}

export async function getUsdRate(currency: string, key: string): Promise<number> {
  return (await getUsdRates(currency, [key]))[key];
}

/** Tasa de hoy (calendario de Bogotá, o la fecha dada) y si es estimada. */
export async function getUsdRateInfo(currency: string, key: string = bogotaTodayKey()): Promise<{ rate: number; estimated: boolean }> {
  const r = await getUsdRatesInfo(currency, [key]);
  return { rate: r.rates[key], estimated: r.estimated.has(key) };
}
