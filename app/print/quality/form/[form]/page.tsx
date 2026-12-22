import { notFound } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { PrintButton } from "@/components/print-button";
import { BlankFormBody } from "@/components/forms/blank-form";
import { formOf, formVersion } from "@/lib/apps/quality/catalog";
import { coDate } from "@/lib/apps/sst/dates";
import { nowMs } from "@/lib/ui/clock";

export const metadata = { title: "Formato del SGC" };

/** Formato del SGC en blanco para diligenciar a mano: mismos campos que en la app. */
export default async function BlankQualityForm({ params }: PageProps<"/print/quality/form/[form]">) {
  const ctx = await requireModule("quality", "quality.read");
  const { form } = await params;
  const def = formOf(form);
  if (!def) notFound();
  return (
    <BlankFormBody def={def} header={
      <header className="mb-5 flex items-end justify-between gap-4 border-b-2 border-stone-800 pb-2">
        <div>
          <p className="uppercase tracking-widest text-stone-500">{ctx.org.name} · Sistema de Gestión de la Calidad</p>
          <h1 className="font-display text-2xl leading-tight">{def.name}</h1>
          <p className="mt-1">{def.norm} · Código: {def.prefix}-______ · Versión {formVersion(def)}</p>
          <p className="text-xs text-stone-500">Impreso el {coDate(new Date(nowMs()))}</p>
        </div>
        <span className="print:hidden"><PrintButton /></span>
      </header>
    } />
  );
}
