import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/core/context";
import { INDUSTRY_TEMPLATES } from "@/lib/templates/industries";
import { logout } from "@/app/login/actions";
import { CompanyWizard } from "./wizard";

export const metadata = { title: "Crear empresa" };

export default async function NewOrganization() {
  const s = await getSessionUser();
  if (!s) redirect("/login");
  return (
    <main className="min-h-screen bg-[var(--ork-paper-light)] px-4 py-10">
      <div className="mx-auto max-w-3xl">
        <div className="mb-8 flex items-center justify-between">
          <img src="/brand/ork-logo-violet.png" alt="OR-K" className="h-8 w-auto" />
          <div className="flex items-center gap-3 text-sm">
            {s.user.isPlatformAdmin && <Link href="/platform" className="text-[var(--ork-violet)] underline">Ir al panel OR-K</Link>}
            <form action={logout}><button className="text-stone-600 hover:underline">Cerrar sesión</button></form>
          </div>
        </div>
        <h1 className="mt-2 font-display text-5xl uppercase leading-none tracking-tight">Crea tu empresa</h1>
        <CompanyWizard firstName={s.user.name.split(" ")[0]} forClient={s.user.isPlatformAdmin}
          templates={INDUSTRY_TEMPLATES.map((t) => ({ key: t.key, name: t.name, description: t.description, available: t.status === "available", modules: t.modules }))} />
      </div>
    </main>
  );
}
