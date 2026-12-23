import type { ExecContext } from "@/lib/core/context";
import type { ConditionNode } from "@/lib/core/conditions";
import { json } from "@/lib/core/db";
import { createCustomEntity, entityType } from "@/lib/apps/custom-objects";

/**
 * Flujo de proyectos metalmecánicos (de la solicitud a la posventa) y sus cambios de alcance.
 * Es solo configuración: dos objetos de Builder con campos, etapas, condiciones y aprobaciones,
 * que la empresa puede seguir ajustando en Builder. Los números 01–27 y PC son los de su flujograma.
 */
type Field = { key: string; label: string; type: string; help?: string; required?: boolean; options?: unknown };
type State = [key: string, label: string, color: string];
type Step = { from: string; to: string; label: string; need?: string[]; permission?: string; approval?: { pendingState: string; reason: string } };
type Flow = { key: string; label: string; labelPlural: string; icon: string; prefix: string; titleField: string; fields: Field[]; states: State[]; steps: Step[] };

const list = (...labels: [string, string][]) => labels.map(([value, label]) => ({ value, label }));

export const PROJECT_FLOW: Flow = {
  key: "proyecto", label: "Proyecto", labelPlural: "Proyectos", icon: "clipboard", prefix: "PRY", titleField: "nombre",
  fields: [
    { key: "nombre", label: "Nombre del proyecto", type: "text", required: true, help: "Paso 01 · Proyectos" },
    { key: "cliente", label: "Cliente", type: "relation", options: { entityType: "customer" }, help: "Paso 01 · Créalo antes en CRM" },
    { key: "responsable", label: "Responsable del proyecto", type: "relation", options: { entityType: "employee" }, help: "Paso 01" },
    { key: "fecha_entrega", label: "Entrega pactada", type: "date", help: "Paso 09 · Proyectos" },
    { key: "brief", label: "Brief y resultado de la visita", type: "textarea", help: "Paso 02 · Proyectos / Ingeniería" },
    { key: "viabilidad", label: "Concepto de viabilidad", type: "textarea", help: "Paso 03 · Ingeniería · PC-01" },
    { key: "costo_estimado", label: "Costo estimado", type: "currency", help: "Paso 04 · Costos" },
    { key: "valor_oferta", label: "Valor de la oferta", type: "currency", help: "Paso 04 · Costos · PC-05" },
    { key: "iva_upme", label: "IVA / UPME", type: "select", options: list(["pleno", "IVA pleno"], ["upme", "Con beneficio UPME"], ["por_definir", "UPME en trámite"]), help: "Paso 04 · Contabilidad" },
    { key: "cotizacion", label: "Cotización No.", type: "text", help: "Paso 05 · El documento se hace en Ventas" },
    { key: "contrato", label: "Contrato u OC del cliente No.", type: "text", help: "Paso 07 · Gerencia General / Jurídica · PC-03" },
    { key: "condicion_pago", label: "Condición de pago", type: "select", options: list(["anticipo", "Anticipo"], ["credito", "Crédito aprobado"], ["mixto", "Anticipo y saldo a crédito"]), help: "Paso 08 · Finanzas" },
    { key: "pago_listo", label: "Anticipo recibido o crédito aprobado", type: "boolean", help: "Paso 08 · Finanzas · PC-04" },
    { key: "plan", label: "Plan del proyecto e hitos", type: "textarea", help: "Paso 09 · Proyectos" },
    { key: "planos_bom", label: "Planos y lista de materiales aprobados (versión)", type: "text", help: "Pasos 10–11 · Ingeniería · PC-06" },
    { key: "requisicion", label: "Requisición No.", type: "text", help: "Paso 12 · Se hace en Compras" },
    { key: "ruta", label: "Ruta", type: "multiselect", options: list(["propia", "Fabricación propia"], ["maquila", "Maquila"], ["importacion", "Importación"]), help: "Paso 13 · Proyectos / Producción" },
    { key: "compras", label: "Órdenes de compra o de maquila No.", type: "text", help: "Paso 14 · Compras / Comex · PC-07" },
    { key: "produccion", label: "Orden de producción o recepción No.", type: "text", help: "Paso 15 · Producción / Logística · PC-08" },
    { key: "anticorrosivo", label: "Protección anticorrosiva", type: "select", options: list(["hecha", "Hecha"], ["no_aplica", "No aplica"]), help: "Paso 16 · Producción" },
    { key: "inspeccion", label: "Resultado de la inspección", type: "textarea", help: "Paso 17 · Calidad · PC-09" },
    { key: "empaque", label: "Lista de empaque", type: "textarea", help: "Paso 18 · Calidad / Logística" },
    { key: "remisiones", label: "Remisiones No.", type: "text", help: "Pasos 19–20 · Logística · PC-10" },
    { key: "acta_firmada", label: "Acta de entrega firmada por el cliente", type: "boolean", help: "Paso 22" },
    { key: "facturas", label: "Facturas por hitos No.", type: "text", help: "Paso 23 · Contabilidad · PC-11 · Desde el paso 08, sin esperar el despacho" },
    { key: "cartera_conciliada", label: "Cartera conciliada", type: "boolean", help: "Paso 24 · Finanzas" },
    { key: "costo_real", label: "Costo real", type: "currency", help: "Paso 25 · Costos / Proyectos" },
    { key: "desvios", label: "Desvíos y lecciones", type: "textarea", help: "Paso 25 · Costos / Proyectos" },
    { key: "motivo_cancelacion", label: "Motivo si no sigue", type: "textarea", help: "Obligatorio para cancelar el proyecto" },
  ],
  states: [
    ["draft", "01 Solicitud", "slate"], ["brief", "02 Brief y visita", "blue"], ["viabilidad", "03 Viabilidad", "blue"], ["costeo", "04 Costeo", "blue"],
    ["aprobacion", "05 Aprobación de oferta", "amber"], ["cliente", "06 Respuesta del cliente", "amber"], ["contrato", "07 Contrato u OC", "blue"],
    ["pago", "08 Anticipo o crédito", "amber"], ["plan", "09 Plan", "indigo"], ["ingenieria", "10–11 Ingeniería", "indigo"], ["ruta", "12–13 Requisición y ruta", "indigo"],
    ["compra", "14 Compra", "violet"], ["ejecucion", "15 Fabricación o recepción", "violet"], ["inspeccion", "16–17 Inspección", "amber"], ["embalaje", "18 Embalaje", "violet"],
    ["despacho", "19–20 Despacho", "cyan"], ["entrega", "21–22 Entrega", "cyan"], ["liquidacion", "25 Costo real", "indigo"], ["posventa", "26–27 Cerrado, en garantía", "emerald"],
    ["terminado", "Terminado", "emerald"], ["canceled", "Cancelado", "rose"],
  ],
  steps: [
    { from: "draft", to: "brief", label: "Iniciar brief", need: ["cliente", "responsable"] },
    { from: "brief", to: "viabilidad", label: "Enviar a viabilidad", need: ["brief"] },
    { from: "viabilidad", to: "costeo", label: "Sí es viable", need: ["viabilidad"] },
    { from: "viabilidad", to: "brief", label: "No: completar brief" },
    { from: "costeo", to: "cliente", label: "Pedir aprobación de la oferta", need: ["costo_estimado", "valor_oferta", "iva_upme", "cotizacion"], approval: { pendingState: "aprobacion", reason: "Oferta del proyecto: revisar costos, margen e IVA / UPME (PC-02)" } },
    { from: "cliente", to: "contrato", label: "El cliente aceptó" },
    { from: "cliente", to: "costeo", label: "No: ajustar la oferta" },
    { from: "contrato", to: "pago", label: "Contrato listo", need: ["contrato", "condicion_pago"] },
    { from: "pago", to: "plan", label: "Liberar ejecución", need: ["pago_listo"], permission: "finance.write" },
    { from: "plan", to: "ingenieria", label: "Pasar a ingeniería", need: ["plan", "fecha_entrega"] },
    { from: "ingenieria", to: "ruta", label: "Planos aprobados", need: ["planos_bom"] },
    { from: "ruta", to: "compra", label: "Ruta definida", need: ["requisicion", "ruta"] },
    { from: "ruta", to: "ingenieria", label: "Corregir ingeniería" },
    { from: "compra", to: "ejecucion", label: "Compra lista", need: ["compras"] },
    { from: "ejecucion", to: "inspeccion", label: "Enviar a inspección", need: ["produccion", "anticorrosivo"] },
    { from: "inspeccion", to: "embalaje", label: "Conforme", need: ["inspeccion"], permission: "quality.write" },
    { from: "inspeccion", to: "ejecucion", label: "No conforme: corregir", permission: "quality.write" },
    { from: "embalaje", to: "despacho", label: "Listo para despacho", need: ["empaque"] },
    { from: "despacho", to: "entrega", label: "Despachado", need: ["remisiones"] },
    { from: "entrega", to: "liquidacion", label: "Entrega completa y conforme", need: ["acta_firmada"] },
    { from: "entrega", to: "despacho", label: "Queda otra entrega o corrección" },
    { from: "liquidacion", to: "posventa", label: "Cerrar proyecto", need: ["costo_real", "facturas", "cartera_conciliada"] },
    { from: "posventa", to: "terminado", label: "Terminó la garantía" },
    ...["draft", "brief", "viabilidad", "costeo", "cliente", "contrato", "pago", "plan", "ingenieria", "ruta", "compra", "ejecucion", "inspeccion", "embalaje", "despacho", "entrega"]
      .map((from) => ({ from, to: "canceled", label: "Cancelar proyecto", need: ["motivo_cancelacion"] })),
  ],
};

export const SCOPE_CHANGE_FLOW: Flow = {
  key: "cambio_alcance", label: "Cambio de alcance", labelPlural: "Cambios de alcance", icon: "approvals", prefix: "CAM", titleField: "titulo",
  fields: [
    { key: "titulo", label: "Qué cambia", type: "text", required: true, help: "Paso C1 · Cliente / Proyectos" },
    { key: "proyecto", label: "Proyecto No.", type: "text", required: true, help: "Por ejemplo PRY-00001" },
    { key: "valor", label: "Efecto en el precio", type: "currency", help: "Paso C2 · Costos · Negativo si baja" },
    { key: "dias", label: "Efecto en el plazo (días)", type: "number", help: "Paso C2 · Proyectos" },
    { key: "detalle", label: "Detalle de la solicitud", type: "textarea", help: "Paso C1" },
    { key: "impacto", label: "Impacto técnico y en costo", type: "textarea", help: "Paso C2 · Ingeniería / Costos" },
    { key: "aceptacion", label: "Aceptación escrita del cliente (documento o correo)", type: "text", help: "Paso C4" },
    { key: "actualizado", label: "Planos, materiales, presupuesto y plan actualizados", type: "boolean", help: "Paso C5" },
    { key: "motivo", label: "Motivo si no se aplica", type: "textarea" },
  ],
  states: [
    ["draft", "C1 Solicitud", "slate"], ["impacto", "C2 Impacto", "blue"], ["aprobacion", "C3 Aprobación interna", "amber"], ["cliente", "C4 Aceptación del cliente", "amber"],
    ["actualizacion", "C5 Actualizar documentos", "indigo"], ["aplicado", "C6 Aplicado", "emerald"], ["canceled", "Sigue el alcance vigente", "rose"],
  ],
  steps: [
    { from: "draft", to: "impacto", label: "Evaluar impacto", need: ["detalle"] },
    { from: "impacto", to: "cliente", label: "Pedir aprobación interna", need: ["impacto", "valor", "dias"], approval: { pendingState: "aprobacion", reason: "Cambio de alcance: revisar impacto técnico, costo y plazo" } },
    { from: "cliente", to: "actualizacion", label: "El cliente aceptó por escrito", need: ["aceptacion"] },
    { from: "actualizacion", to: "aplicado", label: "Aplicar y retomar el proyecto", need: ["actualizado"] },
    ...["draft", "impacto", "cliente"].map((from) => ({ from, to: "canceled", label: "No se aplica", need: ["motivo"] })),
  ],
};

async function install(ctx: ExecContext, flow: Flow, approverRole: string) {
  if (await ctx.db.customEntity.findFirst({ where: { key: flow.key } })) throw new Error(`Ya existe «${flow.labelPlural}»: no se cambia nada`);
  const ent = await createCustomEntity(ctx, { key: flow.key, label: flow.label, labelPlural: flow.labelPlural, icon: flow.icon, prefix: flow.prefix });
  await ctx.db.customEntity.update({ where: { id: ent.id }, data: { titleField: flow.titleField } });
  const type = entityType(flow.key);
  await ctx.db.customFieldDefinition.createMany({
    data: flow.fields.map((f, position) => ({
      organizationId: ctx.orgId, entityType: type, key: f.key, label: f.label, type: f.type, required: !!f.required, helpText: f.help, options: json(f.options ?? []), position,
    })),
  });
  const bool = new Set(flow.fields.filter((f) => f.type === "boolean").map((f) => f.key));
  const need = (k: string): ConditionNode => ({ field: k, op: bool.has(k) ? "is_true" : "is_not_empty" });
  const wf = await ctx.db.workflow.findFirstOrThrow({ where: { entityType: type } });
  await ctx.db.workflow.update({
    where: { id: wf.id },
    data: {
      states: { deleteMany: {}, create: flow.states.map(([key, label, color], position) => ({ key, label, color, position, isInitial: position === 0, isFinal: ["terminado", "aplicado", "canceled"].includes(key) })) },
      transitions: {
        deleteMany: {},
        create: flow.steps.map((s, position) => ({
          fromKey: s.from, toKey: s.to, label: s.label, permission: s.permission ?? `custom.${flow.key}.write`, position, actions: json([]),
          guard: s.need ? json({ all: s.need.map(need) }) : undefined, approval: s.approval ? json({ role: approverRole, ...s.approval }) : undefined,
        })),
      },
    },
  });
}

/** Instala los dos registros en una empresa, todo o nada. Si alguno ya existe, no toca nada. */
export async function installProjectFlow(ctx: ExecContext, approverRole: string) {
  if (!(await ctx.db.role.findFirst({ where: { key: approverRole } }))) throw new Error(`El rol ${approverRole} no existe`);
  await ctx.db.$transaction(async (tx) => {
    const inner = { ...ctx, db: tx as unknown as ExecContext["db"] };
    for (const flow of [PROJECT_FLOW, SCOPE_CHANGE_FLOW]) await install(inner, flow, approverRole);
  }, { timeout: 60_000, maxWait: 15_000 });
}
