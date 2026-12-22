import "dotenv/config";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prisma } from "@/lib/core/prisma";
import { signSession } from "@/lib/core/auth";
import { tenantDb } from "@/lib/core/db";
import { purgeNewOrganization } from "@/lib/core/purge-org";
import { ensureBaseRoles, enableModules } from "@/lib/templates/apply";
import { hasPermission } from "@/lib/core/permissions";
import { BASE_ROLES } from "@/lib/templates/industries";
import type { ExecContext } from "@/lib/core/context";
import { FormFields, RecordView } from "@/components/forms/fields";
import { BlankFormBody } from "@/components/forms/blank-form";
import { readFields } from "@/lib/forms/read";
import { coDate } from "@/lib/apps/sst/dates";
import { isBlock, type FormDef } from "@/lib/forms/types";
import { FORMS, formOf } from "@/lib/apps/quality/catalog";
import { createQualityRecord, loadSuggestedProcesses, qualityLookups, updateQualityRecord } from "@/lib/apps/quality/records";
import { nextSteps } from "@/lib/apps/quality/flow";
import { NC_KINDS, NC_ORIGINS, createNonconformity, saveNcAnalysis } from "@/lib/apps/quality/nc";
import { createKnowledge, publishKnowledge } from "@/lib/apps/knowledge";
import { managementReviewDraft } from "@/lib/apps/quality/review";

/**
 * Prueba de uso del SGC, como lo usaría una persona:
 *  1. Cada formato se dibuja como en la pantalla, se diligencia campo por campo, se envía, se guarda,
 *     se vuelve a abrir para editar y se reenvía sin cambios: los datos no se pierden ni se alteran.
 *  2. El registro diligenciado y el formato en blanco se ven completos (sin campos perdidos).
 *  3. Los atajos de «siguiente paso» precargan solo campos y opciones que existen en el formato destino.
 *  4. La revisión por la dirección prellenada se puede enviar tal cual.
 *  5. Permisos: todas las acciones exigen permiso de escritura y los roles base no dan más de lo que dicen.
 *  6. En el servidor local (si está arriba): cada pantalla responde como dueño, auditor de solo lectura y anónimo.
 */

const SLUG = "test-qms-usage";
const EMAIL = (k: string) => `qms-usage-${k}@test.invalid`;
const BASE = (process.env.QMS_BASE ?? "http://localhost:3001").replace(/\/$/, "");
const today = new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" });

async function cleanup() {
  const o = await prisma.organization.findUnique({ where: { slug: SLUG }, select: { id: true } });
  if (o && !(await purgeNewOrganization(o.id))) console.error("No se pudo borrar la empresa de prueba");
  const users = await prisma.user.findMany({ where: { email: { startsWith: "qms-usage-", endsWith: "@test.invalid" } }, select: { id: true } });
  for (const m of ["notification", "userSession", "auditLog", "activity", "membership"]) {
    await (prisma as unknown as Record<string, { deleteMany: (a: unknown) => Promise<unknown> }>)[m]?.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } }).catch(() => {});
  }
  await prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
}

// ───────────── Lectura del HTML como lo haría el navegador ─────────────

type Control = { tag: "input" | "select" | "textarea"; name: string; type: string; value: string; checked: boolean; required: boolean; options: { value: string; selected: boolean }[] };
const unesc = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#x27;/g, "'").replace(/&#39;/g, "'").replace(/&amp;/g, "&");
const attrsOf = (raw: string) => {
  const out: Record<string, string> = {};
  for (const m of raw.matchAll(/([a-zA-Z_:][\w:.-]*)(?:="([^"]*)")?/g)) out[m[1]] = unesc(m[2] ?? "");
  return out;
};
function controls(html: string): Control[] {
  const list: { at: number; c: Control }[] = [];
  for (const m of html.matchAll(/<input\b([^>]*?)\/?>/g)) {
    const a = attrsOf(m[1]);
    if (!a.name) continue;
    list.push({ at: m.index!, c: { tag: "input", name: a.name, type: a.type ?? "text", value: a.value ?? "", checked: "checked" in a, required: "required" in a, options: [] } });
  }
  for (const m of html.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/g)) {
    const a = attrsOf(m[1]);
    const options = [...m[2].matchAll(/<option\b([^>]*)>/g)].map((o) => { const oa = attrsOf(o[1]); return { value: oa.value ?? "", selected: "selected" in oa }; });
    list.push({ at: m.index!, c: { tag: "select", name: a.name, type: "select", value: (options.find((o) => o.selected) ?? options[0])?.value ?? "", checked: false, required: "required" in a, options } });
  }
  for (const m of html.matchAll(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/g)) {
    const a = attrsOf(m[1]);
    list.push({ at: m.index!, c: { tag: "textarea", name: a.name, type: "textarea", value: unesc(m[2]).replace(/^\n/, ""), checked: false, required: "required" in a, options: [] } });
  }
  return list.sort((x, y) => x.at - y.at).map((x) => x.c).filter((c) => !c.name.startsWith("sig."));
}
/** Lo que el navegador envía con el formulario tal como está en pantalla. */
function submitAsIs(cs: Control[]) {
  const fd = new FormData();
  for (const c of cs) {
    if ((c.type === "checkbox" || c.type === "radio") && !c.checked) continue;
    fd.append(c.name, c.value);
  }
  return fd;
}
/** Una persona diligenciando todo: texto, fechas, números, listas, casillas, tablas (primera fila) y verificaciones. */
function fillLikeAUser(cs: Control[]) {
  const seenCheck = new Map<string, number>();
  for (const c of cs) {
    const rowCell = /\.\d+\.[^.]+$/.test(c.name) && !/\.\d+\.obs$/.test(c.name);
    if (rowCell && !/\.0\.[^.]+$/.test(c.name)) continue; // tablas: solo la primera fila
    if (c.type === "checkbox") { const n = seenCheck.get(c.name) ?? 0; c.checked = n < 2; seenCheck.set(c.name, n + 1); continue; }
    if (c.type === "radio") { c.checked = c.value === (/\.1$/.test(c.name) ? "NC" : "C"); continue; }
    if (c.tag === "select") { const opts = c.options.filter((o) => o.value); c.value = opts.length ? opts[opts.length - 1].value : ""; continue; }
    if (c.type === "date") { c.value = today; continue; }
    if (c.type === "datetime-local") { c.value = `${today}T09:30`; continue; }
    if (c.type === "number") { c.value = "4"; continue; }
    if (/\.obs$/.test(c.name)) { c.value = /\.1\.obs$/.test(c.name) ? "Falta evidencia" : ""; continue; }
    c.value = c.tag === "textarea" ? `Primera línea de ${c.name}\nSegunda línea con <b>símbolos</b> & "comillas"` : `Dato ${c.name.slice(2)}`;
  }
  return cs;
}
const render = (def: FormDef, values: Record<string, unknown>, people: { id: string; name: string }[], lookups: Awaited<ReturnType<typeof qualityLookups>>) =>
  renderToStaticMarkup(createElement(FormFields, { def, values, people, lookups } as Parameters<typeof FormFields>[0]));

async function main() {
  await cleanup();
  const org = await prisma.organization.create({ data: { slug: SLUG, name: "Agencia de prueba SGC", status: "ACTIVE" } });
  const ctx0 = { orgId: org.id, db: tenantDb(org.id), actorId: null };
  await ensureBaseRoles(ctx0);
  await enableModules(ctx0, ["quality", "knowledge", "sst"]);
  const ownerRole = await prisma.role.findUniqueOrThrow({ where: { organizationId_key: { organizationId: org.id, key: "OWNER" } } });
  const owner = await prisma.user.create({ data: { email: EMAIL("owner"), name: "Dueña de la agencia", passwordHash: "x-sin-login" } });
  await prisma.membership.create({ data: { organizationId: org.id, userId: owner.id, roleId: ownerRole.id } });
  const auditorRole = await prisma.role.create({ data: { organizationId: org.id, key: "AUDITOR_QMS", name: "Auditor externo", permissions: ["quality.read", "knowledge.read"] } });
  const auditor = await prisma.user.create({ data: { email: EMAIL("auditor"), name: "Auditor externo", passwordHash: "x-sin-login" } });
  await prisma.membership.create({ data: { organizationId: org.id, userId: auditor.id, roleId: auditorRole.id } });
  const a: ExecContext = { orgId: org.id, db: tenantDb(org.id), actorId: owner.id };

  await loadSuggestedProcesses(a);
  await a.db.customer.create({ data: { organizationId: org.id, name: "Marca de bebidas" } });
  await a.db.supplier.create({ data: { organizationId: org.id, name: "Alquiler de luces" } });
  const emps = await Promise.all(["Camila Productora", "Andrés Editor", "Laura Directora"].map((name) => a.db.employee.create({ data: { organizationId: org.id, name } })));
  const lookups = await qualityLookups(a);
  const people = emps.map((e) => ({ id: e.id, name: e.name }));

  // ── 1 y 2. Cada formato: diligenciar, guardar, reabrir, reenviar sin cambios, ver e imprimir ──
  const created = new Map<string, string>();
  for (const def of FORMS) {
    const html = render(def, {}, people, lookups);
    const cs = controls(html);
    for (const f of def.fields) {
      const own = cs.filter((c) => c.name === `f.${f.key}` || c.name.startsWith(`f.${f.key}.`));
      assert.ok(own.length, `${def.key}: el campo «${f.label}» aparece en pantalla`);
      if (!isBlock(f) && "required" in f && f.required) assert.ok(own.some((c) => c.required), `${def.key}: «${f.label}» está marcado como obligatorio`);
    }
    // Enviar en blanco: los obligatorios lo impiden
    if (def.fields.some((f) => "required" in f && f.required)) {
      const blank = submitAsIs(cs.map((c) => (c.type === "date" || c.type === "datetime-local" || c.tag === "select" ? c : { ...c, value: "" })).map((c) => (c.tag === "select" ? { ...c, value: "" } : c)));
      for (const f of def.fields) if (f.type === "date") blank.set(`f.${f.key}`, "");
      assert.throws(() => readFields(def, blank), /Completa/, `${def.key}: no se guarda sin los obligatorios`);
    }
    const data = readFields(def, submitAsIs(fillLikeAUser(cs)));
    for (const f of def.fields) {
      const v = data[f.key];
      const empty = v === "" || v == null || (Array.isArray(v) && !v.length) || (typeof v === "object" && v && !Array.isArray(v) && !Object.keys(v).length);
      if (f.type === "employee" && !people.length) continue;
      assert.ok(!empty, `${def.key}: «${f.label}» quedó guardado tras diligenciarlo`);
    }
    const rec = await createQualityRecord(a, def.key, { data });
    created.set(def.key, rec.id);
    assert.match(rec.code, new RegExp(`^${def.prefix}-0001$`));
    // Reabrir para editar y guardar sin tocar nada: idéntico
    const again = readFields(def, submitAsIs(controls(render(def, data, people, lookups))));
    assert.deepEqual(again, data, `${def.key}: editar y guardar sin cambios no altera los datos`);
    await updateQualityRecord(a, rec.id, { data: again });
    // Ver e imprimir: cada valor de texto se muestra (escapado) y no hay «undefined»
    const view = renderToStaticMarkup(createElement(RecordView, { def, data, people, lookups, print: true } as Parameters<typeof RecordView>[0]));
    assert.ok(!/undefined|NaN|\[object Object\]/.test(view), `${def.key}: la vista no muestra basura`);
    for (const f of def.fields) {
      if (f.type === "text" && typeof data[f.key] === "string") assert.ok(view.includes(String(data[f.key]).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")), `${def.key}: la vista muestra «${f.label}»`);
      if (f.type === "rows") for (const [col, cell] of Object.entries((data[f.key] as Record<string, string>[])[0])) {
        const shown = f.columns.find((c) => c.key === col)?.type === "date" ? coDate(cell) : cell;
        assert.ok(view.includes(shown.replace(/&/g, "&amp;")), `${def.key}: la vista muestra la fila de «${f.label}» (${shown})`);
      }
    }
    for (const sc of def.scores ?? []) assert.ok(view.includes(sc.label), `${def.key}: la vista muestra el puntaje «${sc.label}»`);
    const blankPrint = renderToStaticMarkup(createElement(BlankFormBody, { def, header: createElement("h1", null, def.name) }));
    for (const f of def.fields) assert.ok(blankPrint.includes(f.label.replace(/&/g, "&amp;").replace(/"/g, "&quot;")), `${def.key}: el formato en blanco trae «${f.label}»`);
    for (const t of def.terms ?? []) assert.ok(blankPrint.includes(t.slice(0, 40)), `${def.key}: el formato en blanco trae el texto legal`);
  }
  console.log(`1-2. ${FORMS.length} formatos: se diligencian, guardan, reabren sin perder datos, se ven e imprimen completos: ok`);

  // ── 3. Atajos del flujo: solo campos y opciones que existen en el destino ──
  const sample: Record<string, Record<string, unknown>> = {
    brief: { project: "Lanzamiento", customer: lookups.customer![0].value },
    produccion: { project: "Lanzamiento" },
    liberacion: { project: "Lanzamiento", result: "Aprobado para entrega" },
    "liberacion-rechazo": { project: "Lanzamiento", result: "Rechazado: requiere ajustes" },
    "salida-nc": { corrective: "Sí: abrir no conformidad", kind: "Producto: audio", description: "Ruido", process: lookups.process![3].value },
    queja: { corrective: "Sí: abrir no conformidad", kind: "Reclamo", description: "Demora" },
    riesgo: { effective: "No eficaz: abrir acción correctiva", risk: "Pérdida de material", process: lookups.process![3].value },
    "auditoria-plan": { process: lookups.process![1].value },
    "auditoria-informe": { process: lookups.process![1].value, lead: "Auditora" },
    proveedor: { decision: "No aprobado", supplierName: "Luces", plan: "Cambiar" },
    medicion: { meets: "No", indicator: "Margen", analysis: "Bajó" },
  };
  let links = 0;
  for (const [k, d] of Object.entries(sample)) {
    const steps = nextSteps(k.replace("-rechazo", ""), "X-0001", d);
    assert.ok(steps.length, `${k}: ofrece un siguiente paso`);
    for (const s of steps) {
      const url = new URL(s.href, "http://x");
      links++;
      if (url.pathname === "/quality/new") {
        for (const p of url.searchParams.keys()) assert.ok(["title", "description", "origin", "sourceRef", "processId", "kind"].includes(p), `${k}: parámetro de NC conocido (${p})`);
        assert.ok((NC_ORIGINS as readonly string[]).includes(url.searchParams.get("origin") ?? ""), `${k}: origen de NC válido`);
        assert.equal(url.searchParams.get("sourceRef"), "X-0001");
        continue;
      }
      const target = formOf(url.pathname.split("/")[3]);
      assert.ok(target && url.pathname === `/quality/forms/${target.key}/new`, `${k}: destino es un formato (${url.pathname})`);
      for (const [p, v] of url.searchParams) {
        const f = target.fields.find((x) => `f.${x.key}` === p);
        assert.ok(f, `${k} → ${target.key}: el campo ${p} existe`);
        if (f.type === "select") assert.ok(f.options.some((o) => o.value === v), `${k} → ${target.key}: «${v}» es opción de ${f.label}`);
        if (f.type === "lookup") assert.ok(lookups[f.source]?.some((o) => o.value === v), `${k} → ${target.key}: ${p} es un registro de la empresa`);
      }
    }
  }
  assert.ok(NC_KINDS.length === 2);
  console.log(`3. ${links} atajos de flujo precargan campos y opciones existentes: ok`);

  // ── 4. Revisión por la dirección prellenada: se envía tal cual ──
  const nc = await createNonconformity(a, { title: "Entrega con audio defectuoso", origin: "Entregable con fallas", processId: lookups.process![3].value });
  await saveNcAnalysis(a, nc.id, { rootCause: "Sin revisión de audio en la liberación" });
  const doc = await createKnowledge(a, { type: "PROCEDURE", title: "Procedimiento de producción", body: "1. Brief", criticality: "HIGH", processId: lookups.process![3].value });
  await publishKnowledge({ ...a, actorId: auditor.id }, doc.id); // la aprueba otra persona (no quien lo escribió)
  const rvd = formOf("revision-direccion")!;
  const draft = await managementReviewDraft(a);
  const draftForm = submitAsIs(controls(render(rvd, { ...draft, conclusion: "El SGC es conveniente, adecuado y eficaz" }, people, lookups)));
  const draftData = readFields(rvd, draftForm);
  for (const k of Object.keys(draft)) assert.equal(draftData[k], draft[k], `la entrada ${k} llega intacta al guardarse`);
  const rvdRec = await createQualityRecord(a, "revision-direccion", { data: draftData });
  assert.equal(rvdRec.code, "RVD-0002");
  console.log("4. Revisión por la dirección prellenada se guarda sin perder texto: ok");

  // ── 5. Permisos ──
  for (const file of ["app/(app)/quality/actions.ts", "app/(app)/knowledge/actions.ts"]) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/export async function (\w+)\([^)]*\)[^{]*\{([\s\S]*?)\n\}/g)) {
      assert.ok(/actionContext\(|await write\(\)/.test(m[2]), `${file}: ${m[1]} exige permiso`);
      if (/quality/.test(file) && !/Sonar|sonar/.test(m[1])) assert.ok(!/actionContext\("quality\.read"/.test(m[2]), `${m[1]}: no basta con leer`);
    }
  }
  const qsrc = readFileSync("app/(app)/quality/actions.ts", "utf8");
  assert.match(qsrc, /const write = \(\) => actionContext\("quality\.write", "quality"\)/);
  const ksrc = readFileSync("app/(app)/knowledge/actions.ts", "utf8");
  for (const fn of ["approveKnowledge", "obsoleteDoc", "reactivateDoc"]) assert.match(ksrc, new RegExp(`function ${fn}[\\s\\S]*?actionContext\\("knowledge\\.approve"`), `${fn} exige aprobar`);
  const role = (k: string) => BASE_ROLES.find((r) => r.key === k)!.permissions;
  assert.ok(!hasPermission(role("VIEWER"), "quality.write") && !hasPermission(role("VIEWER"), "quality.read"), "Consulta no ve ni edita Calidad");
  assert.ok(hasPermission(role("QUALITY"), "quality.write") && hasPermission(role("QUALITY"), "knowledge.approve"), "el rol Calidad diligencia y aprueba documentos");
  assert.ok(!hasPermission(role("EMPLOYEE"), "quality.read"));
  assert.ok(!hasPermission(role("PRODUCTION"), "quality.confidential"), "el rol Producción no ve lo reservado");
  assert.ok(!hasPermission(role("QUALITY"), "quality.confidential"), "el rol Calidad no ve lo reservado (UIAF, señales de alerta): se asigna a mano al oficial de cumplimiento");
  console.log("5. Todas las acciones exigen permiso; roles base coherentes: ok");

  // ── 6. Pantallas en el servidor local ──
  const up = await fetch(`${BASE}/login`, { redirect: "manual" }).then(() => true, () => false);
  if (!up) { console.log(`6. (omitido: no hay servidor en ${BASE})`); console.log("✓ Prueba de uso del SGC"); return; }
  const tokens = { owner: await signSession({ sub: owner.id, org: org.id }), auditor: await signSession({ sub: auditor.id, org: org.id }) };
  const get = async (path: string, who: keyof typeof tokens | null) => {
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetch(BASE + path, { headers: who ? { cookie: `orkest_session=${tokens[who]}` } : {}, redirect: "manual", signal: AbortSignal.timeout(180_000) });
        return { status: r.status, loc: r.headers.get("location") ?? "", html: r.status === 200 ? await r.text() : "" };
      } catch (e) { if (i === 2) throw e; }
    }
    throw new Error("sin respuesta");
  };
  const anyRec = [...created.values()];
  const readPages = [
    "/quality", "/quality/processes", "/quality/documentos", "/quality/documentos?vista=externos", "/quality/forms", "/quality/nc", "/quality/indicadores", "/quality/registros",
    `/quality/registros?formato=riesgo`, `/quality/${nc.id}`, `/knowledge/${doc.id}`, "/knowledge",
    ...FORMS.map((f) => `/quality/forms/${f.key}`), ...anyRec.map((id) => `/quality/records/${id}`),
    ...anyRec.map((id) => `/print/quality/${id}`), ...FORMS.map((f) => `/print/quality/form/${f.key}`),
  ];
  const writePages = ["/quality/new", "/knowledge/new", ...FORMS.map((f) => `/quality/forms/${f.key}/new`), ...anyRec.map((id) => `/quality/records/${id}/edit`)];
  const bad: string[] = [];
  const pool = async <T>(xs: T[], n: number, fn: (x: T) => Promise<void>) => { const q = [...xs]; await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()!); })); };
  await pool([...readPages, ...writePages], 3, async (p) => {
    const r = await get(p, "owner");
    if (r.status !== 200) return void bad.push(`dueña ${p}: ${r.status} ${r.loc}`);
    if (/Application error|Unhandled Runtime Error|NEXT_REDIRECT|undefined<\/|>NaN</.test(r.html)) bad.push(`dueña ${p}: error visible en la página`);
  });
  await pool(readPages.filter((p) => !p.startsWith("/print/")).slice(0, 20), 3, async (p) => {
    const r = await get(p, "auditor");
    if (r.status !== 200) bad.push(`auditor ${p}: ${r.status} ${r.loc}`);
    else if (/>Llenar<\/a>|>Llenar formato<\/a>|Reportar un problema<\/a>|>Guardar<\/button>|Anular registro/.test(r.html)) bad.push(`auditor ${p}: muestra acciones de escritura`);
  });
  await pool(writePages.slice(0, 12), 3, async (p) => {
    const r = await get(p, "auditor");
    if (!(r.status >= 300 && r.status < 400 && r.loc.includes("/forbidden"))) bad.push(`auditor ${p}: debería negar (${r.status} ${r.loc})`);
  });
  await pool(["/quality", `/quality/records/${anyRec[0]}`, `/print/quality/${anyRec[0]}`], 3, async (p) => {
    const r = await get(p, null);
    if (!(r.status >= 300 && r.status < 400 && r.loc.includes("/login"))) bad.push(`anónimo ${p}: debería pedir sesión (${r.status} ${r.loc})`);
  });
  // Contenido: lo guardado se ve en las pantallas
  const home = await get("/quality", "owner");
  assert.match(home.html, /Lo que toca hacer cada año/);
  const ind = await get("/quality/indicadores", "owner");
  for (const l of ["Clientes contentos", "Proyectos entregados a tiempo", "Auditorías hechas según lo planeado"]) assert.ok(ind.html.includes(l), `indicadores muestra ${l}`);
  const docs = await get("/quality/documentos", "owner");
  assert.ok(docs.html.includes("PR-GP-01"), "el listado maestro muestra el código del documento");
  const ncPage = await get(`/quality/${nc.id}`, "owner");
  assert.ok(ncPage.html.includes("Sin revisión de audio en la liberación"), "la NC muestra su causa raíz");
  const rvdNew = await get("/quality/forms/revision-direccion/new", "owner");
  assert.ok(rvdNew.html.includes("Ya llenamos la mayor parte"), "la revisión por la dirección llega prellenada");
  assert.deepEqual(bad, [], `pantallas con problemas:\n${bad.join("\n")}`);

  // ── 7. Sistema integrado y lo reservado ──
  const formsPage = (await get("/quality/forms", "owner")).html;
  assert.ok(!formsPage.includes("Lo que afecta al ambiente") && formsPage.includes("Leyes que nos aplican"), "sin normas extra: solo ISO 9001 y lo común");
  await prisma.organization.update({ where: { id: org.id }, data: { settings: { qualityStandards: ["iso14001", "iso45001", "iso27001", "antisoborno"] } } });
  const formsAll = (await get("/quality/forms", "owner")).html;
  for (const t of ["Lo que afecta al ambiente", "Abrir SG-SST", "Controles de seguridad (los 93)", "Conocer al cliente o proveedor", "Reservado"]) assert.ok(formsAll.includes(t), `con todas las normas, Formatos muestra «${t}»`);
  const homeAll = (await get("/quality", "owner")).html;
  assert.ok(homeAll.includes("Registrar los residuos del mes") && homeAll.includes("ISO 37001"), "el resumen suma las tareas y nombra las normas activas");
  assert.ok((await get("/quality/indicadores", "owner")).html.includes("Residuos aprovechados"), "las metas suman las de las normas activas");
  const normas = await get("/quality/normas", "owner");
  assert.ok(normas.status === 200 && normas.html.includes("Guardar normas"), "la dueña puede cambiar las normas");
  const normasAud = await get("/quality/normas", "auditor");
  assert.ok(normasAud.status === 200 && !normasAud.html.includes("Guardar normas"), "el auditor ve las normas sin poder cambiarlas");
  // Reservado: el auditor (sin quality.confidential) no ve señales de alerta ni su lista, y no aparecen en el historial ni en el resumen
  const secret = created.get("senal-alerta")!;
  const secretCode = (await a.db.qualityRecord.findUniqueOrThrow({ where: { id: secret } })).code;
  for (const p of ["/quality/forms/senal-alerta", `/quality/records/${secret}`, `/print/quality/${secret}`, "/quality/forms/senal-alerta/new"]) {
    const r = await get(p, "auditor");
    assert.ok(r.status >= 300 && r.status < 400 && /\/forbidden/.test(r.loc), `auditor ${p}: reservado (${r.status} ${r.loc})`);
  }
  for (const p of ["/quality", "/quality/registros?q=SAL", "/quality/registros?formato=senal-alerta"]) {
    const r = await get(p, "auditor");
    assert.ok(r.status === 200 && !r.html.includes(secretCode), `auditor ${p}: no muestra ${secretCode}`);
  }
  assert.ok((await get("/quality/registros?q=SAL", "owner")).html.includes(secretCode), "la dueña sí lo ve");
  console.log("7. Normas del sistema integrado y formatos reservados: ok");
  console.log(`6. ${readPages.length + writePages.length} pantallas como dueña, permisos de auditor de solo lectura y anónimo en el servidor local: ok`);
  console.log("✓ Prueba de uso del SGC");
  if (process.env.QMS_KEEP === "1") console.log(`Empresa conservada para revisar a mano. Sesión: orkest_session=${tokens.owner}`);
}

main().then(() => (process.env.QMS_KEEP === "1" ? undefined : cleanup())).catch(async (e) => { console.error(e); await cleanup(); process.exit(1); }).finally(() => prisma.$disconnect());
