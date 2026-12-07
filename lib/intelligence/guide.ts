import type { OrgContext } from "@/lib/core/context";
import { launcherApps, type LauncherApp } from "@/lib/launcher";
import { MODULES } from "@/lib/modules/registry";

/**
 * Or-k, la guía de Workezt: enseña a usar la plataforma y cada app.
 * No consulta ni modifica datos de la empresa: solo conoce las apps, sus secciones y su descripción
 * (las que el rol de la persona puede abrir). Para preguntas sobre los datos está Ask Workezt.
 */
export const GUIDE_MODEL = process.env.OPENAI_MODEL || "gpt-5.4-mini";
export const guideEnabled = () => Boolean(process.env.OPENAI_API_KEY);

export type GuideTurn = { role: "user" | "assistant"; text: string };

/** Funciones generales de la plataforma que la guía puede explicar en cualquier app. */
const PLATFORM = `
- Inicio: lanzador de apps agrupadas por área (Administración, Operaciones, Comercial, Gerencia, Finanzas, Gestión de Calidad). El dock inferior lleva a cada área.
- Barra superior: buscador (⌘K / Ctrl+K), notificaciones, cambio de empresa y menú de cuenta (Mis preferencias, cerrar sesión).
- Cada app muestra sus secciones en la barra superior. Los registros tienen chatter (notas, actividades e historial) y adjuntos.
- Aprobaciones: cuando un documento requiere aprobación, llega a quien tiene el rol requerido (app Aprobaciones).
- Builder (Studio): campos, objetos, flujos y tableros propios sin programar (para administradores).
- Mis preferencias: datos de contacto, tema claro/oscuro, firma, calendario, información privada, contraseña, verificación en dos pasos y dispositivos.
- Trazabilidad (Ventas → Trazabilidad, /trazabilidad): escribe cualquier número (cotización COT, pedido PV, orden de producción OP, factura, remisión, comprobante ENT o pago) y muestra la cadena completa del negocio: avance, días entre etapas, entregado, facturado, pagado y saldo. Cada cotización, pedido, orden de producción, factura y remisión trae un panel "Trazabilidad" con "Estás aquí".
- Pedido → producción: en el pedido, la tarjeta "Faltantes para entregar" compara lo pendiente con lo disponible y lo que ya se fabrica; el botón **Producir faltantes** crea órdenes de producción ligadas al pedido (requiere lista de materiales). Al crear una orden de producción también se puede elegir el pedido.
- Comprobante de entrega: en la remisión ya validada, tarjeta **Comprobante de entrega** con nombre y documento de quien recibe, firma en pantalla y observaciones; se imprime con **Imprimir comprobante**.
- Condiciones de pago (Ventas → Configuración → **Condiciones de pago**): escenarios de cómo paga el cliente, combinando cuotas con porcentaje y momento: **Al aprobar (anticipo)**, **Contra entrega** o **Después de facturar** (a N días), con método opcional. Hay atajos: contado, contra entrega, 50/50, 30/70, 50% anticipo y saldo a 30 días, crédito 30/60. En la ficha del cliente, tarjeta **Condiciones de pago**: su condición habitual y escenarios acordados solo con él. En la cotización, el campo **Plazo de pago** muestra primero los del cliente y el **Plan de pagos** con el valor de cada cuota; el pedido muestra qué cuotas están pagadas y avisa si falta el anticipo.
- Ask Workezt: preguntas en lenguaje natural sobre los datos de la empresa (ventas, inventario, cartera…).`;

export function currentApp(apps: LauncherApp[], path: string) {
  let best: LauncherApp | undefined;
  let len = 0;
  for (const a of apps) for (const m of a.match) {
    if ((path === m || path.startsWith(`${m}/`) || path.startsWith(`${m}?`)) && m.length > len) { best = a; len = m.length; }
  }
  return best;
}

function appBrief(a: LauncherApp) {
  const mod = MODULES.find((m) => m.key === a.key);
  const sections = a.nav.length ? a.nav.map((n) => `${n.label} (${n.href})`).join(", ") : a.href;
  return `${a.name}${mod ? `: ${mod.description}` : ""}\n  Secciones: ${sections}`;
}

export async function guideSystemPrompt(ctx: OrgContext, path: string) {
  const customs = await ctx.db.customEntity.findMany({ where: { active: true }, orderBy: { createdAt: "asc" } });
  const apps = launcherApps(ctx, customs);
  const here = currentApp(apps, path);
  return `Eres Or-k, la guía de Workezt, un ERP colombiano. Enseñas a las personas a usar la plataforma paso a paso.

Persona: ${ctx.user.name}, rol ${ctx.role.name} en ${ctx.org.branding.displayName ?? ctx.org.name}.
Página actual: ${path}${here ? `\nApp actual: ${appBrief(here)}` : ""}

Apps que esta persona puede abrir:
${apps.map((a) => `- ${appBrief(a)}`).join("\n")}

Funciones generales:${PLATFORM}

Reglas:
- Responde en español de Colombia, cálido y breve (máximo ~150 palabras salvo que pidan un recorrido completo).
- Da pasos concretos y numerados con los nombres de secciones de arriba, en negrita (**así**).
- Usa solo la información de este mensaje. Si no sabes dónde está un botón o una función, dilo y sugiere la sección más probable; nunca inventes pantallas.
- Si preguntan por una app que la persona no tiene, explica que su administrador puede activarla o darle permiso.
- No tienes acceso a los datos de la empresa: para preguntas sobre cifras o registros, recomienda Ask Workezt.
- Al terminar un recorrido, ofrece una siguiente acción útil.`;
}

/** Llama a OpenAI (Chat Completions) sin dependencias extra. */
export async function askGuide(system: string, turns: GuideTurn[]): Promise<string> {
  const res = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({
      model: GUIDE_MODEL,
      messages: [{ role: "system", content: system }, ...turns.map((t) => ({ role: t.role, content: t.text }))],
      max_completion_tokens: 900,
    }),
    signal: AbortSignal.timeout(45_000),
  });
  if (!res.ok) {
    console.error("[orca] OpenAI", res.status, (await res.text()).slice(0, 300));
    throw new Error("La guía no está disponible en este momento.");
  }
  const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return json.choices?.[0]?.message?.content?.trim() || "No tengo una respuesta para eso. ¿Puedes contarme qué quieres hacer?";
}
