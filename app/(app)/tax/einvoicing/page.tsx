import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { RowAction } from "@/components/row-action";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { date, num } from "@/lib/ui/format";
import { DOC_LABEL, eDocStatusLabel, eDocStatusTone, isSimulated, lastMessages, PURGE_CONFIRM, RESOLUTION_TYPES, resolutionAlerts, settings, simulatedSummary, STATUS_LABEL } from "@/lib/apps/tax/einvoice";
import { PROVIDERS } from "@/lib/apps/tax/providers";
import { certificateAlert, taxConfig } from "@/lib/apps/tax/config";
import { purgeSimulatedAction, resendAction, saveCertificateAction, saveResolutionAction, saveSettingsAction } from "../actions";

export const metadata = { title: "Facturación electrónica" };

const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "");

export default async function EInvoicing({ searchParams }: PageProps<"/tax/einvoicing">) {
  const ctx = await requireModule("tax", "tax.read");
  const sp = await searchParams;
  const status = ["draft", "sent", "accepted", "rejected"].includes(String(sp.status)) ? String(sp.status) : "";
  const type = DOC_LABEL[String(sp.type)] ? String(sp.type) : "";
  const [cfg, resolutions, docs, tc, sim] = await Promise.all([
    settings(ctx), ctx.db.dianResolution.findMany({ orderBy: [{ active: "desc" }, { createdAt: "desc" }] }),
    ctx.db.eDocument.findMany({ where: { ...(status ? { status } : {}), ...(type ? { docType: type } : {}) }, orderBy: { createdAt: "desc" }, take: 200 }),
    taxConfig(ctx), simulatedSummary(ctx),
  ]);
  const canWrite = ctx.can("tax.write");
  const cert = certificateAlert(tc.certificate);
  const alerts = [...(cert ? [cert.text] : []), ...resolutionAlerts(resolutions)];
  const filter = (k: string, v: string) => { const q = new URLSearchParams({ ...(status ? { status } : {}), ...(type ? { type } : {}) }); if (v) q.set(k, v); else q.delete(k); return `/tax/einvoicing?${q}`; };
  return (
    <>
      <PageHeader title="Facturación electrónica" subtitle="Factura de venta, notas crédito y débito, documento soporte y nómina electrónica. Workezt numera y calcula el CUFE; el proveedor tecnológico firma y valida con la DIAN."
        crumbs={[{ label: "Impuestos", href: "/tax" }, { label: "Facturación electrónica" }]} />
      {alerts.length > 0 && <div className="mb-6 space-y-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">{alerts.map((a) => <p key={a}>{a}</p>)}</div>}

      <Card title="Documentos" padded={false} actions={<span className="flex flex-wrap gap-1">
        {["", "accepted", "rejected", "draft"].map((s) => <Link key={s} href={filter("status", s)} className={`${btn.small} ${status === s ? "border-[var(--ork-violet)] text-[var(--ork-violet)]" : ""}`}>{s === "accepted" ? (cfg.provider === "simulated" ? "Aceptados / simulados" : "Aceptados") : s ? STATUS_LABEL[s] : "Todos"}</Link>)}
        <span className="mx-1 border-l border-slate-200" />
        {["", ...Object.keys(DOC_LABEL)].map((t) => <Link key={t} href={filter("type", t)} className={`${btn.small} ${type === t ? "border-[var(--ork-violet)] text-[var(--ork-violet)]" : ""}`}>{t ? DOC_LABEL[t].replace(" electrónica", "").replace(" de venta", "") : "Todo tipo"}</Link>)}
      </span>}>
        <Table head={["Número", "Tipo", "Emitido", "CUFE / CUDE", "Ambiente", "Estado", ""]} empty={docs.length === 0}>
          {docs.map((d) => (
            <tr key={d.id}>
              <td className={td}><Link href={`/tax/einvoicing/${d.id}`} className="font-medium hover:text-[var(--ork-violet)]">{d.number}</Link></td>
              <td className={td}>{DOC_LABEL[d.docType]}</td>
              <td className={td}>{date(d.issuedAt)}</td>
              <td className={`${td} font-mono text-xs`}>{d.uuid.slice(0, 16)}…{isSimulated(d) && <span className="ml-1 rounded bg-amber-100 px-1 font-sans text-[10px] font-semibold text-amber-800">SIMULADO</span>}</td>
              <td className={td}>{d.environment === "1" ? "Producción" : "Pruebas"}</td>
              <td className={td}><Badge tone={eDocStatusTone(d)}>{eDocStatusLabel(d)}</Badge>{(d.status === "rejected" || d.status === "draft") && <p className="mt-1 max-w-xs text-xs text-rose-700">{lastMessages(d).join(" · ")}</p>}</td>
              <td className={td}>{canWrite && d.status !== "accepted" && <RowAction action={resendAction} fields={{ id: d.id }} label="Reenviar" />}</td>
            </tr>
          ))}
        </Table>
      </Card>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card title="Resoluciones y prefijos" padded={false}>
          <Table head={["Documento", "Resolución", "Prefijo y rango", "Siguiente", "Vigencia", ""]} empty={resolutions.length === 0}>
            {resolutions.map((r) => (
              <tr key={r.id}>
                <td className={td}>{DOC_LABEL[r.docType]}{!r.active && <p><Badge>Inactiva</Badge></p>}</td>
                <td className={td}>{r.number || "—"}</td>
                <td className={`${td} tabular-nums`}>{r.prefix} {num(r.rangeFrom)} – {num(r.rangeTo)}</td>
                <td className={`${td} tabular-nums`}>{r.prefix}{r.next}</td>
                <td className={td}>{r.validTo ? `${date(r.validFrom)} – ${date(r.validTo)}` : "—"}</td>
                <td className={td}>{canWrite && <details className="relative"><summary className={`${btn.small} cursor-pointer list-none`}>Editar</summary><ResolutionForm r={r} floating /></details>}</td>
              </tr>
            ))}
          </Table>
          {canWrite && <div className="border-t border-slate-100 p-5"><p className="mb-3 text-sm font-medium">Nueva resolución</p><ResolutionForm /></div>}
        </Card>

        <Card title="Proveedor tecnológico">
          <ActionForm action={saveSettingsAction} className="space-y-3">
            <fieldset disabled={!canWrite} className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Proveedor"><select name="provider" defaultValue={cfg.provider} className={input}>{PROVIDERS.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}</select></Field>
                <Field label="Ambiente"><select name="environment" defaultValue={cfg.environment} className={input}><option value="2">Pruebas (habilitación)</option><option value="1">Producción</option></select></Field>
                <Field label="Identificador del software" hint="Lo entrega la DIAN al registrar el software o el proveedor"><input name="softwareId" defaultValue={cfg.softwareId} className={input} /></Field>
                {/* El PIN es un secreto: solo quien puede cambiar la configuración lo ve */}
                <Field label="PIN del software" hint="Se usa en el CUDE, CUDS y CUNE">{canWrite ? <input name="softwarePin" type="password" autoComplete="off" defaultValue={cfg.softwarePin} className={input} /> : <input value={cfg.softwarePin ? "••••••" : ""} readOnly aria-label="PIN del software (oculto)" className={input} />}</Field>
                <Field label="Usuario de API del proveedor"><input name="apiUser" defaultValue={cfg.apiUser} className={input} /></Field>
              </div>
              <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" name="autoSend" defaultChecked={cfg.autoSend} />Emitir la factura electrónica al crear cada factura</label>
            </fieldset>
            {canWrite && <SubmitButton className={btn.primary}>Guardar</SubmitButton>}
          </ActionForm>
          <ActionForm action={saveCertificateAction} className="mt-4 space-y-2 border-t border-slate-100 pt-3">
            <fieldset disabled={!canWrite} className="grid gap-3 sm:grid-cols-2">
              <Field label="Certificado de firma digital: vence el" hint="Te avisamos 30 días antes; vencido no se emiten documentos"><input type="date" name="certExpiresAt" defaultValue={tc.certificate?.expiresAt ?? ""} className={input} /></Field>
              <Field label="Entidad o titular del certificado"><input name="certHolder" defaultValue={tc.certificate?.holder ?? ""} className={input} /></Field>
            </fieldset>
            {canWrite && <SubmitButton className={btn.secondary}>Guardar certificado</SubmitButton>}
          </ActionForm>
          {canWrite && sim.total > 0 && (
            <ActionForm action={purgeSimulatedAction} className="mt-4 space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm">
              <p className="font-medium text-rose-800">Borrar documentos de prueba (simulados)</p>
              <p className="text-xs text-rose-800">Hay {sim.total} documentos del simulador ({Object.entries(sim.byType).map(([t, c]) => `${c} ${DOC_LABEL[t]?.toLowerCase() ?? t}`).join(", ")}). No tienen validez ante la DIAN. Antes de emitir con un proveedor real, bórralos: la numeración de cada resolución vuelve al número siguiente al último documento real (o al inicial del rango) y las facturas, compras y nóminas se pueden emitir de nuevo. Queda registrado en la auditoría.</p>
              <div className="flex flex-wrap items-end gap-2">
                <Field label={`Escribe ${PURGE_CONFIRM} para confirmar`}><input name="confirm" required autoComplete="off" pattern={PURGE_CONFIRM} className={input} /></Field>
                <SubmitButton className={btn.secondary} pendingText="Borrando…">Borrar {sim.total} documentos simulados</SubmitButton>
              </div>
            </ActionForm>
          )}
          <div className="mt-4 space-y-1 border-t border-slate-100 pt-3 text-xs text-slate-500">
            <p>Pasos para emitir con validez: 1) habilitarse como facturador electrónico en el portal de la DIAN eligiendo «proveedor tecnológico»; 2) pedir la resolución de numeración (formulario 1302) y registrarla aquí con su clave técnica; 3) hacer el set de pruebas en ambiente de habilitación; 4) pasar a producción.</p>
            <p>Las credenciales secretas del proveedor (contraseña o token) no se guardan aquí: se configuran como variables de entorno del servidor al integrar el proveedor.</p>
          </div>
        </Card>
      </div>
    </>
  );
}

function ResolutionForm({ r, floating }: { r?: { id: string; docType: string; number: string; issuedAt: Date | null; prefix: string; rangeFrom: number; rangeTo: number; next: number; validFrom: Date | null; validTo: Date | null; technicalKey: string; active: boolean }; floating?: boolean }) {
  return (
    <ActionForm action={saveResolutionAction} className={floating ? "absolute right-0 z-10 mt-1 w-96 space-y-2 rounded-xl border border-slate-200 bg-white p-4 shadow-lg" : "space-y-2"}>
      {r && <input type="hidden" name="id" value={r.id} />}
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label="Documento"><select name="docType" defaultValue={r?.docType ?? "INVOICE"} className={input}>{RESOLUTION_TYPES.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}</select></Field>
        <Field label="N.º de resolución DIAN"><input name="number" defaultValue={r?.number} className={input} /></Field>
        <Field label="Fecha de la resolución"><input name="issuedAt" type="date" defaultValue={ymd(r?.issuedAt ?? null)} className={input} /></Field>
        <Field label="Prefijo"><input name="prefix" defaultValue={r?.prefix} maxLength={4} className={input} /></Field>
        <Field label="Desde"><input name="rangeFrom" type="number" min="1" defaultValue={r?.rangeFrom ?? 1} className={input} /></Field>
        <Field label="Hasta"><input name="rangeTo" type="number" min="1" defaultValue={r?.rangeTo ?? 5000} className={input} /></Field>
        <Field label="Siguiente número"><input name="next" type="number" min="1" defaultValue={r?.next} placeholder="El inicial" className={input} /></Field>
        <Field label="Clave técnica"><input name="technicalKey" defaultValue={r?.technicalKey} className={input} /></Field>
        <Field label="Vigente desde"><input name="validFrom" type="date" defaultValue={ymd(r?.validFrom ?? null)} className={input} /></Field>
        <Field label="Vigente hasta"><input name="validTo" type="date" defaultValue={ymd(r?.validTo ?? null)} className={input} /></Field>
      </div>
      <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" name="active" defaultChecked={r?.active ?? true} />Activa (desactiva la anterior del mismo tipo)</label>
      <SubmitButton className={btn.primary}>Guardar resolución</SubmitButton>
    </ActionForm>
  );
}
