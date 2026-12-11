import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader, SEVERITY_LABEL } from "@/components/ui";
import { requireModule } from "@/lib/core/context";
import { NC_KINDS, NC_ORIGINS } from "@/lib/apps/quality";
import { coDay } from "@/lib/apps/sst/dates";
import { createNc } from "../actions";

export const metadata = { title: "Reportar un problema" };

export default async function NewEntry({ searchParams }: PageProps<"/quality/new">) {
  const ctx = await requireModule("quality", "quality.write");
  // Precarga desde un registro del SGC (salida no conforme, queja, hallazgo de auditoría)
  const sp = await searchParams;
  const pre = (k: string, max: number) => (typeof sp[k] === "string" ? String(sp[k]).slice(0, max) : "");
  const [suppliers, products, processes] = await Promise.all([
    ctx.db.supplier.findMany({ where: { active: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    ctx.db.product.findMany({ where: { active: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    ctx.db.qualityProcess.findMany({ where: { active: true }, orderBy: [{ position: "asc" }, { code: "asc" }], select: { id: true, code: true, name: true } }),
  ]);
  const origin = (NC_ORIGINS as readonly string[]).includes(pre("origin", 60)) ? pre("origin", 60) : "";

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader title="Reportar un problema" actions={<Link href="/quality/nc" className={btn.secondary}>Volver a problemas</Link>} />
      <Card>
        <ActionForm action={createNc} className="space-y-5">
          <input type="hidden" name="sourceRef" value={pre("sourceRef", 40)} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="¿Es un problema o una mejora?"><select name="kind" defaultValue={pre("kind", 20) || "CORRECTIVE"} className={input}>{NC_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}</select></Field>
            <Field label="¿Cómo se detectó?"><select name="origin" defaultValue={origin} className={input}><option value="">Sin seleccionar</option>{NC_ORIGINS.map((o) => <option key={o}>{o}</option>)}</select></Field>
            <Field label="Proceso"><select name="processId" defaultValue={pre("processId", 40)} className={input}><option value="">Sin seleccionar</option>{processes.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></Field>
            <Field label="¿Cuándo se detectó?"><input name="detectedAt" type="date" max={coDay()} defaultValue={coDay()} className={input} /></Field>
          </div>
          {pre("sourceRef", 40) && <p className="text-xs text-slate-500">Origen: registro {pre("sourceRef", 40)}</p>}
          <Field label="En pocas palabras, ¿qué pasó? *"><input name="title" required maxLength={200} defaultValue={pre("title", 200)} className={input} /></Field>
          <Field label="Detalles"><textarea name="description" rows={3} maxLength={4000} defaultValue={pre("description", 4000)} className={input} placeholder="Qué se encontró, dónde, lote o remisión afectada…" /></Field>
          <Field label="¿Qué se hizo de inmediato?" hint="Lo que se hizo enseguida para controlar el problema"><textarea name="correction" rows={2} maxLength={4000} className={input} /></Field>
          <Field label="Proveedor"><select name="supplierId" className={input}><option value="">Sin seleccionar</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
          <Field label="Producto"><select name="productId" className={input}><option value="">Sin seleccionar</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
          <Field label="¿Qué tan grave es?"><select name="severity" defaultValue="MEDIUM" className={input}>{["LOW", "MEDIUM", "HIGH", "CRITICAL"].map((s) => <option key={s} value={s}>{SEVERITY_LABEL[s]}</option>)}</select></Field>
          <SubmitButton className={btn.primary}>Guardar problema</SubmitButton>
        </ActionForm>
      </Card>
    </div>
  );
}
