import Link from "next/link";
import { ContactButtons, hasContact, SiteHero } from "@/components/site/site-chrome";
import { SITE_APP_COUNT } from "@/lib/site/catalog";

export const metadata = { title: "Precios", description: "Paga por lo que usas: usuarios y apps activas. Hablemos y armamos tu plan." };

const STEPS = [
  { n: "1", title: "Usuarios", text: "Pagas por las personas que ingresan a Workezt." },
  { n: "2", title: "Apps activas", text: `Eliges entre ${SITE_APP_COUNT} apps y activas solo las que tu empresa usa. Puedes sumar o quitar apps cuando quieras.` },
  { n: "3", title: "Implementación", text: "Configuramos tu industria, importamos tus datos y capacitamos a tu equipo." },
];

const INCLUDED = [
  "Todas las apps sobre los mismos datos",
  "Usuarios, roles y permisos por área",
  "Builder: campos, flujos y tableros propios",
  "Aprobaciones y automatizaciones",
  "Radar: alertas inteligentes de la operación",
  "Factura electrónica, retenciones y SG-SST para Colombia",
  "Varias empresas con un mismo usuario",
];

export default function PreciosPage() {
  return (
    <>
      <SiteHero eyebrow="Precios" title={<>Paga por lo que tu empresa usa.</>}>
        Sin licencias por módulo que nunca abres. Armamos el plan según tus usuarios y las apps que necesitas.
      </SiteHero>

      <div className="mx-auto grid max-w-7xl gap-10 px-5 py-16 sm:px-8 lg:grid-cols-[1.3fr_1fr]">
        <section aria-labelledby="h-como">
          <h2 id="h-como" className="font-display text-3xl font-bold">Cómo se calcula</h2>
          <ol className="mt-8 space-y-6">
            {STEPS.map((s) => (
              <li key={s.n} className="flex gap-5">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--ork-violet)] font-display text-lg font-bold text-white">{s.n}</span>
                <div>
                  <h3 className="text-lg font-semibold">{s.title}</h3>
                  <p className="mt-1 text-slate-600">{s.text}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <aside id="hablemos" className="scroll-mt-24 rounded-3xl p-8 text-white" style={{ background: "linear-gradient(160deg, #2a1160 0%, #5b21b6 60%, #7c3aed 100%)" }}>
          <h2 className="font-display text-3xl font-bold">Hablemos</h2>
          <p className="mt-2 text-white/80">Te preparamos una cotización a la medida en una llamada corta.</p>
          <h3 className="mt-8 text-xs font-semibold uppercase tracking-[0.18em] text-white/70">Todos los planes incluyen</h3>
          <ul className="mt-4 space-y-2.5 text-sm">
            {INCLUDED.map((i) => (
              <li key={i} className="flex gap-2.5">
                <svg aria-hidden="true" viewBox="0 0 20 20" className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" fill="currentColor"><path d="M16.7 5.3a1 1 0 0 1 0 1.4l-8 8a1 1 0 0 1-1.4 0l-4-4a1 1 0 1 1 1.4-1.4L8 12.6l7.3-7.3a1 1 0 0 1 1.4 0z" /></svg>
                {i}
              </li>
            ))}
          </ul>
          <div className="mt-8 flex flex-wrap gap-3">
            {hasContact ? <ContactButtons /> : <Link href="/login#ingresar" className="rounded-xl bg-white px-5 py-3 text-sm font-semibold text-[var(--ork-purple)]">Ingresar a Workezt</Link>}
          </div>
        </aside>
      </div>

      <section aria-labelledby="h-faq" className="border-t border-[var(--ork-rule)] bg-[var(--ork-paper-light)]">
        <div className="mx-auto max-w-3xl px-5 py-16 sm:px-8">
          <h2 id="h-faq" className="font-display text-3xl font-bold">Preguntas frecuentes</h2>
          <div className="mt-6 divide-y divide-[var(--ork-rule)]">
            {[
              ["¿Puedo empezar con pocas apps?", "Sí. La mayoría de empresas empieza con ventas, inventario y facturación, y suma apps a medida que crece."],
              ["¿Mis datos son míos?", "Sí. La información de tu empresa es tuya y se trata según nuestra política de tratamiento de datos."],
              ["¿Funciona para varias empresas?", "Sí. Un mismo usuario puede trabajar en varias empresas, cada una con sus apps, datos y permisos."],
              ["¿Necesito instalar algo?", "No. Workezt funciona en el navegador, en computador, tableta o celular."],
            ].map(([q, a]) => (
              <details key={q} className="group py-4">
                <summary className="flex cursor-pointer list-none items-center justify-between font-semibold">
                  {q}<span aria-hidden="true" className="text-xl text-[var(--ork-violet)] transition group-open:rotate-45">+</span>
                </summary>
                <p className="mt-2 text-slate-600">{a}</p>
              </details>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
