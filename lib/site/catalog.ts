import { CATEGORIES } from "@/lib/launcher-categories";
import { MODULE_LABEL } from "@/lib/launcher";
import { MODULES } from "@/lib/modules/registry";
import { INDUSTRY_TEMPLATES } from "@/lib/templates/industries";

/**
 * Datos del sitio público (/aplicaciones, /industrias, …). Se derivan del mismo registro de apps
 * y plantillas que usa el producto, para que el sitio nunca prometa una app que no existe.
 */
export type SiteApp = { key: string; name: string; description: string; soon: boolean };
export type SiteArea = { key: string; name: string; icon: string; palette: { light: string; base: string; dark: string }; apps: SiteApp[] };

/** Apps de plataforma que no son módulos activables: nombre y descripción para el sitio. */
const PLATFORM_APPS: Record<string, { name: string; description: string }> = {
  dashboard: { name: "Tableros", description: "Indicadores de toda la empresa en una sola pantalla, por rol." },
  ask: { name: "Ask Workezt", description: "Pregúntale a tu empresa en lenguaje natural: ventas, inventario, cartera y más." },
  approvals: { name: "Aprobaciones", description: "Aprobaciones por monto, rol y regla, con historial y notificaciones." },
  calendar: { name: "Calendario", description: "Reuniones, actividades y vencimientos del equipo en un solo calendario." },
  tasks: { name: "Tareas", description: "Tareas asignadas, con fechas, responsables y seguimiento." },
  studio: { name: "Builder", description: "Crea campos, objetos, flujos y tableros propios sin programar." },
  import: { name: "Importar", description: "Trae tus datos desde Excel u otro sistema con validación previa." },
  apps: { name: "Aplicaciones", description: "Activa solo las apps que tu empresa usa, cuando las necesite." },
  settings: { name: "Ajustes", description: "Usuarios, roles, permisos, marca y configuración de la empresa." },
  customers: { name: "Clientes", description: "Directorio de clientes con historial comercial, cartera y contactos." },
  suppliers: { name: "Proveedores", description: "Directorio de proveedores con precios, compras y evaluación." },
};

function siteApp(key: string): SiteApp | null {
  if (key.startsWith("x:")) return null; // objetos propios de una empresa
  const platform = PLATFORM_APPS[key];
  if (platform) return { key, ...platform, soon: false };
  const mod = MODULES.find((m) => m.key === key);
  if (!mod) return null;
  return { key, name: MODULE_LABEL[key] ?? mod.name, description: mod.description, soon: mod.status !== "available" };
}

export const SITE_AREAS: SiteArea[] = CATEGORIES.map((c) => ({
  key: c.key,
  name: c.name,
  icon: c.icon,
  palette: c.palette,
  apps: c.apps.map(siteApp).filter((a): a is SiteApp => a !== null),
}));

export const SITE_APP_COUNT = SITE_AREAS.reduce((n, a) => n + a.apps.filter((x) => !x.soon).length, 0);

export const SITE_INDUSTRIES = INDUSTRY_TEMPLATES.map((t) => ({
  key: t.key,
  name: t.name,
  description: t.description,
  soon: t.status !== "available",
  apps: t.modules.map((k) => ({ key: k, name: MODULE_LABEL[k] ?? MODULES.find((m) => m.key === k)?.name ?? k })),
}));

/** Empresas que operan en Workezt (Comunidad). */
export const SITE_CUSTOMERS = ["Universal", "Incoldex", "Unipars", "Crece Campo", "GEU Structure", "Smile Motions"];

/**
 * Canales de contacto públicos. Mientras estén vacíos, los botones de "Hablemos" no se muestran
 * y el sitio invita a ingresar; llénalos para activar el contacto en Precios, Comunidad y Ayuda.
 */
export const SITE_CONTACT: { email?: string; whatsapp?: string } = {};

export const SITE_NAV = [
  { href: "/aplicaciones", label: "Aplicaciones" },
  { href: "/industrias", label: "Industrias" },
  { href: "/comunidad", label: "Comunidad" },
  { href: "/precios", label: "Precios" },
  { href: "/ayuda", label: "Ayuda" },
] as const;
