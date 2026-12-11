import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { requireModule } from "@/lib/core/context";
import { Badge, btn, Card, Field, input, PageHeader } from "@/components/ui";
import { PROCESS_KINDS } from "@/lib/apps/quality/catalog";
import { loadSuggestedMap, saveQualityProcess, toggleQualityProcess } from "../actions";
import { LIVE } from "../_ui/data";

export const metadata = { title: "Procesos" };

/** Mapa de procesos del SGC (ISO 9001 4.4): estratégicos, misionales, de apoyo y de evaluación. */
export default async function QualityProcesses({ searchParams }: PageProps<"/quality/processes">) {
  const ctx = await requireModule("quality", "quality.read");
  const sp = await searchParams;
  const editId = typeof sp.editar === "string" ? sp.editar : "";
  const [processes, counts, chars] = await Promise.all([
    ctx.db.qualityProcess.findMany({ orderBy: [{ position: "asc" }, { code: "asc" }] }),
    ctx.db.qualityRecord.groupBy({ by: ["processId"], where: { ...LIVE, processId: { not: null } }, _count: { _all: true } }),
    ctx.db.qualityRecord.findMany({ where: { ...LIVE, formKey: "caracterizacion" }, orderBy: { date: "desc" }, select: { id: true, processId: true, code: true } }),
  ]);
  const count = new Map(counts.map((c) => [c.processId, c._count._all]));
  const charOf = new Map<string, { id: string; code: string }>();
  for (const c of chars) if (c.processId && !charOf.has(c.processId)) charOf.set(c.processId, c);
  const canWrite = ctx.can("quality.write");
  const editing = processes.find((p) => p.id === editId);

  return (
    <>
      <PageHeader title="Procesos" subtitle="Las grandes áreas de trabajo de la empresa (comercial, producción, administración…). Cada formato y cada documento se asocia a un proceso."
        actions={canWrite && processes.length === 0 && (
          <ActionForm action={loadSuggestedMap}><SubmitButton className={btn.primary}>Cargar procesos sugeridos</SubmitButton></ActionForm>
        )} />

      <div className="mb-8 grid gap-4 lg:grid-cols-4">
        {PROCESS_KINDS.map((k) => {
          const list = processes.filter((p) => p.kind === k.key);
          return (
            <section key={k.key} className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="font-semibold text-[var(--ork-ink)]">{k.label}</p>
              <p className="mb-3 text-xs text-slate-500">{k.hint}</p>
              {list.length === 0 ? <p className="text-sm text-slate-400">Sin procesos</p> : (
                <ul className="space-y-2">
                  {list.map((p) => {
                    const ch = charOf.get(p.id);
                    return (
                      <li key={p.id} className={`rounded-lg border px-3 py-2 text-sm ${p.active ? "border-slate-200" : "border-dashed border-slate-200 opacity-60"}`}>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium"><span className="font-mono text-xs text-slate-400">{p.code}</span> {p.name}</span>
                          {!p.active && <Badge>Retirado</Badge>}
                        </div>
                        {p.owner && <p className="text-xs text-slate-500">Líder: {p.owner}</p>}
                        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                          {ch ? <Link href={`/quality/records/${ch.id}`} className="text-[var(--ork-violet)] hover:underline">Caracterización {ch.code}</Link>
                            : canWrite && <Link href={`/quality/forms/caracterizacion/new?f.process=${p.id}&f.owner=${encodeURIComponent(p.owner ?? "")}&f.objective=${encodeURIComponent(p.objective ?? "")}`} className="text-amber-700 hover:underline">Llenar ficha</Link>}
                          <Link href={`/quality/registros?proceso=${p.id}`} className="text-slate-500 hover:underline">{count.get(p.id) ?? 0} registros</Link>
                          {canWrite && <Link href={`/quality/processes?editar=${p.id}`} className="text-slate-500 hover:underline">Editar</Link>}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}
      </div>

      {canWrite && (
        <Card title={editing ? `Editar ${editing.code} · ${editing.name}` : "Nuevo proceso"}>
          <ActionForm action={saveQualityProcess} key={editing?.id ?? "new"} className="grid gap-4 md:grid-cols-6">
            {editing && <input type="hidden" name="id" value={editing.id} />}
            <Field label="Sigla (2 a 4 letras) *" className="md:col-span-1"><input name="code" required maxLength={6} defaultValue={editing?.code} placeholder="GC" className={`${input} uppercase`} /></Field>
            <Field label="Nombre *" className="md:col-span-3"><input name="name" required maxLength={120} defaultValue={editing?.name} placeholder="Gestión comercial" className={input} /></Field>
            <Field label="Tipo *" className="md:col-span-2">
              <select name="kind" defaultValue={editing?.kind ?? "MISSIONAL"} className={input}>{PROCESS_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</select>
            </Field>
            <Field label="Responsable" className="md:col-span-3"><input name="owner" maxLength={120} defaultValue={editing?.owner ?? ""} placeholder="Cargo responsable" className={input} /></Field>
            <Field label="Orden" className="md:col-span-1"><input name="position" type="number" min={0} defaultValue={editing?.position ?? (processes.length + 1) * 10} className={input} /></Field>
            <Field label="Para qué existe" className="md:col-span-6"><textarea name="objective" rows={2} maxLength={1000} defaultValue={editing?.objective ?? ""} className={input} /></Field>
            <Field label="Desde dónde hasta dónde va" className="md:col-span-6"><textarea name="scope" rows={2} maxLength={1000} defaultValue={editing?.scope ?? ""} className={input} /></Field>
            <div className="flex flex-wrap items-center gap-2 md:col-span-6">
              <SubmitButton className={btn.primary}>{editing ? "Guardar cambios" : "Crear proceso"}</SubmitButton>
              {editing && <Link href="/quality/processes" className={btn.secondary}>Cancelar</Link>}
            </div>
          </ActionForm>
          {editing && (
            <div className="mt-4 border-t border-slate-100 pt-4">
              <RowAction action={toggleQualityProcess} fields={{ id: editing.id, active: editing.active ? "0" : "1" }} label={editing.active ? "Retirar proceso" : "Reactivar proceso"} tone={editing.active ? "danger" : "small"} />
              <p className="mt-1 text-xs text-slate-500">Un proceso retirado no aparece en los formatos nuevos; sus registros se conservan.</p>
            </div>
          )}
        </Card>
      )}
    </>
  );
}
