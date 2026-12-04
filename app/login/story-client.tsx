"use client";

/* eslint-disable @next/next/no-img-element -- piezas gráficas estáticas de la presentación */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AppIcon } from "@/components/app-icons";
import { CATEGORIES } from "@/lib/launcher-categories";
import s from "./workezt-story.module.css";

const REDUCE = "(prefers-reduced-motion: reduce)";
const reduced = () => typeof window !== "undefined" && window.matchMedia(REDUCE).matches;
/** Preferencia del sistema «reducir movimiento», reactiva y sin desajustes al hidratar. */
function useReducedMotion() {
  return useSyncExternalStore(
    (cb) => { const m = window.matchMedia(REDUCE); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); },
    () => window.matchMedia(REDUCE).matches,
    () => false,
  );
}

/* ───────── Barra fija con capítulos, progreso y botón de ingreso ───────── */
const CHAPTERS = [
  ["wz-problema", "Contexto"], ["wz-boss", "Categoría"], ["wz-apps", "Plataforma"],
  ["wz-industrial", "Industrial"], ["wz-ia", "Inteligencia"], ["wz-uts", "Implementación"],
] as const;

export function StoryNav() {
  const [visible, setVisible] = useState(false);
  const [progress, setProgress] = useState(0);
  const [active, setActive] = useState<string>(CHAPTERS[0][0]);

  useEffect(() => {
    const story = document.getElementById("que-es-workezt");
    if (!story) return;
    const onScroll = () => {
      const r = story.getBoundingClientRect();
      setVisible(r.top < 80);
      setProgress(Math.min(1, Math.max(0, -r.top / Math.max(1, r.height - window.innerHeight))));
      // Capítulo activo: el último cuyo título ya pasó el tercio superior de la pantalla
      let current: string = CHAPTERS[0][0];
      for (const [id] of CHAPTERS) {
        const el = document.getElementById(id)?.closest("section");
        if (el && el.getBoundingClientRect().top < window.innerHeight / 3) current = id;
      }
      setActive(current);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => { window.removeEventListener("scroll", onScroll); window.removeEventListener("resize", onScroll); };
  }, []);

  return (
    <nav aria-label="Capítulos de la presentación" className={`${s.nav} ${visible ? s.navOn : ""}`} aria-hidden={!visible}>
      <div className={s.navInner}>
        <a href="#ingresar" tabIndex={visible ? 0 : -1}><img src="/brand/workezt-logo-light.png" alt="Workezt" className={s.logo} /></a>
        <ul className={s.navLinks}>
          {CHAPTERS.map(([id, label], i) => (
            <li key={id}>
              <a href={`#${id}`} tabIndex={visible ? 0 : -1} aria-current={active === id ? "true" : undefined}>
                <span>0{i + 1}</span>{label}
              </a>
            </li>
          ))}
        </ul>
        <a href="#ingresar" tabIndex={visible ? 0 : -1} className={s.navCta}>Ingresar</a>
      </div>
      <span className={s.navBar} style={{ transform: `scaleX(${progress})` }} />
    </nav>
  );
}

/* ───────── Aparición al hacer scroll ([data-reveal]) ───────── */
export function RevealOnScroll() {
  useEffect(() => {
    const root = document.getElementById("que-es-workezt");
    if (!root || reduced() || !("IntersectionObserver" in window)) return;
    root.setAttribute("data-animate", "");
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { e.target.setAttribute("data-shown", ""); io.unobserve(e.target); }
    }, { rootMargin: "0px 0px -12% 0px" });
    root.querySelectorAll("[data-reveal]").forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);
  return null;
}

/** Hook: true la primera vez que el elemento entra en pantalla. */
function useInView<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setSeen(true); io.disconnect(); } }, { threshold: 0.35 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return [ref, seen] as const;
}

/* ───────── Números que se cuentan solos ───────── */
export function CountUp({ to, label }: { to: number; label: string }) {
  const [ref, seen] = useInView<HTMLDivElement>();
  const [n, setN] = useState(0);
  const still = useReducedMotion();
  useEffect(() => {
    if (!seen || still) return;
    const start = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const p = Math.min(1, (t - start) / 1100);
      setN(Math.round(to * (1 - Math.pow(1 - p, 3))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [seen, to, still]);
  return (
    <div ref={ref} className={s.stat}>
      <strong aria-hidden="true">{still ? to : n}</strong>
      <span className="sr-only">{to} </span>
      <span>{label}</span>
    </div>
  );
}

/* ───────── Antes → Con Workezt ───────── */
const CHIPS: [string, string, string, number][] = [
  ["Hoja de cálculo", "2%", "0%", 2], ["Correo", "56%", "6%", -3], ["Chat del equipo", "10%", "27%", -2], ["Carpetas", "62%", "34%", 4],
  ["Facturador", "0%", "58%", -4], ["Inventario en papel", "34%", "68%", 3], ["Notas sueltas", "62%", "90%", -2],
];
const BENEFITS = [
  ["Menos herramientas", "Un solo lugar reemplaza hojas de cálculo y sistemas sueltos."],
  ["Decisiones a tiempo", "Alertas con motivo y siguiente paso, antes de que el problema crezca."],
  ["Crece con su empresa", "Active aplicaciones por área cuando su empresa las necesite."],
];

export function BeforeAfter() {
  const [joined, setJoined] = useState(false);
  return (
    <div className={`${s.body} ${s.problem}`} data-joined={joined ? "" : undefined}>
      <div className={s.before}>
        <div className="flex items-center justify-between gap-3">
          <p className={s.small} style={{ color: "#6b6880" }}>{joined ? "Ahora, en un solo lugar" : "Antes"}</p>
          <button type="button" className={s.toggle} onClick={() => setJoined((v) => !v)} aria-pressed={joined}>
            {joined ? "↺ Ver antes" : "Unificar con Workezt →"}
          </button>
        </div>
        <ul className={s.chips} aria-label="Herramientas sueltas">
          {CHIPS.map(([label, left, top, rot], i) => (
            <li key={label} className={s.chip}
              style={{ left, top, ["--rot" as string]: `${rot}deg`, ["--d" as string]: `${i * 0.35}s`, transitionDelay: `${i * 40}ms` }}>
              {label}
            </li>
          ))}
          <li className={s.chipsJoined} aria-hidden={!joined}>
            <img src="/brand/workezt-app-icon.png" alt="" />
            <span>Un dato, un lugar, sin copias.</span>
          </li>
        </ul>
        <p className={s.beforeNote}>Información dispersa, datos copiados y reportes que llegan tarde.</p>
      </div>
      <span className={s.arrow} aria-hidden="true">→</span>
      <div className={s.with}>
        <div className={s.withHead}>
          <img src="/brand/workezt-app-icon.png" alt="" />
          <p className={s.small}>Con Workezt</p>
        </div>
        {BENEFITS.map(([t, d], i) => (
          <div key={t} className={s.benefit} data-reveal style={{ transitionDelay: `${150 + i * 120}ms` }}>
            <b>0{i + 1}</b>
            <div><h3>{t}</h3><p>{d}</p></div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ───────── Explorador de las seis áreas (diapositivas 12 a 17) ───────── */
type App = [icon: string, name: string, text: string];
const AREAS: Record<string, { tagline: string; text: string; apps: App[] }> = {
  administracion: { tagline: "La base de la empresa.", text: "Personas, tareas y la configuración de Workezt para su empresa, sin tocar código.", apps: [
    ["calendar", "Calendario", "Agenda del equipo por semana, mes o lista."], ["tasks", "Tareas", "Pendientes asignados, abiertos y completados."],
    ["hr", "Talento humano", "Plantilla, solicitudes, ausencias y nómina."], ["employee_portal", "Mi portal", "El espacio de cada colaborador: ausencias, horas extras y solicitudes."],
    ["surveys", "Encuestas", "Clima laboral, retroalimentación 360 y satisfacción de clientes."], ["appraisals", "Evaluaciones", "Evaluaciones de desempeño del equipo."],
    ["automations", "Automatizaciones", "Reglas: cuando pasa algo y se cumple una condición, Workezt actúa."], ["studio", "Builder", "Objetos, campos, workflows y plantillas sin modificar código."],
    ["import", "Importar", "Datos desde CSV o Excel, con mapeo y validación completa."], ["apps", "Aplicaciones", "Active solo las apps que usa la empresa."],
    ["settings", "Ajustes", "Empresa, apariencia, usuarios, roles, API y auditoría."],
  ] },
  operaciones: { tagline: "Del producto a la entrega.", text: "Todo lo que mueve producto: catálogo, existencias, compras, planta, equipos y entregas.", apps: [
    ["products", "Productos", "Catálogo, combos, variantes y alertas de mínimos."], ["inventory", "Inventario", "Existencias por almacén, transferencias y reabastecimiento."],
    ["purchasing", "Compras", "Requisiciones, cotizaciones, órdenes de compra y proveedores."], ["manufacturing", "Manufactura", "Órdenes de producción, listas de materiales, inyección, ensamble y moldes."],
    ["maintenance", "Mantenimiento", "Órdenes, equipos, repuestos e historial de intervenciones."], ["logistics", "Logística", "Rutas, vehículos, conductores, costos y novedades de entrega."],
  ] },
  comercial: { tagline: "Clientes, ventas y canales.", text: "Del primer contacto a la venta: atraer, vender y atender a cada cliente.", apps: [
    ["crm", "CRM", "Clientes y oportunidades por etapa."], ["sales", "Ventas", "Cotizaciones, pedidos, por facturar, lealtad y promociones."],
    ["campaigns", "Campañas", "Inversión, leads y ROAS por campaña, con calendario y métricas."], ["pos", "Punto de venta", "Cajas y turnos; cada venta descuenta inventario y se contabiliza sola."],
    ["helpdesk", "Soporte al cliente", "Tickets con prioridad, responsable y tiempo límite."], ["website", "Sitio web", "Solicitudes del formulario web que pasan al CRM."],
    ["flipper", "Flipper", "Cotizador de capacidades: clientes, marcas y escenarios."],
  ] },
  gerencia: { tagline: "Visión y decisiones a tiempo.", text: "Lo que la dirección necesita ver, preguntar y aprobar, en un solo lugar.", apps: [
    ["dashboard", "Tableros", "Mi día: alertas, aprobaciones y tareas según el rol."], ["ask", "Ask Workezt", "Preguntas en lenguaje natural sobre los datos de la empresa."],
    ["approvals", "Aprobaciones", "Operaciones que esperan visto bueno antes de continuar."], ["radar", "Radar", "10 detectores: stock bajo, facturas vencidas, compras atrasadas y más."],
    ["analytics", "Analytics", "Indicadores sobre las apps activas y los permisos de cada rol."],
  ] },
  finanzas: { tagline: "Lo que entra, sale y viene.", text: "Cómo va el mes, con datos que llegan solos desde facturas, compras, nómina y ventas.", apps: [
    ["finance", "Finanzas", "Gastos, ingresos, presupuesto y rentabilidad del mes."],
    ["accounting", "Contabilidad", "Partida doble automática: cada documento genera su asiento. Conciliación bancaria y estados financieros."],
    ["invoicing", "Facturación", "Facturas de cliente desde los pedidos de venta, proveedores y pagos."],
  ] },
  calidad: { tagline: "Calidad y conocimiento.", text: "Que los errores no se repitan y que el conocimiento de la empresa no dependa de una sola persona.", apps: [
    ["quality", "Calidad", "No conformidades: registro, seguimiento y cierre."],
    ["knowledge", "Conocimiento", "Procedimientos, políticas y manuales con versiones, dueños y aprobaciones."],
    ["sonar", "Sonar", "Sesiones que convierten conocimiento en hallazgos, decisiones, acciones y riesgos."],
  ] },
};

export function AreaExplorer() {
  const [key, setKey] = useState<string>(CATEGORIES[0].key);
  const i = CATEGORIES.findIndex((c) => c.key === key);
  const cat = CATEGORIES[i];
  const area = AREAS[key];
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const next = CATEGORIES[(i + (e.key === "ArrowRight" ? 1 : CATEGORIES.length - 1)) % CATEGORIES.length];
    setKey(next.key);
    document.getElementById(`wz-tab-${next.key}`)?.focus();
  };
  return (
    <div className={`${s.body} ${s.explorer}`} style={{ ["--area" as string]: cat.palette.base, ["--area-dark" as string]: cat.palette.dark }}>
      <div role="tablist" aria-label="Áreas de Workezt" className={s.tabs} onKeyDown={onKey}>
        {CATEGORIES.map((c) => (
          <button key={c.key} id={`wz-tab-${c.key}`} role="tab" type="button" aria-selected={c.key === key} aria-controls="wz-area-panel"
            tabIndex={c.key === key ? 0 : -1} onClick={() => setKey(c.key)} className={s.tab}>
            <AppIcon name={c.icon} size={36} pack="area" palette={c.palette} />
            <span>{c.name}</span>
            <small>{AREAS[c.key].apps.length}</small>
          </button>
        ))}
      </div>
      <div id="wz-area-panel" role="tabpanel" aria-labelledby={`wz-tab-${key}`} className={s.panel} key={key}>
        <div className={s.panelSide}>
          <p className={s.small}>Área {String(i + 1).padStart(2, "0")} de 06</p>
          <AppIcon name={cat.icon} size={72} pack="area" palette={cat.palette} />
          <h3>{cat.name}</h3>
          <p className={s.panelTag}>{area.tagline}</p>
          <p className={s.panelText}>{area.text}</p>
          <p className={s.small} style={{ marginTop: "auto", paddingTop: 18, borderTop: "1px solid rgba(255,255,255,.25)" }}>{area.apps.length} aplicaciones</p>
        </div>
        <ul className={s.panelApps}>
          {area.apps.map(([icon, name, text], k) => (
            <li key={name} style={{ animationDelay: `${k * 45}ms` }}>
              <AppIcon name={icon} size={40} pack="area" palette={cat.palette} />
              <div><strong>{name}</strong><p>{text}</p></div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/* ───────── Orden de producción: cinco pasos clicables (diapositiva 18) ───────── */
const STEPS = [
  ["Planificación", "Producto, cantidad y fecha.", "Qué producir y cuándo."],
  ["Preparación", "Materiales, equipo y molde.", "Si la orden puede iniciar."],
  ["Ejecución", "Avance, consumos y tiempos.", "Qué revisar durante el proceso."],
  ["Verificación", "Calidad, rechazos y reprocesos.", "Qué puede liberarse."],
  ["Cierre", "Producto obtenido y costo real.", "Qué mejorar en la siguiente orden."],
];

export function ProductionSteps() {
  const [step, setStep] = useState(0);
  const [ref, seen] = useInView<HTMLDivElement>();
  const [auto, setAuto] = useState(true);
  const still = useReducedMotion();
  useEffect(() => {
    if (!seen || !auto || still) return;
    const t = setInterval(() => setStep((v) => (v + 1) % STEPS.length), 3200);
    return () => clearInterval(t);
  }, [seen, auto, still]);
  const [name, info, decision] = STEPS[step];
  return (
    <div ref={ref} className={`${s.body} ${s.steps}`}>
      <ol className={s.stepRail}>
        {STEPS.map(([n], k) => (
          <li key={n}>
            <button type="button" onClick={() => { setStep(k); setAuto(false); }} aria-current={k === step ? "step" : undefined}
              data-done={k < step ? "" : undefined} className={s.stepBtn}>
              <b>{String(k + 1).padStart(2, "0")}</b><span>{n}</span>
            </button>
          </li>
        ))}
      </ol>
      <span className={s.stepTrack} aria-hidden="true"><span style={{ width: `${(step / (STEPS.length - 1)) * 100}%` }} /></span>
      <div className={s.stepCard} key={step} aria-live="polite">
        <p className={s.small} style={{ color: "#7444ee" }}>Paso {String(step + 1).padStart(2, "0")} · {name}</p>
        <div className={s.stepCols}>
          <div><p className={s.small}>Información que conecta</p><p className={s.stepBig}>{info}</p></div>
          <div><p className={s.small}>Decisión que apoya</p><p className={s.stepBig}>{decision}</p></div>
        </div>
      </div>
    </div>
  );
}

/* ───────── Radar en vivo (demostración) ───────── */
const ALERTS: [sev: "Crítica" | "Alta" | "Media", text: string, app: string][] = [
  ["Alta", "Stock bajo el mínimo: válvula de seguridad 2\"", "Inventario"],
  ["Crítica", "Factura vencida hace 40 días", "Facturación"],
  ["Media", "Oportunidad sin actividad hace 21 días", "CRM"],
  ["Alta", "Orden de compra atrasada 5 días", "Compras"],
  ["Media", "Producción retrasada frente a la fecha prometida", "Manufactura"],
  ["Alta", "No conformidad repetida en el mismo proceso", "Calidad"],
  ["Media", "Reabastecimiento manual pendiente", "Inventario"],
];

export function RadarDemo() {
  const [ref, seen] = useInView<HTMLDivElement>();
  const [count, setCount] = useState(3);
  const still = useReducedMotion();
  useEffect(() => {
    if (!seen || still) return;
    const t = setInterval(() => setCount((c) => (c >= ALERTS.length + 2 ? 3 : c + 1)), 1600);
    return () => clearInterval(t);
  }, [seen, still]);
  const shown = ALERTS.slice(0, still ? ALERTS.length : Math.min(count, ALERTS.length)).reverse();
  const by = (sev: string) => shown.filter((a) => a[0] === sev).length;
  return (
    <div ref={ref} className={s.radar} aria-label="Demostración de Workezt Radar">
      <div className={s.radarHead}>
        <span className={s.radarPing} aria-hidden="true"><img src="/brand/workezt-mark.png" alt="" /></span>
        <div><strong>Workezt Radar</strong><p>10 detectores activos · escaneando…</p></div>
        <span className={s.demo}>Demostración</span>
      </div>
      <div className={s.radarStats}>
        {(["Crítica", "Alta", "Media"] as const).map((sev) => <div key={sev} data-sev={sev}><small>{sev}s</small><b>{by(sev)}</b></div>)}
      </div>
      <ul className={s.radarFeed} aria-live="off">
        {shown.slice(0, 4).map(([sev, text, app]) => (
          <li key={text} data-sev={sev}><span>{sev}</span><p>{text}</p><small>{app}</small></li>
        ))}
      </ul>
    </div>
  );
}

/* ───────── Escenario propuesto (diapositiva 21) ───────── */
const SCENARIO = [
  ["Marketing y CRM", "Relacionar demanda con pedidos y oportunidades.", "campaigns"],
  ["Inventario y planta", "Revisar existencias, materiales y capacidad.", "inventory"],
  ["Dirección y equipos", "Evaluar opciones y asignar responsables.", "approvals"],
  ["Seguimiento", "Medir entrega, costo y resultado comercial.", "analytics"],
];

export function Scenario() {
  const [ref, seen] = useInView<HTMLDivElement>();
  const [tick, setStep] = useState(-1);
  const still = useReducedMotion();
  useEffect(() => {
    if (!seen || still) return;
    let k = -1;
    const t = setInterval(() => { k = k >= SCENARIO.length + 1 ? -1 : k + 1; setStep(Math.min(k, SCENARIO.length - 1)); }, 1100);
    return () => clearInterval(t);
  }, [seen, still]);
  const step = still ? SCENARIO.length - 1 : tick;
  return (
    <div ref={ref} className={`${s.body} ${s.scenario}`}>
      <div className={s.signal} data-on={step >= 0 ? "" : undefined}>
        <span className={s.signalDot} aria-hidden="true" />
        <p className={s.small}>Señal comercial</p>
        <strong>Una campaña aumenta la demanda de un producto.</strong>
      </div>
      <ol className={s.flow}>
        {SCENARIO.map(([t, d, icon], k) => (
          <li key={t} data-on={k <= step ? "" : undefined}>
            <b>{String(k + 1).padStart(2, "0")}</b>
            <AppIcon name={icon} size={44} pack="area" palette={CATEGORIES[3].palette} />
            <h3>{t}</h3>
            <p>{d}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
