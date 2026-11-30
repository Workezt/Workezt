import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { ensureHelpdesk, PRIORITIES, slaOf } from "@/lib/apps/helpdesk";
import { upsertTeam } from "../actions";

export const metadata = { title: "Equipos · Soporte al cliente" };

export default async function Teams() {
  const ctx = await requireModule("helpdesk", "helpdesk.manage");
  await ensureHelpdesk(ctx);
  const teams = await ctx.db.helpdeskTeam.findMany({ orderBy: { name: "asc" } });

  const form = (t?: (typeof teams)[number]) => (
    <ActionForm action={upsertTeam} className="space-y-3">
      {t && <input type="hidden" name="id" value={t.id} />}
      <Field label="Nombre *"><input name="name" required defaultValue={t?.name ?? ""} className={input} placeholder="Ej. Garantías" /></Field>
      <Field label="Descripción"><input name="description" defaultValue={t?.description ?? ""} className={input} /></Field>
      <p className="text-xs font-medium text-slate-600">Horas para resolver según prioridad</p>
      <div className="grid grid-cols-4 gap-2">
        {PRIORITIES.map((p) => (
          <Field key={p.id} label={p.label}><input type="number" min={1} name={`sla${p.id}`} defaultValue={t ? slaOf(t, p.id) : [72, 48, 24, 8][p.id]} className={input} /></Field>
        ))}
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="publicForm" defaultChecked={t?.publicForm ?? true} /> Aparece en el formulario público</label>
      <SubmitButton className={btn.primary}>{t ? "Guardar" : "Crear equipo"}</SubmitButton>
    </ActionForm>
  );

  return (
    <>
      <PageHeader title="Equipos de soporte" subtitle={<>Cada equipo define sus tiempos de resolución. El formulario público está en <code className="text-xs">/f/{ctx.org.slug}/soporte</code>.</>} crumbs={[{ label: "Soporte al cliente", href: "/helpdesk" }, { label: "Equipos" }]} />
      <div className="grid gap-6 lg:grid-cols-3">
        {teams.map((t) => <Card key={t.id} title={t.name}>{form(t)}</Card>)}
        <Card title="Nuevo equipo">{form()}</Card>
      </div>
    </>
  );
}
