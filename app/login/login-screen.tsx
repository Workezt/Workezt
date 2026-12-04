import { ActionForm, SubmitButton } from "@/components/action-form";
import Link from "next/link";
import { btn, input, Field } from "@/components/ui";
import { login } from "./actions";
import { WorkeztLogo } from "@/components/workezt-logo";
import { LoginPassword } from "./login-password";
import { WorkeztStory } from "./workezt-story";

import { isWorkeztOperational } from "@/lib/core/workezt-environment";

/** Marca de una empresa para su login propio (/login/<slug>). Sin marca = login general de Workezt. */
export type LoginBrand = { slug: string; name: string; logoUrl?: string; videoUrl?: string | null };

export function LoginScreen({ next, brand }: { next?: string; brand?: LoginBrand }) {
  const showDemo = process.env.NODE_ENV !== "production" && !isWorkeztOperational();
  // Póster de Workezt (login general y el de GEU sin video propio): lleva la flecha y la presentación debajo
  const workeztPanel = !brand || (brand.slug === "geu" && !brand.videoUrl);
  return (
    <>
    <main id="ingresar" className="relative grid min-h-screen bg-[var(--ork-paper-light)] lg:grid-cols-[1.25fr_1fr]">
      {workeztPanel || !brand ? <WorkeztPanel /> : <BrandPanel brand={brand} />}

      <section className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <div className="mb-10 lg:hidden">
            {/* eslint-disable-next-line @next/next/no-img-element -- logo configurado por la empresa */}
            {brand?.logoUrl ? <img src={brand.logoUrl} alt={brand.name} className="h-9 w-auto max-w-48 object-contain" /> : brand ? <span className="font-display text-2xl font-bold">{brand.name}</span> : <WorkeztLogo size={28} byOrk />}
          </div>
          <h2 className="font-display text-4xl font-bold leading-none">Ingresar</h2>
          <p className="mt-2 text-sm text-stone-500">
            Accede a tu espacio de trabajo{brand ? <> de <span className="font-semibold text-[var(--ork-ink)]">{brand.name}</span></> : null} en <span className="font-semibold text-[var(--ork-violet)]">Workezt</span>.
          </p>
          <ActionForm action={login} className="mt-8 space-y-4">
            <input type="hidden" name="next" value={next ?? ""} />
            {brand && <input type="hidden" name="org" value={brand.slug} />}
            <Field label="Email"><input name="email" type="email" required autoComplete="email" className={input} defaultValue={showDemo ? "admin@presservac.co" : undefined} /></Field>
            <LoginPassword defaultValue={showDemo ? "orkest123" : undefined} />
            <SubmitButton className={`${btn.primary} w-full py-2.5`} pendingText="Ingresando…">Ingresar →</SubmitButton>
          </ActionForm>
          {brand && (
            <Link href="/login?next=%2Fplatform" className="mt-4 inline-block text-sm font-medium text-[var(--ork-purple)] underline">
              Acceso de administración global
            </Link>
          )}
          <nav aria-label="Información legal" className="mt-5 flex flex-wrap gap-x-4 gap-y-2 text-xs text-stone-600">
            <Link href="/legal/privacidad" className="underline">Privacidad</Link>
            <Link href="/legal/tratamiento-de-datos" className="underline">Tratamiento de datos</Link>
            <Link href="/legal/terminos" className="underline">Términos de uso</Link>
          </nav>
          {showDemo && !brand && (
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

      {workeztPanel && (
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
    {workeztPanel && <WorkeztStory />}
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

/** Panel de una empresa con login propio: su video (si tiene) y su nombre. */
function BrandPanel({ brand }: { brand: LoginBrand }) {
  return (
    <section className="relative hidden overflow-hidden bg-[var(--wz-night)] lg:block">
      {brand.videoUrl && (
        <>
          <video src={brand.videoUrl} autoPlay muted loop playsInline aria-hidden="true" className="absolute inset-0 h-full w-full object-cover motion-reduce:hidden" />
          <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/35 to-black/20" />
        </>
      )}
      <div className="relative flex h-full flex-col justify-between p-12">
        <div className="flex items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- logo configurado por la empresa */}
          {brand.logoUrl ? <img src={brand.logoUrl} alt={brand.name} className="h-10 w-auto max-w-52 rounded-md bg-white/90 object-contain p-1.5" /> : <span className="font-display text-2xl font-bold text-white">{brand.name}</span>}
        </div>
        <div className="max-w-md">
          <h1 className="font-display text-5xl font-bold leading-[1.04] tracking-tight text-white">{brand.name}</h1>
          <p className="mt-4 flex items-center gap-2 text-sm text-white/75">Opera con <WorkeztLogo size={18} tone="light" /></p>
        </div>
        <p className="text-[11px] uppercase tracking-[0.22em] text-white/55">Understand · Transform · Scale</p>
      </div>
    </section>
  );
}
