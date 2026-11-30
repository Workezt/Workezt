import Link from "next/link";
import { legalDocuments } from "./documents";

export const metadata = { title: "Centro legal", robots: { index: false } };

export default function LegalPage() {
  return (
    <>
      <h1 className="font-display text-4xl font-bold">Centro legal de Workezt</h1>
      <p className="mt-3 text-sm text-slate-600">Documentos en borrador, pendientes de aprobación y entrada en vigor.</p>
      <ul className="mt-7 grid gap-3">
        {legalDocuments.map((document) => (
          <li key={document.slug}>
            <Link href={`/legal/${document.slug}`} className="block rounded-xl border border-[var(--ork-rule)] bg-white p-5 hover:border-[var(--ork-violet)]">
              <h2 className="font-display text-xl font-semibold">{document.title}</h2>
              <p className="mt-1 text-sm text-slate-600">{document.description}</p>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
