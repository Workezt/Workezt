import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { btn, Card, Empty, Field, input, PageHeader } from "@/components/ui";
import { money, num } from "@/lib/ui/format";
import type { TemplateLine } from "@/lib/apps/sales-extras";
import { deleteTemplate, upsertTemplate } from "../config-actions";

export const metadata = { title: "Plantillas de cotización" };

export default async function QuoteTemplates() {
  const ctx = await requireModule("sales", "sales.quotes.read");
  const templates = await ctx.db.quoteTemplate.findMany({ orderBy: { name: "asc" } });
  const canWrite = ctx.can("sales.quotes.write");

  return (
    <>
      <PageHeader title="Plantillas de cotización" subtitle="Ofertas estandarizadas: al crear una cotización eliges la plantilla y se llenan las líneas, condiciones y vigencia. Para crear una, abre una cotización y usa “Guardar como plantilla” en Condiciones y datos." crumbs={[{ label: "Configuración de Ventas", href: "/sales/settings" }, { label: "Plantillas" }]} />
      {templates.length === 0 ? <Empty title="Aún no hay plantillas">Abre una cotización modelo y guárdala como plantilla.</Empty> : (
        <div className="grid gap-6 lg:grid-cols-2">
          {templates.map((t) => {
            const lines = (t.lines as TemplateLine[]) ?? [];
            return (
              <Card key={t.id} title={t.name} actions={canWrite ? <RowAction action={deleteTemplate} fields={{ id: t.id }} label="Eliminar" tone="danger" /> : undefined}>
                <ul className="mb-4 space-y-1 text-sm">
                  {lines.map((l, i) => (
                    <li key={i} className={l.kind === "SECTION" ? "pt-1 font-semibold" : l.kind === "NOTE" ? "italic text-slate-500" : "flex justify-between gap-3"}>
                      {l.kind === "PRODUCT" ? <><span>{num(l.quantity)} × {l.description}</span><span className="tabular-nums text-slate-500">{money(l.unitPrice)}</span></> : l.description}
                    </li>
                  ))}
                </ul>
                {canWrite && (
                  <ActionForm action={upsertTemplate} className="space-y-3 border-t border-slate-100 pt-3">
                    <input type="hidden" name="id" value={t.id} />
                    <div className="grid grid-cols-[1fr_120px] gap-3">
                      <Field label="Nombre"><input name="name" required defaultValue={t.name} className={input} /></Field>
                      <Field label="Vigencia (días)"><input type="number" name="validityDays" min={1} max={365} defaultValue={t.validityDays} className={input} /></Field>
                    </div>
                    <Field label="Condiciones"><textarea name="terms" rows={3} defaultValue={t.terms} className={input} /></Field>
                    <SubmitButton className={btn.secondary}>Guardar</SubmitButton>
                  </ActionForm>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
