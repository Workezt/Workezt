import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { agents, CHANNELS, ensureHelpdesk, PRIORITIES } from "@/lib/apps/helpdesk";
import { newTicket } from "../../actions";

export const metadata = { title: "Nuevo ticket · Soporte al cliente" };

export default async function NewTicket({ searchParams }: { searchParams: Promise<{ customer?: string }> }) {
  const ctx = await requireModule("helpdesk", "helpdesk.write");
  await ensureHelpdesk(ctx);
  const { customer } = await searchParams;
  const [teams, customers, users] = await Promise.all([
    ctx.db.helpdeskTeam.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    ctx.db.customer.findMany({ orderBy: { name: "asc" }, take: 2000, select: { id: true, name: true } }),
    agents(ctx),
  ]);

  return (
    <>
      <PageHeader title="Nuevo ticket" crumbs={[{ label: "Soporte al cliente", href: "/helpdesk" }, { label: "Tickets", href: "/helpdesk/tickets" }, { label: "Nuevo" }]} />
      <Card className="max-w-3xl">
        <ActionForm action={newTicket} className="space-y-4">
          <Field label="Asunto *"><input name="subject" required className={input} /></Field>
          <Field label="Descripción"><textarea name="description" rows={5} className={input} /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Cliente" hint="Si no está en el CRM, llena el contacto abajo">
              <select name="customerId" defaultValue={customer ?? ""} className={input}><option value="">—</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            </Field>
            <Field label="Nombre de contacto"><input name="contactName" className={input} /></Field>
            <Field label="Correo"><input type="email" name="contactEmail" className={input} /></Field>
            <Field label="Teléfono"><input name="contactPhone" className={input} /></Field>
            <Field label="Equipo"><select name="teamId" className={input}>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
            <Field label="Prioridad"><select name="priority" defaultValue="1" className={input}>{PRIORITIES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></Field>
            <Field label="Canal"><select name="channel" defaultValue="phone" className={input}>{Object.entries(CHANNELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Responsable"><select name="assigneeId" defaultValue={ctx.user.id} className={input}><option value="">Sin asignar</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
          </div>
          <SubmitButton className={btn.primary}>Crear ticket</SubmitButton>
        </ActionForm>
      </Card>
    </>
  );
}
