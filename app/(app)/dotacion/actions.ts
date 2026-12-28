"use server";

import { parseAmount } from "@/lib/core/parse";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionContext } from "@/lib/core/context";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";
import { ValidationError } from "@/lib/apps/crm";
import {
  cancelDelivery, countGarment, createDotacionPurchase, createDotacionWarehouse, decide, deliver, exchangeSize, importSummary, importWorkbook, openNextPeriod,
  readWorkbook, saveItem, saveKit, setPeriodClosed, setupDotacion, setWarehouse,
} from "@/lib/apps/dotacion/engine";
import { parseSizes, SIZE_SETS } from "@/lib/apps/dotacion/rules";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const on = (f: FormData, k: string) => f.get(k) === "on" || f.get(k) === "1";
const done = () => revalidatePath("/dotacion", "layout");

const write = () => actionContext("dotacion.write", "dotacion");
async function deliverer() {
  const ctx = await actionContext(undefined, "dotacion");
  if (!ctx.can("dotacion.deliver") && !ctx.can("dotacion.write")) throw new Error("Entregar dotación requiere el permiso «Entregar dotación y registrar firmas»");
  return ctx;
}

export async function setupAction(): Promise<ActionResult> {
  return safeAction(async () => {
    await setupDotacion(await write());
    done();
    return { ok: "Dotación lista: catálogo inicial, bodega y periodo actual" };
  });
}

export async function saveItemAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const preset = s(f, "preset");
    const sizes = preset && SIZE_SETS[preset] ? SIZE_SETS[preset].sizes : parseSizes(s(f, "sizes"));
    const price = parseAmount(s(f, "price")) ?? 0;
    if (!(price >= 0)) throw new Error("Escribe un precio válido, por ejemplo 45.000");
    await saveItem(ctx, s(f, "id") || null, {
      name: s(f, "name"), group: s(f, "group"), sizes, hasCut: on(f, "hasCut"), price, aliases: s(f, "aliases").split(/[,;\n]/).map((x) => x.trim()).filter(Boolean),
      active: f.has("activeField") ? on(f, "active") : undefined,
    });
    done();
    return { ok: "Prenda guardada" };
  });
}

export async function warehouseAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    if (s(f, "create") === "1") await createDotacionWarehouse(ctx);
    else await setWarehouse(ctx, s(f, "warehouseId"));
    done();
    return { ok: "Bodega de Dotación guardada" };
  });
}

export async function periodAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  let target = "";
  const r = await safeAction(async () => {
    const ctx = await write();
    const what = s(f, "do");
    if (what === "next") { const p = await openNextPeriod(ctx); target = `/dotacion?p=${p.id}`; }
    else await setPeriodClosed(ctx, s(f, "periodId"), what === "close");
    done();
    return { ok: what === "close" ? "Periodo cerrado: sus entregas quedan para consulta" : "Periodo reabierto" };
  });
  if (r?.error || !target) return r;
  redirect(target);
}

/** Decisión por persona: «1» recibe, «0» no recibe (con motivo), vacío vuelve a la regla. */
export async function decideAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const v = s(f, "value");
    await decide(ctx, s(f, "periodId"), s(f, "employeeId"), v === "" ? null : v === "1", s(f, "reason"));
    done();
    return { ok: v === "" ? "Vuelve a la regla de ley" : v === "1" ? "Recibe en este periodo" : "No recibe en este periodo" };
  });
}

/** Personas con menos de tres meses: las marcadas reciben, las demás no. */
export async function newcomersAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const periodId = s(f, "periodId"), ids = f.getAll("ids").map(String), yes = new Set(f.getAll("yes").map(String));
    for (const id of ids) await decide(ctx, periodId, id, yes.has(id), yes.has(id) ? "Incluida por Talento Humano" : "Tiene menos de tres meses de servicio");
    done();
    return { ok: `Decisión guardada para ${ids.length} ${ids.length === 1 ? "persona" : "personas"}` };
  });
}

export async function saveKitAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const kit: { itemId: string; size: string; qty: number }[] = [];
    for (const i of f.getAll("row").map(String)) {
      if (on(f, `remove.${i}`)) continue;
      kit.push({ itemId: s(f, `item.${i}`), size: s(f, `size.${i}`), qty: Number(s(f, `qty.${i}`)) || 1 });
    }
    const add = s(f, "add.item");
    if (add) {
      if (kit.some((k) => k.itemId === add)) throw new ValidationError({ add: "Esa prenda ya está en el kit" });
      kit.push({ itemId: add, size: s(f, "add.size"), qty: Number(s(f, "add.qty")) || 1 });
    }
    await saveKit(ctx, s(f, "employeeId"), kit, { sex: f.has("sex") ? s(f, "sex") : undefined, site: f.has("site") ? s(f, "site") : undefined });
    done();
    return { ok: "Prendas y tallas guardadas" };
  });
}

export async function purchaseAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  let target = "";
  const r = await safeAction(async () => {
    const ctx = await write();
    if (!ctx.can("purchasing.write")) throw new Error("Crear órdenes de compra requiere el permiso de Compras");
    const groups = f.getAll("g").map(String);
    const prices = Object.fromEntries(groups.map((g) => [g, parseAmount(s(f, `price.${g}`)) ?? 0]).filter(([, v]) => Number(v) > 0));
    const po = await createDotacionPurchase(ctx, s(f, "periodId"), { supplier: s(f, "supplier"), groups, prices, note: s(f, "note") });
    done();
    revalidatePath("/purchasing", "layout");
    target = `/dotacion/comprar?p=${s(f, "periodId")}&ok=${encodeURIComponent(po.number)}`;
  });
  if (r?.error || r?.errors) return r;
  redirect(target);
}

export async function countAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const counted: Record<string, number> = {}, expected: Record<string, number> = {};
    for (const [k, v] of f.entries()) {
      const m = /^c\.(.+)$/.exec(k);
      if (!m || String(v).trim() === "") continue;
      counted[m[1]] = Number(String(v).trim());
      expected[m[1]] = Number(s(f, `e.${m[1]}`) || 0);
    }
    const r = await countGarment(ctx, s(f, "itemId"), s(f, "cut"), counted, expected, s(f, "note"));
    done();
    revalidatePath("/inventory", "layout");
    return { ok: `Conteo guardado: ${r.adjusted} ${r.adjusted === 1 ? "talla ajustada" : "tallas ajustadas"}` };
  });
}

export async function deliverAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await deliverer();
    const lines = f.getAll("on").map(String).map((itemId) => ({ itemId, size: s(f, `size.${itemId}`), qty: Number(s(f, `qty.${itemId}`)) || 1 }));
    const d = await deliver(ctx, { periodId: s(f, "periodId"), employeeId: s(f, "employeeId"), lines, signature: s(f, "signature") || null, signedOnPaper: on(f, "paper"), note: s(f, "note") });
    done();
    revalidatePath(`/hr/employees/${s(f, "employeeId")}`);
    return { ok: `Entrega ${d.number} registrada. Descarga el acta abajo.` };
  });
}

export async function exchangeAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await deliverer();
    const x = await exchangeSize(ctx, { periodId: s(f, "periodId"), employeeId: s(f, "employeeId"), itemId: s(f, "itemId"), size: s(f, "size"), note: s(f, "note") });
    done();
    return { ok: `Cambio de talla ${x.number} registrado` };
  });
}

export async function cancelDeliveryAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await deliverer();
    await cancelDelivery(ctx, s(f, "id"), s(f, "reason"));
    done();
    return { ok: "Anulada: las prendas volvieron a la bodega" };
  });
}

export async function importAction(_: ActionResult, f: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await write();
    const file = f.get("file");
    if (!(file instanceof File) || file.size === 0) return { error: "Elige el archivo de Excel" };
    if (file.size > 8 * 1024 * 1024) return { error: "El archivo pesa más de 8 MB" };
    if (!file.name.toLowerCase().endsWith(".xlsx")) return { error: file.name.toLowerCase().endsWith(".xls") ? "Es un Excel antiguo (.xls). Guárdalo como .xlsx e intenta de nuevo." : "Sube un archivo de Excel (.xlsx)" };
    let sheets;
    try { sheets = await readWorkbook(Buffer.from(await file.arrayBuffer())); }
    catch { return { error: "No se pudo leer el Excel. Ábrelo, guárdalo de nuevo como .xlsx sin contraseña e intenta otra vez." }; }
    const dryRun = on(f, "dryRun");
    const r = await importWorkbook(ctx, sheets, { createPeople: on(f, "createPeople"), createItems: on(f, "createItems"), dryRun });
    if (!dryRun) done();
    return { ok: importSummary(r, dryRun) };
  });
}
