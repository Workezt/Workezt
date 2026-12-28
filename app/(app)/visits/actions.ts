"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { safeAction } from "@/lib/ui/action";
import { assertFile, formFile, saveFile } from "@/lib/core/files";
import type { ActionResult } from "@/components/action-form";
import {
  actorOf, addEquipment, addNote, addPermit, cancelVisit, checkIn, decide, finish, letPass, markNoShow, receive, registerExit, revoke,
  revokePermit, saveSite, saveVisitor, scheduleVisit, setVisitorStatus, updateVisit, type PointKey, type ScheduleInput,
} from "@/lib/apps/visits/engine";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const on = (f: FormData, k: string) => f.get(k) === "on" || f.get(k) === "1";

/** Cualquier permiso de Visitas abre la acción; el motor decide qué puede hacer cada quien. */
async function ctxActor() {
  const ctx = await actionContext(undefined, "visits");
  if (!["visits.read", "visits.schedule", "visits.reception", "visits.manage"].some((p) => ctx.can(p))) throw new Error("No tienes acceso a Visitas");
  return { ctx, actor: await actorOf(ctx) };
}
const done = () => revalidatePath("/visits", "layout");

function scheduleInput(f: FormData): ScheduleInput {
  return {
    siteId: s(f, "siteId"), departmentId: s(f, "departmentId") || null, hostId: s(f, "hostId"), substituteId: s(f, "substituteId") || null,
    firstName: s(f, "firstName"), lastName: s(f, "lastName"), docType: s(f, "docType"), docNumber: s(f, "docNumber"), company: s(f, "company"), plate: s(f, "plate"),
    date: s(f, "date"), time: s(f, "time"), durationMin: Number(s(f, "durationMin")) || 60, reason: s(f, "reason"), priority: s(f, "priority"),
    escort: on(f, "escort"), requireEpsArl: on(f, "requireEpsArl"), entryPolicy: s(f, "entryPolicy"), hostPolicy: s(f, "hostPolicy"),
    recommendation: s(f, "recommendation"), expectedEquipment: s(f, "expectedEquipment"),
  };
}

export async function saveVisit(_: ActionResult, form: FormData): Promise<ActionResult> {
  let target = "";
  const r = await safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const id = s(form, "id");
    if (id) { await updateVisit(ctx, actor, id, scheduleInput(form)); target = `/visits/${id}`; }
    else {
      const { visit, warning } = await scheduleVisit(ctx, actor, scheduleInput(form));
      target = `/visits/${visit.id}${warning ? `?warn=${encodeURIComponent(warning)}` : ""}`;
    }
    done();
  });
  if (r?.error || r?.errors) return r;
  redirect(target);
}

/** Ingreso en recepción: guarda las fotos como evidencia restringida y muestra el resultado (verde, ámbar o rojo). */
export async function checkInVisit(_: ActionResult, form: FormData): Promise<ActionResult> {
  let target = "";
  const r = await safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    if (!actor.reception && !actor.manage) throw new Error("Registrar ingresos requiere el permiso de recepción");
    const photo = async (field: string) => {
      const f = formFile(form, field);
      if (!f) return null;
      return saveFile(ctx, f, { entityType: "visit_evidence", entityId: s(form, "visitId") || null });
    };
    // Las dos se revisan antes de guardar la primera: la foto de un documento no debe quedar de un ingreso que no ocurrió
    for (const f of [formFile(form, "docPhoto"), formFile(form, "photo")]) {
      if (!f) continue;
      if (!/^image\//.test(f.type)) throw new Error("Las fotos deben ser imágenes");
      assertFile(f);
    }
    const docPhotoId = await photo("docPhoto"), photoId = await photo("photo");
    const equipment = [0, 1, 2, 3, 4].map((i) => ({ desc: s(form, `eq.desc.${i}`), serial: s(form, `eq.serial.${i}`), qty: Number(s(form, `eq.qty.${i}`)) || 1 })).filter((e) => e.desc);
    const walk = !s(form, "visitId");
    const saved = [docPhotoId, photoId].filter((x): x is string => !!x);
    const out = await checkIn(ctx, actor, {
      visitId: s(form, "visitId") || null,
      walkIn: walk ? { siteId: s(form, "siteId"), departmentId: s(form, "departmentId") || null, hostId: s(form, "hostId"), reason: s(form, "reason") } : null,
      point: s(form, "point"), docType: s(form, "docType"), docNumber: s(form, "docNumber"), firstName: s(form, "firstName"), lastName: s(form, "lastName"),
      company: s(form, "company"), phone: s(form, "phone"), eps: s(form, "eps"), arl: s(form, "arl"), plate: s(form, "plate"), relation: s(form, "relation"),
      equipment, signature: s(form, "signature") || null, docPhotoId, photoId, consent: on(form, "consent"),
    }).catch(async (e) => {
      // Si el ingreso no quedó registrado, las fotos tampoco se conservan
      if (saved.length) await ctx.db.fileObject.deleteMany({ where: { id: { in: saved }, entityType: "visit_evidence" } });
      throw e;
    });
    // Las fotos de una visita sin cita se enlazan cuando la visita ya existe
    // Doble envío: la llegada ya tenía sus fotos, estas sobran
    if (saved.length && out.title === "La llegada ya estaba registrada") await ctx.db.fileObject.deleteMany({ where: { id: { in: saved }, entityType: "visit_evidence" } });
    else if (walk && saved.length) await ctx.db.fileObject.updateMany({ where: { id: { in: saved } }, data: { entityId: out.visitId } });
    done();
    target = `/visits/${out.visitId}?o=${out.level}&t=${encodeURIComponent(out.title)}&d=${encodeURIComponent(out.detail)}`;
  });
  if (r?.error || r?.errors) return r;
  redirect(target);
}

export async function passVisit(_: ActionResult, form: FormData): Promise<ActionResult> {
  let target = "";
  const r = await safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const id = s(form, "id");
    const out = await letPass(ctx, actor, id);
    done();
    target = `/visits/${id}?o=${out.level}&t=${encodeURIComponent(out.title)}&d=${encodeURIComponent(out.detail)}`;
  });
  if (r?.error || r?.errors) return r;
  redirect(target);
}

const point = (f: FormData): PointKey => (s(f, "point") === "host" ? "host" : "entry");

export async function decideVisit(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const msg = await decide(ctx, actor, s(form, "id"), point(form), s(form, "approve") === "1", s(form, "reason"));
    done();
    return { ok: msg };
  });
}

export async function revokeVisit(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const msg = await revoke(ctx, actor, s(form, "id"), point(form), s(form, "reason"));
    done();
    return { ok: msg };
  });
}

export async function receiveVisit(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const msg = await receive(ctx, actor, s(form, "id"));
    done();
    return { ok: msg };
  });
}

export async function finishVisit(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const msg = await finish(ctx, actor, s(form, "id"));
    done();
    return { ok: msg };
  });
}

export async function exitVisit(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const outs: Record<string, number> = {};
    for (const [k, v] of form.entries()) if (k.startsWith("out.") && String(v).trim() !== "") outs[k.slice(4)] = Number(v);
    const msg = await registerExit(ctx, actor, s(form, "id"), outs, s(form, "note"));
    done();
    return { ok: msg };
  });
}

export async function cancelVisitAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const msg = await cancelVisit(ctx, actor, s(form, "id"), s(form, "reason"));
    done();
    return { ok: msg };
  });
}

export async function noShowVisit(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const msg = await markNoShow(ctx, actor, s(form, "id"));
    done();
    return { ok: msg };
  });
}

export async function addVisitEquipment(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const msg = await addEquipment(ctx, actor, s(form, "id"), { desc: s(form, "desc"), serial: s(form, "serial"), qty: Number(s(form, "qty")) || 1 });
    done();
    return { ok: msg };
  });
}

export async function addVisitNote(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const msg = await addNote(ctx, actor, s(form, "id"), s(form, "note"));
    done();
    return { ok: msg };
  });
}

export async function saveVisitorAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  let target = "";
  const r = await safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    const rec = await saveVisitor(ctx, actor, {
      docType: s(form, "docType"), docNumber: s(form, "docNumber"), firstName: s(form, "firstName"), lastName: s(form, "lastName"), company: s(form, "company"),
      phone: s(form, "phone"), email: s(form, "email"), eps: s(form, "eps"), arl: s(form, "arl"), plate: s(form, "plate"), relation: s(form, "relation"),
    }, s(form, "id") || undefined);
    done();
    target = `/visits/visitors/${rec.id}`;
  });
  if (r?.error || r?.errors) return r;
  redirect(target);
}

export async function setVisitorStatusAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    await setVisitorStatus(ctx, actor, s(form, "id"), s(form, "status"), s(form, "reason"));
    done();
    return { ok: "Estado actualizado" };
  });
}

export async function addPermitAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    await addPermit(ctx, actor, s(form, "id"), { siteId: s(form, "siteId"), departmentId: s(form, "departmentId") || null, validTo: s(form, "validTo"), reason: s(form, "reason") });
    done();
    return { ok: "Permiso registrado" };
  });
}

export async function revokePermitAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    await revokePermit(ctx, actor, s(form, "id"), s(form, "permitId"));
    done();
    return { ok: "Permiso revocado" };
  });
}

export async function saveSiteAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  let target = "";
  const r = await safeAction(async () => {
    const { ctx, actor } = await ctxActor();
    await saveSite(ctx, actor, {
      name: s(form, "name"), address: s(form, "address"), points: s(form, "points").split(/\n|,/), operatorIds: form.getAll("operatorIds").map(String),
      capacity: s(form, "capacity") ? Number(s(form, "capacity")) : null, active: s(form, "active") !== "0",
    }, s(form, "id") || undefined);
    done();
    target = "/visits/settings";
  });
  if (r?.error || r?.errors) return r;
  redirect(target);
}
