/**
 * Ajustes del SG-SST de la empresa, guardados en Organization.settings.sst (JSON):
 *  - sixDays: la jornada es de lunes a sábado (días programados del indicador de ausentismo).
 * Más los datos que alimentan los indicadores mínimos (registros de accidente y ausentismo, trabajadores e
 * incapacidades aprobadas de Talento humano), para que la pantalla y los indicadores automáticos calculen igual.
 */
import type { ExecContext } from "@/lib/core/context";
import { prisma } from "@/lib/core/prisma";
import { coMonthStart } from "./dates";
import type { HrIncapacity } from "./engine";

export type SstSettings = { sixDays: boolean };

export async function sstSettings(ctx: Pick<ExecContext, "orgId">): Promise<SstSettings> {
  const org = await prisma.organization.findUnique({ where: { id: ctx.orgId }, select: { settings: true } });
  const sst = ((org?.settings ?? {}) as { sst?: Partial<SstSettings> }).sst ?? {};
  return { sixDays: sst.sixDays === true };
}

/** Cambia un ajuste sin pisar los demás (jsonb_set atómico: otras pantallas también guardan en settings). */
export async function setSstSetting<K extends keyof SstSettings>(ctx: Pick<ExecContext, "orgId">, key: K, value: SstSettings[K]) {
  await prisma.$executeRaw`UPDATE "Organization" SET "settings" = jsonb_set(jsonb_set(COALESCE("settings", '{}'::jsonb), '{sst}', COALESCE("settings"->'sst', '{}'::jsonb)), ${["sst", key]}::text[], ${JSON.stringify(value)}::jsonb) WHERE "id" = ${ctx.orgId}`;
}

/** Datos de los indicadores mínimos hasta el fin de `year` (los anulados se filtran en `indicators`). */
export async function indicatorInputs(ctx: ExecContext, year: number) {
  const end = coMonthStart(year + 1, 0), start = coMonthStart(year, 0);
  const [records, emps, hr, settings] = await Promise.all([
    ctx.db.sstRecord.findMany({ where: { formKey: { in: ["accidente", "ausentismo"] }, date: { lt: end } }, select: { formKey: true, date: true, data: true, status: true, employeeId: true } }),
    ctx.db.employee.findMany({ select: { hireDate: true, terminationDate: true, status: true } }),
    // Incapacidades aprobadas en Talento humano que tocan el año (las de maternidad o paternidad no cuentan)
    ctx.db.timeOffRequest.findMany({ where: { type: "INCAPACITY", status: "APPROVED", startDate: { lt: end }, endDate: { gte: new Date(start.getTime() - 86_400_000) } }, select: { employeeId: true, startDate: true, endDate: true, incapacityType: true } }),
    sstSettings(ctx),
  ]);
  return { records, emps, hrIncapacities: hr as HrIncapacity[], sixDays: settings.sixDays };
}
