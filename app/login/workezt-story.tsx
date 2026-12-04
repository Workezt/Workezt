import Image from "next/image";
import { WorkeztLogo } from "@/components/workezt-logo";

/**
 * Qué es Workezt: la presentación corporativa, debajo del login general.
 * Se llega con la flecha del primer pantallazo (#que-es-workezt).
 */

const eyebrow = "text-[11px] font-semibold uppercase tracking-[0.22em] text-[#c4b5fd]";
const h2 = "font-display text-4xl font-bold leading-[1.05] text-white sm:text-5xl";
const lead = "mt-5 max-w-2xl text-lg leading-relaxed text-white/70";
const card = "rounded-2xl border border-white/10 bg-white/[0.04] p-6";

const BEFORE = ["Hoja de cálculo", "Correo", "Chat del equipo", "Carpetas", "Facturador", "Inventario en papel", "Notas sueltas"];

const BENEFITS = [
  ["Menos herramientas", "Un solo lugar reemplaza hojas de cálculo y sistemas sueltos."],
  ["Decisiones a tiempo", "Alertas con motivo y siguiente paso, antes de que el problema crezca."],
  ["Crece con su empresa", "Active aplicaciones por área cuando su empresa las necesite."],
];

const BOSS = [
  ["B", "Business", "El negocio como punto de partida."],
  ["O", "Operations", "Los procesos de toda la empresa."],
  ["S", "Smart", "Inteligencia aplicada a las decisiones."],
  ["S", "System", "Una operación conectada."],
];

const AREAS = [
  { name: "Administración", color: "#64748b", text: "La base de la empresa: personas, tareas y configuración, sin tocar código.",
    apps: ["Calendario", "Tareas", "Talento humano", "Mi portal", "Encuestas", "Evaluaciones", "Automatizaciones", "Builder", "Importar", "Aplicaciones", "Ajustes"] },
  { name: "Operaciones", color: "#14b8a6", text: "Del producto a la entrega: catálogo, existencias, compras, planta, equipos y entregas.",
    apps: ["Productos", "Inventario", "Compras", "Manufactura", "Mantenimiento", "Logística"] },
  { name: "Comercial", color: "#f97316", text: "Del primer contacto a la venta: atraer, vender y atender a cada cliente.",
    apps: ["CRM", "Ventas", "Punto de venta", "Soporte al cliente", "Campañas", "Sitio web", "Flipper"] },
  { name: "Gerencia", color: "#8b5cf6", text: "Lo que la dirección necesita ver, preguntar y aprobar, en un solo lugar.",
    apps: ["Tableros", "Ask Workezt", "Aprobaciones", "Radar", "Analytics"] },
  { name: "Finanzas", color: "#3b82f6", text: "Cómo va el mes, con datos que llegan solos desde facturas, compras, nómina y ventas.",
    apps: ["Finanzas", "Contabilidad", "Facturación"] },
  { name: "Gestión de Calidad", color: "#22c55e", text: "Que los errores no se repitan y que el conocimiento no dependa de una sola persona.",
    apps: ["Calidad", "Conocimiento", "Sonar"] },
];

const INTELLIGENCE = [
  ["Detectar", "Faltantes, retrasos o desviaciones de costo que requieren atención."],
  ["Anticipar", "Riesgos de entrega y necesidades de recursos a partir del historial."],
  ["Recomendar", "Prioridades y opciones con su fundamento y posibles efectos."],
  ["Actuar", "Preparar tareas y activar flujos bajo permisos y aprobaciones."],
];

const PEOPLE = [
  ["Gerente general", "Distribución · 80 personas", "Quiero ver cómo va la empresa sin pedirle un informe a cada área.", "Tableros por área y alertas con motivo en un solo lugar."],
  ["Director administrativo y financiero", "Manufactura · 150 personas", "Cerrar el mes no debería tomar dos semanas.", "Facturación, compras y contabilidad conectadas, con cifras confiables."],
  ["Ejecutiva comercial", "Servicios B2B · 40 personas", "Necesito cotizar y saber si hay inventario desde el celular.", "CRM, ventas e inventario en el mismo lugar, también en el celular."],
];

const VERSUS = [
  ["Frente a los ERP globales", "Se implementa en semanas, no en años."],
  ["Frente a las hojas de cálculo", "Un dato, un lugar, sin copias."],
  ["Frente al software a medida", "Mejora cada mes sin depender de un proveedor."],
];

const UTS = [
  ["U", "Understand", "Entender el trabajo", "Proceso, datos y sistemas. Prioridad y línea base."],
  ["T", "Transform", "Construir el sistema", "Alcance y piloto acordados. Pruebas con los equipos."],
  ["S", "Scale", "Extender con evidencia", "Resultados y adopción. Expansión por etapas."],
];

export function WorkeztStory() {
  return (
    <div id="que-es-workezt" className="scroll-mt-0 bg-[#0e012e] text-white" style={{ backgroundImage: "radial-gradient(ellipse 80% 40% at 50% 0%, rgba(124,58,237,.28), transparent 70%)" }}>
      <div className="mx-auto max-w-6xl px-6 py-24 sm:px-10">

        {/* Qué es */}
        <section aria-labelledby="wz-que-es">
          <p className={eyebrow}>Qué es Workezt</p>
          <h2 id="wz-que-es" className={`${h2} mt-4`}>Workezt es más<br /><span className="text-[#c4b5fd]">que un ERP.</span></h2>
          <p className={lead}>
            Una plataforma tecnológica inteligente para operar una empresa: inventario, facturación, ventas y finanzas conectados,
            con una inteligencia que explica sus recomendaciones.
          </p>
          <div className="mt-12 grid gap-6 lg:grid-cols-[1fr_1.4fr]">
            <div className={card}>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-white/50">Antes</p>
              <ul className="mt-4 flex flex-wrap gap-2">
                {BEFORE.map((b) => <li key={b} className="rounded-full border border-white/15 px-3 py-1 text-sm text-white/60 line-through decoration-white/30">{b}</li>)}
              </ul>
              <p className="mt-5 text-sm text-white/55">Información dispersa, datos copiados y reportes que llegan tarde.</p>
            </div>
            <div className={`${card} border-[var(--ork-violet)]/40 bg-[var(--ork-violet)]/10`}>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#c4b5fd]">Con Workezt</p>
              <ol className="mt-4 grid gap-5 sm:grid-cols-3">
                {BENEFITS.map(([t, d], i) => (
                  <li key={t}>
                    <span className="font-mono text-xs text-[#c4b5fd]">0{i + 1}</span>
                    <h3 className="mt-1 font-display text-lg font-semibold">{t}</h3>
                    <p className="mt-1 text-sm leading-relaxed text-white/65">{d}</p>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        {/* BOSS */}
        <section aria-labelledby="wz-boss" className="mt-32">
          <p className={eyebrow}>La categoría</p>
          <h2 id="wz-boss" className={`${h2} mt-4`}>BOSS.</h2>
          <p className={lead}>
            Business Operations Smart System: nuestra visión amplía la gestión operativa con inteligencia transversal,
            coordinación y capacidad de acción.
          </p>
          <ul className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {BOSS.map(([letter, word, text], i) => (
              <li key={i} className={card}>
                <span className="font-display text-6xl font-bold text-[var(--ork-violet)]">{letter}</span>
                <h3 className="mt-3 font-display text-xl font-semibold">{word}</h3>
                <p className="mt-1 text-sm text-white/65">{text}</p>
              </li>
            ))}
          </ul>
        </section>

        {/* Seis áreas */}
        <section aria-labelledby="wz-areas" className="mt-32">
          <p className={eyebrow}>La plataforma</p>
          <h2 id="wz-areas" className={`${h2} mt-4`}>Seis áreas,<br /><span className="text-[#c4b5fd]">una sola plataforma.</span></h2>
          <p className={lead}>Cada área agrupa sus aplicaciones con un color de familia. La empresa activa solo las que necesita.</p>
          <figure className="mt-12">
            <Image src="/brand/workezt-app-home.jpg" alt="Pantalla de inicio de Workezt con las seis áreas: Administración, Operaciones, Comercial, Gerencia, Finanzas y Gestión de Calidad"
              width={1500} height={843} sizes="(min-width: 1152px) 1104px, 100vw"
              className="w-full rounded-2xl border border-white/10 shadow-[0_30px_80px_-20px_rgba(124,58,237,.45)]" />
            <figcaption className="mt-3 text-right text-[11px] uppercase tracking-[0.18em] text-white/45">Captura real de Workezt · empresa demo</figcaption>
          </figure>
          <ul className="mt-12 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {AREAS.map((a) => (
              <li key={a.name} className={card} style={{ borderTopColor: a.color, borderTopWidth: 3 }}>
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="font-display text-xl font-semibold">{a.name}</h3>
                  <span className="shrink-0 text-xs text-white/50">{a.apps.length} aplicaciones</span>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-white/65">{a.text}</p>
                <ul className="mt-4 flex flex-wrap gap-1.5">
                  {a.apps.map((app) => <li key={app} className="rounded-md px-2 py-0.5 text-xs text-white/85" style={{ background: `${a.color}26` }}>{app}</li>)}
                </ul>
              </li>
            ))}
          </ul>
        </section>

        {/* Inteligencia */}
        <section aria-labelledby="wz-ia" className="mt-32">
          <p className={eyebrow}>Inteligencia</p>
          <h2 id="wz-ia" className={`${h2} mt-4`}>Inteligencia aplicada<br /><span className="text-[#c4b5fd]">a la operación.</span></h2>
          <p className={lead}>
            Construida sobre los datos y las reglas de su negocio. Workezt Radar muestra primero lo que requiere atención:
            stock bajo el mínimo, facturas vencidas, oportunidades sin actividad, calidad, compras y producción.
          </p>
          <ol className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {INTELLIGENCE.map(([t, d], i) => (
              <li key={t} className={card}>
                <span className="font-mono text-xs text-[#c4b5fd]">0{i + 1}</span>
                <h3 className="mt-2 font-display text-xl font-semibold">{t}</h3>
                <p className="mt-1 text-sm leading-relaxed text-white/65">{d}</p>
              </li>
            ))}
          </ol>
        </section>

        {/* Para quién */}
        <section aria-labelledby="wz-quien" className="mt-32">
          <p className={eyebrow}>Para quién</p>
          <h2 id="wz-quien" className={`${h2} mt-4`}>Hecho para quienes<br /><span className="text-[#c4b5fd]">dirigen la operación.</span></h2>
          <p className={lead}>Empresas medianas de Latinoamérica. Tres perfiles representativos:</p>
          <ul className="mt-12 grid gap-4 lg:grid-cols-3">
            {PEOPLE.map(([role, company, quote, answer]) => (
              <li key={role} className={`${card} flex flex-col`}>
                <p className="text-xs font-semibold uppercase tracking-[0.16em] text-[#c4b5fd]">{role}</p>
                <p className="text-xs text-white/50">{company}</p>
                <blockquote className="mt-4 font-display text-xl font-medium leading-snug">«{quote}»</blockquote>
                <p className="mt-auto pt-5 text-sm text-white/65">→ {answer}</p>
              </li>
            ))}
          </ul>
        </section>

        {/* Posicionamiento */}
        <section aria-labelledby="wz-latam" className="mt-32">
          <p className={eyebrow}>Nuestro lugar</p>
          <h2 id="wz-latam" className={`${h2} mt-4`}>Simple y hecho<br /><span className="text-[#c4b5fd]">para Latinoamérica.</span></h2>
          <p className={lead}>La potencia de un ERP con la simplicidad de una app.</p>
          <ul className="mt-12 grid gap-4 md:grid-cols-3">
            {VERSUS.map(([t, d]) => (
              <li key={t} className={card}>
                <p className="text-xs font-semibold uppercase tracking-[0.16em] text-white/50">{t}</p>
                <p className="mt-3 font-display text-2xl font-semibold leading-tight">{d}</p>
              </li>
            ))}
          </ul>
        </section>

        {/* Implementación UTS */}
        <section aria-labelledby="wz-uts" className="mt-32">
          <p className={eyebrow}>Implementación</p>
          <h2 id="wz-uts" className={`${h2} mt-4`}>Cómo lo construimos<br /><span className="text-[#c4b5fd]">con su empresa.</span></h2>
          <p className={lead}>OR-K aplica UTS para convertir la visión en una solución útil para la operación.</p>
          <ol className="mt-12 grid gap-4 md:grid-cols-3">
            {UTS.map(([letter, word, title, text], i) => (
              <li key={word} className={card}>
                <div className="flex items-center gap-3">
                  <span className="grid h-12 w-12 place-items-center rounded-xl bg-[var(--ork-violet)] font-display text-2xl font-bold">{letter}</span>
                  <div>
                    <p className="font-mono text-xs text-white/50">0{i + 1} · {word}</p>
                    <h3 className="font-display text-lg font-semibold">{title}</h3>
                  </div>
                </div>
                <p className="mt-4 text-sm leading-relaxed text-white/65">{text}</p>
              </li>
            ))}
          </ol>
        </section>

        {/* Cierre */}
        <section aria-labelledby="wz-cierre" className="mt-32 rounded-3xl border border-[var(--ork-violet)]/40 bg-gradient-to-br from-[var(--ork-violet)]/25 to-transparent px-8 py-16 text-center">
          <h2 id="wz-cierre" className={h2}>Su empresa.<br /><span className="text-[#c4b5fd]">Una operación conectada.</span></h2>
          <p className="mx-auto mt-5 max-w-xl text-lg text-white/70">El primer paso: elegir un proceso y definir qué queremos mejorar.</p>
          <a href="#ingresar" className="mt-8 inline-flex items-center gap-2 rounded-full px-6 py-3 text-sm font-semibold transition hover:opacity-90" style={{ background: "#ffffff", color: "#5b21b6" }}>
            Ingresar a Workezt ↑
          </a>
        </section>

        <footer className="mt-20 flex flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-8 text-[11px] uppercase tracking-[0.22em] text-white/45">
          <WorkeztLogo size={20} tone="light" byOrk />
          <span>Understand · Transform · Scale</span>
        </footer>
      </div>
    </div>
  );
}
