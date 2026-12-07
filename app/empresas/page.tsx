import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/core/context";
import { prisma } from "@/lib/core/prisma";
import { operationalWorkspace } from "@/lib/core/workezt-environment";
import { logout } from "@/app/login/actions";
import { switchOrganization } from "@/app/(app)/shell-actions";
import type { Branding } from "@/lib/core/context";
import { usableOrgStatus } from "@/lib/core/org-status";

export const metadata = { title: "Elige tu empresa" };

/** Después de iniciar sesión, quien administra varias empresas elige con cuál trabajar. */
export default async function ChooseCompany() {
  const s = await getSessionUser();
  if (!s) redirect("/login");
  const memberships = await prisma.membership.findMany({
    where: { userId: s.user.id, status: "ACTIVE", organization: { status: usableOrgStatus(), ...operationalWorkspace() } },
    select: { organizationId: true, role: { select: { name: true } }, organization: { select: { name: true, industry: true, branding: true } } },
    orderBy: { organization: { name: "asc" } },
  });
  if (memberships.length === 0) redirect(s.user.isPlatformAdmin ? "/platform" : "/onboarding/new");
  // El administrador de Workezt siempre elige a qué empresa entrar
  if (memberships.length === 1 && !s.user.isPlatformAdmin) redirect("/");

  return (
    <main className="min-h-screen bg-[var(--ork-paper-light)] px-6 py-12">
      <div className="mx-auto max-w-3xl">
        <p className="text-sm font-medium text-[var(--ork-violet)]">Hola, {s.user.name}</p>
        <h1 className="mt-1 text-2xl font-semibold text-stone-900">Elige la empresa con la que vas a trabajar</h1>
        <p className="mt-1 text-sm text-stone-600">Puedes cambiar de empresa en cualquier momento desde la barra superior.</p>
        <ul className="mt-8 grid gap-3 sm:grid-cols-2">
          {memberships.map((m) => {
            const branding = (m.organization.branding ?? {}) as Branding;
            const name = branding.displayName || m.organization.name;
            return (
              <li key={m.organizationId}>
                <form action={switchOrganization}>
                  <input type="hidden" name="orgId" value={m.organizationId} />
                  <button className="flex w-full items-center gap-3 rounded-xl border border-[var(--ork-rule)] bg-white p-4 text-left transition hover:border-[var(--ork-violet)] hover:shadow-sm focus-visible:outline-2 focus-visible:outline-[var(--ork-violet)]">
                    {branding.logoUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element -- logo externo configurado por la empresa
                      <img src={branding.logoUrl} alt="" className="h-10 w-10 shrink-0 rounded-lg object-contain" />
                    ) : (
                      <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-lg text-sm font-bold text-white" style={{ background: branding.primaryColor || "var(--ork-violet)" }}>
                        {name.slice(0, 2).toUpperCase()}
                      </span>
                    )}
                    <span className="min-w-0">
                      <strong className="block truncate text-stone-900">{name}</strong>
                      <small className="block truncate text-stone-500">{[m.role.name, m.organization.industry].filter(Boolean).join(" · ")}</small>
                    </span>
                  </button>
                </form>
              </li>
            );
          })}
        </ul>
        <div className="mt-8 flex items-center gap-5">
          {s.user.isPlatformAdmin && <Link href="/platform" className="text-sm font-medium text-[var(--ork-violet)] underline">‹ Volver al Panel OR-K</Link>}
          <form action={logout}>
            <button className="text-sm text-stone-600 underline hover:text-stone-900">Cerrar sesión</button>
          </form>
        </div>
      </div>
    </main>
  );
}
