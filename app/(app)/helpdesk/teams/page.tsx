import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { agents, ASSIGN_MODES, ensureHelpdesk, firstResponseOf, PRIORITIES, slaOf } from "@/lib/apps/helpdesk";
import { upsertTeam } from "../actions";

export const metadata = { title: "Equipos · Soporte al cliente" };

export default async function Teams() {
  const ctx = await requireModule("helpdesk", "helpdesk.manage");
  await ensureHelpdesk(ctx);
  const [teams, users] = await Promise.all([ctx.db.helpdeskTeam.findMany({ orderBy: { name: "asc" } }), agents(ctx)]);

  const form = (t?: (typeof teams)[number]) => (
    <ActionForm action={upsertTeam} className="space-y-3">
      {t && <input type="hidden" name="id" value={t.id} />}
      <Field label="Nombre *"><input name="name" required defaultValue={t?.name ?? ""} className={input} placeholder="Ej. Garantías" /></Field>
      <Field label="Descripción"><input name="description" defaultValue={t?.description ?? ""} className={input} /></Field>
      <fieldset>
        <legend className="mb-1 text-xs font-medium text-slate-600">Tiempos de respuesta (horas) según prioridad</legend>
        <table className="w-full text-xs">
          <thead><tr className="text-slate-500"><th className="text-left font-normal" />{PRIORITIES.map((p) => <th key={p.id} className="px-1 font-normal">{p.label}</th>)}</tr></thead>
          <tbody>
            <tr><td className="pr-2 text-slate-600">Primera respuesta</td>{PRIORITIES.map((p) => <td key={p.id} className="px-1 py-1"><input type="number" min={0.25} step="any" name={`fr${p.id}`} defaultValue={t ? firstResponseOf(t, p.id) : [24, 8, 4, 1][p.id]} className={`${input} px-2`} aria-label={`Primera respuesta ${p.label}`} /></td>)}</tr>
            <tr><td className="pr-2 text-slate-600">Resolución</td>{PRIORITIES.map((p) => <td key={p.id} className="px-1 py-1"><input type="number" min={1} step="any" name={`sla${p.id}`} defaultValue={t ? slaOf(t, p.id) : [72, 48, 24, 8][p.id]} className={`${input} px-2`} aria-label={`Resolución ${p.label}`} /></td>)}</tr>
          </tbody>
        </table>
      </fieldset>
      <Field label="Asignación automática"><select name="assignMode" defaultValue={t?.assignMode ?? "none"} className={input}>{Object.entries(ASSIGN_MODES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
      <fieldset>
        <legend className="mb-1 text-xs font-medium text-slate-600">Agentes del equipo</legend>
        <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2 text-sm">
          {users.map((u) => <label key={u.id} className="flex items-center gap-2"><input type="checkbox" name="memberIds" value={u.id} defaultChecked={t?.memberIds.includes(u.id)} /> {u.name}</label>)}
        </div>
        <p className="mt-1 text-xs text-slate-500">Los tickets nuevos sin responsable se reparten entre ellos.</p>
      </fieldset>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="publicForm" defaultChecked={t?.publicForm ?? true} /> Aparece en el formulario público</label>
      <SubmitButton className={btn.primary}>{t ? "Guardar" : "Crear equipo"}</SubmitButton>
    </ActionForm>
  );

  return (
    <>
      <PageHeader title="Equipos de soporte" subtitle={<>Cada equipo define sus tiempos de respuesta y cómo se reparten los tickets. El formulario público está en <code className="text-xs">/f/{ctx.org.slug}/soporte</code>.</>} crumbs={[{ label: "Soporte al cliente", href: "/helpdesk" }, { label: "Equipos" }]} />
      <div className="grid gap-6 lg:grid-cols-2 xl:grid-cols-3">
        {teams.map((t) => <Card key={t.id} title={t.name}>{form(t)}</Card>)}
        <Card title="Nuevo equipo">{form()}</Card>
      </div>
    </>
  );
}
