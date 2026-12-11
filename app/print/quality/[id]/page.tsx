import { notFound, redirect } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { PrintButton } from "@/components/print-button";
import { RecordView, SignaturesView } from "@/components/forms/fields";
import { coDate as date } from "@/lib/apps/sst/dates";
import { formOf } from "@/lib/apps/quality/catalog";
import { qualityLookups } from "@/lib/apps/quality/records";
import type { Signature } from "@/lib/forms/types";
import { qualityPeople, canSeeForm } from "@/app/(app)/quality/_ui/data";

export const metadata = { title: "Registro del SGC" };

/** Registro diligenciado de un formato del SGC, listo para imprimir o guardar como PDF. */
export default async function PrintQualityRecord({ params }: PageProps<"/print/quality/[id]">) {
  const ctx = await requireModule("quality", "quality.read");
  const { id } = await params;
  const rec = await ctx.db.qualityRecord.findUnique({ where: { id } });
  const def = rec && formOf(rec.formKey);
  if (!rec || !def) notFound();
  if (!canSeeForm(ctx, def.key)) redirect("/forbidden?p=quality.confidential");
  const [{ all }, lookups] = await Promise.all([qualityPeople(ctx), qualityLookups(ctx, { all: true })]);
  return (
    <main className="mx-auto max-w-[900px] bg-white p-8 text-xs text-stone-900 print:p-0">
      <header className="mb-5 flex items-end justify-between gap-4 border-b-2 border-stone-800 pb-2">
        <div>
          <p className="uppercase tracking-widest text-stone-500">{ctx.org.name} · Sistema de Gestión de la Calidad</p>
          <h1 className="font-display text-2xl leading-tight">{def.name}</h1>
          <p className="mt-1">Código {rec.code} · {date(rec.date)} · {rec.status === "void" ? "ANULADO" : rec.status === "closed" ? "Cerrado" : "Abierto"} · {def.norm}</p>
        </div>
        <span className="print:hidden"><PrintButton /></span>
      </header>
      <RecordView def={def} data={rec.data as Record<string, unknown>} people={all} lookups={lookups} print />
      <footer className="mt-12"><SignaturesView def={def} signatures={rec.signatures as Signature[]} print /></footer>
      {def.retention && <p className="mt-6 text-[10px] text-stone-400">Conservación: {def.retention}</p>}
    </main>
  );
}
