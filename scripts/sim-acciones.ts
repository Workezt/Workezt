import "dotenv/config";
import { readdirSync, writeFileSync } from "node:fs";
import { prisma } from "@/lib/core/prisma";
import { hashPassword } from "@/lib/core/auth";
import { actionFiles, checks, findings, form, Kit, load, technical, used } from "./acciones/kit";

/**
 * Pulsa los botones reales (server actions) de toda la app en varias empresas nuevas, con cada rol.
 * SOLO bases locales. Uso: DATABASE_URL=postgres://…127.0.0.1… npx tsx --import ./scripts/acciones/next-stub.mjs scripts/sim-acciones.ts
 *   --from=0 --count=1 [--areas=tareas,ventas] [--out=reporte.json] [--vacio]   (--vacio: además pulsa cada botón con el formulario vacío)
 */
const arg = (n: string, d: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split("=")[1] ?? d;
if (!["localhost", "127.0.0.1"].includes(new URL(process.env.DATABASE_URL!).hostname)) throw new Error("La simulación solo corre en una base local");
const KINDS = ["manufacturing", "distribution", "services", "retail"];

async function main() {
  const from = Number(arg("from", "0")), count = Number(arg("count", "1"));
  const areas = arg("areas", readdirSync("scripts/acciones").filter((f) => f.endsWith(".ts") && f !== "kit.ts").map((f) => f.slice(0, -3)).join(",")).split(",");
  const hash = await hashPassword(Kit.password);
  await prisma.plan.upsert({ where: { key: "enterprise" }, update: {}, create: { key: "enterprise", name: "Enterprise", modules: ["*"], limits: { users: null } } });
  const mods = []; for (const f of actionFiles()) mods.push([f, await load(f)] as const);
  for (let i = from; i < from + count; i++) {
    const t0 = Date.now(), k = await Kit.create(i, KINDS[i % 4], hash, `acc-${i + 1}-${Date.now().toString(36)}`);
    for (const a of areas) {
      try { await (await import(`./acciones/${a}`)).run(k); }
      catch (e) { k.note(`escenario:${a}`, "falla", (e as Error).stack?.slice(0, 500) ?? String(e)); }
    }
    if (process.argv.includes("--vacio")) for (const [f, m] of mods) for (const [n, fn] of Object.entries(m) as [string, (...x: unknown[]) => Promise<unknown>][]) {
      // Las de entity-actions siempre reciben el tipo de registro oculto en el formulario; updateMembership solo la llama updateMembershipResult, que sí avisa
      if (typeof fn !== "function" || /logout|signOut|^updateMembership$/i.test(n) || f.endsWith("entity-actions.ts")) continue;
      for (const args of [[undefined, form({})], [form({})]]) {
        if (fn.length !== args.length || !/^async function \w*\([^)]*\b(form|f)\)/.test(fn.toString())) continue;
        try { const r = await k.run("dueno", () => fn(...args)) as { error?: string } | undefined; if (r?.error && technical(r.error)) k.note(`${f}#${n}`, "falla", `vacío: ${r.error}`); }
        catch (e) { const x = e as Error & { digest?: string }; if (!x.digest && technical(`${x.name} ${x.message}`)) k.note(`${f}#${n}`, "falla", `vacío: ${x.stack?.slice(0, 350)}`); }
      }
    }
    console.log(`${k.org.slug} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  }
  const all = [...used], cold = all.filter(([, u]) => !u.ok).map(([n]) => n);
  const uniq = new Map<string, number>(); for (const f of findings) { const key = `[${f.kind}] ${f.action} — ${f.msg}`; uniq.set(key, (uniq.get(key) ?? 0) + 1); }
  console.log(`${all.length} botones, ${all.length - cold.length} usados con éxito, ${all.reduce((s, [, u]) => s + u.calls, 0)} pulsaciones, ${checks.n} comprobaciones, ${findings.length} hallazgos`);
  for (const [t, c] of uniq) console.log(`${c}× ${t}`);
  const mine = arg("areas", "") ? new Set(all.filter(([, u]) => u.calls).map(([n]) => n.split("#")[0])) : null;
  const show = mine ? cold.filter((n) => mine.has(n.split("#")[0])) : cold;
  if (show.length) console.log(`Sin usar${mine ? " en estos archivos" : ""} (${show.length}):\n  ${show.join("\n  ")}`);
  writeFileSync(arg("out", `${process.env.TMPDIR ?? "/tmp"}/sim-acciones.json`), JSON.stringify({ used: all, findings, checks: checks.n }));
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect().then(() => process.exit()));
