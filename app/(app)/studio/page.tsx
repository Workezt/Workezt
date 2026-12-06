import Link from "@/components/plink";
import { requirePermission } from "@/lib/core/context";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Workezt Builder" };

export default async function Studio() {
  const ctx = await requirePermission("studio.manage");
  const [fields, workflows, automations, templates] = await Promise.all([
    ctx.db.customFieldDefinition.count(), ctx.db.workflow.count(), ctx.db.automation.count(), ctx.db.documentTemplate.count(),
  ]);
  const objects = await ctx.db.customEntity.count();
  const tiles = [
    { href: "/studio/objects", title: "Objetos personalizados", desc: "Crea entidades propias (visitas, solicitudes, inspecciones…) con campos, líneas, flujo y permisos. Aparecen como apps.", n: objects },
    { href: "/studio/fields", title: "Campos personalizados", desc: "Extiende clientes, productos, cotizaciones, proveedores… con 14 tipos de campo y validaciones.", n: fields },
    { href: "/studio/workflows", title: "Flujos y estados", desc: "Estados, transiciones, condiciones, permisos y aprobaciones por umbral.", n: workflows },
    ...(ctx.hasModule("automations") ? [{ href: "/studio/automations", title: "Automatizaciones", desc: "Cuando pasa algo, si se cumple una condición, Workezt hace el trabajo.", n: automations }] : []),
    { href: "/studio/dashboards", title: "Página de inicio", desc: "Elige los indicadores y paneles de la página de inicio.", n: null },
    { href: "/studio/templates", title: "Plantillas de documentos", desc: "Plantillas de documentos con variables {{campo}}.", n: templates },
    { href: "/settings/roles", title: "Roles y aprobaciones", desc: "Roles, permisos y quién aprueba qué.", n: null },
    { href: "/settings", title: "Marca", desc: "Nombre, logo y color de la empresa.", n: null },
  ];
  return (
    <>
      <PageHeader title="Workezt Builder" subtitle={`Configura Workezt para ${ctx.org.name} sin modificar código. Nada de lo que cambies aquí afecta a otras organizaciones.`} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {tiles.map((t) => (
          <Link key={t.href} href={t.href} className="group rounded-2xl border border-[var(--ork-rule)] bg-white/90 p-5 shadow-sm transition hover:border-[var(--brand)]">
            <div className="flex items-center justify-between"><h2 className="font-semibold">{t.title}</h2>{t.n !== null && <span className="text-sm text-slate-400">{t.n}</span>}</div>
            <p className="mt-1 text-sm text-slate-500">{t.desc}</p>
          </Link>
        ))}
      </div>
    </>
  );
}
