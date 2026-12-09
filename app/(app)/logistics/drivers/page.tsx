import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { RowAction } from "@/components/row-action";
import Link from "@/components/plink";
import { orgPeople } from "@/lib/core/members";
import { saveDriver, toggleDriver } from "../actions";

export const metadata = { title: "Conductores" };

export default async function Drivers({ searchParams }: PageProps<"/logistics/drivers">) {
  const { editar } = await searchParams;
  const ctx = await requireModule("logistics", "logistics.read");
  const [drivers, routes, incidents, people] = await Promise.all([
    ctx.db.driver.findMany({ orderBy: [{ active: "desc" }, { fullName: "asc" }] }),
    ctx.db.deliveryRoute.groupBy({ by: ["driverId"], _count: { _all: true } }),
    ctx.db.transportIncident.groupBy({ by: ["driverId"], where: { status: "OPEN" }, _count: { _all: true } }),
    orgPeople(ctx),
  ]);
  const personName = (u: string | null) => (u ? people.find((p) => p.id === u)?.name ?? "—" : "—");
  const edit = drivers.find((d) => d.id === editar);
  const canWrite = ctx.can("logistics.write");
  return (
    <>
      <PageHeader title="Conductores" />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card padded={false} className="lg:col-span-2">
          <Table head={["Nombre", "Teléfono", "Usuario", "Rutas", "Novedades abiertas", "Estado", ""]} empty={drivers.length === 0}>
            {drivers.map((d) => (
              <tr key={d.id}>
                <td className={td}>{d.fullName}</td>
                <td className={td}>{d.phone ?? "—"}</td>
                <td className={td}>{personName(d.userId)}</td>
                <td className={`${td} tabular-nums`}>{routes.find((r) => r.driverId === d.id)?._count._all ?? 0}</td>
                <td className={`${td} tabular-nums`}>{incidents.find((r) => r.driverId === d.id)?._count._all ?? 0}</td>
                <td className={td}>{d.active ? <Badge tone="emerald">Activo</Badge> : <Badge>Inactivo</Badge>}</td>
                <td className={td}>{canWrite && <div className="flex gap-1"><Link href={`/logistics/drivers?editar=${d.id}`} className={btn.small}>Editar</Link><RowAction action={toggleDriver} fields={{ id: d.id, active: d.active ? "0" : "1" }} label={d.active ? "Desactivar" : "Activar"} /></div>}</td>
              </tr>
            ))}
          </Table>
        </Card>
        {canWrite && (
          <Card title={edit ? "Editar conductor" : "Nuevo conductor"}>
            <ActionForm key={edit?.id ?? "new"} action={saveDriver} className="space-y-3">
              {edit && <input type="hidden" name="id" value={edit.id} />}
              <Field label="Nombre completo *"><input name="fullName" defaultValue={edit?.fullName} required className={input} /></Field>
              <Field label="Teléfono"><input name="phone" type="tel" defaultValue={edit?.phone ?? ""} className={input} /></Field>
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
