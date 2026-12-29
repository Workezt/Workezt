import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { hasPermission, membershipPermissions } from "@/lib/core/permissions";
import { ensureBaseRoles } from "@/lib/templates/apply";
import { installProjectFlow, PROJECT_FLOW, SCOPE_CHANGE_FLOW } from "@/lib/templates/project-flow";
import { createRecord, updateRecord } from "@/lib/apps/custom-objects";
import { availableTransitions, blockedTransitions, executeTransition, getWorkflow } from "@/lib/core/workflow";
import { decideApproval } from "@/lib/core/approvals";
import { getEntity } from "@/lib/core/entities";

/** Flujo de proyectos: recorre todo el camino, sus devoluciones, sus controles y los cambios de alcance. */
const SLUG = "test-project-flow", emails: string[] = [];
const cleanup = async () => { await prisma.organization.deleteMany({ where: { slug: SLUG } }); await prisma.user.deleteMany({ where: { email: { endsWith: "@test-project-flow.local" } } }); };

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Test proyectos", status: "ACTIVE" } });
  try {
    const db = tenantDb(o.id), sys: ExecContext = { orgId: o.id, db, actorId: null };
    await ensureBaseRoles(sys);
    const join = async (key: string): Promise<OrgContext> => {
      const role = await db.role.findFirstOrThrow({ where: { key } }), email = `${key.toLowerCase()}@test-project-flow.local`; emails.push(email);
      const user = await prisma.user.create({ data: { email, name: key, passwordHash: "x" } });
      const m = await prisma.membership.create({ data: { organizationId: o.id, userId: user.id, roleId: role.id }, include: { role: true } });
      const perms = membershipPermissions(m);
      return { ...sys, actorId: user.id, user: { ...user, isPlatformAdmin: false }, org: o, role: { id: role.id, key, name: role.name }, permissions: perms, can: (p: string) => hasPermission(perms, p), restricted: () => false, hasModule: () => true } as unknown as OrgContext;
    };
    const owner = await join("OWNER"), boss = await join("MANAGEMENT"), quality = await join("QUALITY");
    await assert.rejects(installProjectFlow(sys, "NO_EXISTE"), /no existe/);
    await installProjectFlow(sys, "OWNER");
    await assert.rejects(installProjectFlow(sys, "OWNER"), /Ya existe/);

    // 1. Coherencia: toda etapa se alcanza, ninguna sin salida, y las condiciones usan campos que existen
    for (const f of [PROJECT_FLOW, SCOPE_CHANGE_FLOW]) {
      const wf = (await getWorkflow(db, `x:${f.key}`))!, keys = new Set(wf.states.map((s) => s.key)), fields = new Set(f.fields.map((x) => x.key));
      const reach = new Set([wf.states.find((s) => s.isInitial)!.key]);
      for (let n = -1; n !== reach.size;) { n = reach.size; for (const t of f.steps) if (reach.has(t.from)) { reach.add(t.to); if (t.approval) reach.add(t.approval.pendingState); } }
      assert.deepEqual([...keys].filter((k) => !reach.has(k)), []);
      for (const s of wf.states) if (!s.isFinal && !f.steps.some((t) => t.approval?.pendingState === s.key)) assert.ok(f.steps.some((t) => t.from === s.key), `${s.key} sin salida`);
      for (const t of f.steps) { assert.ok(keys.has(t.from) && keys.has(t.to)); for (const k of t.need ?? []) assert.ok(fields.has(k), k); }
    }
    console.log("1. etapas y condiciones coherentes: ok");

    const type = "x:proyecto", load = (id: string, t = type) => getEntity(t).load(db, id) as Promise<Record<string, unknown>>;
    const go = async (ctx: OrgContext, id: string, to: string, t = type) => {
      const e = await load(id, t);
      return executeTransition(ctx, t, id, (await getWorkflow(db, t))!.transitions.find((x) => x.fromKey === e.status && x.toKey === to)!.id);
    };
    const customer = await db.customer.create({ data: { organizationId: o.id, name: "Cliente" } });
    const employee = await db.employee.create({ data: { organizationId: o.id, name: "Responsable" } });
    const data: Record<string, unknown> = { nombre: "Torre 1" };
    const p = await createRecord(owner, "proyecto", data);
    assert.equal(p.number, "PRY-00001");
    const set = async (v: Record<string, unknown>) => { Object.assign(data, v); await updateRecord(owner, "proyecto", p.id, data); };

    // 2. Sin los datos no avanza, y dice cuáles faltan
    await assert.rejects(go(owner, p.id, "brief"), /condiciones/);
    const first = await load(p.id), wf = (await getWorkflow(db, type))!;
    assert.deepEqual((await blockedTransitions(owner, wf, type, first)).find((b) => b.label === "Iniciar brief")?.reason, "falta Cliente, Responsable del proyecto");
    assert.deepEqual((await availableTransitions(owner, type, first)).transitions, []);
    assert.deepEqual(await blockedTransitions(quality, wf, type, first), [], "no se le muestra a quien no puede dar el paso");
    console.log("2. avisa qué falta: ok");

    // 3. Comercial, con devoluciones y aprobación
    await set({ cliente: customer.id, responsable: employee.id, brief: "b" }); await go(boss, p.id, "brief"); await go(boss, p.id, "viabilidad"); await go(boss, p.id, "brief"); await go(boss, p.id, "viabilidad");
    await set({ viabilidad: "ok" }); await go(boss, p.id, "costeo");
    await set({ costo_estimado: 100, valor_oferta: 150, iva_upme: "pleno", cotizacion: "COT-1" });
    const ask = async () => { assert.equal((await go(boss, p.id, "cliente")).pendingApproval, true); assert.equal((await load(p.id)).status, "aprobacion"); return db.approval.findFirstOrThrow({ where: { entityId: p.id, status: "PENDING" } }); };
    let a = await ask();
    await assert.rejects(decideApproval(boss, a.id, true), /Solo Propietario/);
    await decideApproval(owner, a.id, false, "Subir margen"); assert.equal((await load(p.id)).status, "costeo");
    a = await ask(); await decideApproval(owner, a.id, true); assert.equal((await load(p.id)).status, "cliente");
    await go(boss, p.id, "contrato"); await set({ contrato: "OC-9", condicion_pago: "anticipo" }); await go(boss, p.id, "pago");
    await assert.rejects(go(owner, p.id, "plan"), /condiciones/);
    await set({ pago_listo: "true" });
    await assert.rejects(go(boss, p.id, "plan"), /Permiso requerido/);
    await go(owner, p.id, "plan");
    console.log("3. comercial, aprobación y anticipo: ok");

    // 4. Suministro: solo Calidad decide la inspección
    await set({ plan: "x", fecha_entrega: "2027-01-31" }); await go(boss, p.id, "ingenieria"); await set({ planos_bom: "v1" }); await go(boss, p.id, "ruta");
    await set({ requisicion: "RQ-1", ruta: ["propia", "importacion"] }); await go(boss, p.id, "compra"); await set({ compras: "OC-1" }); await go(boss, p.id, "ejecucion");
    await set({ produccion: "OP-1", anticorrosivo: "hecha" }); await go(boss, p.id, "inspeccion"); await set({ inspeccion: "ok" });
    await assert.rejects(go(boss, p.id, "embalaje"), /Permiso requerido/);
    await go(quality, p.id, "ejecucion"); await go(boss, p.id, "inspeccion"); await go(quality, p.id, "embalaje");
    console.log("4. ruta, compra, fabricación e inspección: ok");

    // 5. Entregas parciales y cierre solo con acta, facturas y cartera
    await set({ empaque: "1 caja" }); await go(boss, p.id, "despacho"); await set({ remisiones: "R1" }); await go(boss, p.id, "entrega"); await go(boss, p.id, "despacho"); await go(boss, p.id, "entrega");
    await assert.rejects(go(boss, p.id, "liquidacion"), /condiciones/);
    await set({ acta_firmada: "true" }); await go(boss, p.id, "liquidacion"); await set({ costo_real: 110, facturas: "FV-1" });
    await assert.rejects(go(boss, p.id, "posventa"), /condiciones/);
    await set({ cartera_conciliada: "true" }); await go(boss, p.id, "posventa"); await go(boss, p.id, "terminado");
    await assert.rejects(updateRecord(owner, "proyecto", p.id, data), /cerrado/);
    console.log("5. entregas, cierre y garantía: ok");

    // 6. Cambio de alcance: aprobación interna y aceptación escrita
    const C = "x:cambio_alcance", v: Record<string, unknown> = { titulo: "Más altura", proyecto: p.number, detalle: "d", impacto: "i", valor: -5, dias: 0 };
    const c = await createRecord(owner, "cambio_alcance", v);
    assert.equal(c.number, "CAM-00001");
    await go(boss, c.id, "impacto", C); await go(boss, c.id, "cliente", C);
    await decideApproval(owner, (await db.approval.findFirstOrThrow({ where: { entityId: c.id, status: "PENDING" } })).id, true);
    await assert.rejects(go(boss, c.id, "actualizacion", C), /condiciones/);
    await updateRecord(owner, "cambio_alcance", c.id, { ...v, aceptacion: "correo", actualizado: "true" });
    await go(boss, c.id, "actualizacion", C); await go(boss, c.id, "aplicado", C);
    console.log("6. cambio de alcance: ok");
    console.log("OK: flujo de proyectos");
  } finally { await cleanup(); await prisma.$disconnect(); }
}
main().catch((e) => { console.error(e); process.exit(1); });
