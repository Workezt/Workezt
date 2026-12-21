"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import { assertWholeQuantities, adjustStock, archiveWarehouse, cancelTransfer, receiverNames, checkAvailability, closeTransit, createTransfer, createWarehouse, registerInOut, restoreWarehouse, reverseTransfer, setMainWarehouse, transferProducts, updateWarehouse, validateTransfer, type TransferMode } from "@/lib/apps/stock";
import { parseLotText, type LotRequest } from "@/lib/apps/lots";
import { runReplenishment } from "@/lib/apps/replenishment";
import { applyPhysicalCount } from "@/lib/apps/counts";
import { safeAction } from "@/lib/ui/action";
import { visibleTransfer } from "@/lib/apps/crm";
import type { ActionResult } from "@/components/action-form";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const warehouseData = (f: FormData) => ({
  name: s(f, "name"), kind: s(f, "kind"), address: s(f, "address"), contact: s(f, "contact"),
  // Solo si el formulario trae el selector de quién recibe
  receiverIds: f.has("receivers") ? f.getAll("receiverIds").map(String) : undefined,
});
const modeOf = (f: FormData): TransferMode => (["transit", "pending"].includes(s(f, "how")) ? (s(f, "how") as TransferMode) : "now");
const decimal = (v: string) => (v ? Number(v.replace(",", ".")) : NaN);

export async function saveWarehouse(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("inventory.write", "inventory");
    const wh = await createWarehouse(ctx, { code: s(form, "code"), ...warehouseData(form) });
    revalidatePath("/inventory", "layout");
    return { ok: `${wh.name} (${wh.code}) ya está lista para usar` };
  });
}

export async function saveTransfer(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("inventory.write", "inventory");
    const lines = (JSON.parse(s(form, "lines") || "[]") as { productId: string; quantity: number }[]).filter((l) => l.productId);
    let t;
    if (s(form, "mode") === "warehouses") {
      const day = s(form, "scheduledAt");
      if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) return { error: "Fecha inválida" };
      const mode = modeOf(form);
      const r = await transferProducts(ctx, {
        fromWarehouseId: s(form, "fromWarehouseId"), toWarehouseId: s(form, "toWarehouseId"), lines: lines.map((l) => ({ productId: l.productId, quantity: Number(l.quantity) })),
        mode, note: s(form, "origin") || undefined, scheduledAt: mode === "pending" && day ? new Date(`${day}T12:00:00Z`) : undefined, force: s(form, "force") === "1",
      });
      revalidatePath("/inventory", "layout");
      t = { id: r.arrivalId ?? r.id };
    } else {
      // Productos por unidad (sin decimales) no se mueven en fracciones
      await assertWholeQuantities(ctx, lines);
      t = await createTransfer(ctx, {
        operationTypeId: s(form, "operationTypeId"), srcLocationId: s(form, "srcLocationId") || undefined, destLocationId: s(form, "destLocationId") || undefined,
        origin: s(form, "origin") || undefined, partnerName: s(form, "partnerName") || undefined, lines,
      });
    }
    redirect(`/inventory/transfers/${t.id}`);
  });
}

export async function validateTransferAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("inventory.write", "inventory");
    const id = s(form, "id");
    await visibleTransfer(ctx, id);
    const done: Record<string, number> = {};
    for (const [k, v] of form.entries()) if (k.startsWith("done_")) done[k.slice(5)] = Number(v);
    const scannedDelivery = s(form, "mode") === "scan";
    // Lotes / series escritos por línea: "L001:5, L002:3" (o una serie por línea) y vencimiento opcional para lotes nuevos
    const lots: Record<string, LotRequest[]> = {};
    const lotFields = [...form.keys()].filter((k) => k.startsWith("lots_") && s(form, k));
    if (lotFields.length) {
      const t = await ctx.db.transfer.findUniqueOrThrow({ where: { id }, include: { lines: true } });
      const tracking = new Map((await ctx.db.product.findMany({ where: { id: { in: t.lines.map((l) => l.productId) } }, select: { id: true, tracking: true } })).map((p) => [p.id, p.tracking]));
      for (const k of lotFields) {
        const lineId = k.slice(5);
        const line = t.lines.find((l) => l.id === lineId);
        if (!line) continue;
        const qty = done[lineId] ?? Number(line.quantity) - Number(line.doneQty);
        const exp = s(form, `lotexp_${lineId}`);
        lots[lineId] = parseLotText(s(form, k), tracking.get(line.productId) ?? "lot", qty).map((r) => ({ ...r, expiresAt: exp ? new Date(`${exp}T12:00:00Z`) : null }));
      }
    }
    const r = await validateTransfer(ctx, id, done, { scannedDelivery, lots, viaTransit: s(form, "op") === "dispatch" });
    revalidatePath("/inventory/transfers");
    revalidatePath(`/inventory/transfers/${id}`);
    revalidatePath("/inventory", "layout");
    if (r.arrivalId) redirect(`/inventory/transfers/${r.arrivalId}`);
    if (r.backorderId) redirect(`/inventory/transfers/${r.backorderId}`);
    return { ok: "Transferencia validada" };
  });
}

/** Cancelar, revisar disponibilidad, cerrar lo que va en camino o deshacer un movimiento. */
export async function transferAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("inventory.write", "inventory");
    const id = s(form, "id"), op = s(form, "op");
    await visibleTransfer(ctx, id);
    let ok = "";
    if (op === "cancel") { await cancelTransfer(ctx, id); ok = "Transferencia cancelada"; }
    else if (op === "check") ok = (await checkAvailability(ctx, id)) === "ready" ? "Hay existencias: está lista" : "Todavía no alcanza lo disponible en el origen";
    else if (op === "return" || op === "lost") { await closeTransit(ctx, id, op, s(form, "note")); ok = op === "return" ? "La mercancía volvió al almacén de origen" : "Se dio de baja lo que no llegó"; }
    else if (op === "reverse") {
      const r = await reverseTransfer(ctx, id);
      revalidatePath("/inventory", "layout");
      redirect(`/inventory/transfers/${r.id}`); // muestra el movimiento contrario, que dice qué deshizo
    }
    else return { error: "Acción no válida" };
    revalidatePath("/inventory", "layout");
    return { ok };
  });
}

/** Entrada o salida puntual con motivo. */
export async function inOutAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("inventory.write", "inventory");
    const into = s(form, "direction") === "in";
    const reason = [s(form, "reason"), s(form, "note")].filter(Boolean).join(" · ");
    const t = await registerInOut(ctx, { productId: s(form, "productId"), warehouseId: s(form, "warehouseId"), direction: into ? "in" : "out", quantity: decimal(s(form, "quantity")), reason });
    revalidatePath("/inventory", "layout");
    return { ok: `${into ? "Entrada" : "Salida"} registrada (${t.number})` };
  });
}

export async function adjustAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("inventory.write", "inventory");
    const t = await adjustStock(ctx, s(form, "productId"), s(form, "locationId"), decimal(s(form, "quantity")), s(form, "reason") || "Ajuste de inventario");
    revalidatePath("/inventory", "layout");
    return { ok: t ? `Ajuste ${t.number} registrado` : "Sin cambios: la existencia ya era esa" };
  });
}

export async function saveRule(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("inventory.write", "inventory");
    const min = Number(s(form, "minQty")), max = Number(s(form, "maxQty"));
    if (!(max >= min) || min < 0) return { error: "El máximo debe ser ≥ mínimo" };
    const multiple = Number(s(form, "multiple") || 1);
    if (!(Number.isFinite(max) && Number.isFinite(multiple) && multiple > 0)) return { error: "El múltiplo debe ser mayor que cero" };
    const action = s(form, "action");
    const locationIds = [...new Set([s(form, "locationId"), ...(action === "TRANSFER" ? [s(form, "sourceLocationId")] : [])])].filter(Boolean);
    if ((await ctx.db.location.count({ where: { id: { in: locationIds }, kind: "INTERNAL", warehouse: { active: true } } })) !== locationIds.length) return { error: "Elige almacenes activos de tu empresa" };
    if (!(await ctx.db.product.findFirst({ where: { id: s(form, "productId"), kind: "GOODS" }, select: { id: true } }))) return { error: "Producto no encontrado" };
    if (s(form, "supplierId") && !(await ctx.db.supplier.findFirst({ where: { id: s(form, "supplierId") }, select: { id: true } }))) return { error: "Proveedor no encontrado" };
    if (action === "TRANSFER" && !s(form, "sourceLocationId")) return { error: "Indica la bodega de origen" };
    if (s(form, "sourceLocationId") && s(form, "sourceLocationId") === s(form, "locationId")) return { error: "Origen y destino no pueden ser iguales" };
    const data = {
      productId: s(form, "productId"), locationId: s(form, "locationId"), minQty: min, maxQty: max, multiple,
      trigger: s(form, "trigger") || "AUTO", action, sourceLocationId: s(form, "sourceLocationId") || null, supplierId: s(form, "supplierId") || null,
      priority: Math.min(3, Math.max(0, Math.trunc(Number(s(form, "priority") || 1)) || 0)),
    };
    await ctx.db.reorderRule.upsert({
      where: { productId_locationId: { productId: data.productId, locationId: data.locationId } },
      create: { organizationId: ctx.orgId, ...data }, update: data,
    });
    revalidatePath("/inventory/replenishment");
    return { ok: "Regla guardada" };
  });
}

export async function runRules(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("inventory.write", "inventory");
    const ids = form.getAll("ruleId").map(String);
    const res = await runReplenishment(ctx, { manual: true, ...(ids.length ? { ruleIds: ids } : {}) });
    revalidatePath("/inventory/replenishment");
    if (!res.length) return { ok: "Nada que reabastecer: todos los pronósticos están sobre el mínimo" };
    return { ok: res.map((r) => `${r.product}: ${r.skipped ? `omitido (${r.skipped})` : `${r.qty} → ${r.document}`}`).join(" · ") };
  });
}

export async function deleteRule(form: FormData) {
  const ctx = await actionContext("inventory.write", "inventory");
  await ctx.db.reorderRule.deleteMany({ where: { id: s(form, "id") } });
  revalidatePath("/inventory/replenishment");
}

export async function quickTransferAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("inventory.write", "inventory");
    const mode = modeOf(form);
    const t = await transferProducts(ctx, {
      fromWarehouseId: s(form, "fromWarehouseId"), toWarehouseId: s(form, "toWarehouseId"), lines: [{ productId: s(form, "productId"), quantity: decimal(s(form, "quantity")) }],
      mode, note: s(form, "note") || undefined, force: s(form, "force") === "1",
    });
    revalidatePath("/inventory", "layout");
    if (t.dispatcher) return { ok: `${t.number} quedó pendiente: ${t.dispatcher} lo despacha desde su bodega (ya le avisamos)` };
    if (t.arrivalId) {
      const to = await ctx.db.warehouse.findUnique({ where: { id: s(form, "toWarehouseId") }, select: { name: true, receiverIds: true } });
      const who = to?.receiverIds.length ? await receiverNames(ctx, to.receiverIds) : "";
      return { ok: who ? `${t.number} va en camino: ${who} confirma la llegada a ${to!.name}` : `${t.number} va en camino: el destino debe confirmar la llegada en Transferencias` };
    }
    return { ok: mode === "now" ? `Traslado ${t.number} realizado` : `Traslado ${t.number} creado como pendiente` };
  });
}

export async function warehouseAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("inventory.write", "inventory");
    const id = s(form, "id"), op = s(form, "op");
    if (op === "update") await updateWarehouse(ctx, id, warehouseData(form));
    else if (op === "main") await setMainWarehouse(ctx, id);
    else if (op === "archive") await archiveWarehouse(ctx, id);
    else if (op === "restore") await restoreWarehouse(ctx, id);
    revalidatePath("/inventory", "layout");
    return { ok: op === "update" ? "Datos guardados" : op === "main" ? "Ahora es la bodega principal" : op === "archive" ? "Almacén archivado" : "Almacén restaurado" };
  });
}

/** Aplica un conteo físico: ajusta solo los productos cuya cantidad contada difiere de la registrada. */
export async function applyCountAction(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("inventory.write", "inventory");
    const lines: { productId: string; counted: number; expected?: number }[] = [];
    for (const [k, v] of form.entries()) {
      if (!k.startsWith("count:") || String(v).trim() === "") continue;
      lines.push({ productId: k.slice(6), counted: Number(String(v).replace(",", ".")), expected: form.has(`system:${k.slice(6)}`) ? Number(s(form, `system:${k.slice(6)}`)) : undefined });
    }
    // Si algo se movió durante el conteo, refresca lo registrado y conserva lo que la persona escribió
    const r = await applyPhysicalCount(ctx, s(form, "warehouseId"), lines, s(form, "note") || undefined).catch((e) => { if (e?.errors?.stale) revalidatePath("/inventory/counts"); throw e; });
    revalidatePath("/inventory", "layout");
    if (!r.adjusted) return { ok: r.counted === 1 ? "Conteo registrado: el producto coincide, no hubo ajustes" : `Conteo registrado: los ${r.counted} productos coinciden, no hubo ajustes` };
    return { ok: `Conteo aplicado: ${r.adjusted} ${r.adjusted === 1 ? "ajuste" : "ajustes"} de ${r.counted} ${r.counted === 1 ? "producto contado" : "productos contados"}. Quedan en el Kardex.` };
  });
}

/** Edita vencimiento y notas de un lote (el nombre no cambia: es su identidad en la trazabilidad). */
export async function saveLot(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("inventory.write", "inventory");
    const lot = await ctx.db.stockLot.findFirst({ where: { id: s(form, "id") } });
    if (!lot) return { error: "Lote no encontrado" };
    const exp = s(form, "expiresAt");
    if (exp && !/^\d{4}-\d{2}-\d{2}$/.test(exp)) return { error: "Fecha inválida" };
    await ctx.db.stockLot.update({ where: { id: lot.id }, data: { expiresAt: exp ? new Date(`${exp}T12:00:00Z`) : null, notes: s(form, "notes").slice(0, 1000) || null } });
    revalidatePath(`/inventory/lots/${lot.id}`);
    return { ok: "Lote actualizado" };
  });
}

/**
 * Comprobante de entrega (ENT-00001): quién recibió la mercancía de una entrega hecha, con su firma en pantalla.
 * Uno por entrega; queda en la trazabilidad del pedido.
 */
export async function saveDeliveryProof(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("inventory.write", "inventory");
    const { nextNumber } = await import("@/lib/core/db");
    const { addActivity, audit } = await import("@/lib/core/notify");
    const { ValidationError } = await import("@/lib/apps/crm");
    const id = s(form, "transferId");
    await visibleTransfer(ctx, id);
    const t = await ctx.db.transfer.findUniqueOrThrow({ where: { id }, include: { operationType: { select: { kind: true } } } });
    if (t.operationType.kind !== "DELIVERY") throw new ValidationError({ transferId: "Solo las entregas a clientes llevan comprobante" });
    if (t.status !== "done") throw new ValidationError({ transferId: "Valida primero la entrega: el comprobante se firma cuando la mercancía ya salió" });
    if (await ctx.db.deliveryProof.findUnique({ where: { transferId: t.id }, select: { id: true } })) throw new ValidationError({ transferId: "Esta entrega ya tiene comprobante" });
    const name = s(form, "receivedByName").slice(0, 120);
    const signature = s(form, "signature");
    if (name.length < 3) throw new ValidationError({ receivedByName: "Escribe el nombre de quien recibe" });
    if (!signature.startsWith("data:image/png;base64,") || signature.length < 2000) throw new ValidationError({ signature: "Falta la firma de quien recibe" });
    if (signature.length > 600_000) throw new ValidationError({ signature: "La firma es demasiado grande; límpiala y vuelve a firmar" });
    const proof = await ctx.db.deliveryProof.create({
      data: {
        organizationId: ctx.orgId, number: await nextNumber(ctx.db, ctx.orgId, "ENT"), transferId: t.id, receivedByName: name,
        receivedByDocument: s(form, "receivedByDocument").slice(0, 40) || null, signatureData: signature, notes: s(form, "notes").slice(0, 1000) || null,
        createdById: ctx.actorId,
      },
    });
    await addActivity(ctx, "transfer", t.id, `Comprobante de entrega ${proof.number}: recibió ${name}`);
    if (t.sourceType === "sales_order" && t.sourceId) await addActivity(ctx, "sales_order", t.sourceId, `Entrega ${t.number} recibida por ${name} (${proof.number})`);
    await audit(ctx, "DeliveryProofCreated", "transfer", t.id, { number: proof.number });
    revalidatePath(`/inventory/transfers/${t.id}`);
    return { ok: `Comprobante ${proof.number} registrado.` };
  });
}
