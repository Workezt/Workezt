import { ActionForm, SubmitButton } from "@/components/action-form";
import Link from "next/link";
import { btn, input, Field } from "@/components/ui";
import { login } from "./actions";
import { WorkeztLogo } from "@/components/workezt-logo";
import { LoginPassword } from "./login-password";
import { WorkeztStory } from "./workezt-story";

import { isWorkeztOperational } from "@/lib/core/workezt-environment";

export function LoginScreen({ next }: { next?: string }) {
  const showDemo = process.env.NODE_ENV !== "production" && !isWorkeztOperational();
  return (
    <>
    <main id="ingresar" className="relative grid min-h-screen bg-[var(--ork-paper-light)] lg:grid-cols-[1.25fr_1fr]">
      <WorkeztPanel />

      <section className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <div className="mb-10 lg:hidden">
            <WorkeztLogo size={28} byOrk />
          </div>
          <h2 className="font-display text-4xl font-bold leading-none">Ingresar</h2>
          <p className="mt-2 text-sm text-stone-500">
            Accede a tu espacio de trabajo en <span className="font-semibold text-[var(--ork-violet)]">Workezt</span>.
          </p>
          <ActionForm action={login} className="mt-8 space-y-4">
            <input type="hidden" name="next" value={next ?? ""} />
            <Field label="Email"><input name="email" type="email" required autoComplete="email" className={input} defaultValue={showDemo ? "admin@presservac.co" : undefined} /></Field>
            <LoginPassword defaultValue={showDemo ? "orkest123" : undefined} />
            <SubmitButton className={`${btn.primary} w-full py-2.5`} pendingText="Ingresando…">Ingresar →</SubmitButton>
          </ActionForm>
          <nav aria-label="Información legal" className="mt-5 flex flex-wrap gap-x-4 gap-y-2 text-xs text-stone-600">
            <Link href="/legal/privacidad" className="underline">Privacidad</Link>
            <Link href="/legal/tratamiento-de-datos" className="underline">Tratamiento de datos</Link>
            <Link href="/legal/terminos" className="underline">Términos de uso</Link>
          </nav>
          {showDemo && (
            <div className="mt-8 rounded-2xl border border-[var(--ork-rule)] bg-white/70 p-4 text-xs text-stone-500">
              <p className="font-semibold uppercase tracking-[0.12em] text-stone-700">Demo · clave orkest123</p>
              <ul className="mt-2 space-y-0.5">
                <li>admin@presservac.co — Propietario</li>
                <li>gerencia@presservac.co — Gerencia (aprobaciones)</li>
                <li>comercial@presservac.co — Comercial (2 empresas)</li>
                <li>plataforma@or-k.co — Panel global OR-K</li>
              </ul>
            </div>
          )}
        </div>
      </section>

      {(
        // Invita a bajar: centrada bajo el póster en escritorio, al pie de la pantalla en celular
        <a href="#que-es-workezt"
          className="group absolute bottom-5 left-0 flex w-full flex-col items-center gap-1 text-stone-500 transition hover:text-[var(--ork-violet)] lg:w-[55.5556%] lg:text-white/75 lg:hover:text-white">
          <span className="text-[11px] font-semibold uppercase tracking-[0.22em]">Conoce Workezt</span>
          <svg aria-hidden="true" viewBox="0 0 24 24" className="h-7 w-7 animate-bounce motion-reduce:animate-none" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </a>
      )}
    </main>
    <WorkeztStory />
    </>
  );
}


/** Panel general de Workezt: minimalista, degradado violeta y tipografía. */

const NIGHT = "#0e012e";
const fade = (g: string) => ({ maskImage: g, WebkitMaskImage: g });

/**
 * Panel general de Workezt: el póster de la orca (ya trae título, frase y módulos) completo y centrado,
 * sobre un fondo con sus mismos tonos para que los bordes no se noten.
 * Estilos en línea a propósito: no dependen de que Tailwind regenere clases nuevas.
 */
function WorkeztPanel() {
  return (
    <section
      className="relative hidden overflow-hidden lg:block"
      style={{ background: "linear-gradient(180deg, #22103f 0%, #10062a 55%, #02000f 100%)", containerType: "size" }}
    >
      {/* Para lectores de pantalla y buscadores: el texto del póster */}
      <h1 className="sr-only">Tu empresa, en armonía. Cada empresa se configura; ninguna se reprograma.</h1>
      {/* eslint-disable-next-line @next/next/no-img-element -- póster estático de marca */}
      <img
        src="/brand/workezt-login-poster.jpg"
        alt=""
        aria-hidden="true"
        style={{
          position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -50%)",
          width: "min(100cqw, 80cqh)", aspectRatio: "1122 / 1402", objectFit: "cover",
          ...fade("linear-gradient(90deg, transparent, #000 7%, #000 93%, transparent)"),
        }}
      />
      <div
        style={{
          position: "absolute", left: 0, right: 0, top: 0, display: "flex", alignItems: "center", justifyContent: "space-between",
          padding: "32px 44px 36px", background: `linear-gradient(to bottom, ${NIGHT}b3, transparent)`,
        }}
      >
        <WorkeztLogo size={28} tone="light" byOrk />
        <p style={{ fontSize: 11, textTransform: "uppercase", letterSpacing: "0.22em", color: "rgba(255,255,255,.6)" }}>Understand · Transform · Scale</p>
      </div>
    </section>
  );
}
