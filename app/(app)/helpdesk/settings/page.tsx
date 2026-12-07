import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { ensureHelpdesk, helpdeskSettings } from "@/lib/apps/helpdesk";
import { deleteCanned, saveSupportSettings, upsertCanned } from "../actions";

export const metadata = { title: "Configuración · Soporte al cliente" };

export default async function SupportSettings() {
  const ctx = await requireModule("helpdesk", "helpdesk.manage");
  await ensureHelpdesk(ctx);
  const [settings, canned, teams] = await Promise.all([
    helpdeskSettings(ctx),
    ctx.db.helpdeskCanned.findMany({ orderBy: [{ uses: "desc" }, { name: "asc" }] }),
    ctx.db.helpdeskTeam.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
  ]);
  const teamName = new Map(teams.map((t) => [t.id, t.name]));

  const cannedForm = (c?: (typeof canned)[number]) => (
    <ActionForm action={upsertCanned} className="space-y-3">
      {c && <input type="hidden" name="id" value={c.id} />}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Nombre *"><input name="name" required defaultValue={c?.name ?? ""} className={input} placeholder="Ej. Solicitar fotos de la falla" /></Field>
        <Field label="Equipo"><select name="teamId" defaultValue={c?.teamId ?? ""} className={input}><option value="">Todos los equipos</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
      </div>
      <Field label="Texto *"><textarea name="body" required rows={4} defaultValue={c?.body ?? ""} className={input} placeholder="Hola {cliente}, gracias por escribirnos sobre {asunto}…" /></Field>
      <SubmitButton className={c ? btn.secondary : btn.primary}>{c ? "Guardar" : "Agregar respuesta"}</SubmitButton>
    </ActionForm>
  );

  return (
    <>
      <PageHeader title="Configuración de soporte" crumbs={[{ label: "Soporte al cliente", href: "/helpdesk" }, { label: "Configuración" }]} />
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title="Respuestas rápidas" actions={<span className="text-xs text-slate-500">Variables: {"{cliente} {ticket} {asunto} {agente} {enlace}"}</span>}>
            {canned.length === 0 && <p className="mb-4 text-sm text-slate-500">Guarda las respuestas que más repites (pedir fotos, horarios, cómo hacer valer la garantía) e insértalas con un clic al responder un ticket.</p>}
            <ul className="mb-6 space-y-4">
              {canned.map((c) => (
                <li key={c.id} className="rounded-xl border border-slate-200 p-3">
                  <div className="mb-2 flex items-center justify-between text-xs text-slate-500">
                    <span>{c.teamId ? teamName.get(c.teamId) ?? "Equipo inactivo" : "Todos los equipos"} · usada {c.uses} {c.uses === 1 ? "vez" : "veces"}</span>
                    <RowAction action={deleteCanned} fields={{ id: c.id }} label="Eliminar" tone="danger" />
                  </div>
                  {cannedForm(c)}
                </li>
              ))}
            </ul>
            <h3 className="mb-2 text-sm font-semibold">Nueva respuesta</h3>
            {cannedForm()}
          </Card>
        </div>
        <Card title="General">
          <ActionForm action={saveSupportSettings} className="space-y-3">
            <Field label="Categorías de ticket" hint="Una por línea"><textarea name="categories" rows={8} defaultValue={settings.categories.join("\n")} className={input} /></Field>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="askRating" defaultChecked={settings.askRating} /> Pedir calificación al cliente cuando se resuelve</label>
            <SubmitButton className={btn.primary}>Guardar</SubmitButton>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
