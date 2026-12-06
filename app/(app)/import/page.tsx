import Link from "@/components/plink";
import { requirePermission } from "@/lib/core/context";
import { ENTITIES } from "@/lib/core/entities";
import { IMPORTABLE } from "@/lib/import/engine";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { dateTime } from "@/lib/ui/format";
import { uploadFile } from "./actions";
import { JOB_STATUS } from "./status";

export const metadata = { title: "Importar datos" };

export default async function ImportPage({ searchParams }: PageProps<"/import">) {
  const ctx = await requirePermission("import.run");
  const { entity } = await searchParams;
  const entities = IMPORTABLE.map((t) => ENTITIES[t]).filter((e) => ctx.hasModule(e.module) && ctx.can(e.writePermission));
  const jobs = await ctx.db.importJob.findMany({ where: { entityType: { in: entities.map((e) => e.type) } }, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, entityType: true, fileName: true, status: true, totalRows: true, validRows: true, importedRows: true, createdAt: true } });
  return (
    <>
      <PageHeader title="Importar datos" subtitle="Sube un Excel o CSV, revisa las columnas y confirma. Lo repetido o con errores se muestra antes de guardar." />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Nuevo archivo">
          {entities.length === 0 ? <p className="text-sm text-slate-500">No tienes permisos de escritura en ninguna entidad importable.</p> : (
            <ActionForm action={uploadFile} className="space-y-3">
              <Field label="¿Qué vas a importar?">
                <select name="entityType" defaultValue={typeof entity === "string" ? entity : undefined} className={input}>
                  {entities.map((e) => <option key={e.type} value={e.type}>{e.labelPlural}</option>)}
                </select>
              </Field>
              <Field label={ctx.flags.has("import.xlsx") ? "Archivo (.csv o .xlsx)" : "Archivo (.csv)"} hint="La primera fila debe contener los encabezados.">
                <input name="file" type="file" accept={ctx.flags.has("import.xlsx") ? ".csv,.xlsx" : ".csv"} required className="block w-full text-sm" />
              </Field>
              <SubmitButton className={btn.primary} pendingText="Leyendo…">Subir y mapear</SubmitButton>
            </ActionForm>
          )}
          {entities.length > 0 && <details className="mt-4 text-sm">
            <summary className="cursor-pointer font-medium">Descargar plantilla CSV</summary>
            <ul className="mt-2 space-y-1">
              {entities.map((e) => <li key={e.type}><a href={`/import/template/${e.type}`} className="underline">{e.labelPlural}</a></li>)}
            </ul>
          </details>}
        </Card>
        <Card title="Importaciones recientes" padded={false} className="lg:col-span-2">
          <Table head={["Archivo", "Tipo", "Filas", "Estado", "Fecha"]} empty={jobs.length === 0}>
            {jobs.map((j) => (
              <tr key={j.id}>
                <td className={td}><Link href={`/import/${j.id}`} className="font-medium hover:underline">{j.fileName}</Link></td>
                <td className={td}>{ENTITIES[j.entityType]?.labelPlural}</td>
                <td className={td}>{j.status === "IMPORTED" ? `${j.importedRows}/${j.totalRows}` : j.totalRows}</td>
                <td className={td}><Badge tone={j.status === "IMPORTED" ? "emerald" : j.status === "VALIDATED" ? "blue" : "slate"}>{JOB_STATUS[j.status] ?? j.status}</Badge></td>
                <td className={td}>{dateTime(j.createdAt)}</td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
    </>
  );
}
