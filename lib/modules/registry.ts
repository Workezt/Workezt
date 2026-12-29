import type { PermissionDef } from "@/lib/core/permissions";

/**
 * ORKEST Apps. Cada organización activa solo las apps que usa (organization_modules).
 * La navegación, rutas, eventos, detectores de Radar y herramientas de Intelligence
 * consultan este registro: una app desactivada no existe para esa organización.
 */
/** `also`: patrones (expresiones regulares) de rutas que también activan la sección, p. ej. el detalle de un registro. */
export type NavItem = { label: string; href: string; permission?: string; also?: string[] };

export type ModuleDef = {
  key: string;
  name: string;
  description: string;
  group: "Comercial" | "Operaciones" | "Finanzas" | "Personas" | "Conocimiento" | "Inteligencia" | "Plataforma";
  icon: string; // abreviatura de 2 letras
  status: "available" | "planned";
  dependsOn?: string[];
  nav: NavItem[];
  permissions: PermissionDef[];
};

const rw = (prefix: string, label: string): PermissionDef[] => [
  { key: `${prefix}.read`, label: `Ver ${label}` },
  { key: `${prefix}.write`, label: `Crear / editar ${label}` },
];

export const MODULES: ModuleDef[] = [
  {
    key: "crm", name: "CRM", group: "Comercial", icon: "CR", status: "available",
    description: "Prospectos, pipeline de oportunidades con probabilidad y prioridad, actividades programadas, motivos de pérdida, asignación automática, pronóstico de ventas y análisis por vendedor y origen.",
    nav: [
      { label: "Resumen", href: "/crm", permission: "crm.opportunities.read" },
      { label: "Prospectos", href: "/crm/leads", permission: "crm.opportunities.read" },
      { label: "Pipeline", href: "/crm/opportunities", permission: "crm.opportunities.read" },
      { label: "Actividades", href: "/crm/activities", permission: "crm.opportunities.read" },
      { label: "Clientes", href: "/crm/customers", permission: "crm.customers.read" },
      { label: "Análisis", href: "/crm/analysis", permission: "crm.opportunities.read" },
      { label: "Configuración", href: "/crm/settings", permission: "crm.opportunities.write" },
    ],
    permissions: [...rw("crm.customers", "clientes"), ...rw("crm.opportunities", "oportunidades")],
  },
  {
    key: "sales", name: "Sales", group: "Comercial", icon: "SA", status: "available", dependsOn: ["crm", "products"],
    description: "Cotizaciones con workflow y aprobaciones, envío por WhatsApp o correo con firma en línea, portal del cliente, pedidos, equipos y metas, plantillas, envíos, descuentos, cupones, programas de puntos, tarjetas de regalo y análisis de ventas.",
    nav: [
      { label: "Cotizaciones", href: "/sales/quotes", permission: "sales.quotes.read" },
      { label: "Pedidos", href: "/sales/orders", permission: "sales.quotes.read" },
      { label: "Por facturar", href: "/sales/orders?filter=to_invoice", permission: "sales.quotes.read" },
      { label: "Trazabilidad", href: "/trazabilidad", permission: "sales.quotes.read" },
      { label: "Análisis", href: "/sales/analysis", permission: "sales.quotes.read" },
      { label: "Lealtad y promociones", href: "/sales/loyalty", permission: "sales.quotes.read" },
      { label: "Calculadora", href: "/sales/calculator", permission: "sales.quotes.read" },
      { label: "Configuración", href: "/sales/settings", permission: "sales.quotes.read" },
    ],
    permissions: [
      ...rw("sales.quotes", "cotizaciones"), { key: "sales.loyalty.manage", label: "Administrar lealtad: crear programas, tarjetas regalo y ajustar puntos" },
      { key: "sales.settings", label: "Configurar Ventas: listas de precios, condiciones de pago, equipos, envíos, descuento máximo y comisiones" },
    ],
  },
  {
    key: "campaigns", name: "Campaigns", group: "Comercial", icon: "CA", status: "available",
    description: "Campañas de pauta por vendedor con matriz diaria, ROAS y calendario de cumplimiento del reporte de ventas.",
    nav: [
      { label: "Campañas", href: "/campaigns", permission: "campaigns.read" },
      { label: "Calendario", href: "/campaigns/calendar", permission: "campaigns.read" },
      { label: "Métricas", href: "/campaigns/metrics", permission: "campaigns.read" },
    ],
    permissions: [...rw("campaigns", "campañas"), { key: "campaigns.manage", label: "Configurar calendario comercial" }],
  },
  {
    key: "products", name: "Products", group: "Operaciones", icon: "PR", status: "available",
    description: "Catálogo de productos y servicios, precios y costos.",
    nav: [
      { label: "Productos", href: "/products", permission: "products.read" },
      { label: "Combos", href: "/products/combos", permission: "products.read" },
      { label: "Variantes", href: "/products/variants", permission: "products.read" },
      { label: "Familias", href: "/products/families", permission: "products.read" },
    ],
    permissions: rw("products", "productos"),
  },
  {
    key: "inventory", name: "Inventory", group: "Operaciones", icon: "IN", status: "available", dependsOn: ["products"],
    description: "Almacenes, ubicaciones, transferencias, rutas y reabastecimiento mín/máx.",
    nav: [
      { label: "Resumen", href: "/inventory/summary", permission: "inventory.read" },
      { label: "Existencias", href: "/inventory", permission: "inventory.read" },
      { label: "Movimientos", href: "/inventory/moves", permission: "inventory.read" },
      { label: "Transferencias", href: "/inventory/transfers", permission: "inventory.read" },
      { label: "Lotes y series", href: "/inventory/lots", permission: "inventory.read" },
      { label: "Devoluciones", href: "/inventory/returns", permission: "inventory.read" },
      { label: "Reabastecimiento", href: "/inventory/replenishment", permission: "inventory.read" },
      { label: "Almacenes", href: "/inventory/warehouses", permission: "inventory.read" },
    ],
    permissions: rw("inventory", "inventario"),
  },
  {
    key: "purchasing", name: "Purchasing", group: "Operaciones", icon: "PU", status: "available",
    description: "Requisiciones, solicitudes de cotización, órdenes de compra con aprobación por monto y recepciones.",
    nav: [
      { label: "Órdenes de compra", href: "/purchasing/orders", permission: "purchasing.read" },
      { label: "Requisiciones", href: "/purchasing/requisitions", permission: "purchasing.requisitions.read" },
      { label: "Proveedores", href: "/purchasing/suppliers", permission: "purchasing.read" },
    ],
    permissions: [
      ...rw("purchasing", "compras y proveedores"),
      { key: "purchasing.approve", label: "Aprobar requisiciones" },
      ...rw("purchasing.requisitions", "requisiciones"),
    ],
  },
  {
    key: "manufacturing", name: "Manufacturing", group: "Operaciones", icon: "MF", status: "available", dependsOn: ["products", "inventory"],
    description: "Órdenes de producción, inyección, ensamble, moldes, listas de materiales (BoM), centros de trabajo y planificación.",
    nav: [
      { label: "Órdenes de producción", href: "/manufacturing/orders", permission: "manufacturing.read" },
      { label: "Listas de materiales", href: "/manufacturing/boms", permission: "manufacturing.read" },
      { label: "Centros de trabajo", href: "/manufacturing/workcenters", permission: "manufacturing.read" },
      { label: "Cola de trabajo", href: "/manufacturing/queue", permission: "manufacturing.read" },
      { label: "Planificación", href: "/manufacturing/planning", permission: "manufacturing.read" },
      { label: "Inyección", href: "/manufacturing/runs", permission: "manufacturing.read" },
      { label: "Ensamble", href: "/manufacturing/assembly", permission: "manufacturing.read" },
      { label: "Moldes", href: "/manufacturing/molds", permission: "manufacturing.read" },
      { label: "Informes", href: "/manufacturing/reports", permission: "manufacturing.read" },
    ],
    permissions: rw("manufacturing", "producción"),
  },
  {
    key: "maintenance", name: "Maintenance", group: "Operaciones", icon: "MT", status: "available",
    description: "Equipos, órdenes de mantenimiento preventivo y correctivo con firma, repuestos y cotizaciones.",
    nav: [
      { label: "Órdenes", href: "/maintenance", permission: "maintenance.read" },
      { label: "Equipos", href: "/maintenance/equipment", permission: "maintenance.read" },
      { label: "Repuestos y herramientas", href: "/maintenance/parts", permission: "maintenance.read" },
      { label: "Cotizaciones", href: "/maintenance/quotes", permission: "maintenance.read" },
      { label: "Informes", href: "/maintenance/reports", permission: "maintenance.read" },
    ],
    permissions: rw("maintenance", "mantenimiento"),
  },
  {
    key: "logistics", name: "Logistics", group: "Operaciones", icon: "LG", status: "available", dependsOn: ["crm"],
    description: "Rutas de entrega, conductores, vehículos con revisión pre-operacional, costos de transporte y novedades.",
    nav: [
      { label: "Rutas", href: "/logistics", permission: "logistics.read" },
      { label: "Vehículos", href: "/logistics/vehicles", permission: "logistics.read" },
      { label: "Conductores", href: "/logistics/drivers", permission: "logistics.read" },
      { label: "Costos", href: "/logistics/costs", permission: "logistics.read" },
      { label: "Novedades", href: "/logistics/incidents", permission: "logistics.read" },
      { label: "Informes", href: "/logistics/reports", permission: "logistics.read" },
    ],
    permissions: rw("logistics", "logística"),
  },
  {
    key: "quality", name: "Quality", group: "Operaciones", icon: "QA", status: "available",
    description: "Sistema de Gestión de la Calidad (ISO 9001:2015 y 2026): mapa y caracterización de procesos, formatos con firma digital por numeral de la norma (contexto, partes interesadas, riesgos, gestión del cambio, actas, brief, producción, liberación, salidas no conformes, autorizaciones de uso de imagen, proveedores, satisfacción, auditorías y revisión por la dirección), listado maestro de registros y no conformidades con acciones correctivas.",
    nav: [
      { label: "Resumen", href: "/quality", permission: "quality.read" },
      { label: "Procesos", href: "/quality/processes", permission: "quality.read" },
      { label: "Documentos", href: "/quality/documentos", permission: "quality.read" },
      { label: "Formatos", href: "/quality/forms", permission: "quality.read", also: ["^/quality/records/"] },
      { label: "Problemas", href: "/quality/nc", permission: "quality.read", also: ["^/quality/new$", "^/quality/c[a-z0-9]{20,}$"] },
      { label: "Auditorías", href: "/quality/auditorias", permission: "quality.read" },
      { label: "Metas", href: "/quality/indicadores", permission: "quality.read" },
      { label: "Historial", href: "/quality/registros", permission: "quality.read" },
      { label: "Normas", href: "/quality/normas", permission: "quality.read" },
    ],
    permissions: [...rw("quality", "calidad"), { key: "quality.confidential", label: "Ver información reservada de Calidad (señales de alerta, reportes a la UIAF y conflictos de interés)" }],
  },
  {
    key: "visits", name: "Visitas y accesos", group: "Operaciones", icon: "VA", status: "available",
    description: "Agenda de visitas, ingreso en recepción o portería con documento, foto y firma, autorización del anfitrión por punto de control, aviso cuando el visitante va en camino, perfil permanente del visitante (cliente, proveedor, contratista…) con estado de seguridad y permisos de ingreso sin cita, equipos que entran y salen, aforo por sede y auditoría.",
    nav: [
      { label: "Hoy", href: "/visits", permission: "visits.read" },
      { label: "Agenda", href: "/visits/agenda", permission: "visits.read", also: ["^/visits/new$", "^/visits/c[a-z0-9]{20,}$"] },
      { label: "Registrar ingreso", href: "/visits/checkin", permission: "visits.reception" },
      { label: "Visitantes", href: "/visits/visitors", permission: "visits.reception", also: ["^/visits/visitors/"] },
      { label: "Sedes", href: "/visits/settings", permission: "visits.manage" },
    ],
    permissions: [
      { key: "visits.read", label: "Ver las visitas de su departamento y las que atiende" },
      { key: "visits.schedule", label: "Agendar visitas y autorizar las de su departamento" },
      { key: "visits.reception", label: "Recepción y vigilancia: registrar ingresos, pasos, equipos y salidas en sus sedes" },
      { key: "visits.manage", label: "Administrar Visitas: todas las sedes, perfiles, estado de seguridad, evidencia y auditoría" },
    ],
  },
  {
    key: "sst", name: "SG-SST", group: "Operaciones", icon: "SS", status: "available",
    description: "Sistema de Gestión de Seguridad y Salud en el Trabajo (Decreto 1072 de 2015 y Resolución 0312 de 2019): autoevaluación de estándares mínimos, matriz de peligros GTC 45, plan anual, formatos con firma (EPP, capacitaciones, inspecciones, alturas, ATS, accidentes, investigaciones, actas COPASST y convivencia), exámenes ocupacionales e indicadores.",
    nav: [
      { label: "Resumen", href: "/sst", permission: "sst.read" },
      { label: "Estándares mínimos", href: "/sst/evaluation", permission: "sst.read" },
      { label: "Matriz de peligros", href: "/sst/hazards", permission: "sst.read" },
      { label: "Plan anual", href: "/sst/plan", permission: "sst.read" },
      { label: "Programas", href: "/sst/programs", permission: "sst.read" },
      { label: "Presupuesto", href: "/sst/budget", permission: "sst.read" },
      { label: "Formatos", href: "/sst/forms", permission: "sst.read" },
      { label: "Indicadores", href: "/sst/indicators", permission: "sst.read" },
      { label: "Riesgo psicosocial", href: "/sst/psicosocial", permission: "sst.read" },
    ],
    permissions: [
      ...rw("sst", "SG-SST"),
      { key: "sst.confidential", label: "Ver información confidencial del SG-SST (conceptos médicos, ausentismo y casos de convivencia)" },
      { key: "sst.psychosocial", label: "Batería psicosocial: resultados individuales (solo la psicóloga designada en cada aplicación)" },
    ],
  },
  {
    key: "tax", name: "Impuestos y DIAN", group: "Finanzas", icon: "TX", status: "available", dependsOn: ["invoicing"],
    description: "Cumplimiento tributario colombiano: datos del RUT de la empresa y terceros, retención en la fuente, ReteIVA y ReteICA automáticas con UVT, certificados de retención, factura electrónica, notas crédito y débito, documento soporte y nómina electrónica por medio de un proveedor tecnológico, información exógena, ICA y calendario de vencimientos.",
    nav: [
      { label: "Resumen", href: "/tax", permission: "tax.read" },
      { label: "Empresa (RUT)", href: "/tax/company", permission: "tax.read" },
      { label: "Retenciones", href: "/tax/withholdings", permission: "tax.read" },
      { label: "Facturación electrónica", href: "/tax/einvoicing", permission: "tax.read" },
      { label: "Nómina electrónica", href: "/tax/payroll", permission: "tax.read" },
      { label: "Formularios", href: "/tax/forms", permission: "tax.read" },
      { label: "Exógena", href: "/tax/exogena", permission: "tax.read" },
      { label: "Reportes", href: "/tax/reports", permission: "tax.read" },
      { label: "Calendario", href: "/tax/calendar", permission: "tax.read" },
    ],
    permissions: rw("tax", "impuestos"),
  },
  {
    key: "hr", name: "Human Resources", group: "Personas", icon: "HR", status: "available",
    description: "Colaboradores, ausencias y vacaciones, horas extras, asistencia, nómina, certificados, centro de solicitudes, dotación, selección, noticias, beneficios y portal del colaborador.",
    nav: [
      { label: "Resumen", href: "/hr", permission: "hr.employees.read" },
      { label: "Colaboradores", href: "/hr/employees", permission: "hr.employees.read" },
      { label: "Bandeja", href: "/hr/inbox", permission: "hr.approve" },
      { label: "Ausencias", href: "/hr/time-off", permission: "hr.timeoff.read" },
      { label: "Nómina", href: "/hr/payroll", permission: "hr.payroll.read" },
      { label: "Solicitudes", href: "/hr/tickets", permission: "hr.tickets.read" },
      { label: "Selección", href: "/hr/recruiting", permission: "hr.recruiting.read" },
      { label: "Comunicación", href: "/hr/news", permission: "hr.comms.read" },
      { label: "Reportes", href: "/hr/reports", permission: "hr.employees.read" },
    ],
    permissions: [
      ...rw("hr.employees", "colaboradores, departamentos, documentos y dotación"),
      ...rw("hr.timeoff", "ausencias, horas extras y asistencia"),
      ...rw("hr.payroll", "nómina, salarios y certificados"),
      ...rw("hr.tickets", "centro de solicitudes"),
      ...rw("hr.recruiting", "selección de personal"),
      ...rw("hr.comms", "noticias y beneficios"),
      { key: "hr.approve", label: "Aprobar solicitudes de colaboradores (vacaciones, permisos, horas extras, beneficios)" },
      { key: "hr.portal", label: "Usar el portal del colaborador" },
    ],
  },
  {
    key: "attendance", name: "Asistencia", group: "Personas", icon: "AS", status: "available", dependsOn: ["hr"],
    description: "Asistencia por turnos: quién llegó, quién llega tarde y quién falta, marcación en kiosco con cédula y PIN o desde el celular con ubicación, justificación del jefe y decisión de Talento Humano, permisos, cobertura de turnos, cierre por quincena con novedades de nómina e indicadores de ausentismo.",
    nav: [
      { label: "Hoy", href: "/asistencia", permission: "attendance.read" },
      { label: "Justificar", href: "/asistencia/justificar", permission: "attendance.read" },
      { label: "Permisos", href: "/asistencia/permisos", permission: "attendance.read" },
      { label: "Cobertura", href: "/asistencia/cobertura", permission: "attendance.read" },
      { label: "Nómina", href: "/asistencia/nomina", permission: "attendance.decide" },
      { label: "Personas y turnos", href: "/asistencia/personas", permission: "attendance.decide" },
      { label: "Indicadores", href: "/asistencia/indicadores", permission: "attendance.decide" },
      { label: "Configuración", href: "/asistencia/configuracion", permission: "attendance.decide" },
    ],
    permissions: [
      { key: "attendance.read", label: "Ver la asistencia de su equipo (los colaboradores de los que es jefe) y justificar sus novedades" },
      { key: "attendance.decide", label: "Talento Humano: ver toda la asistencia, decidir justificaciones, corregir marcas, turnos, cierres y configuración" },
      { key: "attendance.kiosk", label: "Abrir el kiosco de marcación en un equipo de la empresa" },
    ],
  },
  {
    key: "dotacion", name: "Dotación", group: "Personas", icon: "DT", status: "available", dependsOn: ["hr", "inventory", "purchasing"],
    description: "Dotación de ley por periodos (30 de abril, 31 de agosto y 20 de diciembre): quién tiene derecho, tallas de cada persona, qué comprar, órdenes de compra, bodega con conteo, entregas con firma y acta, cambios de talla.",
    nav: [
      { label: "Resumen", href: "/dotacion", permission: "dotacion.read" },
      { label: "Entregar", href: "/dotacion/entregar", permission: "dotacion.read" },
      { label: "Comprar", href: "/dotacion/comprar", permission: "dotacion.write" },
      { label: "Bodega", href: "/dotacion/bodega", permission: "dotacion.read" },
      { label: "Personas", href: "/dotacion/personas", permission: "dotacion.read" },
      { label: "Configuración", href: "/dotacion/configuracion", permission: "dotacion.write" },
    ],
    permissions: [
      { key: "dotacion.read", label: "Ver la dotación, tallas y entregas" },
      { key: "dotacion.write", label: "Administrar la dotación: catálogo, tallas, periodos, decisiones, compras y conteos" },
      { key: "dotacion.deliver", label: "Entregar dotación y registrar firmas" },
    ],
  },
  {
    key: "employee_portal", name: "Employee Portal", group: "Personas", icon: "MP", status: "available", dependsOn: ["hr"],
    description: "Autoservicio del colaborador: vacaciones, permisos, incapacidades, horas extras, solicitudes, nómina, beneficios, documentos, noticias y equipo.",
    nav: [
      { label: "Inicio", href: "/empleado", permission: "hr.portal" },
      { label: "Ausencias", href: "/empleado/ausencias", permission: "hr.portal" },
      { label: "Mi asistencia", href: "/empleado/asistencia", permission: "hr.portal" },
      { label: "Mi dotación", href: "/empleado/dotacion", permission: "hr.portal" },
      { label: "Horas extras", href: "/empleado/horas-extras", permission: "hr.portal" },
      { label: "Solicitudes", href: "/empleado/solicitudes", permission: "hr.portal" },
      { label: "Mis gastos", href: "/empleado/gastos", permission: "hr.portal" },
      { label: "Nómina", href: "/empleado/nomina", permission: "hr.portal" },
      { label: "Beneficios", href: "/empleado/beneficios", permission: "hr.portal" },
      { label: "Documentos", href: "/empleado/documentos", permission: "hr.portal" },
      { label: "Documentos por leer", href: "/empleado/por-leer", permission: "hr.portal" },
      { label: "Evaluación psicosocial", href: "/empleado/psicosocial", permission: "hr.portal" },
      { label: "Noticias", href: "/empleado/noticias", permission: "hr.portal" },
      { label: "Equipo", href: "/empleado/equipo", permission: "hr.portal" },
      { label: "Mi perfil", href: "/empleado/perfil", permission: "hr.portal" },
    ],
    permissions: [],
  },
  {
    key: "finance", name: "Finance", group: "Finanzas", icon: "FI", status: "available",
    description: "Ingresos, gastos, gastos fijos, presupuesto, flujo del mes, rentabilidad por cliente, anticipos y legalizaciones de gastos de colaboradores y cajas menores. Toma facturas, compras, nómina y flota de las demás apps.",
    nav: [
      { label: "Resumen", href: "/finance", permission: "finance.read" },
      { label: "Gastos", href: "/finance/expenses", permission: "finance.read" },
      { label: "Gastos fijos", href: "/finance/fixed", permission: "finance.read" },
      { label: "Ingresos", href: "/finance/income", permission: "finance.read" },
      { label: "Legalizaciones", href: "/finance/reports", permission: "finance.read" },
      { label: "Anticipos", href: "/finance/reports/advances", permission: "finance.read" },
      { label: "Caja menor", href: "/finance/petty-cash", permission: "finance.read" },
      { label: "Presupuesto", href: "/finance/budget", permission: "finance.read" },
      { label: "Rentabilidad", href: "/finance/profitability", permission: "finance.read" },
    ],
    permissions: rw("finance", "finanzas"),
  },
  {
    key: "accounting", name: "Accounting", group: "Finanzas", icon: "AC", status: "available", dependsOn: ["invoicing"],
    description: "Contabilidad de partida doble: plan de cuentas PUC, asientos automáticos desde facturas, pagos, gastos y punto de venta, conciliación bancaria, balance de prueba, libro mayor, estado de resultados, balance general, IVA y cierre anual.",
    nav: [
      { label: "Tablero", href: "/accounting", permission: "accounting.read" },
      { label: "Asientos", href: "/accounting/entries", permission: "accounting.read" },
      { label: "Conciliación", href: "/accounting/reconcile", permission: "accounting.read" },
      { label: "Activos fijos", href: "/accounting/assets", permission: "accounting.read" },
      { label: "Reportes", href: "/accounting/reports", permission: "accounting.read" },
      { label: "IVA", href: "/accounting/taxes", permission: "accounting.read" },
      { label: "Plan de cuentas", href: "/accounting/accounts", permission: "accounting.read" },
      { label: "Cierre y configuración", href: "/accounting/settings", permission: "accounting.close" },
    ],
    permissions: [...rw("accounting", "contabilidad"), { key: "accounting.close", label: "Cerrar periodos y configurar cuentas contables" }],
  },
  {
    key: "pos", name: "Point of Sale", group: "Comercial", icon: "PV", status: "available", dependsOn: ["products"],
    description: "Punto de venta: cajas, turnos con arqueo e informe Z, tiquete de 80 mm, ventas con lector de código de barras, efectivo/tarjeta/transferencia, ventas en espera, entradas y salidas de efectivo, devoluciones parciales, reportes, descuento de inventario y contabilización automática.",
    nav: [
      { label: "Cajas", href: "/pos", permission: "pos.read" },
      { label: "Ventas", href: "/pos/orders", permission: "pos.read" },
      { label: "Turnos", href: "/pos/sessions", permission: "pos.read" },
      { label: "Reportes", href: "/pos/reports", permission: "pos.read" },
      { label: "Configuración", href: "/pos/config", permission: "pos.manage" },
    ],
    permissions: [...rw("pos", "ventas del punto de venta"), { key: "pos.manage", label: "Configurar cajas y anular ventas" }],
  },
  {
    key: "helpdesk", name: "Helpdesk", group: "Comercial", icon: "SC", status: "available", dependsOn: ["crm"],
    description: "Soporte al cliente: tickets en lista o tablero, tiempos de primera respuesta y resolución (SLA), asignación automática, respuestas rápidas, categorías, aviso por WhatsApp o correo, portal del cliente con calificación y reportes por agente.",
    nav: [
      { label: "Resumen", href: "/helpdesk", permission: "helpdesk.read" },
      { label: "Tickets", href: "/helpdesk/tickets", permission: "helpdesk.read" },
      { label: "Reportes", href: "/helpdesk/reports", permission: "helpdesk.read" },
      { label: "Equipos", href: "/helpdesk/teams", permission: "helpdesk.manage" },
      { label: "Configuración", href: "/helpdesk/settings", permission: "helpdesk.manage" },
    ],
    permissions: [...rw("helpdesk", "tickets de soporte"), { key: "helpdesk.manage", label: "Configurar equipos y tiempos de respuesta" }],
  },
  {
    key: "surveys", name: "Surveys", group: "Personas", icon: "EN", status: "available",
    description: "Encuestas internas o por enlace público: clima laboral, retroalimentación 360, satisfacción de clientes y plantillas de evaluación, con resultados agregados.",
    nav: [{ label: "Encuestas", href: "/surveys", permission: "surveys.read" }],
    permissions: rw("surveys", "encuestas"),
  },
  {
    key: "appraisals", name: "Appraisals", group: "Personas", icon: "EV", status: "available", dependsOn: ["hr", "surveys"],
    description: "Evaluaciones de desempeño: autoevaluación y evaluación del jefe con plantilla, calificación final, objetivos con avance y campañas de evaluación por departamento.",
    nav: [
      { label: "Evaluaciones", href: "/appraisals", permission: "appraisals.read" },
      { label: "Objetivos", href: "/appraisals/goals", permission: "appraisals.read" },
    ],
    permissions: rw("appraisals", "evaluaciones y objetivos"),
  },
  {
    key: "invoicing", name: "Invoicing", group: "Finanzas", icon: "FV", status: "available", dependsOn: ["crm"],
    description: "Facturas, notas crédito, facturas de proveedor, pagos, impuestos y plazos de pago.",
    nav: [
      { label: "Facturas", href: "/invoicing", permission: "invoicing.read" },
      { label: "Proveedores", href: "/invoicing/bills", permission: "invoicing.read" },
      { label: "Pagos", href: "/invoicing/payments", permission: "invoicing.read" },
      { label: "Cartera por antigüedad", href: "/invoicing/aging", permission: "invoicing.read" },
      { label: "Configuración", href: "/invoicing/config", permission: "invoicing.write" },
    ],
    permissions: rw("invoicing", "facturación"),
  },
  {
    key: "documents", name: "Documents", group: "Conocimiento", icon: "DO", status: "planned",
    description: "Gestión documental con versiones y plantillas.",
    nav: [], permissions: rw("documents", "documentos"),
  },
  {
    key: "knowledge", name: "Knowledge", group: "Conocimiento", icon: "KN", status: "available",
    description: "Artículos, procedimientos, procesos, políticas y manuales con versiones y aprobaciones.",
    nav: [
      { label: "Base de conocimiento", href: "/knowledge", permission: "knowledge.read" },
      { label: "Grafo de conocimiento", href: "/knowledge/graph", permission: "knowledge.read" },
    ],
    permissions: [...rw("knowledge", "conocimiento"), { key: "knowledge.review", label: "Revisar documentos antes de su aprobación" }, { key: "knowledge.approve", label: "Aprobar conocimiento" }],
  },
  {
    key: "sonar", name: "Sonar", group: "Conocimiento", icon: "SO", status: "available", dependsOn: ["knowledge"],
    description: "Sesiones para convertir conocimiento tácito en capacidades estructuradas.",
    nav: [{ label: "Sesiones Sonar", href: "/sonar", permission: "sonar.read" }],
    permissions: rw("sonar", "Sonar"),
  },
  {
    key: "radar", name: "Radar", group: "Inteligencia", icon: "RA", status: "available",
    description: "Detección transversal de riesgos, oportunidades, retrasos y anomalías.",
    nav: [{ label: "Radar", href: "/radar", permission: "radar.read" }],
    permissions: [{ key: "radar.read", label: "Ver Radar" }, { key: "radar.manage", label: "Gestionar insights" }],
  },
  {
    key: "website", name: "Website", group: "Comercial", icon: "WE", status: "available", dependsOn: ["crm"],
    description: "Formulario de contacto para tu sitio web conectado al CRM: cada solicitud crea cliente y oportunidad, con WhatsApp y aviso al responsable.",
    nav: [
      { label: "Solicitudes", href: "/website", permission: "website.read" },
      { label: "Formulario", href: "/website/settings", permission: "website.read" },
    ],
    permissions: rw("website", "sitio web"),
  },
  {
    key: "flipper", name: "Flipper", group: "Comercial", icon: "FL", status: "available",
    description: "Cotizador de capacidades empresariales (OR-K Flipper): clientes con varias marcas, capacidades por unidades compartidas o exclusivas, descuentos por combinación y volumen, escenarios, propuesta para el cliente y rentabilidad interna.",
    nav: [
      { label: "Inicio", href: "/flipper", permission: "flipper.read" },
      { label: "Cotizador", href: "/flipper/quoter", permission: "flipper.read" },
      { label: "Clientes y marcas", href: "/flipper/clients", permission: "flipper.read" },
      { label: "Capacidades", href: "/flipper/catalog", permission: "flipper.read" },
      { label: "Cotizaciones", href: "/flipper/quotes", permission: "flipper.read" },
      { label: "Escenarios", href: "/flipper/scenarios", permission: "flipper.read" },
      { label: "Indicadores", href: "/flipper/kpis", permission: "flipper.read" },
      { label: "Rentabilidad", href: "/flipper/profit", permission: "flipper.internal" },
      { label: "Equipo y costos", href: "/flipper/team", permission: "flipper.internal" },
      { label: "Configuración", href: "/flipper/settings", permission: "flipper.internal" },
    ],
    permissions: [
      ...rw("flipper", "cotizaciones Flipper"),
      { key: "flipper.internal", label: "Ver costos, márgenes y configuración de Flipper" },
      { key: "flipper.approve", label: "Aprobar cotizaciones y descuentos por encima del máximo en Flipper" },
    ],
  },
  {
    key: "analytics", name: "Analytics", group: "Inteligencia", icon: "AN", status: "available",
    description: "Indicadores, dashboards y reportes.",
    nav: [{ label: "Analytics", href: "/analytics", permission: "analytics.read" }],
    permissions: [{ key: "analytics.read", label: "Ver analytics" }],
  },
  {
    key: "automations", name: "Automations", group: "Inteligencia", icon: "AU", status: "available",
    description: "Motor de automatizaciones y reglas de negocio: WHEN · IF · THEN.",
    nav: [{ label: "Automatizaciones", href: "/studio/automations", permission: "automations.manage" }],
    permissions: [{ key: "automations.manage", label: "Gestionar automatizaciones" }],
  },
];

export const MODULE_MAP = new Map(MODULES.map((m) => [m.key, m]));

export function getModule(key: string) {
  return MODULE_MAP.get(key);
}

/** Devuelve las dependencias faltantes para activar un módulo. */
export function missingDependencies(key: string, enabled: Set<string>): string[] {
  return (getModule(key)?.dependsOn ?? []).filter((d) => !enabled.has(d));
}
