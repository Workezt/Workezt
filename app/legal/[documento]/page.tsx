import Link from "next/link";
import { notFound } from "next/navigation";
import { legalDocuments } from "../documents";

export async function generateMetadata({ params }: PageProps<"/legal/[documento]">) {
  const { documento } = await params;
  return { title: legalDocuments.find(({ slug }) => slug === documento)?.title ?? "Centro legal", robots: { index: false } };
}

export default async function LegalDocument({ params }: PageProps<"/legal/[documento]">) {
  const { documento } = await params;
  const document = legalDocuments.find(({ slug }) => slug === documento);
  if (!document) notFound();
  return (
    <article>
      <Link href="/legal" className="text-sm font-medium text-[var(--ork-purple)] underline">Volver al centro legal</Link>
      <h1 className="mt-4 font-display text-4xl font-bold">{document.title}</h1>
      <p className="mt-3 rounded-lg border border-[var(--ork-rule)] bg-white px-4 py-3 text-sm text-slate-600">Borrador pendiente de aprobación. Sin fecha de entrada en vigor.</p>
      <div className="mt-7 space-y-6">
        {document.sections.map((section) => (
          <section key={section.title}>
            <h2 className="font-display text-xl font-semibold">{section.title}</h2>
            <p className="mt-2 text-sm leading-7 text-slate-700">{section.text}</p>
          </section>
        ))}
      </div>
      {documento === "tratamiento-de-datos" && (
        <p className="mt-7 text-sm">
          <a href="https://www.funcionpublica.gov.co/eva/gestornormativo/norma.php?i=49981" className="text-[var(--ork-purple)] underline">Consultar la Ley 1581 de 2012</a>
        </p>
      )}
    </article>
  );
}
