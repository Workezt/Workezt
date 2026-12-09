import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, input, PageHeader, Stat, Table, td } from "@/components/ui";
import { money, num } from "@/lib/ui/format";
import { ensureConcepts, form350, KIND_LABEL, orgUvt, TABLES, withheldParties } from "@/lib/apps/tax/withholding";
import { applyTableAction, saveConceptAction, saveUvtAction } from "../actions";

export const metadata = { title: "Retenciones" };

const MONTHS = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];

export default async function Withholdings({ searchParams }: PageProps<"/tax/withholdings">) {
  const ctx = await requireModule("tax", "tax.read");
  const sp = await searchParams;
  const now = new Date();
  const year = Number(sp.year) > 2000 && Number(sp.year) < 2100 ? Number(sp.year) : now.getFullYear();
  const month = Number(sp.month) >= 1 && Number(sp.month) <= 12 ? Number(sp.month) : now.getMonth() + 1;
  if (ctx.can("tax.write")) await ensureConcepts(ctx);
  const [concepts, f350, parties] = await Promise.all([
    ctx.db.withholdingConcept.findMany({ orderBy: [{ kind: "asc" }, { sort: "asc" }] }),
    form350(ctx, year, month),
    withheldParties(ctx, new Date(Date.UTC(year, 0, 1)), new Date(Date.UTC(year + 1, 0, 1))),
  ]);
  const uvt = await orgUvt(ctx, year);
  const canWrite = ctx.can("tax.write");
  const prev = month === 1 ? { y: year - 1, m: 12 } : { y: year, m: month - 1 };
  const next = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 };
  return (
    <>
      <PageHeader title="Retenciones" subtitle="Retención en la fuente, ReteIVA y ReteICA que la empresa practica en sus compras. Se calculan solas al registrar la factura del proveedor."
        crumbs={[{ label: "Impuestos", href: "/tax" }, { label: "Retenciones" }]} />
      <div className="mb-6 grid gap-3 sm:grid-cols-4">
        <Stat label={`UVT ${uvt.year}`} value={money(uvt.value)} hint={uvt.custom ? "Valor registrado por la empresa" : uvt.official ? "Resolución DIAN" : `Sin UVT para ${year}: regístrala abajo`} />
        <Stat label={`Renta retenida · ${MONTHS[month - 1]}`} value={money(f350.renta)} />
        <Stat label={`IVA retenido · ${MONTHS[month - 1]}`} value={money(f350.iva)} />
        <Stat label="Total formulario 350" value={money(f350.total)} hint="Sin autorretenciones" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <Card title={`Resumen formulario 350 · ${MONTHS[month - 1]} ${year}`} actions={<span className="flex gap-1">
            <Link href={`/tax/withholdings?year=${prev.y}&month=${prev.m}`} className={btn.small}>←</Link>
            <Link href={`/tax/withholdings?year=${next.y}&month=${next.m}`} className={btn.small}>→</Link></span>} padded={false}>
            <Table head={["Tipo", "Concepto", "Operaciones", "Base", "Retenido"]} empty={f350.lines.length === 0}>
              {f350.lines.map((l) => <tr key={l.kind + l.concept}><td className={td}>{KIND_LABEL[l.kind]}</td><td className={td}>{l.concept}</td><td className={`${td} tabular-nums`}>{num(l.count)}</td><td className={`${td} tabular-nums`}>{money(l.base)}</td><td className={`${td} tabular-nums font-medium`}>{money(l.amount)}</td></tr>)}
            </Table>
          </Card>

          <Card title="Conceptos y tarifas" padded={false}>
            <Table head={["Tipo", "Concepto", "Base mínima", "Tarifa", "No declarante", "Cuenta", "Estado", ""]} empty={concepts.length === 0}>
              {concepts.map((c) => (
                <tr key={c.id}>
                  <td className={td}>{KIND_LABEL[c.kind]}</td>
                  <td className={td}>{c.name}<p className="text-xs text-slate-400">{c.code}</p></td>
                  <td className={`${td} tabular-nums`}>{Number(c.baseUvt) ? <>{num(c.baseUvt)} UVT<p className="text-xs text-slate-400">{money(Math.round(Number(c.baseUvt) * uvt.value))}</p></> : "Sin base"}</td>
                  <td className={`${td} tabular-nums`}>{num(c.rate)} %</td>
                  <td className={`${td} tabular-nums`}>{c.rateNonDeclarant != null ? `${num(c.rateNonDeclarant)} %` : "—"}</td>
                  <td className={td}>{c.accountCode}</td>
                  <td className={td}><Badge tone={c.active ? "emerald" : "slate"}>{c.active ? "Activo" : "Inactivo"}</Badge></td>
                  <td className={td}>{canWrite && (
                    <details className="relative">
                      <summary className={`${btn.small} cursor-pointer list-none`}>Editar</summary>
                      <ConceptForm c={{ ...c, baseUvt: Number(c.baseUvt), rate: Number(c.rate), rateNonDeclarant: c.rateNonDeclarant == null ? null : Number(c.rateNonDeclarant) }} />
                    </details>
                  )}</td>
                </tr>
              ))}
            </Table>
          </Card>
          {canWrite && <Card title="Agregar concepto"><ConceptForm /></Card>}
        </div>

        <div className="space-y-6">
          {canWrite && (
            <Card title={`UVT ${year}`}>
              <p className="mb-3 text-sm text-slate-600">Las bases mínimas se calculan con la UVT del año de la factura. Si la DIAN publicó un valor que aquí no aparece, escríbelo; déjalo vacío para usar el oficial.</p>
              <ActionForm action={saveUvtAction} className="flex items-end gap-2">
                <input type="hidden" name="year" value={year} />
                <input name="value" inputMode="numeric" defaultValue={uvt.custom ? uvt.value : ""} placeholder={uvt.official ? String(uvt.value) : "Valor en pesos"} className={input} aria-label={`UVT ${year}`} />
                <SubmitButton className={btn.secondary}>Guardar</SubmitButton>
              </ActionForm>
            </Card>
          )}
          {canWrite && (
            <Card title="Tabla de bases">
              <p className="mb-3 text-sm text-slate-600">El Decreto 572 de 2025 bajó las bases mínimas (compras de 27 a 10 UVT; servicios de 4 a 2 UVT). El Consejo de Estado lo suspendió el 7 de mayo de 2026 y la suspensión fue revocada con efectos desde el 1 de julio de 2026. Confirma con tu contador cuál aplica y cámbiala aquí.</p>
              <div className="flex flex-wrap gap-2">
                {(Object.keys(TABLES) as (keyof typeof TABLES)[]).map((k) => (
                  <ActionForm key={k} action={applyTableAction}><input type="hidden" name="table" value={k} /><SubmitButton className={btn.secondary}>{TABLES[k].label}</SubmitButton></ActionForm>
                ))}
              </div>
            </Card>
          )}
          <Card title={`Certificados ${year}`} padded={false}>
            <p className="px-5 pt-4 text-xs text-slate-500">Certificado de retención en la fuente (art. 381 E.T.): anual, a más tardar el 31 de marzo. ReteIVA: bimestral, dentro de los 15 días calendario siguientes al bimestre, si el tercero lo pide.</p>
            <Table head={["Tercero", "Tipo", "Retenido", ""]} empty={parties.length === 0}>
              {parties.map((p) => (
                <tr key={p.name + p.kind}>
                  <td className={td}>{p.name}<p className="text-xs text-slate-400">{p.idNumber || "Sin documento"}</p></td>
                  <td className={td}>{KIND_LABEL[p.kind].replace("Retención ", "")}</td>
                  <td className={`${td} tabular-nums`}>{money(p.amount)}</td>
                  <td className={td}><Link target="_blank" href={`/print/tax/certificate?year=${year}&kind=${p.kind}&id=${encodeURIComponent(p.idNumber)}&name=${encodeURIComponent(p.name)}`} className={btn.small}>Certificado</Link></td>
                </tr>
              ))}
            </Table>
          </Card>
        </div>
      </div>
    </>
  );
}

function ConceptForm({ c }: { c?: { id: string; kind: string; code: string; name: string; baseUvt: number; rate: number; rateNonDeclarant: number | null; accountCode: string; active: boolean } }) {
  return (
    <ActionForm action={saveConceptAction} className={c ? "absolute right-0 z-10 mt-1 w-80 space-y-2 rounded-xl border border-slate-200 bg-white p-4 shadow-lg" : "grid gap-2 sm:grid-cols-4"}>
      {c && <input type="hidden" name="id" value={c.id} />}
      <select name="kind" defaultValue={c?.kind ?? "RTEFTE"} className={input} aria-label="Tipo"><option value="RTEFTE">Retención en la fuente</option><option value="RTEIVA">Retención de IVA</option><option value="RTEICA">Retención de ICA</option></select>
      <input name="code" defaultValue={c?.code} placeholder="Código" className={input} aria-label="Código" required />
      <input name="name" defaultValue={c?.name} placeholder="Nombre" className={`${input} ${c ? "" : "sm:col-span-2"}`} aria-label="Nombre" required />
      <input name="baseUvt" type="number" step="any" min="0" defaultValue={c?.baseUvt ?? 0} placeholder="Base UVT" className={input} aria-label="Base mínima en UVT" />
      <input name="rate" type="number" step="any" min="0" defaultValue={c?.rate} placeholder="Tarifa % (ICA: 9,66 ‰ = 0,966)" title="En porcentaje. Para ICA divide la tarifa por mil entre 10: 9,66 por mil = 0,966 %" className={input} aria-label="Tarifa %" required />
      <input name="rateNonDeclarant" type="number" step="any" min="0" defaultValue={c?.rateNonDeclarant ?? ""} placeholder="Tarifa no declarante %" className={input} aria-label="Tarifa no declarantes %" />
      <input name="accountCode" defaultValue={c?.accountCode ?? "2365"} placeholder="Cuenta" className={input} aria-label="Cuenta contable" required />
      <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" name="active" defaultChecked={c?.active ?? true} />Activo</label>
      <SubmitButton className={btn.primary}>Guardar</SubmitButton>
    </ActionForm>
  );
}
