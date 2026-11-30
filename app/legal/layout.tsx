import Link from "next/link";
import type { ReactNode } from "react";
import { WorkeztLogo } from "@/components/workezt-logo";

export default function LegalLayout({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto min-h-screen max-w-4xl px-5 py-8 sm:px-8 sm:py-12">
      <header className="mb-9 flex flex-wrap items-center justify-between gap-4 border-b border-[var(--ork-rule)] pb-5">
        <Link href="/legal" aria-label="Centro legal de Workezt"><WorkeztLogo size={24} byOrk /></Link>
        <Link href="/login" className="text-sm font-medium text-[var(--ork-purple)] underline">Ir a iniciar sesión</Link>
      </header>
      {children}
    </main>
  );
}
