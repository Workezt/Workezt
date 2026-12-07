import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RecordPicker } from "@/components/record-picker";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { agents, CHANNELS, ensureHelpdesk, helpdeskSettings, PRIORITIES } from "@/lib/apps/helpdesk";
import { lookupCustomers } from "../../../lookup-actions";
import { newTicket } from "../../actions";

export const metadata = { title: "Nuevo ticket · Soporte al cliente" };

export default async function NewTicket({ searchParams }: { searchParams: Promise<{ customer?: string }> }) {
  const ctx = await requireModule("helpdesk", "helpdesk.write");
  await ensureHelpdesk(ctx);
  const { customer } = await searchParams;
  const [teams, preset, users, settings] = await Promise.all([
    ctx.db.helpdeskTeam.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    customer ? ctx.db.customer.findUnique({ where: { id: customer }, select: { id: true, name: true } }) : null,
    agents(ctx),
    helpdeskSettings(ctx),
  ]);
  const auto = teams.some((t) => t.assignMode !== "none");

  return (
    <>
      <PageHeader title="Nuevo ticket" crumbs={[{ label: "Soporte al cliente", href: "/helpdesk" }, { label: "Tickets", href: "/helpdesk/tickets" }, { label: "Nuevo" }]} />
      <Card className="max-w-3xl">
        <ActionForm action={newTicket} className="space-y-4">
          <Field label="Asunto *"><input name="subject" required className={input} placeholder="Ej. El equipo no enciende después del mantenimiento" /></Field>
          <Field label="Descripción"><textarea name="description" rows={5} className={input} /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Cliente" hint="Si no está registrado, llena el contacto" className="sm:col-span-2"><RecordPicker name="customerId" label="Cliente" search={lookupCustomers} initial={preset} placeholder="Nombre, NIT, teléfono o correo…" /></Field>
            <Field label="Nombre de contacto"><input name="contactName" className={input} /></Field>
            <Field label="Correo"><input type="email" name="contactEmail" className={input} /></Field>
            <Field label="Teléfono / WhatsApp"><input name="contactPhone" className={input} /></Field>
            <Field label="Canal"><select name="channel" defaultValue="phone" className={input}>{Object.entries(CHANNELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
            <Field label="Equipo"><select name="teamId" className={input}>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
            <Field label="Prioridad"><select name="priority" defaultValue="1" className={input}>{PRIORITIES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select></Field>
            <Field label="Categoría"><select name="category" className={input}><option value="">Sin categoría</option>{settings.categories.map((c) => <option key={c} value={c}>{c}</option>)}</select></Field>
            <Field label="Etiquetas" hint="Separadas por coma"><input name="tags" className={input} placeholder="garantía, urgente-cliente" /></Field>
            <Field label="Responsable" className="sm:col-span-2" hint={auto ? "Si lo dejas sin asignar, el equipo lo reparte automáticamente" : undefined}>
              <select name="assigneeId" defaultValue={auto ? "" : ctx.user.id} className={input}><option value="">{auto ? "Asignación automática del equipo" : "Sin asignar"}</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
            </Field>
          </div>
          <SubmitButton className={btn.primary}>Crear ticket</SubmitButton>
        </ActionForm>
      </Card>
    </>
  );
}
