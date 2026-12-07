import Link from "@/components/plink";
import { getSessionUser, requireContext } from "@/lib/core/context";
import { launcherApps } from "@/lib/launcher";
import { TopBar } from "@/components/top-bar";
import { Dock } from "@/components/dock";
import { AppMain } from "@/components/app-main";
import { normalizeTheme, themeVars } from "@/lib/ui/theme";
import { OrcaAssistant } from "@/components/orca-assistant";
import { guideEnabled } from "@/lib/intelligence/guide";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const ctx = await requireContext();
  const [unread, pendingApprovals] = await Promise.all([
    ctx.db.notification.count({ where: { userId: ctx.user.id, readAt: null } }),
    ctx.can("approvals.read") ? ctx.db.approval.count({ where: { status: "PENDING", ...(ctx.can("approvals.override") ? {} : { requiredRoleKey: ctx.role.key }) } }) : 0,
  ]);
  // Apariencia de la organización: colores, fondo, tarjetas y paquete de íconos
  const theme = normalizeTheme(ctx.org.branding.theme, ctx.org.branding.primaryColor);
  const orgColor = theme.accent;
  const mustChangePassword = (await getSessionUser())?.mustChangePassword;
  const apps = launcherApps(ctx, await ctx.db.customEntity.findMany({ where: { active: true }, orderBy: { createdAt: "asc" } }));

  return (
    <div className="ork-canvas min-h-screen" style={themeVars(theme)} data-canvas={theme.canvas} data-tiles={theme.tiles} data-icons={theme.iconPack}>
      <TopBar
        apps={apps}
        org={{ id: ctx.orgId, name: ctx.org.branding.displayName ?? ctx.org.name, color: orgColor, logoUrl: ctx.org.branding.logoUrl }}
        memberships={ctx.memberships}
        user={{ name: ctx.user.name, email: ctx.user.email, role: ctx.role.name, isPlatformAdmin: ctx.user.isPlatformAdmin }}
        unread={unread}
        pendingApprovals={pendingApprovals}
        canManageCompany={ctx.can("org.settings.manage")}
      />
      {mustChangePassword && (
        <div role="alert" className="mx-auto mt-2 max-w-6xl rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          Estás usando una contraseña asignada por otra persona. <Link href="/mi-perfil#contrasena" className="font-semibold underline">Cámbiala ahora</Link>.
        </div>
      )}
      <AppMain apps={apps}>{children}</AppMain>
      <Dock apps={apps} />
      {guideEnabled() && <OrcaAssistant apps={apps.map(({ key, name, match }) => ({ key, name, match }))} />}
    </div>
  );
}
