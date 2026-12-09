"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionContext } from "@/lib/core/context";
import type { OrgContext } from "@/lib/core/context";
import { getEntity } from "@/lib/core/entities";
import { decodeCsv, IMPORTABLE, importBatch, parseCsv, parseXlsx, suggestMapping, targetFields, validateRows, type RowError } from "@/lib/import/engine";
import { audit } from "@/lib/core/notify";
import { safeAction } from "@/lib/ui/action";
import type { ActionResult } from "@/components/action-form";

const MAX_ROWS = 5000;
/** Por debajo del límite de envío del servidor (9 MB), para dar un mensaje claro. */
const MAX_BYTES = 8 * 1024 * 1024;

function importAccessError(ctx: OrgContext, entityType: string) {
  if (!(IMPORTABLE as readonly string[]).includes(entityType)) return "Entidad no importable";
  const def = getEntity(entityType);
  if (!ctx.hasModule(def.module) || !ctx.can(def.writePermission)) {
    return `Necesitas la app ${def.module} y el permiso ${def.writePermission}`;
  }
}

export async function uploadFile(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("import.run");
    const entityType = String(form.get("entityType"));
    const error = importAccessError(ctx, entityType);
    if (error) return { error };
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return { error: "Selecciona un archivo" };
    if (file.size > MAX_BYTES) return { error: "El archivo pesa más de 8 MB. Divídelo en partes más pequeñas." };
    const name = file.name.toLowerCase();
    let parsed;
    if (name.endsWith(".csv")) parsed = parseCsv(decodeCsv(await file.arrayBuffer()));
    else if (name.endsWith(".xlsx")) {
      if (!ctx.flags.has("import.xlsx")) return { error: "La importación desde Excel no está habilitada para tu organización" };
      try {
        parsed = await parseXlsx(Buffer.from(await file.arrayBuffer()));
      } catch {
        return { error: "No se pudo leer el Excel. Ábrelo, guárdalo de nuevo como .xlsx sin contraseña e intenta otra vez." };
      }
    } else return { error: name.endsWith(".xls") ? "Es un Excel antiguo (.xls). Guárdalo como .xlsx e intenta de nuevo." : "Formato no soportado. Usa .csv o .xlsx" };
    if (parsed.rows.length === 0) return { error: "El archivo no tiene filas de datos" };
    if (parsed.rows.length > MAX_ROWS) return { error: `Máximo ${MAX_ROWS} filas por importación` };
    const mapping = suggestMapping(parsed.headers, await targetFields(ctx, entityType));
    const job = await ctx.db.importJob.create({
      data: { organizationId: ctx.orgId, entityType, fileName: file.name, headers: parsed.headers, rows: parsed.rows, mapping, totalRows: parsed.rows.length, createdById: ctx.user.id },
    });
    redirect(`/import/${job.id}`);
  });
}

export async function validateJob(_: ActionResult, form: FormData): Promise<ActionResult> {
  return safeAction(async () => {
    const ctx = await actionContext("import.run");
    const job = await ctx.db.importJob.findUniqueOrThrow({ where: { id: String(form.get("id")) } });
    const error = importAccessError(ctx, job.entityType);
    if (error) return { error };
    if (job.status === "IMPORTED" || job.status === "IMPORTING") return { error: "Esta importación ya se ejecutó" };
    const mapping = Object.fromEntries(job.headers.map((h) => [h, String(form.get(`map_${h}`) ?? "")]).filter(([, v]) => v));
    const { errors, valid } = await validateRows(ctx, job.entityType, job.rows as Record<string, string>[], mapping);
    await ctx.db.importJob.updateMany({ where: { id: job.id, status: job.status }, data: { mapping, errors: errors as object[], validRows: valid.length, status: "VALIDATED" } });
    revalidatePath(`/import/${job.id}`);
    return errors.length ? { error: `${errors.length} error(es) encontrados. Revísalos abajo.` } : { ok: `Todas las filas (${valid.length}) son válidas.` };
  });
}

export type ImportProgress = { error?: string; ok?: string; done?: number; total?: number; more?: boolean };

/** Ejecuta una tanda. La pantalla vuelve a llamarla mientras `more` sea verdadero. */
export async function runImport(id: string, onlyValid: boolean): Promise<ImportProgress> {
  const res = await safeAction(async () => {
    const ctx = await actionContext("import.run");
    const job = await ctx.db.importJob.findUniqueOrThrow({ where: { id } });
    const error = importAccessError(ctx, job.entityType);
    if (error) return { error };
    if (job.status === "IMPORTED") return { ok: "Esta importación ya terminó" };
    if (job.status !== "IMPORTING") {
      if (job.status !== "VALIDATED") return { error: "Primero valida el archivo" };
      // Se re-valida en el momento de importar: nunca se insertan datos inválidos.
      const { errors, valid } = await validateRows(ctx, job.entityType, job.rows as Record<string, string>[], job.mapping as Record<string, string>);
      if (errors.some((e: RowError) => e.row === 0)) return { error: "Revisa la asignación de columnas y valida de nuevo" };
      if (errors.length && !onlyValid) return { error: "Hay errores. Corrige el archivo o confirma explícitamente importar solo las filas válidas." };
      if (!valid.length) return { error: "No queda ninguna fila válida por importar" };
      await ctx.db.importJob.updateMany({ where: { id, status: "VALIDATED" }, data: { status: "IMPORTING", importedRows: 0, validRows: valid.length, errors: errors as object[] } });
    }
    const r = await importBatch(ctx, id);
    if (!r.finished) return { done: r.done, total: r.total, more: true } as ActionResult;
    const left = job.totalRows - r.done;
    if (r.justFinished) await audit(ctx, "DataImported", job.entityType, id, { imported: r.done, skipped: left, file: job.fileName });
    revalidatePath(`/import/${id}`);
    return { ok: `${r.done} registro(s) importados.${left ? ` ${left} fila(s) omitidas.` : ""}` };
  });
  return res ?? {};
}
