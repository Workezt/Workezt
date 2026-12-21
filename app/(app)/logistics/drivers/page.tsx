import { redirect } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { RowAction } from "@/components/row-action";
import Link from "@/components/plink";
import { orgPeople } from "@/lib/core/members";
import { BLOOD_TYPES, docState, driverScope, LICENSE_CATEGORIES } from "@/lib/apps/logistics";
import { dayKey } from "@/lib/apps/ops-shared";
import { date } from "@/lib/ui/format";
import { saveDriverAction, toggleDriver } from "../actions";

export const metadata = { title: "Conductores" };

const h3 = "mb-2 mt-1 text-xs font-semibold uppercase tracking-wide text-slate-500";

export default async function Drivers({ searchParams }: PageProps<"/logistics/drivers">) {
  const { editar } = await searchParams;
  const ctx = await requireModule("logistics", "logistics.read");
  // La ficha de los conductores (cédula, salud, licencias) es de logística: un conductor ve solo sus rutas
  if (await driverScope(ctx)) redirect("/logistics");
  const [drivers, routes, incidents, people, employees] = await Promise.all([
    ctx.db.driver.findMany({ orderBy: [{ active: "desc" }, { fullName: "asc" }] }),
    ctx.db.deliveryRoute.groupBy({ by: ["driverId"], _count: { _all: true } }),
    ctx.db.transportIncident.groupBy({ by: ["driverId"], where: { status: "OPEN" }, _count: { _all: true } }),
    orgPeople(ctx),
    ctx.db.employee.findMany({ where: { status: { not: "TERMINATED" } }, select: { id: true, name: true, documentNumber: true }, orderBy: { name: "asc" }, take: 1000 }),
  ]);
  const personName = (u: string | null) => (u ? people.find((p) => p.id === u)?.name ?? "—" : "—");
  const edit = drivers.find((d) => d.id === editar);
  const canWrite = ctx.can("logistics.write");
  const v = (x: string | null | undefined) => x ?? "";
  return (
    <>
      <PageHeader title="Conductores" />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card padded={false} className="lg:col-span-2">
          <Table head={["Nombre", "Teléfono", "Licencia", "Usuario", "Rutas", "Novedades abiertas", "Estado", ""]} empty={drivers.length === 0}>
            {drivers.map((d) => {
              const lic = docState(d.licenseDue);
              return (
                <tr key={d.id}>
                  <td className={td}>{d.fullName}{d.documentNumber && <p className="text-xs text-slate-400">C.C. {d.documentNumber}</p>}</td>
                  <td className={td}>{d.phone ?? "—"}</td>
                  <td className={td}>{d.licenseCategory ?? "—"}{lic && <p className="mt-0.5"><Badge tone={lic.tone}>{lic.label}</Badge> <span className="text-xs text-slate-400">{date(d.licenseDue)}</span></p>}</td>
                  <td className={td}>{personName(d.userId)}</td>
                  <td className={`${td} tabular-nums`}>{routes.find((r) => r.driverId === d.id)?._count._all ?? 0}</td>
                  <td className={`${td} tabular-nums`}>{incidents.find((r) => r.driverId === d.id)?._count._all ?? 0}</td>
                  <td className={td}>{d.active ? <Badge tone="emerald">Activo</Badge> : <Badge>Inactivo</Badge>}</td>
                  <td className={td}>{canWrite && <div className="flex gap-1"><Link href={`/logistics/drivers?editar=${d.id}`} className={btn.small}>Editar</Link><RowAction action={toggleDriver} fields={{ id: d.id, active: d.active ? "0" : "1" }} label={d.active ? "Desactivar" : "Activar"} /></div>}</td>
                </tr>
              );
            })}
          </Table>
        </Card>
        {canWrite && (
          <Card title={edit ? "Editar conductor" : "Nuevo conductor"}>
            <ActionForm key={edit?.id ?? "new"} action={saveDriverAction} className="space-y-4">
              {edit && <input type="hidden" name="id" value={edit.id} />}
              {employees.length > 0 && (
                <Field label="Colaborador de Talento humano" hint="Opcional. Lo que dejes vacío se completa con su ficha (nombre, cédula, teléfono, EPS, ARL, sangre y contacto de emergencia)">
                  <select name="employeeId" defaultValue={v(edit?.employeeId)} className={input}>
                    <option value="">Sin vincular</option>
                    {employees.map((e) => <option key={e.id} value={e.id}>{e.name}{e.documentNumber ? ` · ${e.documentNumber}` : ""}</option>)}
                  </select>
                </Field>
              )}
              <div>
                <h3 className={h3}>Datos personales</h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={employees.length ? "Nombre completo" : "Nombre completo *"} className="sm:col-span-2"><input name="fullName" defaultValue={edit?.fullName} required={employees.length === 0} className={input} /></Field>
                  <Field label="Cédula"><input name="documentNumber" defaultValue={v(edit?.documentNumber)} inputMode="numeric" className={input} /></Field>
                  <Field label="Teléfono"><input name="phone" type="tel" defaultValue={v(edit?.phone)} className={input} /></Field>
                </div>
              </div>
              <div>
                <h3 className={h3}>Licencia de conducción</h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Número"><input name="licenseNumber" defaultValue={v(edit?.licenseNumber)} className={input} /></Field>
                  <Field label="Categoría">
                    <select name="licenseCategory" defaultValue={v(edit?.licenseCategory)} className={input}>
                      <option value="">—</option>
                      {LICENSE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </Field>
                  <Field label="Vence" hint="Con la licencia vencida no se le asignan rutas" className="sm:col-span-2"><input name="licenseDue" type="date" defaultValue={edit?.licenseDue ? dayKey(edit.licenseDue) : ""} className={input} /></Field>
                </div>
              </div>
              <div>
                <h3 className={h3}>Salud y emergencias</h3>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="EPS"><input name="eps" defaultValue={v(edit?.eps)} className={input} /></Field>
                  <Field label="ARL"><input name="arl" defaultValue={v(edit?.arl)} className={input} /></Field>
                  <Field label="Tipo de sangre">
                    <select name="bloodType" defaultValue={v(edit?.bloodType)} className={input}>
                      <option value="">—</option>
                      {BLOOD_TYPES.map((b) => <option key={b} value={b}>{b}</option>)}
                    </select>
                  </Field>
                  <span />
                  <Field label="Contacto de emergencia"><input name="emergencyContact" defaultValue={v(edit?.emergencyContact)} className={input} /></Field>
                  <Field label="Teléfono de emergencia"><input name="emergencyPhone" type="tel" defaultValue={v(edit?.emergencyPhone)} className={input} /></Field>
                </div>
              </div>
              <Field label="Usuario en Workezt" hint="Si lo eliges, al entrar verá solo sus rutas y podrá marcar las entregas">
                <select name="userId" defaultValue={edit?.userId ?? ""} className={input}>
                  <option value="">Sin usuario</option>
                  {people.filter((p) => p.active || p.id === edit?.userId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Field>
              <div className="flex gap-2"><SubmitButton className={btn.primary}>{edit ? "Guardar" : "Crear"}</SubmitButton>{edit && <Link href="/logistics/drivers" className={btn.secondary}>Cerrar</Link>}</div>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
