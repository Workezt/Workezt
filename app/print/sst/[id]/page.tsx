import { notFound, redirect } from "next/navigation";
import { requireModule } from "@/lib/core/context";
import { PrintButton } from "@/components/print-button";
import { coDate as date } from "@/lib/apps/sst/dates";
import { formOf, visibleData, visibleDef } from "@/lib/apps/sst/catalog";
import type { Signature } from "@/lib/apps/sst/engine";
import { RecordView, SignaturesView } from "@/app/(app)/sst/_ui/fields";
import { canConfidential, canSee, sstPeople } from "@/app/(app)/sst/_ui/data";

export const metadata = { title: "Registro SG-SST" };

/** Registro diligenciado de un formato del SG-SST, listo para imprimir o guardar como PDF. */
export default async function PrintSstRecord({ params }: PageProps<"/print/sst/[id]">) {
  const ctx = await requireModule("sst", "sst.read");
  const { id } = await params;
  const rec = await ctx.db.sstRecord.findUnique({ where: { id } });
  const def = rec && formOf(rec.formKey);
  if (!rec || !def) notFound();
  if (!canSee(ctx, def.key)) redirect("/forbidden?p=sst.confidential");
  const { all } = await sstPeople(ctx);
  return (
    <main className="mx-auto max-w-[900px] bg-white p-8 text-xs text-stone-900 print:p-0">
      <header className="mb-5 flex items-end justify-between gap-4 border-b-2 border-stone-800 pb-2">
        <div>
          <p className="uppercase tracking-widest text-stone-500">{ctx.org.name} · Sistema de Gestión de SST</p>
          <h1 className="font-display text-2xl leading-tight">{def.name}</h1>
          <p className="mt-1">Código {rec.code} · {date(rec.date)} · {rec.status === "void" ? "ANULADO" : rec.status === "closed" ? "Cerrado" : "Abierto"} · {def.norm}</p>
          {def.sensitive && <p className="mt-1 font-semibold">Documento confidencial · Ley 1581 de 2012</p>}
        </div>
        <span className="print:hidden"><PrintButton /></span>
      </header>
      <RecordView def={visibleDef(def, canConfidential(ctx))} data={visibleData(def, rec.data as Record<string, unknown>, canConfidential(ctx))} people={all} print />
      <footer className="mt-12"><SignaturesView def={def} signatures={rec.signatures as Signature[]} print /></footer>
    </main>
  );
}
