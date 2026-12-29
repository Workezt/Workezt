import "dotenv/config";
import assert from "node:assert/strict";
import { finishPhase, savePhaseSettings, startPhase } from "@/lib/apps/custom-phases";
import { createCustomEntity, createRecord, updateRecord } from "@/lib/apps/custom-objects";
import { saveTransition, type TransitionInput } from "@/lib/apps/workflow-editor";
import { decideApproval, mustBeOther } from "@/lib/core/approvals";
import { evaluate } from "@/lib/core/conditions";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { json, tenantDb } from "@/lib/core/db";
import { getEntity } from "@/lib/core/entities";
import { hasPermission, membershipPermissions } from "@/lib/core/permissions";
import { prisma } from "@/lib/core/prisma";
import { availableTransitions, blockedTransitions, executeTransition, getWorkflow } from "@/lib/core/workflow";
import { ensureBaseRoles } from "@/lib/templates/apply";

/** Builder: condiciones con cualquier campo, líneas obligatorias, roles, aprobación «Siempre», no aprobar lo propio y fases. */
const SLUG = "test-builder-rules", MAIL = "@test-builder-rules.local", T = "x:caso", L = "x:caso:line";
const fails = (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error & { errors?: Record<string, string> }) => { assert.match(e.errors ? Object.values(e.errors).join(" | ") : e.message, re); return true; });
const cleanup = async () => {
  await prisma.organization.deleteMany({ where: { slug: { startsWith: SLUG } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: MAIL } } });
};

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Reglas", status: "ACTIVE" } });
  const o2 = await prisma.organization.create({ data: { slug: `${SLUG}-b`, name: "Otra", status: "ACTIVE" } });
  try {
    const db = tenantDb(o.id), sys: ExecContext = { orgId: o.id, db, actorId: null };
    await ensureBaseRoles(sys);
    for (const key of ["QUALITY", "PRODUCTION"]) { const r = await db.role.findFirstOrThrow({ where: { key } }); await db.role.update({ where: { id: r.id }, data: { permissions: [...r.permissions, "custom.caso.read", "custom.caso.write"] } }); }
    const join = async (name: string, roleKey: string) => {
      const role = await db.role.findFirstOrThrow({ where: { key: roleKey } });
      const user = await prisma.user.create({ data: { email: `${name}${MAIL}`, name, passwordHash: "x" } });
      const m = await prisma.membership.create({ data: { organizationId: o.id, userId: user.id, roleId: role.id }, include: { role: true } }), perms = membershipPermissions(m);
      return { ...sys, actorId: user.id, user: { ...user, isPlatformAdmin: false }, org: o, role: { id: role.id, key: roleKey, name: role.name }, permissions: perms, can: (p: string) => hasPermission(perms, p), restricted: () => false, hasModule: () => true } as unknown as OrgContext;
    };
    const owner = await join("ana", "OWNER"), quality = await join("calidad", "QUALITY"), plant = await join("planta", "PRODUCTION");
    await createCustomEntity(sys, { key: "caso", label: "Caso", labelPlural: "Casos", prefix: "ZR", hasLines: true, states: ["Diseño", "Fabricación", "Control", "Liberado"] });
    let position = 0;
    const field = (entityType: string, key: string, label: string, type: string, options: object = []) => db.customFieldDefinition.create({ data: { organizationId: o.id, entityType, key, label, type, options, position: position++ } });
    await field(T, "requiere", "Requiere aprobación", "boolean"); await field(T, "aprobado_el", "Aprobado el", "date"); await field(T, "motivo", "Motivo de corrección", "textarea");
    await field(T, "tipo", "Tipo", "select", [{ value: "a", label: "Alta" }, { value: "b", label: "Baja" }]);
    await field(L, "fase", "Fase", "select", [{ value: "fab", label: "Fabricación" }, { value: "ctl", label: "Control" }]);
    await field(L, "material", "Material", "text"); await field(L, "inicio", "Inicio", "datetime"); await field(L, "fin", "Fin", "datetime"); await field(L, "por", "Realizado por", "user");

    const wf = async () => (await getWorkflow(db, T))!;
    const base: TransitionInput = { label: "", fromKey: "draft", toKey: "s1", permission: "custom.caso.write", guard: null, approval: { mode: "none" }, rules: {} };
    const add = async (d: Partial<TransitionInput>) => { await saveTransition(owner, (await wf()).id, { ...base, ...d }); return (await wf()).transitions.find((t) => t.label === d.label)!.id; };
    const record = (data = {}, lines: Record<string, unknown>[] = []) => createRecord(owner, "caso", data, lines);
    const go = (ctx: OrgContext, id: string, t: string, answers?: Record<string, unknown>) => executeTransition(ctx, T, id, t, undefined, answers);
    const status = async (id: string) => (await db.customRecord.findFirstOrThrow({ where: { id } })).status;
    const facts = async (id: string) => (await getEntity(T).load(db, id))!;
    const why = async (ctx: OrgContext, id: string, label: string) => (await blockedTransitions(ctx, await wf(), T, await facts(id))).find((b) => b.label === label)?.reason;
    const offered = async (ctx: OrgContext, id: string) => (await availableTransitions(ctx, T, await facts(id))).transitions.map((t) => t.label);

    // ── 9. Condiciones con cualquier campo, con O ──
    const design = await add({ label: "Pasar diseño", guard: { any: [{ field: "customFields.requiere", op: "is_false" }, { field: "customFields.aprobado_el", op: "is_not_empty" }] } });
    const a = await record({ requiere: "true" });
    await fails(go(owner, a.id, design), /condiciones/);
    assert.equal(await why(owner, a.id, "Pasar diseño"), "se necesita que Requiere aprobación es falso O Aprobado el tiene valor");
    await updateRecord(owner, "caso", a.id, { requiere: "true", aprobado_el: "28/12/2026" });
    await go(owner, a.id, design); assert.equal(await status(a.id), "s1");
    const free = await record({ requiere: "" }); await go(owner, free.id, design);
    // Valores normalizados y comparaciones con sentido
    await add({ label: "Fecha", guard: { all: [{ field: "customFields.aprobado_el", op: "gte", value: "05/12/2026" }, { field: "customFields.tipo", op: "eq", value: "Alta" }] } });
    assert.deepEqual((await wf()).transitions.find((t) => t.label === "Fecha")!.guard, { all: [{ field: "customFields.aprobado_el", op: "gte", value: "2026-12-05" }, { field: "customFields.tipo", op: "eq", value: "a" }] });
    const day = (op: "gt" | "lte", v: string, x: unknown) => evaluate({ all: [{ field: "d", op, value: v }] }, { d: x });
    assert.deepEqual([day("gt", "2026-12-05", "2026-12-06"), day("gt", "2026-12-05", "2026-12-05T10:00:00.000Z"), day("lte", "2026-12-05", "2026-12-05"), day("gt", "2026-12-05", undefined), evaluate({ all: [{ field: "d", op: "gt", value: "5" }] }, { d: 6 })], [true, false, true, false, true]);
    await fails(add({ label: "X", guard: { all: [{ field: "customFields.tipo", op: "gt", value: "a" }] } }), /no aplica/);
    await fails(add({ label: "X", guard: { all: [{ field: "customFields.tipo", op: "eq", value: "Media" }] } }), /opción válida/);
    await fails(add({ label: "X", guard: { all: [{ field: "customFields.nada", op: "is_empty" }] } }), /incompleta/);

    // Motivo al devolver: se pide cada vez, no sirve el anterior
    const back = await add({ label: "Devolver", fromKey: "s1", toKey: "draft", rules: { ask: ["motivo"] } });
    assert.deepEqual((await availableTransitions(owner, T, await facts(a.id))).transitions.find((t) => t.label === "Devolver")!.ask.map((d) => d.key), ["motivo"]);
    await fails(go(owner, a.id, back), /Motivo de corrección es obligatorio/);
    await go(owner, a.id, back, { motivo: "Margen corto", requiere: "" });
    const after = (await facts(a.id)).customFields as Record<string, unknown>;
    assert.deepEqual([after.motivo, after.requiere, after.aprobado_el, await status(a.id)], ["Margen corto", true, "2026-12-28", "draft"], "solo guarda lo que pide");
    await go(owner, a.id, design);
    await fails(go(owner, a.id, back), /obligatorio/);
    await Promise.all([1, 2, 3].map(() => executeTransition(owner, T, a.id, back, "s1", { motivo: "Color" })));
    assert.equal(await db.activity.count({ where: { entityId: a.id, content: { contains: "Motivo de corrección: Color" } } }), 1, "varios envíos a la vez: un solo registro");
    assert.equal(await db.activity.count({ where: { entityId: a.id, content: { contains: "Margen corto" } } }), 1, "el historial conserva el anterior");
    await fails(add({ label: "X", rules: { ask: ["requiere"] } }), /no se puede pedir/);

    // ── 10. Líneas obligatorias ──
    const lines = { field: "fase", value: "Fabricación", required: ["material", "inicio", "fin", "por"] };
    const made = await add({ label: "Fabricado", fromKey: "s1", toKey: "s2", rules: { lines } });
    const full = { fase: "fab", material: "Zr", inicio: "2026-12-28 08:00", fin: "2026-12-28 09:00", por: plant.user.id };
    await fails(go(owner, free.id, made), /falta una línea con Fase «Fabricación» que tenga Material, Inicio, Fin, Realizado por/);
    await updateRecord(owner, "caso", free.id, {}, [{ ...full, fase: "ctl" }, { ...full, fin: "" }]);
    await fails(go(owner, free.id, made), /falta completar Fin en una línea con Fase «Fabricación»/);
    assert.equal((await offered(owner, free.id)).includes("Fabricado"), false);
    await updateRecord(owner, "caso", free.id, {}, [full]);
    await go(owner, free.id, made);
    await fails(add({ label: "X", rules: { lines: { ...lines, value: "Otra" } } }), /opción válida/);
    await fails(add({ label: "X", rules: { lines: { required: ["nada"] } } }), /ya no existe/);

    // ── 11. Solo ciertos roles ──
    const release = await add({ label: "Liberar", fromKey: "s2", toKey: "s3", rules: { roles: ["QUALITY"] } });
    await fails(go(plant, free.id, release), /«Liberar» solo lo puede hacer: Calidad/);
    await fails(executeTransition(plant, T, free.id, release, "s1"), /solo lo puede hacer/);
    assert.deepEqual([(await offered(plant, free.id)).includes("Liberar"), await why(plant, free.id, "Liberar"), (await offered(quality, free.id)).includes("Liberar")], [false, "lo hace Calidad", true]);
    await go(quality, free.id, release); assert.equal(await status(free.id), "s3");
    await fails(add({ label: "X", rules: { roles: ["NADIE"] } }), /ya no existe/);
    const noWrite = { ...quality, can: (p: string) => p !== "custom.caso.write" && quality.can(p) } as OrgContext;
    await fails(go(noWrite, a.id, design), /Permiso requerido/);

    // ── 12 y 13. Aprobación siempre, y nadie aprueba lo suyo ──
    const ask = await add({ label: "Pedir control", fromKey: "draft", toKey: "s2", approval: { mode: "always", role: "QUALITY", pendingState: "s1" }, rules: { forbidSelf: true, lines } });
    const b = await record({}, [full]);
    assert.deepEqual(await go(owner, b.id, ask), { pendingApproval: true });
    const pending = () => db.approval.findFirstOrThrow({ where: { entityId: b.id, status: "PENDING" } });
    await fails(decideApproval(owner, (await pending()).id, true), /es tuya/);
    await fails(decideApproval(plant, (await pending()).id, true), /Solo Calidad/);
    // Lo exigido se revisa otra vez al aprobar
    await updateRecord(owner, "caso", b.id, {}, [{ ...full, material: "" }]);
    await fails(decideApproval(quality, (await pending()).id, true), /ya no cumple.*Material/);
    assert.equal((await pending()).status, "PENDING");
    await updateRecord(owner, "caso", b.id, {}, [full]);
    await decideApproval(quality, (await pending()).id, true);
    assert.equal(await status(b.id), "s2");
    // Rechazar lo propio (retirarla) sí se puede
    const c = await record({}, [full]); await go(quality, c.id, ask);
    const own = await db.approval.findFirstOrThrow({ where: { entityId: c.id } });
    await fails(decideApproval(quality, own.id, true), /es tuya/); await decideApproval(quality, own.id, false, "me equivoqué");
    assert.equal(await status(c.id), "draft");
    // Sin nadie más que apruebe: avisa y sigue sin poder aprobarse
    await db.membership.updateMany({ where: { userId: quality.user.id }, data: { status: "INACTIVE" as never } }).catch(() => db.membership.deleteMany({ where: { userId: quality.user.id } }));
    const alone = await go(owner, c.id, ask);
    assert.match(alone.warning ?? "", /Nadie más puede aprobarla.*Calidad/);
    await fails(decideApproval(owner, (await db.approval.findFirstOrThrow({ where: { entityId: c.id, status: "PENDING" } })).id, true), /es tuya/);
    // Sin la opción, todo sigue como antes: el Propietario aprueba lo suyo
    assert.equal(await mustBeOther(owner, { requestedById: owner.user.id, requiredRoleKey: "QUALITY", entityType: T, entityId: c.id }), false);

    // Los flujos instalados nombran el campo sin «customFields.»: el aviso y el editor lo reconocen
    await prisma.workflowTransition.update({ where: { id: design }, data: { guard: { all: [{ field: "motivo", op: "is_not_empty" }] } } });
    const bare = await record();
    assert.equal(await why(owner, bare.id, "Pasar diseño"), "falta Motivo de corrección");
    await saveTransition(owner, (await wf()).id, { ...base, id: design, label: "Pasar diseño", guard: { all: [{ field: "motivo", op: "is_not_empty" }] } });
    assert.deepEqual((await wf()).transitions.find((t) => t.id === design)!.guard, { all: [{ field: "customFields.motivo", op: "is_not_empty" }] });

    // ── Editar una transición conserva sus acciones y lo que el editor no muestra ──
    const nested = { all: [{ any: [{ field: "customFields.tipo", op: "eq", value: "a" }] }] };
    await prisma.workflowTransition.update({ where: { id: design }, data: { guard: nested, actions: json([{ type: "ADD_ACTIVITY", content: "x" }]) } });
    await saveTransition(owner, (await wf()).id, { ...base, id: design, label: "Pasar", guard: "keep" });
    const edited = (await wf()).transitions.find((t) => t.id === design)!;
    assert.deepEqual([edited.label, edited.guard, (edited.actions as unknown[]).length], ["Pasar", nested, 1]);
    await fails(saveTransition({ ...sys, orgId: o2.id, db: tenantDb(o2.id) }, (await wf()).id, { ...base, id: design, label: "Intruso" }), /./);

    // ── 14. Fases ──
    const phases = { phaseField: "fase", startField: "inicio", endField: "fin", userField: "por" }, ent = await db.customEntity.findFirstOrThrow({ where: { key: "caso" } });
    const p = await record();
    await fails(startPhase(plant, "caso", p.id, "fab"), /no tiene configurado/);
    await fails(savePhaseSettings(sys, ent.id, { ...phases, startField: "material" }), /Fecha y hora/);
    await savePhaseSettings(sys, ent.id, phases);
    const rows = async (id = p.id) => (await db.customRecordLine.findMany({ where: { recordId: id }, orderBy: { position: "asc" } })).map((l) => ({ id: l.id, ...(l.data as Record<string, string>) }) as Record<string, string>);
    const seen = (await db.customRecord.findFirstOrThrow({ where: { id: p.id } })).updatedAt.toISOString();
    const tries = await Promise.allSettled([1, 2, 3].map(() => startPhase(plant, "caso", p.id, "Fabricación")));
    assert.equal(tries.filter((x) => x.status === "fulfilled").length, 1, "tocar varias veces inicia una sola");
    const [line] = await rows();
    const bogota = new Date(Date.now() - 5 * 3600_000).toISOString().slice(0, 15);
    assert.deepEqual([line.fase, line.por, line.inicio.slice(0, 15), line.fin], ["fab", plant.user.id, bogota, undefined], "hora de Colombia y persona del servidor");
    // Un formulario abierto antes no borra la fase
    await fails(updateRecord(owner, "caso", p.id, { tipo: "a" }, [], seen), /mientras lo editabas/);
    assert.equal((await rows()).length, 1);
    await startPhase(quality, "caso", p.id, "fab"); // otra persona, la misma fase
    await fails(finishPhase(plant, "caso", b.id, line.id, {}), /cambió/);
    await fails(finishPhase({ ...plant, can: () => false } as unknown as OrgContext, "caso", p.id, line.id, {}), /Permiso/);
    await finishPhase(plant, "caso", p.id, line.id, { material: "Zr-1", inicio: "2020-01-01 00:00", por: owner.user.id, fase: "ctl" });
    const closed = (await rows()).find((x) => x.id === line.id)!;
    assert.deepEqual([closed.material, closed.fase, closed.por, closed.inicio, closed.fin.slice(0, 13)], ["Zr-1", "fab", plant.user.id, line.inicio, bogota.slice(0, 13)], "la pantalla no puede cambiar horas ni persona");
    await fails(finishPhase(plant, "caso", p.id, line.id, {}), /ya estaba finalizada/);
    await fails(startPhase(plant, "caso", free.id, "fab"), /cerrado/);
    await fails(startPhase({ ...plant, orgId: o2.id, db: tenantDb(o2.id) } as OrgContext, "caso", p.id, "fab"), /no encontrado/);
    // Con la fase registrada así, el paso que exige la línea avanza
    await go(plant, p.id, design.length ? await add({ label: "A fabricar" }) : ""); await go(plant, p.id, made);
    assert.equal(await status(p.id), "s2");
    // Dos guardados a la vez: uno gana y el otro avisa
    const v = (await db.customRecord.findFirstOrThrow({ where: { id: p.id } })).updatedAt.toISOString();
    const two = await Promise.allSettled([updateRecord(owner, "caso", p.id, { tipo: "a" }, [full], v), updateRecord(owner, "caso", p.id, { tipo: "b" }, [full, full], v)]);
    assert.equal(two.filter((x) => x.status === "fulfilled").length, 1);
    console.log("✓ Builder: condiciones, líneas, roles, aprobaciones y fases");
  } finally { await cleanup(); }
}
main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e?.errors ?? "", e); await prisma.$disconnect(); process.exit(1); });
