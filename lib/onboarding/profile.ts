/**
 * Perfil de la empresa que se pide al crearla. Sin dependencias de servidor: lo usan el asistente
 * (navegador), la acción que crea la empresa y Or-k para personalizar la guía.
 * Se guarda en Organization.settings.company; los datos del RUT van al FiscalProfile de la empresa.
 */

export const COMPANY_SIZES = [
  { key: "1", label: "Solo yo" },
  { key: "2-10", label: "2 a 10 personas" },
  { key: "11-50", label: "11 a 50 personas" },
  { key: "51-200", label: "51 a 200 personas" },
  { key: "200+", label: "Más de 200 personas" },
] as const;

/** Lo que hace la empresa en su día a día: cada respuesta activa las apps que lo resuelven. */
export const OPERATIONS = [
  { key: "stock", label: "Manejo inventario o bodega", modules: ["inventory"] },
  { key: "buy", label: "Compro a proveedores", modules: ["purchasing"] },
  { key: "make", label: "Fabrico o transformo productos", modules: ["manufacturing"] },
  { key: "store", label: "Vendo en tienda o mostrador", modules: ["pos"] },
  { key: "deliver", label: "Hago despachos y entregas", modules: ["logistics"] },
  { key: "online", label: "Vendo o me promociono en internet", modules: ["website", "campaigns"] },
  { key: "support", label: "Atiendo soporte, PQR o garantías", modules: ["helpdesk"] },
  { key: "staff", label: "Tengo empleados con nómina", modules: ["hr", "employee_portal"] },
  { key: "accounting", label: "Llevo la contabilidad aquí", modules: ["accounting"] },
  { key: "machines", label: "Mantengo equipos o maquinaria", modules: ["maintenance"] },
] as const;

export const GOALS = [
  { key: "sell", label: "Vender más y hacer seguimiento a clientes" },
  { key: "einvoice", label: "Facturar electrónicamente ante la DIAN" },
  { key: "cash", label: "Ordenar finanzas, cartera y flujo de caja" },
  { key: "stock", label: "Controlar el inventario" },
  { key: "team", label: "Organizar a mi equipo y sus tareas" },
  { key: "quality", label: "Cumplir calidad y SG-SST" },
  { key: "metrics", label: "Tener indicadores para decidir" },
] as const;

export const DEPARTMENTS = [
  "Amazonas", "Antioquia", "Arauca", "Atlántico", "Bogotá D.C.", "Bolívar", "Boyacá", "Caldas", "Caquetá", "Casanare", "Cauca", "Cesar",
  "Chocó", "Córdoba", "Cundinamarca", "Guainía", "Guaviare", "Huila", "La Guajira", "Magdalena", "Meta", "Nariño", "Norte de Santander",
  "Putumayo", "Quindío", "Risaralda", "San Andrés y Providencia", "Santander", "Sucre", "Tolima", "Valle del Cauca", "Vaupés", "Vichada",
] as const;

export type CompanyProfile = {
  tradeName?: string;
  size?: string;
  foundedYear?: number;
  description?: string;
  website?: string;
  email?: string;
  phone?: string;
  city?: string;
  department?: string;
  operations?: string[];
  goals?: string[];
};

const label = <T extends { key: string; label: string }>(list: readonly T[], keys: string[] = []) =>
  keys.map((k) => list.find((x) => x.key === k)?.label).filter(Boolean) as string[];

/** Resumen en texto del perfil, para la guía de IA. */
export function describeCompany(c: CompanyProfile | undefined): string {
  if (!c) return "";
  const lines = [
    c.description && `A qué se dedica: ${c.description}`,
    c.size && `Tamaño: ${COMPANY_SIZES.find((s) => s.key === c.size)?.label ?? c.size}`,
    (c.city || c.department) && `Ubicación: ${[c.city, c.department].filter(Boolean).join(", ")}`,
    c.operations?.length && `Cómo trabaja: ${label(OPERATIONS, c.operations).join("; ")}`,
    c.goals?.length && `Lo que quiere lograr con Workezt: ${label(GOALS, c.goals).join("; ")}`,
  ];
  return lines.filter(Boolean).join("\n");
}
