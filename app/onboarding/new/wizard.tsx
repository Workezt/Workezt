"use client";

import Link from "next/link";
import { useRef, useState, type ReactNode } from "react";
import { ActionForm, SubmitButton, type ActionResult } from "@/components/action-form";
import { btn, Field, input } from "@/components/ui-base";
import { nitDv } from "@/lib/apps/tax/nit";
import { COMPANY_SIZES, DEPARTMENTS, GOALS, OPERATIONS } from "@/lib/onboarding/profile";
import { createOrganization } from "../actions";

type Template = { key: string; name: string; description: string; available: boolean; modules: string[] };

const STEPS = [
  { title: "Tu empresa", hint: "Cómo se llama y a qué se dedica." },
  { title: "Contacto y ubicación", hint: "Dónde te encuentran tus clientes." },
  { title: "Datos tributarios", hint: "Como figuran en tu RUT. Los usamos para facturar ante la DIAN." },
  { title: "Cómo trabajas", hint: "Activamos las apps que tu operación necesita." },
  { title: "Tus objetivos", hint: "Or-k usa esto para guiarte por lo que más te importa." },
] as const;

const ID_TYPES = [
  { code: "13", label: "Cédula de ciudadanía" },
  { code: "22", label: "Cédula de extranjería" },
  { code: "41", label: "Pasaporte" },
  { code: "48", label: "PPT" },
];
const RESPONSIBILITIES = [
  { code: "O-13", label: "Gran contribuyente" },
  { code: "O-15", label: "Autorretenedor" },
  { code: "O-23", label: "Agente de retención IVA" },
  { code: "O-47", label: "Régimen simple" },
  { code: "R-99-PN", label: "No aplica" },
];

const chip = "flex cursor-pointer items-center gap-2 rounded-xl border border-stone-200 px-3 py-2.5 text-sm has-[:checked]:border-[var(--ork-violet)] has-[:checked]:bg-[var(--ork-lavender)]/15";

/** Crear empresa en 5 pasos: cada paso se valida antes de seguir; todo se envía junto al final. */
/** `forClient`: la crea el administrador de Workezt para un cliente; el propietario es el cliente, no él. */
export function CompanyWizard({ firstName, templates, forClient = false }: { firstName: string; templates: Template[]; forClient?: boolean }) {
  const [step, setStep] = useState(0);
  const [person, setPerson] = useState<"JURIDICA" | "NATURAL">("JURIDICA");
  const [nit, setNit] = useState("");
  const [template, setTemplate] = useState(templates.find((t) => t.available)?.key ?? "");
  const [vatRegime, setVatRegime] = useState("RESPONSABLE_IVA");
  // Lo que la persona marca en «Cómo trabajas» se conserva aunque cambie de tipo de negocio
  const [extras, setExtras] = useState<Set<string>>(new Set());
  // Empresa creada para un cliente: se muestra aparte para no perder la contraseña temporal
  const [created, setCreated] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const steps = useRef<(HTMLFieldSetElement | null)[]>([]);
  const included = new Set(templates.find((t) => t.key === template)?.modules ?? []);
  const last = step === STEPS.length - 1;

  async function submit(prev: ActionResult, form: FormData) {
    const r = await createOrganization(prev, form);
    if (r?.ok) setCreated(r.ok);
    return r;
  }
  function startOver() {
    setCreated(null);
    setStep(0);
    setPerson("JURIDICA");
    setNit("");
    setExtras(new Set());
    setTemplate(templates.find((t) => t.available)?.key ?? "");
    setVatRegime("RESPONSABLE_IVA");
    setRound((n) => n + 1);
  }

  function next() {
    const box = steps.current[step];
    const invalid = box ? [...box.querySelectorAll<HTMLInputElement>("input, select, textarea")].find((el) => !el.checkValidity()) : undefined;
    if (invalid) { invalid.reportValidity(); return; }
    setStep((s) => Math.min(s + 1, STEPS.length - 1));
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const section = (i: number, body: ReactNode) => (
    <fieldset ref={(el) => { steps.current[i] = el; }} hidden={step !== i} className="space-y-5">
      <legend className="sr-only">{STEPS[i].title}</legend>
      {body}
    </fieldset>
  );

  if (created) return (
    <div role="status" className="mt-8 space-y-4 rounded-2xl border border-emerald-200 bg-white p-6">
      <h2 className="text-xl font-bold text-emerald-800">Empresa creada</h2>
      <p className="select-all break-words rounded-lg bg-emerald-50 px-4 py-3 text-sm text-emerald-900">{created}</p>
      <p className="text-xs text-stone-500">Copia la contraseña ahora: no se vuelve a mostrar.</p>
      <div className="flex flex-wrap gap-3">
        <Link href="/platform" className={btn.primary}>Volver al Panel OR-K</Link>
        <button type="button" onClick={startOver} className={btn.secondary}>Crear otra empresa</button>
      </div>
    </div>
  );

  return (
    <div key={round}>
      <p className="mt-3 max-w-xl text-sm text-stone-600">
        {forClient
          ? <>Hola {firstName}. Vas a crear la empresa de un cliente. Su administrador queda como <strong>Propietario</strong>; tú sigues en el Panel OR-K, sin ocupar un cupo.</>
          : <>Hola {firstName}. Cuéntanos de tu negocio y dejamos Workezt listo para ti: apps, roles, facturación y una guía hecha a tu medida. Toma unos 3 minutos.</>}
      </p>

      <ol className="mt-8 grid grid-cols-5 gap-2" aria-label="Pasos">
        {STEPS.map((s, i) => (
          <li key={s.title} aria-current={i === step ? "step" : undefined}>
            <button type="button" disabled={i > step} onClick={() => setStep(i)} className="w-full text-left disabled:cursor-default">
              <span className={`block h-1.5 rounded-full ${i <= step ? "bg-[var(--ork-violet)]" : "bg-stone-200"}`} />
              <span className={`mt-1.5 hidden text-[11px] font-semibold sm:block ${i === step ? "text-[var(--ork-violet)]" : i < step ? "text-stone-600" : "text-stone-400"}`}>{i + 1}. {s.title}</span>
            </button>
          </li>
        ))}
      </ol>

      <ActionForm action={submit} className="mt-6 space-y-6 rounded-2xl border border-[var(--ork-rule)] bg-white p-6">
        <div>
          <p className="text-[11px] uppercase tracking-[0.18em] text-stone-500">Paso {step + 1} de {STEPS.length}</p>
          <h2 className="mt-1 text-xl font-bold">{STEPS[step].title}</h2>
          <p className="text-sm text-stone-600">{STEPS[step].hint}</p>
        </div>

        {section(0, <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Nombre de la empresa *" hint="Como la conocen tus clientes"><input name="name" required minLength={2} maxLength={80} className={input} /></Field>
            <Field label="Tamaño del equipo *">
              <select name="size" required defaultValue="" className={input}>
                <option value="" disabled>Elige una opción</option>
                {COMPANY_SIZES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
            </Field>
          </div>
          {forClient && (
            <div className="grid gap-4 rounded-xl border border-[var(--ork-violet)]/30 bg-[var(--ork-lavender)]/10 p-4 sm:grid-cols-2">
              <p className="text-sm font-semibold sm:col-span-2">Administrador de la empresa (el cliente)</p>
              <Field label="Nombre *"><input name="ownerName" required className={input} /></Field>
              <Field label="Correo *" hint="Si no tiene cuenta, se crea con una contraseña temporal"><input name="ownerEmail" type="email" required className={input} /></Field>
            </div>
          )}
          <Field label="¿A qué se dedica tu empresa? *" hint="En una o dos frases. Ej.: fabricamos empaques plásticos para la industria de alimentos.">
            <textarea name="description" required minLength={10} maxLength={400} rows={3} className={input} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Año de fundación"><input name="foundedYear" type="number" min={1800} max={new Date().getFullYear()} className={input} /></Field>
            <Field label="Color de la marca"><input name="color" type="color" defaultValue="#6f35b5" className="h-10 w-full rounded-lg border border-stone-300" /></Field>
          </div>
        </>)}

        {section(1, <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Correo de la empresa *" hint="Aquí llegan las facturas electrónicas de tus proveedores"><input name="email" type="email" required className={input} /></Field>
            <Field label="Teléfono o celular *"><input name="phone" type="tel" required minLength={7} className={input} /></Field>
          </div>
          <Field label="Dirección *"><input name="address" required className={input} /></Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Departamento *">
              <select name="department" required defaultValue="" className={input}>
                <option value="" disabled>Elige</option>
                {DEPARTMENTS.map((d) => <option key={d}>{d}</option>)}
              </select>
            </Field>
            <Field label="Municipio *"><input name="cityName" required className={input} /></Field>
            <Field label="Código DANE" hint="5 dígitos, ej. 11001 Bogotá. Opcional"><input name="cityCode" inputMode="numeric" pattern="\d{5}" maxLength={5} className={input} /></Field>
          </div>
          <Field label="Sitio web"><input name="website" inputMode="url" placeholder="miempresa.com" maxLength={200} className={input} /></Field>
        </>)}

        {section(2, <>
          <div className="grid gap-3 sm:grid-cols-2">
            {([["JURIDICA", "Persona jurídica", "S.A.S., S.A., Ltda. y demás sociedades"], ["NATURAL", "Persona natural", "Comerciante o profesional independiente"]] as const).map(([v, l, d]) => (
              <label key={v} className={chip}>
                <input type="radio" name="personType" value={v} checked={person === v} onChange={() => setPerson(v)} className="accent-[var(--ork-violet)]" />
                <span><span className="block font-semibold">{l}</span><span className="text-xs text-stone-500">{d}</span></span>
              </label>
            ))}
          </div>
          {person === "JURIDICA" ? (
            <div className="grid grid-cols-[1fr_5rem] gap-4">
              <input type="hidden" name="idType" value="31" />
              <Field label="NIT *" hint="Sin el dígito de verificación"><input name="idNumber" required inputMode="numeric" pattern="[\d.\s]{6,15}" value={nit} onChange={(e) => setNit(e.target.value)} className={input} /></Field>
              <Field label="DV"><input readOnly tabIndex={-1} value={nitDv(nit)} aria-label="Dígito de verificación" className={`${input} bg-stone-50 text-center`} /></Field>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Tipo de documento *"><select name="idType" defaultValue="13" className={input}>{ID_TYPES.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}</select></Field>
              <Field label="Número *"><input name="idNumber" required className={input} /></Field>
            </div>
          )}
          <Field label={person === "JURIDICA" ? "Razón social (como figura en el RUT) *" : "Nombre completo (como figura en el RUT) *"}><input name="legalName" required className={input} /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Régimen de IVA *">
              <select name="vatRegime" value={vatRegime} onChange={(e) => setVatRegime(e.target.value)} className={input}>
                <option value="RESPONSABLE_IVA">Responsable de IVA</option>
                <option value="NO_RESPONSABLE_IVA">No responsable de IVA</option>
                <option value="SIMPLE">Régimen simple de tributación</option>
              </select>
            </Field>
            <Field label="Actividad económica (CIIU)" hint="Casilla 46 del RUT, ej. 2221"><input name="ciiu" inputMode="numeric" pattern="\d{4}" maxLength={4} className={input} /></Field>
          </div>
          <div>
            <p className="mb-1.5 text-xs font-medium text-slate-600">Responsabilidades fiscales (casilla 53 del RUT)</p>
            <div className="grid gap-2 sm:grid-cols-3">
              {RESPONSIBILITIES.map((r) => (
                <label key={r.code} className={chip}>
                  <input type="checkbox" name="responsibilities" value={r.code} defaultChecked={r.code === "R-99-PN"} className="accent-[var(--ork-violet)]" />
                  <span><span className="font-semibold">{r.code}</span> {r.label}</span>
                </label>
              ))}
            </div>
          </div>
          {vatRegime === "RESPONSABLE_IVA" && (
            <Field label="¿Cada cuánto declaras IVA?" className="max-w-xs">
              <select name="vatPeriod" defaultValue="BIMESTRAL" className={input}><option value="BIMESTRAL">Bimestral</option><option value="CUATRIMESTRAL">Cuatrimestral</option></select>
            </Field>
          )}
          <p className="rounded-lg bg-stone-50 px-3 py-2 text-xs text-stone-500">¿No tienes el RUT a la mano? Llena lo que sepas: después lo completas en <strong>Impuestos y DIAN → Mi empresa</strong>.</p>
        </>)}

        {section(3, <>
          <fieldset>
            <legend className="mb-2 text-sm font-semibold">¿A qué se parece más tu negocio? *</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              {templates.map((t) => (
                <label key={t.key} className={`flex gap-3 rounded-xl border p-4 has-[:checked]:border-[var(--ork-violet)] has-[:checked]:bg-[var(--ork-lavender)]/15 ${t.available ? "cursor-pointer border-stone-200" : "cursor-not-allowed opacity-50"}`}>
                  <input type="radio" name="template" value={t.key} checked={template === t.key} onChange={() => setTemplate(t.key)} disabled={!t.available} className="mt-1 accent-[var(--ork-violet)]" />
                  <span><span className="block font-semibold">{t.name}{!t.available && " · próximamente"}</span><span className="block text-sm text-stone-600">{t.description}</span></span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="mb-1 text-sm font-semibold">¿Qué más hace tu empresa en el día a día?</legend>
            <p className="mb-2 text-xs text-stone-500">Marca todo lo que aplique. Lo que ya viene con tu tipo de negocio aparece incluido.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {OPERATIONS.map((o) => {
                const inTemplate = o.modules.every((m) => included.has(m));
                const checked = inTemplate || extras.has(o.key);
                return (
                  <label key={o.key} className={`${chip} ${inTemplate ? "cursor-default" : ""}`}>
                    {/* Lo incluido en el tipo de negocio se activa siempre: va marcado y no se puede quitar */}
                    {inTemplate && <input type="hidden" name="operations" value={o.key} />}
                    <input type="checkbox" name={inTemplate ? undefined : "operations"} value={o.key} checked={checked} disabled={inTemplate}
                      onChange={(e) => setExtras((cur) => { const n = new Set(cur); if (e.target.checked) n.add(o.key); else n.delete(o.key); return n; })}
                      className="accent-[var(--ork-violet)]" />
                    <span className="flex-1">{o.label}</span>
                    {inTemplate && <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-semibold text-stone-500">incluido</span>}
                  </label>
                );
              })}
            </div>
          </fieldset>
        </>)}

        {section(4, <>
          <fieldset>
            <legend className="mb-2 text-sm font-semibold">¿Qué quieres lograr con Workezt? *</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {GOALS.map((g) => (
                <label key={g.key} className={chip}>
                  <input type="checkbox" name="goals" value={g.key} className="accent-[var(--ork-violet)]" />
                  <span>{g.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <p className="rounded-lg bg-[var(--ork-lavender)]/15 px-3 py-2 text-sm text-stone-600">{forClient
            ? <>La empresa queda con una prueba del plan Growth y su administrador como <strong>Propietario</strong>. Al terminar verás su contraseña temporal para entregársela.</>
            : <>Al crear la empresa entras como <strong>Propietario</strong> con una prueba del plan Growth. Or-k te va a recibir con un recorrido según lo que nos contaste.</>}</p>
        </>)}

        <div className="flex items-center gap-3 border-t border-stone-100 pt-5">
          {step > 0 && <button type="button" onClick={() => setStep((s) => s - 1)} className={btn.secondary}>Atrás</button>}
          <div className="flex-1" />
          {last
            ? <SubmitButton className={`${btn.primary} px-6 py-2.5`} pendingText="Creando tu empresa…">Crear empresa</SubmitButton>
            : <button type="button" onClick={next} className={`${btn.primary} px-6 py-2.5`}>Siguiente</button>}
        </div>
      </ActionForm>
    </div>
  );
}
