import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { btn, PageHeader } from "@/components/ui";
import { draft300 } from "@/lib/apps/tax/forms/f300";
import { filingOf } from "@/lib/apps/tax/forms/common";
import { orgProfile } from "@/lib/apps/tax/fiscal";
import { vatPeriods } from "@/lib/apps/tax/reports";
import { DraftView } from "../_ui/draft-view";

export const metadata = { title: "Formulario 300 · borrador" };

export default async function Form300({ searchParams }: PageProps<"/tax/forms/300">) {
  const ctx = await requireModule("tax", "tax.read");
  const sp = await searchParams;
  const now = new Date();
  const year = Number(sp.year) > 2000 && Number(sp.year) < 2100 ? Number(sp.year) : now.getFullYear();
  const org = await orgProfile(ctx);
  const periods = vatPeriods(year, org?.vatPeriod === "CUATRIMESTRAL" ? "CUATRIMESTRAL" : "BIMESTRAL");
  const current = periods.findIndex((p) => p.from <= now && now < p.to);
  const idx = Number(sp.p) >= 1 && Number(sp.p) <= periods.length ? Number(sp.p) : Math.max(1, current === -1 ? periods.length : current);
  const d = await draft300(ctx, year, idx);
  return (
    <>
      <PageHeader title={`Formulario 300 · ${d.periodLabel}`} subtitle={`Declaración de IVA ${periods.length === 6 ? "bimestral" : "cuatrimestral"} (periodicidad en Impuestos → Empresa)`} crumbs={[{ label: "Impuestos", href: "/tax" }, { label: "Formularios", href: "/tax/forms" }, { label: "300" }]}
        actions={<span className="flex flex-wrap gap-1"><Link href={`/tax/forms/300?year=${year - 1}`} className={btn.small}>← {year - 1}</Link>{periods.map((p, i) => <Link key={p.key} href={`/tax/forms/300?year=${year}&p=${i + 1}`} className={i + 1 === idx ? btn.primary : btn.small}>{p.key.slice(5)}</Link>)}<Link href={`/tax/forms/300?year=${year + 1}`} className={btn.small}>{year + 1} →</Link></span>} />
      <DraftView d={d} deadline={await filingOf(ctx, d.obligation, d.period)} canWrite={ctx.can("tax.write")} csvHref={`/tax/forms/export?form=300&year=${year}&p=${idx}`} />
    </>
  );
}
