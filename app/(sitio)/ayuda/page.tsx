import Link from "next/link";
import { ContactButtons, hasContact, SiteCta, SiteHero } from "@/components/site/site-chrome";

export const metadata = { title: "Ayuda", description: "Primeros pasos, preguntas frecuentes y canales de soporte de Workezt." };

const TOPICS = [
  { title: "Primeros pasos", items: ["Ingresa con el correo que te asignó tu empresa", "Cambia de empresa desde tu perfil si trabajas en varias", "Abre las apps desde el lanzador de inicio"] },
  { title: "Usuarios y permisos", items: ["Los administradores crean usuarios en Ajustes → Usuarios", "Cada rol define qué apps y acciones ve cada persona", "Las aprobaciones llegan a quien tiene el rol requerido"] },
  { title: "Datos e importación", items: ["Importa clientes, productos y existencias desde Excel", "Workezt valida el archivo antes de cargarlo", "Puedes deshacer movimientos de inventario recientes"] },
  { title: "Impuestos y DIAN", items: ["Configura el perfil tributario de tu empresa", "Las retenciones se calculan al facturar y causar compras", "Descarga certificados y el reporte de exógena"] },
];

const FAQ = [
  ["Olvidé mi contraseña", "Pídele al administrador de tu empresa que te asigne una nueva desde Ajustes → Usuarios."],
  ["No veo una aplicación", "Tu empresa no la tiene activa o tu rol no tiene permiso. El administrador lo ajusta en Ajustes → Aplicaciones y Roles."],
  ["¿Puedo usar Workezt desde el celular?", "Sí, funciona en el navegador del celular. El punto de venta y los formatos de SG-SST también se pueden diligenciar desde tableta."],
  ["¿Cómo pregunto algo sobre mis datos?", "Usa Ask Workezt: escribe tu pregunta en lenguaje natural, por ejemplo «¿qué clientes tienen cartera vencida?»."],
];

export default function AyudaPage() {
  return (
    <>
      <SiteHero eyebrow="Ayuda" title={<>¿En qué te ayudamos?</>}>
        Guías rápidas para empezar, respuestas a las dudas más comunes y cómo contactar a soporte.
      </SiteHero>

      <div className="mx-auto max-w-7xl px-5 py-16 sm:px-8">
        <ul className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {TOPICS.map((t) => (
            <li key={t.title} className="rounded-2xl border border-[var(--ork-rule)] bg-white p-6 [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
              <h2 className="font-semibold">{t.title}</h2>
              <ul className="mt-3 space-y-2 text-sm text-slate-600">
                {t.items.map((i) => <li key={i} className="flex gap-2"><span aria-hidden="true" className="text-[var(--ork-violet)]">•</span>{i}</li>)}
              </ul>
            </li>
          ))}
        </ul>
      </div>

      <section aria-labelledby="h-faq" className="border-y border-[var(--ork-rule)] bg-[var(--ork-paper-light)]">
        <div className="mx-auto max-w-3xl px-5 py-16 sm:px-8">
          <h2 id="h-faq" className="font-display text-3xl font-bold">Preguntas frecuentes</h2>
          <div className="mt-6 divide-y divide-[var(--ork-rule)]">
            {FAQ.map(([q, a]) => (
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

      <section id="contacto" className="mx-auto grid max-w-7xl gap-6 px-5 pt-16 sm:px-8 md:grid-cols-2">
        <div className="rounded-2xl border border-[var(--ork-rule)] p-7">
          <h2 className="font-display text-2xl font-bold">Soporte para clientes</h2>
          <p className="mt-2 text-slate-600">Si ya usas Workezt, el administrador de tu empresa es tu primer contacto. También puedes escribirnos.</p>
          <div className="mt-5 flex flex-wrap gap-3">
            {hasContact ? <ContactButtons light={false} /> : <Link href="/login#ingresar" className="rounded-xl bg-[var(--ork-violet)] px-5 py-3 text-sm font-semibold text-white">Ingresar a Workezt</Link>}
          </div>
        </div>
        <div className="rounded-2xl border border-[var(--ork-rule)] p-7">
          <h2 className="font-display text-2xl font-bold">Documentos legales</h2>
          <p className="mt-2 text-slate-600">Privacidad, tratamiento de datos personales y términos de uso.</p>
          <Link href="/legal" className="mt-5 inline-block font-semibold text-[var(--ork-violet)]">Ir al centro legal →</Link>
        </div>
      </section>

      <SiteCta />
    </>
  );
}
