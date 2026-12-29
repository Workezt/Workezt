import "dotenv/config";
import assert from "node:assert/strict";
import { chainObjects, prefillFromOrder, saveChainSettings } from "@/lib/apps/custom-chain";
import { createCustomEntity, createRecord, updateRecord } from "@/lib/apps/custom-objects";
import { finishPhase, savePhaseSettings, startPhase } from "@/lib/apps/custom-phases";
import { recordSummary } from "@/lib/apps/custom-summary";
import { createProduct } from "@/lib/apps/inventory";
import { createBom, produce, productionLotPlan } from "@/lib/apps/manufacturing";
import { produceForOrder } from "@/lib/apps/order-production";
import { createQuote } from "@/lib/apps/sales";
import { createTransfer, operationType, qtyAt, validateTransfer } from "@/lib/apps/stock";
import { buildTrace, findDocument } from "@/lib/apps/traceability";
import { addWorkflowState, editWorkflowState, saveTransition, type TransitionInput } from "@/lib/apps/workflow-editor";
import { decideApproval } from "@/lib/core/approvals";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { formatFieldValue, getFieldDefs } from "@/lib/core/custom-fields";
import { tenantDb } from "@/lib/core/db";
import { getEntity } from "@/lib/core/entities";
import { hasPermission, isRestricted, membershipPermissions } from "@/lib/core/permissions";
import { prisma } from "@/lib/core/prisma";
import { executeTransition, getWorkflow } from "@/lib/core/workflow";
import { applyTemplate } from "@/lib/templates/apply";

/**
 * Recorrido completo con roles Comercial, Producción y Calidad:
 * cotización → pedido → registro del Builder → producción por fases → control que no pasa y se repite →
 * aprobación → liberación → producción terminada → remisión → entrega. Incluye orden de estados y resumen para aprobar.
 */
const SLUG = "test-builder-flow", MAIL = "@test-builder-flow.local", T = "x:trabajo", L = "x:trabajo:line";
const fails = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error & { errors?: Record<string, string> }) => { assert.match(e.errors ? Object.values(e.errors).join(" | ") : e.message, re); return true; });
const cleanup = async () => {
  await prisma.organization.deleteMany({ where: { slug: { startsWith: SLUG } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: MAIL } } });
};

async function main() {
  await cleanup();
  try {
    const company = async (suffix: string) => {
      const o = await prisma.organization.create({ data: { slug: SLUG + suffix, name: `Taller${suffix}`, status: "ACTIVE" } });
      const db = tenantDb(o.id), sys: ExecContext = { orgId: o.id, db, actorId: null };
      await applyTemplate(sys, "manufacturing", ["sales", "logistics"]);
      const join = async (name: string, key: string) => {
        const role = await db.role.findFirstOrThrow({ where: { key } });
        const user = await prisma.user.create({ data: { email: `${name}${suffix}${MAIL}`, name, passwordHash: "x" } });
        const m = await prisma.membership.create({ data: { organizationId: o.id, userId: user.id, roleId: role.id }, include: { role: true } }), perms = membershipPermissions(m);
        return { ...sys, actorId: user.id, user: { ...user, isPlatformAdmin: false }, org: o, role: { id: role.id, key, name: role.name }, permissions: perms, can: (p: string) => hasPermission(perms, p), restricted: (k: never) => isRestricted(perms, k), hasModule: () => true } as unknown as OrgContext;
      };
      return { o, db, sys, join };
    };
    const { o, db, sys, join } = await company(""), other = await company("-b");
    for (const key of ["SALES", "PRODUCTION", "QUALITY"]) { const r = await db.role.findFirstOrThrow({ where: { key } }); await db.role.update({ where: { id: r.id }, data: { permissions: [...r.permissions, "custom.trabajo.read", "custom.trabajo.write"] } }); }
    const owner = await join("ana", "OWNER"), sales = await join("vero", "SALES"), plant = await join("pablo", "PRODUCTION"), quality = await join("carla", "QUALITY"), intruder = await other.join("intruso", "OWNER");

    // ── El dueño arma el objeto, su flujo y la conexión ──
    const zr = await createProduct(owner, { sku: "ZR", name: "Zirconio", unit: "UND", cost: 100, tracking: "lot" }), crown = await createProduct(owner, { sku: "COR", name: "Corona", unit: "UND", price: 90_000 });
    await createBom(owner, { productId: crown.id, lines: [{ componentId: zr.id, quantity: 1 }] });
    const wh = await db.warehouse.findFirstOrThrow({ where: { active: true }, orderBy: { position: "asc" } });
    const receipt = await createTransfer(owner, { operationTypeId: (await operationType(owner, wh.id, "RECEIPT")).id, lines: [{ productId: zr.id, quantity: 20 }] });
    await validateTransfer(owner, receipt.id, undefined, { lots: { [(await db.transferLine.findFirstOrThrow({ where: { transferId: receipt.id } })).id]: [{ name: "ZR-1", qty: 10 }, { name: "ZR-2", qty: 10 }] } });
    const lot = await db.stockLot.findFirstOrThrow({ where: { name: "ZR-2" } });
    const ent = await createCustomEntity(sys, { key: "trabajo", label: "Trabajo", labelPlural: "Trabajos", prefix: "TJ", hasLines: true, states: ["Creado", "Diseño", "Fabricación", "Control final", "Empaque"] });
    let position = 0;
    const field = (entityType: string, key: string, label: string, type: string, options: object = []) => db.customFieldDefinition.create({ data: { organizationId: o.id, entityType, key, label, type, options, position: position++ } });
    const rel = (entityType: string) => ({ entityType });
    await field(T, "pedido", "Pedido", "relation", rel("sales_order")); await field(T, "op", "Orden", "relation", rel("production")); await field(T, "cliente", "Clínica", "relation", rel("customer")); await field(T, "producto", "Producto", "relation", rel("product"));
    await field(T, "unidades", "Unidades", "number"); await field(T, "requiere", "Requiere aprobación del diseño", "boolean"); await field(T, "aprobado", "Aprobado por la clínica el", "datetime"); await field(T, "motivo", "Motivo de corrección", "textarea");
    await field(L, "fase", "Fase", "select", [{ value: "dis", label: "Diseño" }, { value: "fab", label: "Fabricación" }]); await field(L, "material", "Material", "relation", rel("product")); await field(L, "lote", "Lote", "relation", rel("lot"));
    await field(L, "inicio", "Inicio", "datetime"); await field(L, "fin", "Fin", "datetime"); await field(L, "por", "Realizado por", "user");
    const wf = async () => (await getWorkflow(db, T))!, labels = async () => (await wf()).states.map((s) => s.label);

    // Orden de los estados: uno nuevo entra donde se pide, y se puede mover
    await addWorkflowState(owner, (await wf()).id, { key: "clinica", label: "Aprobación de la clínica", color: "cyan", isFinal: false, after: "s4" });
    assert.deepEqual(await labels(), ["Creado", "Diseño", "Fabricación", "Control final", "Empaque", "Aprobación de la clínica", "Cancelado"]);
    const clinic = (await wf()).states.find((s) => s.key === "clinica")!, move = (d: object) => wf().then((w) => editWorkflowState(owner, w.id, clinic.id, { label: clinic.label, color: "cyan", ...d }));
    await move({ move: "up" }); assert.equal((await labels()).indexOf(clinic.label), 4);
    await move({ position: 3 });
    assert.deepEqual(await labels(), ["Creado", "Diseño", "Aprobación de la clínica", "Fabricación", "Control final", "Empaque", "Cancelado"]);
    await move({ position: 99 }); assert.equal((await labels()).at(-1), clinic.label); await move({ position: 3 });
    assert.deepEqual((await wf()).states.map((s) => s.position), [0, 1, 2, 3, 4, 5, 6]);
    assert.equal((await wf()).states.find((s) => s.isInitial)!.key, "draft");
    await fails(editWorkflowState(intruder, (await wf()).id, clinic.id, { label: "X", color: "blue" }), /./);
    await fails(addWorkflowState(owner, (await wf()).id, { key: "clinica", label: "Otra", color: "blue", isFinal: false }), /Ya existe/);

    const w0 = await wf();
    await prisma.workflowTransition.deleteMany({ where: { workflowId: w0.id, toKey: { not: "canceled" } } });
    const base: TransitionInput = { label: "", fromKey: "", toKey: "", permission: "custom.trabajo.write", guard: null, approval: { mode: "none" }, rules: {} };
    const add = async (label: string, fromKey: string, toKey: string, d: Partial<TransitionInput> = {}) => { await saveTransition(owner, w0.id, { ...base, label, fromKey, toKey, ...d }); return (await wf()).transitions.find((t) => t.label === label)!.id; };
    const design = await add("A diseño", "draft", "s1"), toClinic = await add("Enviar a la clínica", "s1", "clinica");
    const approved = { any: [{ field: "customFields.requiere", op: "is_false" as const }, { field: "customFields.aprobado", op: "is_not_empty" as const }] };
    const make = await add("A fabricación", "clinica", "s2", { guard: approved });
    const control = await add("A control", "s2", "s3", { rules: { lines: { field: "fase", value: "fab", required: ["material", "lote", "inicio", "fin", "por"] }, roles: ["PRODUCTION"] } });
    const back = await add("Devolver", "s3", "s2", { rules: { ask: ["motivo"], roles: ["QUALITY"] } });
    const release = await add("Liberar", "s3", "s4", { approval: { mode: "always", role: "QUALITY", pendingState: "s3" }, rules: { forbidSelf: true } });
    await savePhaseSettings(sys, ent.id, { phaseField: "fase", startField: "inicio", endField: "fin", userField: "por" });
    await saveChainSettings(sys, ent.id, { orderField: "pedido", productionField: "op", customerField: "cliente", productField: "producto", quantityField: "unidades", released: ["s4"], blockProduction: true, blockDelivery: true, requireRecord: "made" });

    // ── Comercial: cotización → pedido → registro desde el pedido ──
    const customer = await db.customer.create({ data: { organizationId: o.id, name: "Clínica Norte", ownerId: sales.user.id } });
    const quote = await createQuote(sales, { customerId: customer.id, lines: [{ productId: crown.id, description: "Corona", quantity: 2, unitPrice: 90_000, taxRate: 0 }] });
    for (const to of ["sent", "approved", "converted"]) { const w = (await getWorkflow(db, "quote"))!, q = await db.quote.findUniqueOrThrow({ where: { id: quote.id } }); await executeTransition(sales, "quote", quote.id, w.transitions.find((t) => t.fromKey === q.status && t.toKey === to)!.id); }
    const so = await db.salesOrder.findFirstOrThrow({ where: { customerId: customer.id }, include: { lines: true } });
    const obj = (await chainObjects(sys))[0], initial = await prefillFromOrder(sales, obj, so.id, so.lines[0].id);
    assert.deepEqual([initial?.cliente, initial?.producto, initial?.unidades], [customer.id, crown.id, 2]);
    const rec = await createRecord(sales, "trabajo", { ...initial, requiere: "true" });
    assert.equal(rec.number, "TJ-00001");
    const go = (ctx: OrgContext, t: string, answers?: Record<string, unknown>) => executeTransition(ctx, T, rec.id, t, undefined, answers);
    const data = async () => (await db.customRecord.findFirstOrThrow({ where: { id: rec.id } })).data as Record<string, unknown>;
    const lines = async () => (await db.customRecordLine.findMany({ where: { recordId: rec.id }, orderBy: { position: "asc" } }));
    const status = async () => (await db.customRecord.findFirstOrThrow({ where: { id: rec.id } })).status;

    // ── Producción: orden, diseño y aprobación de la clínica ──
    await produceForOrder(plant, so.id);
    const mo = await db.productionOrder.findFirstOrThrow({ where: { salesOrderId: so.id } }), moFlow = (await getWorkflow(db, "production"))!;
    await executeTransition(plant, "production", mo.id, moFlow.transitions.find((t) => t.fromKey === "draft" && t.toKey === "confirmed")!.id);
    await updateRecord(plant, "trabajo", rec.id, { ...(await data()), op: mo.id });
    await go(plant, design); await go(plant, toClinic);
    await fails(go(plant, make), /condiciones/);
    await updateRecord(sales, "trabajo", rec.id, { ...(await data()), aprobado: "2026-12-28 16:00" });
    const def = (await getFieldDefs(db, T)).find((d) => d.key === "aprobado")!;
    assert.match(formatFieldValue(def, (await data()).aprobado), /4:00/, "la hora se ve como se escribió");
    await go(plant, make);

    // ── Fabricación con material, lote, responsable y horas; el control no pasa y se repite ──
    const phase = async (material: boolean) => { await startPhase(plant, "trabajo", rec.id, "Fabricación"); const l = (await lines()).at(-1)!; await finishPhase(plant, "trabajo", rec.id, l.id, material ? { material: zr.id, lote: lot.id } : {}); };
    await fails(go(plant, control), /falta una línea con Fase «Fabricación»/);
    await phase(true);
    await fails(go(sales, control), /solo lo puede hacer: Producción/);
    await go(plant, control);
    await fails(go(plant, back, { motivo: "x" }), /solo lo puede hacer: Calidad/);
    await fails(go(quality, back), /Motivo de corrección es obligatorio/);
    await go(quality, back, { motivo: "Margen corto" });
    assert.deepEqual([await status(), (await data()).motivo], ["s2", "Margen corto"]);
    await phase(true); await go(plant, control);
    const done = (await lines()).map((l) => l.data as Record<string, string>);
    assert.equal(done.length, 2, "quedan las dos vueltas");
    for (const l of done) { assert.deepEqual([l.material, l.lote, l.por], [zr.id, lot.id, plant.user.id]); assert.ok(l.fin >= l.inicio); }
    assert.equal(await qtyAt(owner, zr.id, wh.stockLocationId!), 20, "las fases no descuentan inventario");

    // ── Sin liberación no se termina la orden ni se despacha ──
    const out = async () => db.transfer.findFirstOrThrow({ where: { sourceType: "sales_order", sourceId: so.id, status: { notIn: ["done", "canceled"] } }, include: { lines: true } });
    await fails(produce(plant, mo.id), /Falta liberar TJ-00001 \(Control final\)/);
    await fails(validateTransfer(plant, (await out()).id), /Falta liberar TJ-00001/);

    // ── Calidad libera, y nadie aprueba lo suyo ──
    await go(plant, release);
    const ask = await db.approval.findFirstOrThrow({ where: { entityId: rec.id, status: "PENDING" } });
    // La tarjeta para aprobar muestra el registro, no «0 · $ 0»; cada quien ve lo que puede ver
    const card = (await recordSummary(quality, "trabajo", (await getEntity(T).load(db, rec.id))!))!;
    assert.deepEqual([card.object, card.status, card.lines.length, card.moreLines], ["Trabajo", "Control final", 2, 0]);
    assert.ok(card.fields.some((f) => f.label === "Clínica" && f.value === "Clínica Norte") && card.fields.some((f) => f.label === "Pedido" && f.value === so.number));
    assert.match(card.lines[0], /^Fabricación · ZR · Zirconio · ZR-2 · .* · pablo$/);
    assert.equal(await recordSummary(intruder, "trabajo", { customFields: {} }), null);
    await fails(decideApproval(plant, ask.id, true), /Solo Calidad/);
    await fails(decideApproval(sales, ask.id, true), /Solo Calidad/);
    await fails(produce(plant, mo.id), /Falta liberar/);
    await decideApproval(quality, ask.id, true);
    assert.equal(await status(), "s4");

    // ── Orden terminada con el lote anotado, remisión y entrega ──
    const plan = (await productionLotPlan(plant, mo.id)).components[0];
    assert.deepEqual([plan.lots[0].name, plan.lots[0].recordedIn], ["ZR-2", "TJ-00001"]);
    // Como la pantalla: el servidor exige los lotes y el formulario llega con los sugeridos
    await fails(produce(plant, mo.id, undefined, { requireLots: true }), /Elige de qué lotes/);
    await produce(plant, mo.id, undefined, { requireLots: true, lots: { [zr.id]: plan.suggested } });
    assert.equal((await db.productionOrder.findUniqueOrThrow({ where: { id: mo.id } })).status, "done");
    const used = await db.lotQuant.findMany({ where: { lotId: lot.id, locationId: wh.stockLocationId! } });
    assert.deepEqual([await qtyAt(owner, zr.id, wh.stockLocationId!), used.reduce((s, q) => s + Number(q.quantity), 0)], [18, 8], "una sola vez, y del lote anotado");
    const shipped = await out(); await validateTransfer(plant, shipped.id);
    await db.deliveryProof.create({ data: { organizationId: o.id, transferId: shipped.id, number: "ENT-1", receivedByName: "Recepción clínica", signatureData: "data:image/png;base64,AA==" } });
    assert.equal(await qtyAt(owner, crown.id, wh.stockLocationId!), 0);

    // ── Trazabilidad completa ──
    assert.deepEqual(await findDocument(owner, "TJ-00001"), { kind: T, id: rec.id });
    const trace = (await buildTrace(owner, T, rec.id))!, nodes = (k: string) => trace.stages.find((s) => s.key === k)!.nodes.map((n) => n.number);
    assert.deepEqual([nodes("quote"), nodes("order"), nodes(T), nodes("production"), nodes("delivery"), nodes("proof")], [[quote.number], [so.number], ["TJ-00001"], [mo.number], [shipped.number], ["ENT-1"]]);

    // ── Otra empresa no ve ni usa nada ──
    assert.equal(await findDocument(intruder, "TJ-00001"), null); assert.equal(await buildTrace(intruder, T, rec.id), null);
    assert.equal(await getEntity(T).load(intruder.db, rec.id), null);
    await fails(go(intruder, release), /no encontrado/); await fails(updateRecord(intruder, "trabajo", rec.id, {}), /no encontrado/); await fails(startPhase(intruder, "trabajo", rec.id, "fab"), /no encontrado/);
    await fails(decideApproval(intruder, ask.id, true), /./);
    console.log("✓ Recorrido completo: cotización, pedido, registro, fases, control repetido, liberación, producción, remisión y entrega");
  } finally { await cleanup(); }
}
main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e?.errors ?? "", e); await prisma.$disconnect(); process.exit(1); });
