import { requirePermission } from "@/lib/core/context";
import { getEntity } from "@/lib/core/entities";
import { IMPORTABLE, targetFields } from "@/lib/import/engine";
import { nitDv } from "@/lib/apps/tax/nit";

/** Un nombre de campo que empiece por = + - @ Excel lo ejecutaría como fórmula al abrir la plantilla. */
const safeCell = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
const csvCell = (v: string) => `"${safeCell(v).replaceAll('"', '""')}"`;

/** Fila de ejemplo con el formato esperado de cada columna (se borra antes de importar). */
const NIT = `900123456-${nitDv("900123456")}`;
const PARTNER = {
  taxId: NIT, email: "compras@ejemplo.com", phone: "601 345 6789", mobile: "300 123 4567", city: "Bogotá", address: "Calle 100 # 10-20 Of. 301",
  website: "www.ejemplo.com", industry: "Comercio al por mayor", legalRepName: "Ana María Gómez", legalRepId: "52123456",
  notes: "Fila de ejemplo: bórrala antes de importar", "rut.personType": "Jurídica", "rut.idType": "NIT", "rut.dv": nitDv("900123456"),
  "rut.vatRegime": "Responsable de IVA", "rut.responsibilities": "O-13, O-15", "rut.einvoiceEmail": "facturacion@ejemplo.com",
  "rut.cityCode": "11001", "rut.department": "Bogotá D.C.", "rut.postalCode": "110111",
};
const EXAMPLES: Record<string, Record<string, string>> = {
  customer: { ...PARTNER, name: "EJEMPLO Comercial Andina S.A.S.", source: "Referido" },
  supplier: {
    ...PARTNER, name: "EJEMPLO Distribuidora del Valle S.A.S.", contactName: "Carlos Ruiz", contactPosition: "Asesor comercial", contactEmail: "carlos@ejemplo.com",
    contactPhone: "310 987 6543", bankName: "Bancolombia", bankAccountType: "AHORROS", bankAccountNumber: "12345678901", bankAccountHolder: "Distribuidora del Valle S.A.S.",
  },
};

export async function GET(_request: Request, { params }: RouteContext<"/import/template/[entity]">) {
  const ctx = await requirePermission("import.run");
  const { entity } = await params;
  if (!(IMPORTABLE as readonly string[]).includes(entity)) return new Response(null, { status: 404 });
  const definition = getEntity(entity);
  if (!ctx.hasModule(definition.module) || !ctx.can(definition.writePermission)) {
    return new Response(null, { status: 403 });
  }

  const fields = await targetFields(ctx, entity);
  const columns = fields.map(({ label }) => csvCell(label.replace(" (personalizado)", ""))).join(";");
  const example = EXAMPLES[entity] ? `${fields.map((f) => csvCell(EXAMPLES[entity][f.key] ?? "")).join(";")}\r\n` : "";
  return new Response(`\uFEFF${columns}\r\n${example}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="workezt-${entity}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
