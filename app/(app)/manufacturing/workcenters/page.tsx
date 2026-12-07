import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { saveWorkCenter } from "../actions";

export const metadata = { title: "Centros de trabajo" };

const KIND: Record<string, string> = { GENERAL: "General", MACHINE: "Máquina de inyección", ASSEMBLY: "Estación de ensamble" };

export default async function WorkCenters({ searchParams }: PageProps<"/manufacturing/workcenters">) {
  const ctx = await requireModule("manufacturing", "manufacturing.read");
  const { editar } = await searchParams;
  const canWrite = ctx.can("manufacturing.write");
  const [centers, wos, mounts] = await Promise.all([
    ctx.db.workCenter.findMany({ orderBy: { code: "asc" } }),
    ctx.db.workOrder.findMany({ where: { status: { not: "done" }, production: { organizationId: ctx.orgId, status: { in: ["draft", "confirmed", "in_progress"] } } } }),
    ctx.db.moldChange.findMany({ where: { finishedAt: null }, include: { mold: true } }),
  ]);
  const edit = centers.find((c) => c.id === editar);
  const mounted = new Map(mounts.map((m) => [m.workCenterId, m.mold]));
  return (
    <>
      <PageHeader title="Centros de trabajo" subtitle="Máquinas, estaciones de ensamble y demás centros donde se ejecutan las operaciones." />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card padded={false} className="lg:col-span-2">
          <Table head={["Código", "Nombre", "Tipo", "Marca / ubicación", "Costo / hora", "Capacidad", "Carga pendiente", ""]} empty={centers.length === 0}>
            {centers.map((c) => {
              const load = wos.filter((w) => w.workCenterId === c.id).reduce((s, w) => s + w.expectedMinutes, 0);
              const mold = mounted.get(c.id);
              return (
                <tr key={c.id} className={c.active ? "" : "opacity-50"}>
                  <td className={`${td} font-mono text-xs`}>{c.code}</td>
                  <td className={td}>{c.name}{!c.active && " (inactivo)"}{mold && <p className="text-xs text-[var(--ork-violet)]">Molde {mold.code} montado</p>}</td>
                  <td className={td}><Badge tone={c.kind === "MACHINE" ? "violet" : c.kind === "ASSEMBLY" ? "blue" : "slate"}>{KIND[c.kind] ?? c.kind}</Badge></td>
                  <td className={td}>{[c.brand, c.model].filter(Boolean).join(" ") || "—"}{c.location && <p className="text-xs text-slate-400">{c.location}</p>}</td>
                  <td className={td}>{money(c.costPerHour, ctx.org.currency)}</td><td className={td}>{c.capacity}</td><td className={td}>{Math.round(load / 60 * 10) / 10} h</td>
                  <td className={td}>{canWrite && <Link href={`/manufacturing/workcenters?editar=${c.id}`} className={btn.small}>Editar</Link>}</td>
                </tr>
              );
            })}
          </Table>
        </Card>
        {canWrite && (
          <Card title={edit ? `Editar ${edit.code}` : "Nuevo centro de trabajo"}>
            <ActionForm key={edit?.id ?? "new"} action={saveWorkCenter} className="space-y-3">
              {edit && <input type="hidden" name="id" value={edit.id} />}
              <Field label="Código *"><input name="code" defaultValue={edit?.code} required className={input} /></Field>
              <Field label="Nombre *"><input name="name" defaultValue={edit?.name} required className={input} /></Field>
              <Field label="Tipo"><select name="kind" defaultValue={edit?.kind} className={input}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Marca"><input name="brand" defaultValue={edit?.brand ?? ""} className={input} /></Field>
                <Field label="Modelo"><input name="model" defaultValue={edit?.model ?? ""} className={input} /></Field>
              </div>
              <Field label="Ubicación"><input name="location" defaultValue={edit?.location ?? ""} className={input} /></Field>
              <Field label="Costo por hora"><input name="costPerHour" type="number" min="0" step="any" defaultValue={edit ? Number(edit.costPerHour) : undefined} className={input} /></Field>
              <Field label="Capacidad (en paralelo)"><input name="capacity" type="number" min="1" defaultValue={edit?.capacity ?? 1} className={input} /></Field>
              {edit && <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={edit.active} className="h-4 w-4" /> Activo (aparece al programar y registrar)</label>}
              <div className="flex gap-2"><SubmitButton className={btn.primary}>{edit ? "Guardar" : "Crear"}</SubmitButton>{edit && <Link href="/manufacturing/workcenters" className={btn.secondary}>Cerrar</Link>}</div>
            </ActionForm>
          </Card>
        )}
      </div>
    </>
  );
}
