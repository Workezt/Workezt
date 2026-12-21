import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { INSIDE } from "@/lib/apps/visits/engine";
import { visitsPage } from "../_access";
import { directory } from "../_ui";
import { saveSiteAction } from "../actions";

export const metadata = { title: "Sedes de Visitas" };

/** Sedes con sus puntos de control, aforo y quién opera la recepción en cada una. */
export default async function VisitSettings({ searchParams }: PageProps<"/visits/settings">) {
  const { ctx } = await visitsPage("manage");
  const sp = await searchParams;
  const [sites, { people, userName }, inside] = await Promise.all([
    ctx.db.visitSite.findMany({ orderBy: { name: "asc" } }),
    directory(ctx),
    ctx.db.visit.groupBy({ by: ["siteId"], where: { status: { in: INSIDE } }, _count: true }),
  ]);
  const now = new Map(inside.map((i) => [i.siteId, i._count]));
  const editing = sp.site === "new" ? null : sites.find((s) => s.id === sp.site);
  const showForm = sp.site === "new" || !!editing;
  return (
    <div className="space-y-6">
      <PageHeader title="Sedes" crumbs={[{ label: "Visitas", href: "/visits" }, { label: "Sedes" }]}
        subtitle="Dónde se reciben visitas, por qué puntos se entra y quién registra los ingresos."
        actions={!showForm && <Link href="/visits/settings?site=new" className={btn.primary}>Nueva sede</Link>} />
      {showForm && (
        <Card title={editing ? `Editar ${editing.name}` : "Nueva sede"}>
          <ActionForm action={saveSiteAction} className="space-y-4">
            {editing && <input type="hidden" name="id" value={editing.id} />}
            <div className="grid gap-4 md:grid-cols-2">
              <Field label="Nombre"><input name="name" required defaultValue={editing?.name} className={input} placeholder="p. ej. Planta Funza" /></Field>
              <Field label="Dirección"><input name="address" defaultValue={editing?.address ?? ""} className={input} /></Field>
              <Field label="Puntos de control" hint="Uno por línea, p. ej. Portería y Recepción.">
                <textarea name="points" required rows={3} defaultValue={editing?.points.join("\n") ?? "Portería\nRecepción"} className={input} />
              </Field>
              <Field label="Aforo de visitantes" hint="Máximo de visitantes dentro a la vez. Vacío: sin límite.">
                <input type="number" name="capacity" min={1} defaultValue={editing?.capacity ?? ""} className={input} />
              </Field>
            </div>
            <Field label="Quién opera la recepción" hint="Si no eliges a nadie, cualquiera con el permiso de recepción registra ingresos en esta sede.">
              <div className="grid max-h-56 gap-1 overflow-y-auto rounded-lg border border-slate-200 p-3 md:grid-cols-3">
                {people.map((p) => (
                  <label key={p.id} className="flex items-center gap-2 text-sm"><input type="checkbox" name="operatorIds" value={p.id} defaultChecked={editing?.operatorIds.includes(p.id)} /> {p.name}</label>
                ))}
              </div>
            </Field>
            {editing && (
              <Field label="Estado"><select name="active" defaultValue={editing.active ? "1" : "0"} className={`${input} w-48`}><option value="1">Activa</option><option value="0">Inactiva</option></select></Field>
            )}
            <div className="flex gap-2">
              <SubmitButton className={btn.primary}>Guardar sede</SubmitButton>
              <Link href="/visits/settings" className={btn.secondary}>Cancelar</Link>
            </div>
          </ActionForm>
        </Card>
      )}
      <Card padded={false}>
        <Table head={["Sede", "Puntos de control", "Recepción", "Dentro / aforo", "Estado", ""]} empty={sites.length === 0 && "Aún no hay sedes"}>
          {sites.map((s) => (
            <tr key={s.id} className="border-t border-slate-100">
              <td className={td}><p className="font-medium text-slate-900">{s.name}</p>{s.address && <p className="text-xs text-slate-500">{s.address}</p>}</td>
              <td className={td}>{s.points.join(" · ")}</td>
              <td className={td}>{s.operatorIds.length ? s.operatorIds.map(userName).join(", ") : <span className="text-slate-500">Todo el equipo de recepción</span>}</td>
              <td className={td}>{now.get(s.id) ?? 0}{s.capacity ? ` / ${s.capacity}` : ""}</td>
              <td className={td}><Badge tone={s.active ? "emerald" : "slate"}>{s.active ? "Activa" : "Inactiva"}</Badge></td>
              <td className={`${td} text-right`}><Link href={`/visits/settings?site=${s.id}`} className={btn.small}>Editar</Link></td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}
