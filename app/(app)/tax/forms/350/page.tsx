import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { btn, PageHeader } from "@/components/ui";
import { draft350 } from "@/lib/apps/tax/forms/f350";
import { filingOf, MONTHS } from "@/lib/apps/tax/forms/common";
import { DraftView } from "../_ui/draft-view";

export const metadata = { title: "Formulario 350 · borrador" };

export default async function Form350({ searchParams }: PageProps<"/tax/forms/350">) {
  const ctx = await requireModule("tax", "tax.read");
  const sp = await searchParams;
  const now = new Date();
  const year = Number(sp.year) > 2000 && Number(sp.year) < 2100 ? Number(sp.year) : now.getFullYear();
  const month = Number(sp.month) >= 1 && Number(sp.month) <= 12 ? Number(sp.month) : now.getMonth() + 1;
  const d = await draft350(ctx, year, month);
  const prev = month === 1 ? { y: year - 1, m: 12 } : { y: year, m: month - 1 };
  const next = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 };
  return (
    <>
      <PageHeader title={`Formulario 350 · ${MONTHS[month - 1]} ${year}`} subtitle="Declaración mensual de retenciones en la fuente" crumbs={[{ label: "Impuestos", href: "/tax" }, { label: "Formularios", href: "/tax/forms" }, { label: "350" }]}
        actions={<><Link href={`/tax/forms/350?year=${prev.y}&month=${prev.m}`} className={btn.secondary}>← {MONTHS[prev.m - 1]}</Link><Link href={`/tax/forms/350?year=${next.y}&month=${next.m}`} className={btn.secondary}>{MONTHS[next.m - 1]} →</Link></>} />
      <DraftView d={d} deadline={await filingOf(ctx, d.obligation, d.period)} canWrite={ctx.can("tax.write")} csvHref={`/tax/forms/export?form=350&year=${year}&month=${month}`} />
    </>
  );
}
