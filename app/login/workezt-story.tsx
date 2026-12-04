/* eslint-disable @next/next/no-img-element -- logos y piezas gráficas estáticas de la presentación */
import Image from "next/image";
import type { ReactNode } from "react";
import { AppIcon } from "@/components/app-icons";
import { CATEGORIES } from "@/lib/launcher-categories";
import s from "./workezt-story.module.css";

/**
 * Qué es Workezt: la presentación corporativa debajo del login, con el mismo estilo de las diapositivas.
 * Se llega con la flecha del primer pantallazo (#que-es-workezt).
 */

type Tone = "light" | "white" | "navy" | "violet";
const TOTAL = 9;
const toneClass = { light: s.light, white: s.white, navy: s.navy, violet: s.violetBg };

function Slide({ tone, chapter, page, children, id, labelledBy, decoration }: {
  tone: Tone; chapter: string; page: number; children: ReactNode; id?: string; labelledBy: string; decoration?: ReactNode;
}) {
  const dark = tone === "navy" || tone === "violet";
  return (
    <section id={id} aria-labelledby={labelledBy} className={`${s.slide} ${toneClass[tone]}`}>
      {decoration}
      <div className={s.inner}>
        <header className={s.head}>
          <img src={dark ? "/brand/workezt-logo-light.png" : "/brand/workezt-logo.png"} alt="Workezt" className={`${s.logo} ${tone === "violet" ? s.logoWhite : ""}`} />
          <span>{chapter}</span>
          <span className="hidden sm:inline">Presentación corporativa — 2026</span>
        </header>
        {children}
        <footer className={s.foot}>
          <span>Workezt by OR-K</span>
          <span>{String(page).padStart(2, "0")} / {String(TOTAL).padStart(2, "0")}</span>
        </footer>
      </div>
    </section>
  );
}

function Title({ id, eyebrow, strong, light, desc }: { id: string; eyebrow: string; strong: string; light: string; desc?: string }) {
  return (
    <div className={desc ? s.titleRow : undefined}>
      <div>
        <p className={s.eyebrow}>{eyebrow}</p>
        <h2 id={id} className={s.title}>{strong}<span>{light}</span></h2>
      </div>
      {desc && <p className={`${s.desc} md:mt-16`}>{desc}</p>}
    </div>
  );
}

const CHIPS: [string, string, string, number][] = [
  ["Hoja de cálculo", "2%", "0%", 2], ["Correo", "56%", "6%", -3], ["Chat del equipo", "10%", "27%", -2], ["Carpetas", "62%", "34%", 4],
  ["Facturador", "0%", "58%", -4], ["Inventario en papel", "34%", "68%", 3], ["Notas sueltas", "62%", "90%", -2],
];

const BENEFITS = [
  ["Menos herramientas", "Un solo lugar reemplaza hojas de cálculo y sistemas sueltos."],
  ["Decisiones a tiempo", "Alertas con motivo y siguiente paso, antes de que el problema crezca."],
  ["Crece con su empresa", "Active aplicaciones por área cuando su empresa las necesite."],
];

const PEOPLE = [
  { name: "Lucía, 52", role: "Gerente general", company: "Distribución · 80 personas · Medellín", quote: "Quiero ver cómo va la empresa sin pedirle un informe a cada área.", answer: "Tableros por área y alertas con motivo en un solo lugar." },
  { name: "Andrés, 44", role: "Director administrativo y financiero", company: "Manufactura de plásticos · 150 personas · Bogotá", quote: "Cerrar el mes no debería tomar dos semanas.", answer: "Facturación, compras y contabilidad conectadas, con cifras confiables." },
  { name: "Valentina, 28", role: "Ejecutiva comercial", company: "Servicios B2B · 40 personas · Cali", quote: "Necesito cotizar y saber si hay inventario desde el celular.", answer: "CRM, ventas e inventario en el mismo lugar, también en el celular." },
];

const BOSS = [
  ["B", "Business", "El negocio como punto de partida.", "#7444ee"],
  ["O", "Operations", "Los procesos de toda la empresa.", "#c4b5fd"],
  ["S", "Smart", "Inteligencia aplicada a las decisiones.", "#7444ee"],
  ["S", "System", "Una operación conectada.", "#c4b5fd"],
];

const VERSUS = [
  ["Frente a los ERP globales", "Se implementa en semanas, no en años."],
  ["Frente a las hojas de cálculo", "Un dato, un lugar, sin copias."],
  ["Frente al software a medida", "Mejora cada mes sin depender de un proveedor."],
];

/** Descripción y apps de cada área, en el orden de CATEGORIES (lib/launcher-categories). */
const AREA_INFO: Record<string, [string, string]> = {
  administracion: ["La base de la empresa: personas, tareas y configuración.", "Calendario · Tareas · Talento humano · Mi portal · Encuestas · Evaluaciones · Automatizaciones · Builder · Importar · Aplicaciones · Ajustes"],
  operaciones: ["Del producto a la entrega: inventario, compras y planta.", "Productos · Inventario · Compras · Manufactura · Mantenimiento · Logística"],
  comercial: ["Clientes, ventas y canales para generar demanda.", "CRM · Ventas · Punto de venta · Soporte al cliente · Campañas · Sitio web · Flipper"],
  gerencia: ["Visión del negocio y decisiones a tiempo.", "Tableros · Ask Workezt · Aprobaciones · Radar · Analytics"],
  finanzas: ["Facturación, contabilidad y finanzas conectadas.", "Finanzas · Contabilidad · Facturación"],
  calidad: ["Control de calidad y conocimiento de la empresa.", "Calidad · Conocimiento · Sonar"],
};

const INTEL = [
  ["radar", "Detectar", "Faltantes, retrasos o desviaciones de costo que requieren atención."],
  ["analytics", "Anticipar", "Riesgos de entrega y necesidades de recursos a partir del historial."],
  ["ask", "Recomendar", "Prioridades y opciones con su fundamento y posibles efectos."],
  ["automations", "Actuar", "Preparar tareas y activar flujos bajo permisos y aprobaciones."],
];
const GERENCIA = CATEGORIES.find((c) => c.key === "gerencia")!.palette;

const UTS = [
  ["U", "01 Entender el trabajo", "Understand", "Entender", "Proceso, datos y sistemas.", "Prioridad y línea base."],
  ["T", "02 Construir el sistema", "Transform", "Implementar", "Alcance y piloto acordados.", "Pruebas con los equipos."],
  ["S", "03 Extender con evidencia", "Scale", "Evolucionar", "Resultados y adopción.", "Expansión por etapas."],
];

export function WorkeztStory() {
  return (
    <div id="que-es-workezt" className={s.story}>
      {/* 01.1 El problema */}
      <Slide tone="white" chapter="(01) Contexto" page={1} labelledBy="wz-problema">
        <Title id="wz-problema" eyebrow="01.1 El problema" strong="Toda su empresa" light="en una sola plataforma."
          desc="Inventario, facturación, ventas y finanzas conectados, con una inteligencia que explica sus recomendaciones." />
        <div className={`${s.body} ${s.problem}`}>
          <div className={s.before}>
            <p className={s.small} style={{ color: "#6b6880" }}>Antes</p>
            <ul className={s.chips} aria-label="Herramientas sueltas">
              {CHIPS.map(([label, left, top, rot]) => (
                <li key={label} className={s.chip} style={{ left, top, transform: `rotate(${rot}deg)` }}>{label}</li>
              ))}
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
              <div key={t} className={s.benefit}>
                <b>0{i + 1}</b>
                <div><h3>{t}</h3><p>{d}</p></div>
              </div>
            ))}
          </div>
        </div>
      </Slide>

      {/* 01.2 Para quién */}
      <Slide tone="light" chapter="(01) Contexto" page={2} labelledBy="wz-quien">
        <Title id="wz-quien" eyebrow="01.2 Para quién" strong="Hecho para quienes" light="dirigen la operación."
          desc="Tres perfiles representativos de nuestros clientes: empresas medianas de Latinoamérica." />
        <ul className={`${s.body} ${s.people}`}>
          {PEOPLE.map((p, i) => (
            <li key={p.name} className={s.person}>
              <Image src={`/brand/workezt-persona-${i + 1}.jpg`} alt="" width={664} height={340} sizes="(min-width: 900px) 380px, 100vw" />
              <div className={s.personBody}>
                <h3>{p.name}</h3>
                <p className={s.role}>{p.role}</p>
                <p className={s.company}>{p.company}</p>
                <p className={s.quote}>«{p.quote}»</p>
                <div className={s.answerSpacer} />
                <p className={s.answer}><img src="/brand/workezt-mark.png" alt="" />{p.answer}</p>
              </div>
            </li>
          ))}
        </ul>
      </Slide>

      {/* 02.1 BOSS */}
      <Slide tone="navy" chapter="(02) Categoría" page={3} labelledBy="wz-boss">
        <Title id="wz-boss" eyebrow="02.1 La categoría BOSS" strong="La categoría" light="BOSS." />
        <ul className={`${s.body} ${s.boss}`}>
          {BOSS.map(([letter, word, text, color], i) => (
            <li key={i} className={s.bossItem}>
              <span className={s.letter} style={{ color }} aria-hidden="true">{letter}</span>
              <h3>{word}</h3>
              <p>{text}</p>
            </li>
          ))}
        </ul>
        <div className={s.bossFoot}>
          <strong>Business Operations Smart System</strong>
          <span className={s.small}>Categoría conceptual propuesta por OR-K</span>
        </div>
      </Slide>

      {/* 02.3 Posicionamiento */}
      <Slide tone="white" chapter="(02) Categoría" page={4} labelledBy="wz-latam">
        <Title id="wz-latam" eyebrow="02.3 Posicionamiento" strong="Simple y hecho" light="para Latinoamérica."
          desc="La potencia de un ERP con la simplicidad de una app, pensado para empresas medianas latinoamericanas." />
        <div className={`${s.body} ${s.position}`}>
          <div className={s.quad} role="img" aria-label="Workezt: simple y hecho para Latinoamérica. Las hojas de cálculo son simples pero genéricas, los ERP globales complejos y genéricos, el software a medida complejo.">
            <div className={s.quadOurs}><span className={s.small}>Nuestro lugar</span><img src="/brand/workezt-logo.png" alt="" /></div>
            <span className={s.axisV} /><span className={s.axisH} />
            <span className={s.axisLabel} style={{ left: "calc(50% + 10px)", top: 16 }}>Hecho para LATAM</span>
            <span className={s.axisLabel} style={{ left: "calc(50% + 10px)", bottom: 14 }}>Genérico</span>
            <span className={s.axisLabel} style={{ left: 22, top: "calc(50% + 8px)" }}>Simple</span>
            <span className={s.axisLabel} style={{ right: 22, top: "calc(50% + 8px)" }}>Complejo</span>
            <span className={s.dot} style={{ left: "60%", top: "28%" }}>Software a medida</span>
            <span className={s.dot} style={{ left: "62%", top: "66%" }}>ERP globales</span>
            <span className={s.dot} style={{ left: "10%", top: "74%" }}>Hojas de cálculo</span>
          </div>
          <div className={s.versus}>
            {VERSUS.map(([k, v]) => <div key={k}><p className={s.small} style={{ color: "#6b6880" }}>{k}</p><p>{v}</p></div>)}
          </div>
        </div>
      </Slide>

      {/* 03.1 Aplicaciones */}
      <Slide tone="navy" chapter="(03) Plataforma" page={5} labelledBy="wz-apps">
        <div className={`${s.platform} mt-2`}>
          <div>
            <Title id="wz-apps" eyebrow="03.1 Aplicaciones" strong="Todas las áreas," light="en un solo lugar." />
            <p className={s.desc}>Cada familia de color agrupa sus aplicaciones.</p>
            <div className={s.areaGrid}>
              {CATEGORIES.map((c) => (
                <figure key={c.key}>
                  <AppIcon name={c.icon} size={64} pack="area" palette={c.palette} />
                  <figcaption>{c.key === "calidad" ? "Calidad" : c.name}</figcaption>
                </figure>
              ))}
            </div>
          </div>
          <figure className="md:mt-16">
            <Image src="/brand/workezt-app-home.jpg" alt="Pantalla de inicio de Workezt con las seis áreas"
              width={1500} height={843} sizes="(min-width: 900px) 720px, 100vw" className={s.shot} />
            <figcaption className={s.caption}>Captura real de Workezt · Empresa demo</figcaption>
          </figure>
        </div>
      </Slide>

      {/* 03.2 Seis áreas */}
      <Slide tone="white" chapter="(03) Plataforma" page={6} labelledBy="wz-areas">
        <Title id="wz-areas" eyebrow="03.2 Las seis áreas" strong="Seis áreas," light="una sola plataforma."
          desc="Cada área agrupa sus aplicaciones con un color de familia. La empresa activa solo las que necesita." />
        <ul className={`${s.body} ${s.areas}`}>
          {CATEGORIES.map((c) => {
            const [text, apps] = AREA_INFO[c.key];
            return (
              <li key={c.key} className={s.area}>
                <div className={s.areaHead}>
                  <AppIcon name={c.icon} size={52} pack="area" palette={c.palette} />
                  <div>
                    <h3>{c.name}</h3>
                    <p style={{ color: c.palette.base }}>{apps.split(" · ").length} aplicaciones</p>
                  </div>
                </div>
                <p className={s.areaText}>{text}</p>
                <p className={s.areaApps}>{apps}</p>
              </li>
            );
          })}
        </ul>
      </Slide>

      {/* 05.1 Inteligencia */}
      <Slide tone="violet" chapter="(05) Inteligencia" page={7} labelledBy="wz-ia"
        decoration={<img src="/brand/workezt-mark.png" alt="" aria-hidden="true" className={s.shape} style={{ filter: "brightness(.42) saturate(1.3)" }} />}>
        <Title id="wz-ia" eyebrow="05.1 Inteligencia" strong="Inteligencia aplicada" light="a la operación." />
        <p className={s.desc}>Capacidades objetivo de Workezt, construidas sobre datos y reglas del negocio.</p>
        <ol className={`${s.body} ${s.intel}`}>
          {INTEL.map(([icon, t, d], i) => (
            <li key={t} className={s.intelCard}>
              <b>0{i + 1}</b>
              <AppIcon name={icon} size={56} pack="area" palette={icon === "automations" ? CATEGORIES[0].palette : GERENCIA} />
              <h3>{t}</h3>
              <p>{d}</p>
            </li>
          ))}
        </ol>
      </Slide>

      {/* 06 Implementación */}
      <section aria-labelledby="wz-uts" className={`${s.slide} ${s.uts}`}>
        <div className={s.utsCols} aria-hidden="true"><span /><span /><span /></div>
        <div className={s.inner}>
          <header className={s.head} style={{ borderColor: "rgba(255,255,255,.12)" }}>
            <img src="/brand/workezt-logo-light.png" alt="Workezt" className={`${s.logo} ${s.logoWhite}`} />
            <span>(06) Implementación</span>
            <span className="hidden sm:inline">Presentación corporativa — 2026</span>
          </header>
          <h2 id="wz-uts" className={s.title} style={{ fontSize: "clamp(30px, 3.6vw, 44px)", marginTop: 36 }}>Cómo lo construimos con su empresa.</h2>
          <p className="mt-3 text-[15px] font-medium">OR-K aplica UTS para convertir la visión en una solución útil para la operación.</p>
          <ol className={s.utsGrid}>
            {UTS.map(([letter, step, word, verb, a, b]) => (
              <li key={word} className={s.utsItem}>
                <span className={s.utsBig} aria-hidden="true">{letter}</span>
                <p className={s.small} style={{ marginTop: 18, opacity: .8 }}>{step}</p>
                <h3>{word}</h3>
                <h4>{verb}</h4>
                <p>{a}<br />{b}</p>
              </li>
            ))}
          </ol>
          <p className={s.note}>Producto en desarrollo y consolidación. Alcance y disponibilidad sujetos a validación.</p>
          <footer className={s.foot}>
            <span>Workezt by OR-K</span>
            <span>08 / {String(TOTAL).padStart(2, "0")}</span>
          </footer>
        </div>
      </section>

      {/* Cierre */}
      <section aria-labelledby="wz-cierre" className={s.closing}>
        <div className={s.closingText}>
          <img src="/brand/workezt-logo-light.png" alt="Workezt" className={s.logoWhite} style={{ height: 44, width: "auto", alignSelf: "flex-start" }} />
          <h2 id="wz-cierre">Su empresa.<span>Una operación conectada.</span></h2>
          <p>El primer paso: elegir un proceso y definir qué queremos mejorar.</p>
          <a href="#ingresar" className={s.cta}>Ingresar a Workezt ↑</a>
          <div className={s.closingFoot} style={{ marginTop: 56 }}>
            <img src="/brand/ork-logo-white.png" alt="OR-K" />
            <span>Understand · Transform · Scale</span>
          </div>
        </div>
        <div className={s.closingPhoto}>
          <Image src="/brand/workezt-equipo.jpg" alt="Equipo de Workezt" fill sizes="(min-width: 900px) 45vw, 100vw" />
        </div>
      </section>
    </div>
  );
}
