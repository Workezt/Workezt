import { notFound, redirect } from "next/navigation";
import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requireModule } from "@/lib/core/context";
import { btn, Card, PageHeader } from "@/components/ui";
import { formOf, visibleDef } from "@/lib/apps/sst/catalog";
import { saveRecord } from "../../../actions";
import { FormFields, SignatureInputs } from "../../../_ui/fields";
import { canConfidential, canSee, sstPeople } from "../../../_ui/data";
import { monthSummary, MONTHS } from "@/lib/apps/sst/management";
import { coDay, coMonth, coYear } from "@/lib/apps/sst/dates";

export const metadata = { title: "Diligenciar formato" };

export default async function NewRecord({ params, searchParams }: PageProps<"/sst/forms/[form]/new">) {
  const ctx = await requireModule("sst", "sst.write");
  const { form } = await params;
  const def = formOf(form);
  if (!def) notFound();
  if (!canSee(ctx, def.key)) redirect("/forbidden?p=sst.confidential");
  const { active } = await sstPeople(ctx);
  // Valores iniciales desde la URL (?f.event=ACC-0001), p. ej. al investigar un accidente
  const sp = await searchParams;
  const shownDef = visibleDef(def, canConfidential(ctx));
  const initial: Record<string, unknown> = Object.fromEntries(shownDef.fields.flatMap((f) => (typeof sp[`f.${f.key}`] === "string" ? [[f.key, String(sp[`f.${f.key}`]).slice(0, 200)]] : [])));
  // Acta del COPASST: el desarrollo se precarga con los datos del mes (plan, eventos, inspecciones, presupuesto, indicadores…)
  const isActa = def.key === "acta-copasst";
  const now = new Date();
  const prev = coMonth(now) === 0 ? { y: coYear(now) - 1, m: 12 } : { y: coYear(now), m: coMonth(now) };
  // ?prefill=AAAA-MM: solo meses válidos desde 2019 y no futuros; cualquier otro valor se ignora (no rompe la página)
  const raw = isActa && typeof sp.prefill === "string" && /^\d{4}-\d{2}$/.test(sp.prefill) ? { y: Number(sp.prefill.slice(0, 4)), m: Number(sp.prefill.slice(5, 7)) } : null;
  const pf = raw && raw.m >= 1 && raw.m <= 12 && raw.y >= 2019 && (raw.y < coYear(now) || (raw.y === coYear(now) && raw.m <= coMonth(now) + 1)) ? raw : null;
  if (pf) {
    initial.development = await monthSummary(ctx, pf.y, pf.m, now);
    initial.date ??= coDay(now);
    initial.kind ??= "Ordinaria";
  }
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={def.name} crumbs={[{ label: "Formatos", href: "/sst/forms" }, { label: def.name, href: `/sst/forms/${def.key}` }, { label: "Nuevo" }]}
        subtitle={<span className="text-xs">{def.norm}</span>}
        actions={<Link href={`/sst/forms/${def.key}`} className={btn.secondary}>Volver</Link>} />
      {isActa && !pf && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg bg-[var(--ork-paper-light)] px-4 py-3 text-sm">
          <span className="text-slate-600">Precargar el desarrollo con los datos del mes:</span>
          <Link href={`/sst/forms/acta-copasst/new?prefill=${prev.y}-${String(prev.m).padStart(2, "0")}${initial.kind ? `&f.kind=${initial.kind}` : ""}`} className={btn.small}>{MONTHS[prev.m - 1]} {prev.y}</Link>
          <Link href={`/sst/forms/acta-copasst/new?prefill=${coYear(now)}-${String(coMonth(now) + 1).padStart(2, "0")}${initial.kind ? `&f.kind=${initial.kind}` : ""}`} className={btn.small}>{MONTHS[coMonth(now)]} {coYear(now)}</Link>
        </div>
      )}
      {pf && <p className="mb-4 text-xs text-slate-500">Desarrollo precargado con los datos de {MONTHS[pf.m - 1].toLowerCase()} {pf.y}. Revísalo y complétalo antes de guardar.</p>}
      <ActionForm action={saveRecord} className="space-y-5">
        <input type="hidden" name="formKey" value={def.key} />
        <Card><FormFields def={shownDef} values={initial} people={active} /></Card>
        {def.signatures?.length ? (
          <Card title="Firmas">
            <p className="mb-3 text-xs text-slate-500">Pueden firmar ahora o después desde el registro. También puede imprimirse para firmar en papel.</p>
            <SignatureInputs def={def} />
          </Card>
        ) : null}
        <SubmitButton className={btn.primary}>Guardar registro</SubmitButton>
      </ActionForm>
    </div>
  );
}
