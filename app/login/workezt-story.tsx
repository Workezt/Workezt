/* eslint-disable @next/next/no-img-element -- logos y piezas gráficas estáticas de la presentación */
import Image from "next/image";
import type { ReactNode } from "react";
import { AppIcon } from "@/components/app-icons";
import { CATEGORIES } from "@/lib/launcher-categories";
import s from "./workezt-story.module.css";
import { AreaExplorer, BeforeAfter, CountUp, ProductionSteps, RadarDemo, RevealOnScroll, StoryNav } from "./story-client";

/**
 * Qué es Workezt, debajo del login: ocho preguntas de cliente, una idea por pantalla,
 * con los colores y la tipografía de la presentación corporativa.
 * Se llega con la flecha del primer pantallazo (#que-es-workezt).
 */

type Tone = "light" | "white" | "navy" | "violet";
const toneClass = { light: s.light, white: s.white, navy: s.navy, violet: s.violetBg };

function Slide({ tone, children, labelledBy, decoration }: { tone: Tone; children: ReactNode; labelledBy: string; decoration?: ReactNode }) {
  return (
    <section aria-labelledby={labelledBy} className={`${s.slide} ${toneClass[tone]}`}>
      {decoration}
      <div className={s.inner}>{children}</div>
    </section>
  );
}

function Title({ id, eyebrow, strong, light, desc }: { id: string; eyebrow: string; strong: string; light: string; desc?: string }) {
  return (
    <div className={desc ? s.titleRow : undefined} data-reveal>
      <div>
        <p className={s.eyebrow}>{eyebrow}</p>
        <h2 id={id} className={s.title}>{strong}<span>{light}</span></h2>
      </div>
      {desc && <p className={`${s.desc} md:mt-16`}>{desc}</p>}
    </div>
  );
}

const PEOPLE = [
  { name: "Lucía, 52", role: "Gerente general", company: "Distribución · 80 personas · Medellín", quote: "Quiero ver cómo va la empresa sin pedirle un informe a cada área.", answer: "Tableros por área y alertas con motivo en un solo lugar." },
  { name: "Andrés, 44", role: "Director administrativo y financiero", company: "Manufactura de plásticos · 150 personas · Bogotá", quote: "Cerrar el mes no debería tomar dos semanas.", answer: "Facturación, compras y contabilidad conectadas, con cifras confiables." },
  { name: "Valentina, 28", role: "Ejecutiva comercial", company: "Servicios B2B · 40 personas · Cali", quote: "Necesito cotizar y saber si hay inventario desde el celular.", answer: "CRM, ventas e inventario en el mismo lugar, también en el celular." },
];

const VERSUS = [
  ["Hojas de cálculo", "Copias distintas del mismo dato.", "Un dato, un lugar, sin copias."],
  ["ERP globales", "Proyectos de implementación que toman años.", "Se implementa en semanas."],
  ["Software a medida", "Cada cambio depende de un proveedor.", "Mejora cada mes."],
];

const INTEL = [
  ["radar", "Detecta", "Ve lo que falta, lo que se atrasa y lo que cuesta de más."],
  ["analytics", "Anticipa", "Usa el historial para ver riesgos antes de que lleguen."],
  ["ask", "Recomienda", "Le dice qué hacer primero y por qué."],
  ["automations", "Actúa", "Prepara las tareas. Usted aprueba."],
];
const GERENCIA = CATEGORIES.find((c) => c.key === "gerencia")!.palette;

const START = [
  ["1", "Entendemos", "Vemos cómo trabaja su empresa y elegimos qué mejorar primero."],
  ["2", "Construimos", "Configuramos Workezt y lo probamos con su equipo."],
  ["3", "Crecemos", "Medimos resultados y sumamos más áreas, paso a paso."],
];

export function WorkeztStory() {
  return (
    <div id="que-es-workezt" className={s.story}>
      <StoryNav />
      <RevealOnScroll />
      <Slide tone="white" labelledBy="wz-que">
        <Title id="wz-que" eyebrow="¿Qué es Workezt?" strong="Toda su empresa" light="en una sola plataforma."
          desc="Ventas, inventario, facturas y finanzas en el mismo lugar, en vez de muchos programas sueltos." />
        <BeforeAfter />
      </Slide>

      <Slide tone="light" labelledBy="wz-quien">
        <Title id="wz-quien" eyebrow="¿Para quién es?" strong="Para quienes hacen" light="que la empresa funcione."
          desc="Pensado para empresas medianas de Latinoamérica. Estos son tres ejemplos." />
        <ul className={`${s.body} ${s.people}`}>
          {PEOPLE.map((p, i) => (
            <li key={p.name} className={s.person} data-reveal style={{ transitionDelay: `${i * 110}ms` }}>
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

      <Slide tone="navy" labelledBy="wz-ve">
        <Title id="wz-ve" eyebrow="¿Cómo se ve?" strong="Entre, elija un área" light="y empiece a trabajar."
          desc="Cada área tiene su color. Así siempre sabe dónde está." />
        <figure className={s.body} data-reveal>
          <Image src="/brand/workezt-app-home.jpg" alt="Pantalla de inicio de Workezt con las seis áreas"
            width={1500} height={843} sizes="(min-width: 900px) 900px, 100vw" className={s.shot} />
          <figcaption className={s.caption}>Pantalla real de Workezt, con una empresa de ejemplo</figcaption>
        </figure>
      </Slide>

      <Slide tone="white" labelledBy="wz-incluye">
        <Title id="wz-incluye" eyebrow="¿Qué incluye?" strong="Seis áreas." light="Use solo las que necesita."
          desc="Toque un área para ver qué trae." />
        <AreaExplorer />
        <div className={s.stats}>
          <CountUp to={6} label="áreas" />
          <CountUp to={35} label="aplicaciones" />
          <CountUp to={1} label="sola plataforma" />
        </div>
      </Slide>

      <Slide tone="light" labelledBy="wz-ejemplo">
        <Title id="wz-ejemplo" eyebrow="¿Cómo funciona?" strong="Un ejemplo:" light="fabricar un producto."
          desc="Todo queda conectado, del plan al costo final. Toque cada paso." />
        <ProductionSteps />
      </Slide>

      <Slide tone="violet" labelledBy="wz-alertas"
        decoration={<img src="/brand/workezt-mark.png" alt="" aria-hidden="true" className={s.shape} style={{ filter: "brightness(.42) saturate(1.3)" }} />}>
        <div className={s.intelTop}>
          <div>
            <Title id="wz-alertas" eyebrow="¿En qué me ayuda?" strong="Le avisa a tiempo" light="y le dice por qué." />
            <p className={s.desc}>Workezt Radar revisa su operación y le muestra primero lo que necesita atención.</p>
          </div>
          <RadarDemo />
        </div>
        <ol className={`${s.body} ${s.intel}`}>
          {INTEL.map(([icon, t, d], i) => (
            <li key={t} className={s.intelCard} data-reveal style={{ transitionDelay: `${i * 110}ms` }}>
              <AppIcon name={icon} size={48} pack="area" palette={GERENCIA} />
              <div><h3>{t}</h3><p>{d}</p></div>
            </li>
          ))}
        </ol>
        <p className={s.note}>Hacia allá construimos Workezt: algunas de estas capacidades están en desarrollo.</p>
      </Slide>

      <Slide tone="white" labelledBy="wz-porque">
        <Title id="wz-porque" eyebrow="¿Por qué Workezt?" strong="Potente como un ERP," light="simple como una app."
          desc="Un ERP es el programa que reúne toda la gestión de una empresa." />
        <ul className={`${s.body} ${s.versus}`}>
          {VERSUS.map(([name, other, ours], i) => (
            <li key={name} data-reveal style={{ transitionDelay: `${i * 120}ms` }}>
              <div className={s.versusOther}><h3>{name}</h3><p>{other}</p></div>
              <div className={s.versusOurs}><img src="/brand/workezt-logo-light.png" alt="Workezt" className={s.logo} /><p>{ours}</p></div>
            </li>
          ))}
        </ul>
      </Slide>

      <Slide tone="navy" labelledBy="wz-empezar">
        <Title id="wz-empezar" eyebrow="¿Cómo empezamos?" strong="Tres pasos," light="junto a su equipo." />
        <ol className={`${s.body} ${s.start}`}>
          {START.map(([n, t, d], i) => (
            <li key={n} data-reveal style={{ transitionDelay: `${i * 120}ms` }}>
              <b aria-hidden="true">{n}</b><h3>{t}</h3><p>{d}</p>
            </li>
          ))}
        </ol>
        <p className={s.note}>Producto en desarrollo y consolidación. Alcance y disponibilidad sujetos a validación.</p>
      </Slide>

      {/* Cierre */}
      <section aria-labelledby="wz-cierre" className={s.closing}>
        <div className={s.closingText}>
          <img src="/brand/workezt-logo-light.png" alt="Workezt" className={s.logoWhite} style={{ height: 44, width: "auto", alignSelf: "flex-start" }} />
          <h2 id="wz-cierre">Su empresa.<span>Una operación conectada.</span></h2>
          <p>El primer paso es elegir qué quiere mejorar.</p>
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
