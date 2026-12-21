import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { ensureBaseRoles, enableModules } from "@/lib/templates/apply";
import { createCustomEntity, createRecord, getCustomEntity, updateRecord } from "@/lib/apps/custom-objects";
import { validateField } from "@/lib/core/custom-fields";
import { availableTransitions, executeTransition } from "@/lib/core/workflow";
import { checkActions } from "@/lib/core/automations";
import { decodeCsv, importBatch, parseCsv, suggestMapping, targetFields, validateRows } from "@/lib/import/engine";
import { createCustomer } from "@/lib/apps/crm";

/** Builder (objetos, campos, flujos), automatizaciones e importación. */
const SLUGS = ["test-bai", "test-bai-b"], EMAILS = ["admin@test-bai.local", "ana@test-bai.local", "afuera@test-bai.local"];

async function cleanup() {
  await prisma.organization.deleteMany({ where: { slug: { in: SLUGS } } });
  await prisma.user.deleteMany({ where: { email: { in: EMAILS } } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUGS[0], name: "Test Builder", status: "ACTIVE" } });
  const ob = await prisma.organization.create({ data: { slug: SLUGS[1], name: "Otra empresa", status: "ACTIVE" } });
  try {
    const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
    const B: ExecContext = { orgId: ob.id, db: tenantDb(ob.id), actorId: null };
    await ensureBaseRoles(base); await ensureBaseRoles(B);
    await enableModules(base, ["crm", "products", "automations"]);
    const owner = await base.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    const ownerB = await B.db.role.findFirstOrThrow({ where: { key: "OWNER" } });
    const [admin, ana, afuera] = await Promise.all(EMAILS.map((email, i) => prisma.user.create({ data: { email, name: ["Admin", "Ana Pérez", "Afuera"][i], passwordHash: "x" } })));
    for (const u of [admin, ana]) await base.db.membership.create({ data: { organizationId: o.id, userId: u.id, roleId: owner.id } });
    await B.db.membership.create({ data: { organizationId: ob.id, userId: afuera.id, roleId: ownerB.id } });
    const as = (id: string, perms: string[] = ["*"]) => ({
      ...base, actorId: id, user: { id, name: "", email: "", isPlatformAdmin: false },
      can: (p: string) => perms.includes("*") || perms.includes(p), restricted: () => false,
    }) as unknown as OrgContext;
    const A = as(admin.id);

    // ── 1. Builder: objeto con campos de todos los tipos ──
    const ent = await createCustomEntity(A, { key: "", label: "Visita técnica", labelPlural: "Visitas técnicas", hasLines: true, states: ["Programada", "En curso", "Realizada"] });
    assert.equal(ent.key, "visita_tecnica");
    await assert.rejects(createCustomEntity(A, { key: "", label: "Visita técnica", labelPlural: "x" }), /Ya existe/);
    await assert.rejects(createCustomEntity(A, { key: "otra", label: "Otra", labelPlural: "Otras", prefix: "FV" }), /ya se usa/);
    const ET = "x:visita_tecnica";
    const field = (key: string, type: string, extra: object = {}) => base.db.customFieldDefinition.create({ data: { organizationId: o.id, entityType: ET, key, label: key, type, ...extra } });
    await field("titulo", "text", { required: true });
    await field("valor", "currency");
    await field("fecha", "date");
    await field("correo", "email");
    await field("zona", "select", { options: [{ value: "norte", label: "Norte" }, { value: "sur", label: "Sur" }] });
    await field("tags", "multiselect", { options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] });
    await field("urgente", "boolean");
    await field("tecnico", "user");
    await field("cliente", "relation", { options: { entityType: "customer" } });
    await base.db.customFieldDefinition.create({ data: { organizationId: o.id, entityType: `${ET}:line`, key: "item", label: "Ítem", type: "text", required: true } });
    const cliente = await createCustomer(A, { name: "ACME S.A.S." });
    const clienteB = await createCustomer({ ...B, actorId: afuera.id }, { name: "De otra empresa" });

    await assert.rejects(createRecord(A, ent.key, {}), /titulo es obligatorio/);
    await assert.rejects(createRecord(A, ent.key, { titulo: "x", correo: "no-es-correo" }), /email válido/);
    await assert.rejects(createRecord(A, ent.key, { titulo: "x", zona: "oeste" }), /no es una opción válida/);
    await assert.rejects(createRecord(A, ent.key, { titulo: "x", valor: "abc" }), /numérico/);
    await assert.rejects(createRecord(A, ent.key, { titulo: "x" }, [{ item: "" }]), (e: { errors: Record<string, string> }) => Object.keys(e.errors)[0].startsWith("línea 1"));
    // Usuario y cliente de otra empresa no se pueden enlazar
    await assert.rejects(createRecord(A, ent.key, { titulo: "x", tecnico: afuera.id }), /no existe/);
    await assert.rejects(createRecord(A, ent.key, { titulo: "x", cliente: clienteB.id }), /no existe/);
    const rec = await createRecord(A, ent.key, {
      titulo: "Revisión", valor: "1.234.567,89", fecha: "31/12/2026", correo: "Ana@X.co", zona: "Norte", tags: ["A", "b"], urgente: "sí", tecnico: ana.id, cliente: cliente.id,
    }, [{ item: "Filtro" }]);
    const data = rec.data as Record<string, unknown>;
    assert.equal(data.valor, 1234567.89);
    assert.equal(data.fecha, "2026-12-31");
    assert.equal(data.correo, "ana@x.co");
    assert.deepEqual(data.tags, ["a", "b"]);
    assert.equal(data.urgente, true);
    assert.equal(rec.status, "draft");
    assert.equal(validateField({ key: "n", label: "n", type: "number", required: false, options: [], validation: {} }, "1.500")[0], 1500);
    console.log("1. Objeto, campos de todos los tipos, validaciones y formato colombiano OK");

    // ── 2. Empresas separadas ──
    assert.equal(await getCustomEntity(B, ent.key), null);
    assert.equal(await B.db.customRecord.findFirst({ where: { id: rec.id } }), null);
    await assert.rejects(createRecord(B, ent.key, { titulo: "x" }), /Objeto no encontrado/);
    console.log("2. La otra empresa no ve el objeto ni sus registros");

    // ── 3. Flujo de estados: no se salta estados, pide permiso, no cruza objetos ──
    const { transitions } = await availableTransitions(A, ET, rec as unknown as Record<string, unknown>);
    assert.deepEqual(transitions.map((t) => t.toKey).sort(), ["canceled", "s1"]);
    const wf = await base.db.workflow.findFirstOrThrow({ where: { entityType: ET }, include: { transitions: true } });
    const skip = wf.transitions.find((t) => t.fromKey === "s1" && t.toKey === "s2")!;
    await assert.rejects(executeTransition(A, ET, rec.id, skip.id), /no aplica al estado actual/);
    const toS1 = wf.transitions.find((t) => t.fromKey === "draft" && t.toKey === "s1")!;
    const lector = as(ana.id, [`custom.${ent.key}.read`]);
    await assert.rejects(executeTransition(lector, ET, rec.id, toS1.id), /Permiso requerido/);
    // Con permiso sobre otro objeto no se mueve un registro de este
    const otro = await createCustomEntity(A, { key: "compra", label: "Compra", labelPlural: "Compras" });
    const wfOtro = await base.db.workflow.findFirstOrThrow({ where: { entityType: "x:compra" }, include: { transitions: true } });
    const otroT = wfOtro.transitions.find((t) => t.fromKey === "draft" && t.toKey === "s1")!;
    await assert.rejects(executeTransition(as(ana.id, ["custom.compra.write"]), `x:${otro.key}`, rec.id, otroT.id), /no encontrado/);
    assert.equal((await base.db.customRecord.findUniqueOrThrow({ where: { id: rec.id } })).status, "draft");
    await executeTransition(A, ET, rec.id, toS1.id);
    await executeTransition(A, ET, rec.id, skip.id);
    await assert.rejects(updateRecord(A, ent.key, rec.id, { titulo: "cambio" }), /cerrado/);
    console.log("3. Flujo: sin saltos, con permiso, sin cruzar objetos, final no editable");

    // ── 4. Automatizaciones ──
    const auto = (name: string, trigger: string, actions: object[], conditions: object = { all: [] }, enabled = true) =>
      base.db.automation.create({ data: { organizationId: o.id, name, trigger, actions: actions as object[], conditions, enabled } });
    await auto("Aviso urgente", "CustomRecordCreated", [{ type: "NOTIFY", to: "owner", title: "Nueva {{number}}" }, { type: "CREATE_TASK", title: "Atender {{number}}", assignTo: "owner", dueInDays: 2 }],
      { all: [{ field: "customFields.urgente", op: "is_true" }] });
    await auto("Desactivada", "CustomRecordCreated", [{ type: "NOTIFY", to: "owner", title: "no debe llegar" }], { all: [] }, false);
    await auto("Falla", "CustomRecordCreated", [{ type: "ADD_ACTIVITY", content: "Antes del fallo" }, { type: "SET_FIELD", field: "no_existe", value: "x" }]);
    await auto("Afuera", "CustomRecordCreated", [{ type: "NOTIFY", to: { user: afuera.id }, title: "fuga" }]);
    // Bucle: cada cambio de estado vuelve a cambiarlo
    await auto("Ping", "CustomRecordStatusChanged", [{ type: "SET_STATUS", status: "s1" }], { all: [{ field: "event.to", op: "eq", value: "draft" }] });
    await auto("Pong", "CustomRecordStatusChanged", [{ type: "SET_STATUS", status: "draft" }], { all: [{ field: "event.to", op: "eq", value: "s1" }] });

    const r1 = await createRecord(A, ent.key, { titulo: "Urgente", urgente: "true" });
    const r2 = await createRecord(A, ent.key, { titulo: "Normal" });
    const notes = await base.db.notification.findMany({ where: { userId: admin.id } });
    assert.ok(notes.some((n) => n.title === `Nueva ${r1.number}`));
    assert.ok(!notes.some((n) => n.title === `Nueva ${r2.number}`), "la condición no se cumple para r2");
    assert.ok(!notes.some((n) => n.title === "no debe llegar"), "las desactivadas no corren");
    assert.equal(await prisma.notification.count({ where: { userId: afuera.id } }), 0, "no se notifica a alguien de otra empresa");
    assert.equal(await base.db.task.count({ where: { sourceId: r1.id } }), 1);
    const failed = await base.db.automationRun.findFirstOrThrow({ where: { automation: { name: "Falla" } } });
    assert.match(failed.error ?? "", /Acción 2 de 2: .*no existe/);
    assert.deepEqual(failed.result, ["Actividad registrada"], "lo que ya corrió queda en el historial aunque una acción posterior falle");
    // Un aviso por ejecución fallida a quien administra reglas (no uno por acción ni por reintento)
    const failedRuns = await base.db.automationRun.count({ where: { automation: { name: "Falla" } } });
    assert.equal(await base.db.notification.count({ where: { userId: admin.id, title: 'La regla "Falla" falló' } }), failedRuns);
    assert.ok(await base.db.customRecord.findUnique({ where: { id: r2.id } }), "el registro se guarda aunque una regla falle");
    const events = await base.db.domainEvent.findMany({ where: { entityId: r1.id } });
    assert.ok(events.every((e) => e.status === "PROCESSED"));
    // El bucle se corta por profundidad
    const wfT = (await base.db.workflow.findFirstOrThrow({ where: { entityType: ET }, include: { transitions: true } })).transitions;
    await executeTransition(A, ET, r2.id, wfT.find((t) => t.fromKey === "draft" && t.toKey === "s1")!.id);
    const changes = await base.db.domainEvent.count({ where: { entityId: r2.id, type: "CustomRecordStatusChanged" } });
    assert.ok(changes >= 2 && changes <= 4, `bucle acotado (${changes})`);
    assert.ok(await base.db.automationRun.count({ where: { eventId: { in: (await base.db.domainEvent.findMany({ where: { entityId: r2.id }, select: { id: true } })).map((e) => e.id) }, error: { contains: "cadena" } } }), "la regla cortada por profundidad queda registrada");
    // Al guardar, no se acepta una persona de otra empresa ni acciones incompletas
    assert.match(await checkActions(A, "custom", [{ type: "NOTIFY", to: { user: afuera.id }, title: "x" }]) ?? "", /no está en la empresa/);
    assert.equal(await checkActions(A, "custom", [{ type: "NOTIFY", to: { user: ana.id }, title: "x" }]), null);
    assert.match(await checkActions(A, "custom", [{ type: "NOTIFY", title: "" }]) ?? "", /título/);
    assert.match(await checkActions(A, "customer", [{ type: "CREATE_INVOICE" }]) ?? "", /no aplica/);
    console.log("4. Automatizaciones: condición, desactivada, error aislado, sin fuga, bucle acotado");

    // ── 5. Importar ──
    await base.db.customFieldDefinition.create({ data: { organizationId: o.id, entityType: "customer", key: "vendedor", label: "Vendedor", type: "user" } });
    await base.db.customFieldDefinition.create({ data: { organizationId: o.id, entityType: "customer", key: "cupo", label: "Cupo", type: "currency" } });
    const csv = "﻿Nombre;NIT;Ciudad;Vendedor;Cupo\r\n" +
      "Panadería Ñandú;900.123.456-8;Bogotá;ana@test-bai.local;1.500.000,50\r\n" +
      "\"Comercial \"\"La 14\"\"; Ltda\";800111222;Cali;Ana Pérez;2.000\r\n" +
      "ACME S.A.S.;;Medellín;;\r\n" + // ya existe por nombre
      "Otro;900123456;Cali;;\r\n" + // NIT repetido en el archivo
      ";;;;\r\n" + // fila vacía: se ignora
      "Sin vendedor;;Pasto;afuera@test-bai.local;\r\n"; // usuario de otra empresa
    const parsed = parseCsv(decodeCsv(new TextEncoder().encode(csv)));
    assert.deepEqual(parsed.headers, ["Nombre", "NIT", "Ciudad", "Vendedor", "Cupo"]);
    assert.equal(parsed.rows.length, 5);
    assert.equal(parsed.rows[0].Nombre, "Panadería Ñandú");
    assert.equal(parsed.rows[1].Nombre, 'Comercial "La 14"; Ltda');
    // Windows-1252 (Excel en español) también conserva las tildes
    const latin = parseCsv(decodeCsv(Uint8Array.from([0x4e, 0x6f, 0x6d, 0x62, 0x72, 0x65, 0x0a, 0x50, 0x65, 0xf1, 0x61])));
    assert.equal(latin.rows[0].Nombre, "Peña");
    const ctxImp = A;
    const mapping = suggestMapping(parsed.headers, await targetFields(ctxImp, "customer"));
    assert.equal(mapping.Nombre, "name"); assert.equal(mapping.NIT, "taxId"); assert.equal(mapping.Vendedor, "cf.vendedor"); assert.equal(mapping.Cupo, "cf.cupo");
    const { errors, valid } = await validateRows(ctxImp, "customer", parsed.rows, mapping);
    assert.deepEqual(valid, [0, 1]);
    assert.ok(errors.some((e) => e.row === 4 && /Ya existe/.test(e.message)));
    assert.ok(errors.some((e) => e.row === 5 && /Repetido en el archivo/.test(e.message)));
    assert.ok(errors.some((e) => e.row === 6 && /no se encontró/.test(e.message)));
    const job = await base.db.importJob.create({ data: { organizationId: o.id, entityType: "customer", fileName: "c.csv", headers: parsed.headers, rows: parsed.rows, mapping, totalRows: parsed.rows.length, createdById: admin.id, status: "IMPORTING", errors: errors as object[], validRows: valid.length } });
    const res = await importBatch(ctxImp, job.id);
    assert.equal(res.finished, true); assert.equal(res.done, 2);
    const pan = await base.db.customer.findFirstOrThrow({ where: { name: "Panadería Ñandú" } });
    assert.deepEqual(pan.customFields, { vendedor: ana.id, cupo: 1500000.5 });
    // Con número de documento se arma su RUT: el NIT queda con su DV, como en el formulario
    const la14 = await base.db.customer.findFirstOrThrow({ where: { taxId: "800111222-7" } });
    assert.equal((la14.customFields as Record<string, unknown>).cupo, 2000);
    // Repetir la tanda no duplica
    await importBatch(ctxImp, job.id);
    assert.equal(await base.db.customer.count({ where: { name: "Panadería Ñandú" } }), 1);
    assert.equal(await B.db.customer.count({ where: { name: "Panadería Ñandú" } }), 0);
    // Columna mal asignada: no se valida nada
    const bad = await validateRows(ctxImp, "customer", parsed.rows, { Ciudad: "city" });
    assert.ok(bad.errors.some((e) => e.row === 0) && bad.valid.length === 0);
    console.log("5. Importar: BOM, ; y comillas, Windows-1252, números colombianos, duplicados, referencias, sin repetir");

    console.log("OK: Builder, automatizaciones e importación");
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
