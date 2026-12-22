import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/core/prisma";
import { requireContext, type OrgContext } from "@/lib/core/context";
import { myEmployee } from "@/lib/apps/hr";
import { CUT_LABEL, periodLabel } from "@/lib/apps/dotacion/rules";

/** Quién abre un acta: quien ve Dotación, o el propio colaborador desde su portal. */
export async function actaAccess() {
  const ctx = await requireContext();
  if (!ctx.hasModule("dotacion")) notFound();
  const staff = ctx.can("dotacion.read");
  const me = staff ? null : await myEmployee(ctx);
  if (!staff && !me) redirect(`/forbidden?p=${encodeURIComponent("dotacion.read")}`);
  return { ctx, onlyEmployeeId: staff ? null : me!.id };
}

export type ActaData = Awaited<ReturnType<typeof loadActas>>[number];

/** Datos de las actas de las entregas pedidas (en el orden dado). */
export async function loadActas(ctx: OrgContext, deliveryIds: string[]) {
  if (!deliveryIds.length) return [];
  const [ds, org] = await Promise.all([
    ctx.db.dotacionDelivery.findMany({ where: { id: { in: deliveryIds }, type: "DELIVERY", canceledAt: null } }),
    prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { name: true, legalName: true, taxId: true } }),
  ]);
  const [lines, emps, periods, items, files] = await Promise.all([
    ctx.db.dotacionDeliveryLine.findMany({ where: { deliveryId: { in: ds.map((d) => d.id) } } }),
    ctx.db.employee.findMany({ where: { id: { in: ds.map((d) => d.employeeId) } }, include: { department: { select: { name: true } } } }),
    ctx.db.dotacionPeriod.findMany({ where: { id: { in: ds.map((d) => d.periodId) } } }),
    ctx.db.dotacionItem.findMany({ select: { id: true, name: true } }),
    ctx.db.fileObject.findMany({ where: { id: { in: ds.map((d) => d.signatureFileId).filter((x): x is string => !!x) } }, select: { id: true, data: true, mimeType: true } }),
  ]);
  const by = <T extends { id: string }>(l: T[]) => new Map(l.map((x) => [x.id, x]));
  const E = by(emps), P = by(periods), I = by(items), F = by(files);
  const order = new Map(deliveryIds.map((id, i) => [id, i]));
  return ds.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)).map((d) => {
    const e = E.get(d.employeeId), f = d.signatureFileId ? F.get(d.signatureFileId) : null;
    return {
      id: d.id, number: d.number, date: d.deliveredAt, note: d.note, paper: d.signedOnPaper, employeeId: d.employeeId,
      company: org.legalName || org.name, taxId: org.taxId, period: P.get(d.periodId) ? periodLabel(P.get(d.periodId)!) : "",
      person: { name: e?.name ?? "", document: e?.documentNumber ?? "", position: e?.position ?? "", area: [e?.department?.name, e?.site].filter(Boolean).join(", ") },
      lines: lines.filter((l) => l.deliveryId === d.id).map((l) => ({ name: `${I.get(l.itemId)?.name ?? "Prenda"}${l.cut ? ` ${CUT_LABEL[l.cut]}` : ""}`, size: l.size, qty: l.qty })),
      signature: f?.data ? `data:${f.mimeType};base64,${Buffer.from(f.data).toString("base64")}` : null,
    };
  });
}

const longDate = (d: Date) => d.toLocaleDateString("es-CO", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Bogota" });

/** Acta de entrega de dotación (tamaño carta). */
export function Acta({ a }: { a: ActaData }) {
  const th = "border border-stone-400 bg-stone-100 px-3 py-2 text-left font-semibold";
  const td = "border border-stone-300 px-3 py-2";
  return (
    <article className="acta mx-auto max-w-[780px] bg-white p-10 text-[13px] leading-relaxed text-stone-900 print:p-0">
      <header className="mb-6 border-b-2 border-stone-800 pb-3">
        <p className="text-xs uppercase tracking-widest text-stone-500">{a.company}{a.taxId ? ` · NIT ${a.taxId}` : ""}</p>
        <h1 className="font-display text-3xl leading-tight">Acta de entrega de dotación</h1>
        <p className="text-stone-600">{a.number} · {a.period} · {longDate(a.date)}</p>
      </header>
      <dl className="mb-6 grid grid-cols-[110px_1fr] gap-x-4 gap-y-1.5">
        <dt className="font-semibold">Nombre</dt><dd>{a.person.name}</dd>
        <dt className="font-semibold">Cédula</dt><dd>{a.person.document || "Sin registrar"}</dd>
        <dt className="font-semibold">Cargo</dt><dd>{a.person.position || "Sin registrar"}</dd>
        <dt className="font-semibold">Área</dt><dd>{a.person.area || "Sin registrar"}</dd>
      </dl>
      <table className="mb-5 w-full border-collapse">
        <thead><tr><th className={th}>Prenda</th><th className={`${th} w-28`}>Talla</th><th className={`${th} w-28 text-right`}>Cantidad</th></tr></thead>
        <tbody>{a.lines.map((l, i) => <tr key={i}><td className={td}>{l.name}</td><td className={td}>{l.size}</td><td className={`${td} text-right`}>{l.qty}</td></tr>)}</tbody>
      </table>
      {a.note && <p className="mb-4"><span className="font-semibold">Observación:</span> {a.note}</p>}
      <p className="mb-14">
        Recibo a satisfacción las prendas relacionadas, que corresponden a la dotación de calzado y vestido de labor (artículos 230 a 235 del Código Sustantivo del Trabajo),
        y me comprometo a usarlas en las labores para las que fueron entregadas.
      </p>
      <footer className="grid grid-cols-2 gap-10">
        <div>
          {/* eslint-disable-next-line @next/next/no-img-element -- firma guardada en la base de datos */}
          {a.signature ? <img src={a.signature} alt={`Firma de ${a.person.name}`} className="h-24 w-full object-contain object-left" /> : <div className="h-24" />}
          <div className="border-t border-stone-500 pt-1">
            <p className="font-semibold">{a.person.name}</p>
            <p>{a.signature ? "Firma de quien recibe" : a.paper ? "Firma de quien recibe (acta en papel)" : "Firma de quien recibe"}{a.person.document ? ` · C.C. ${a.person.document}` : ""}</p>
          </div>
        </div>
        <div className="self-end border-t border-stone-500 pt-1"><p className="font-semibold">Entrega por la empresa</p><p>{a.company}</p></div>
      </footer>
    </article>
  );
}

export const PRINT_CSS = `@page { size: letter; margin: 16mm; } @media print { .no-print { display: none !important; } .acta + .acta { break-before: page; } }`;
