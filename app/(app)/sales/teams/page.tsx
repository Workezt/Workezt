import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { money } from "@/lib/ui/format";
import { orgPeople } from "@/lib/core/members";
import { teamProgress } from "@/lib/apps/sales-extras";
import { toggleTeam, upsertTeam } from "../config-actions";

export const metadata = { title: "Equipos de ventas" };

export default async function SalesTeams() {
  const ctx = await requireModule("sales", "sales.quotes.read");
  const ym = new Date().toLocaleDateString("en-CA", { timeZone: "America/Bogota" }).slice(0, 7);
  const [teams, people] = await Promise.all([teamProgress(ctx, ym), orgPeople(ctx)]);
  const name = new Map(people.map((p) => [p.id, p.name]));
  const canWrite = ctx.can("sales.quotes.write");
  const monthName = new Date(`${ym}-15`).toLocaleDateString("es-CO", { month: "long", year: "numeric" });

  const form = (t?: (typeof teams)[number]) => (
    <ActionForm action={upsertTeam} className="space-y-3">
      {t && <input type="hidden" name="id" value={t.id} />}
      <Field label="Nombre *"><input name="name" required defaultValue={t?.name ?? ""} className={input} placeholder="Ej. Kliniu Colombia" /></Field>
      <Field label="Líder"><select name="leaderId" defaultValue={t?.leaderId ?? ""} className={input}><option value="">—</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
      <Field label="Meta mensual (ventas sin IVA)"><input name="monthlyTarget" inputMode="decimal" defaultValue={t ? Number(t.monthlyTarget) || "" : ""} className={input} /></Field>
      <fieldset>
        <legend className="mb-1 text-xs font-medium text-slate-600">Vendedores</legend>
        <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2">
          {people.map((p) => <label key={p.id} className="flex items-center gap-2 text-sm"><input type="checkbox" name="memberIds" value={p.id} defaultChecked={t?.memberIds.includes(p.id)} /> {p.name}</label>)}
        </div>
      </fieldset>
      <SubmitButton className={btn.primary}>{t ? "Guardar" : "Crear equipo"}</SubmitButton>
    </ActionForm>
  );

  return (
    <>
      <PageHeader title="Equipos de ventas" subtitle={`Cada cotización y pedido queda asociado al equipo de su vendedor. Avance de ${monthName}.`} crumbs={[{ label: "Configuración de Ventas", href: "/sales/settings" }, { label: "Equipos" }]} />
      <div className="grid gap-6 lg:grid-cols-3">
        {teams.map((t) => (
          <Card key={t.id} title={t.name} actions={<div className="flex items-center gap-2">{!t.active && <Badge>Archivado</Badge>}{canWrite && <RowAction action={toggleTeam} fields={{ id: t.id }} label={t.active ? "Archivar" : "Activar"} />}</div>}>
            <div className="mb-4">
              <p className="text-2xl font-semibold tabular-nums">{money(t.sales)}</p>
              <p className="text-xs text-slate-500">{t.orders} pedido(s){Number(t.monthlyTarget) > 0 ? ` · meta ${money(t.monthlyTarget)}` : ""}</p>
              {t.pct !== null && (
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100"><div className={`h-full ${t.pct >= 1 ? "bg-emerald-500" : "bg-[var(--ork-violet)]"}`} style={{ width: `${Math.min(100, t.pct * 100)}%` }} /></div>
              )}
              {t.pct !== null && <p className="mt-1 text-xs text-slate-500">{Math.round(t.pct * 100)} % de la meta</p>}
              <p className="mt-2 text-xs text-slate-500">Líder: {t.leaderId ? name.get(t.leaderId) ?? "—" : "—"} · {t.memberIds.length} vendedor(es)</p>
            </div>
            {canWrite && <details><summary className="cursor-pointer text-sm text-[var(--ork-violet)]">Editar</summary><div className="mt-3">{form(t)}</div></details>}
          </Card>
        ))}
        {canWrite && <Card title="Nuevo equipo">{form()}</Card>}
      </div>
    </>
  );
}
