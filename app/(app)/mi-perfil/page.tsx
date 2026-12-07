import Link from "@/components/plink";
import QRCode from "qrcode";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ThemeToggle } from "@/components/theme-toggle";
import { btn, Field, input } from "@/components/ui";
import { getSessionUser, requireContext } from "@/lib/core/context";
import { readSession } from "@/lib/core/auth";
import { prisma } from "@/lib/core/prisma";
import { PASSWORD_MIN } from "@/lib/core/password";
import { decryptSecret, otpauthUrl } from "@/lib/core/totp";
import { paletteOf } from "@/lib/launcher-categories";
import {
  cancelTwoFactorSetup, changeOwnPassword, confirmTwoFactor, disableTwoFactor, revokeDevice, revokeOtherDevices,
  revokeOwnApiKey, saveCalendar, saveIdentity, savePreferences, savePrivate, startTwoFactor,
} from "./actions";

export const metadata = { title: "Mis preferencias" };

const TABS = [
  { key: "preferencias", label: "Preferencias" },
  { key: "calendario", label: "Calendario" },
  { key: "privado", label: "Privado" },
  { key: "seguridad", label: "Seguridad" },
] as const;
type Tab = (typeof TABS)[number]["key"];

const DAYS = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
const TIMEZONES = ["America/Bogota", "America/Mexico_City", "America/Lima", "America/Guayaquil", "America/Panama", "America/Caracas", "America/Santiago", "America/Argentina/Buenos_Aires", "America/Sao_Paulo", "America/New_York", "America/Los_Angeles", "Europe/Madrid", "UTC"];

const when = (d: Date) => d.toLocaleString("es-CO", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Bogota" });
function ago(d: Date) {
  const min = Math.round((Date.now() - d.getTime()) / 60_000);
  if (min < 2) return "ahora";
  if (min < 60) return `hace ${min} minutos`;
  const h = Math.round(min / 60);
  if (h < 24) return `hace ${h} ${h === 1 ? "hora" : "horas"}`;
  const days = Math.round(h / 24);
  return `hace ${days} ${days === 1 ? "día" : "días"}`;
}
function deviceName(ua: string | null) {
  if (!ua) return { name: "Equipo desconocido", mobile: false };
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "Otro sistema";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Navegador";
  return { name: `${os} · ${browser}`, mobile: /Mobile|iPhone|Android/.test(ua) };
}

export default async function Profile({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const ctx = await requireContext();
  const { tab: rawTab } = await searchParams;
  const tab: Tab = TABS.some((t) => t.key === rawTab) ? (rawTab as Tab) : "preferencias";
  const mustChange = (await getSessionUser())?.mustChangePassword;
  const me = await prisma.user.findUniqueOrThrow({
    where: { id: ctx.user.id },
    select: { name: true, email: true, phone: true, mobile: true, signature: true, timezone: true, workHours: true, totpSecret: true, totpEnabledAt: true },
  });
  const initial = (me.name.trim()[0] ?? "?").toUpperCase();
  // Color del avatar: uno de los colores de área, fijo para cada persona
  const avatarColor = paletteOf(["crm", "inventory", "finance", "quality", "dashboard"][initial.charCodeAt(0) % 5]).base;

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="sr-only">Mis preferencias</h1>
      {/* Encabezado: identidad y contacto */}
      <section className="rounded-3xl border border-[var(--ork-rule)] bg-white p-6 sm:p-8 [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
        <ActionForm action={saveIdentity} className="grid gap-6 sm:grid-cols-[auto_1fr]">
          <div aria-hidden="true" className="grid h-28 w-28 place-items-center rounded-2xl font-display text-6xl font-bold text-white sm:h-32 sm:w-32" style={{ background: avatarColor }}>{initial}</div>
          <div className="min-w-0 space-y-3">
            <label className="block">
              <span className="sr-only">Nombre visible</span>
              <input name="name" defaultValue={me.name} minLength={2} maxLength={100} required autoComplete="name"
                className="w-full rounded-lg border border-transparent bg-transparent px-2 py-1 -ml-2 font-display text-3xl font-bold text-[var(--ork-ink)] outline-none hover:border-[var(--ork-rule)] focus:border-[var(--ork-violet)] sm:text-4xl" />
            </label>
            <p className="flex items-center gap-2 text-sm text-slate-600"><Icon d="M3 7l9 6 9-6M4 5h16a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" />{me.email}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex items-center gap-2"><Icon d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />
                <input name="phone" defaultValue={me.phone ?? ""} placeholder="Teléfono laboral" autoComplete="tel-national" className={input} /></label>
              <label className="flex items-center gap-2"><Icon d="M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2" />
                <input name="mobile" defaultValue={me.mobile ?? ""} placeholder="Celular" autoComplete="tel" className={input} /></label>
            </div>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <SubmitButton className={btn.secondary}>Guardar datos</SubmitButton>
              <span className="text-xs text-slate-500">{ctx.role.name} en {ctx.org.name}</span>
            </div>
          </div>
        </ActionForm>

        <nav aria-label="Secciones del perfil" className="-mx-6 mt-8 flex gap-1 overflow-x-auto border-b border-[var(--ork-rule)] px-6 sm:-mx-8 sm:px-8">
          {TABS.map((t) => (
            <Link key={t.key} href={`/mi-perfil?tab=${t.key}`} aria-current={tab === t.key ? "page" : undefined}
              className={`-mb-px shrink-0 border-b-2 px-4 py-2.5 text-sm font-semibold transition ${tab === t.key ? "border-[var(--ork-violet)] text-[var(--ork-violet)]" : "border-transparent text-slate-500 hover:text-[var(--ork-ink)]"}`}>
              {t.label}
            </Link>
          ))}
        </nav>

        <div className="pt-8">
          {tab === "preferencias" && <PreferencesTab signature={me.signature} />}
          {tab === "calendario" && <CalendarTab timezone={me.timezone} workHours={me.workHours} />}
          {tab === "privado" && <PrivateTab />}
          {tab === "seguridad" && <SecurityTab mustChange={!!mustChange} email={me.email} totpSecret={me.totpSecret} totpEnabledAt={me.totpEnabledAt} />}
        </div>
      </section>

      <p className="mt-4 text-center text-xs text-slate-500">
        Buscar en Workezt: ⌘ K en Mac o Ctrl + K en Windows y Linux · <Link href="/legal" className="underline">Centro legal</Link>
      </p>
    </div>
  );
}

/** Sesiones abiertas en los últimos 7 días (lo que dura una sesión). */
function openDevices(userId: string) {
  const since = new Date(Date.now() - 7 * 864e5);
  return prisma.userSession.findMany({ where: { userId, revokedAt: null, lastSeenAt: { gte: since } }, orderBy: { lastSeenAt: "desc" }, take: 20 });
}

function Icon({ d }: { d: string }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4 shrink-0 text-[var(--ork-purple)]" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>;
}

/** Fila de ajuste estilo Odoo: título y explicación a la izquierda, control a la derecha. */
function Row({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-3 border-b border-[var(--ork-rule)] py-5 first:pt-0 last:border-0 md:grid-cols-[minmax(0,15rem)_1fr] md:gap-8">
      <div>
        <h3 className="font-semibold text-[var(--ork-ink)]">{title}</h3>
        {hint && <p className="mt-0.5 text-sm text-slate-500">{hint}</p>}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

async function PreferencesTab({ signature }: { signature: string | null }) {
  const ctx = await requireContext();
  const [membership, warehouses] = await Promise.all([
    prisma.membership.findUnique({ where: { organizationId_userId: { organizationId: ctx.orgId, userId: ctx.user.id } }, select: { defaultWarehouseId: true } }),
    ctx.hasModule("inventory") ? ctx.db.warehouse.findMany({ where: { active: true }, select: { id: true, name: true, code: true }, orderBy: { name: "asc" } }) : [],
  ]);
  return (
    <ActionForm action={savePreferences}>
      <Row title="Idioma" hint="Idioma de los menús y documentos.">
        <p className="rounded-lg border border-[var(--ork-rule)] bg-[var(--ork-paper-light)] px-3 py-2 text-sm">Español (Colombia)</p>
      </Row>
      <Row title="Tema" hint="Se guarda en este navegador. Sistema sigue la apariencia de tu equipo.">
        <div className="max-w-xs"><ThemeToggle variant="select" /></div>
      </Row>
      {warehouses.length > 0 && (
        <Row title="Bodega predeterminada" hint={`La que se te propone primero en ${ctx.org.name}.`}>
          <select name="defaultWarehouseId" defaultValue={membership?.defaultWarehouseId ?? ""} className={`${input} max-w-md`}>
            <option value="">Sin bodega predeterminada</option>
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.code} · {w.name}</option>)}
          </select>
        </Row>
      )}
      <Row title="Firma de correo electrónico" hint="Se agrega al final de los correos y documentos que envías.">
        <textarea name="signature" defaultValue={signature ?? ""} rows={5} maxLength={2000} placeholder={`${ctx.user.name}\n${ctx.role.name} · ${ctx.org.name}`} className={input} />
      </Row>
      <div className="pt-6"><SubmitButton className={btn.primary}>Actualizar preferencias</SubmitButton></div>
    </ActionForm>
  );
}

async function CalendarTab({ timezone, workHours }: { timezone: string | null; workHours: unknown }) {
  const ctx = await requireContext();
  const org = await prisma.organization.findUniqueOrThrow({ where: { id: ctx.orgId }, select: { timezone: true } });
  const wh = (workHours ?? {}) as { days?: number[]; start?: string; end?: string };
  const days = wh.days ?? [1, 2, 3, 4, 5];
  return (
    <ActionForm action={saveCalendar}>
      <Row title="Zona horaria" hint="Para tus fechas, recordatorios y reuniones.">
        <select name="timezone" defaultValue={timezone ?? ""} className={`${input} max-w-md`}>
          <option value="">La de la empresa ({org.timezone})</option>
          {TIMEZONES.map((tz) => <option key={tz} value={tz}>{tz.replace(/_/g, " ")}</option>)}
        </select>
      </Row>
      <Row title="Horario laboral" hint="Tus compañeros lo ven al agendarte reuniones o actividades.">
        <fieldset>
          <legend className="sr-only">Días laborales</legend>
          <div className="flex flex-wrap gap-2">
            {DAYS.map((d, i) => (
              <label key={d} className="cursor-pointer">
                <input type="checkbox" name="days" value={i + 1} defaultChecked={days.includes(i + 1)} className="peer sr-only" />
                <span className="inline-flex h-10 w-12 items-center justify-center rounded-lg border border-[var(--ork-rule)] text-sm font-medium text-slate-600 peer-checked:border-[var(--ork-violet)] peer-checked:bg-[var(--ork-violet)] peer-checked:text-white peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--ork-violet)]/40">{d}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="mt-4 flex max-w-sm items-end gap-3">
          <Field label="Entrada" className="flex-1"><input type="time" name="start" defaultValue={wh.start ?? "08:00"} required className={input} /></Field>
          <Field label="Salida" className="flex-1"><input type="time" name="end" defaultValue={wh.end ?? "17:00"} required className={input} /></Field>
        </div>
      </Row>
      <div className="pt-6"><SubmitButton className={btn.primary}>Guardar calendario</SubmitButton></div>
    </ActionForm>
  );
}

async function PrivateTab() {
  const ctx = await requireContext();
  const e = await ctx.db.employee.findFirst({
    where: { userId: ctx.user.id },
    select: { privateEmail: true, privatePhone: true, privateAddress: true, birthDate: true, emergencyContact: true, emergencyPhone: true, documentNumber: true },
  });
  if (!e) {
    return <p className="rounded-2xl border border-dashed border-[var(--ork-rule)] p-6 text-sm text-slate-600">No tienes ficha de colaborador en {ctx.org.name}. Talento humano puede crearla y vincularla a tu usuario.</p>;
  }
  return (
    <ActionForm action={savePrivate}>
      <p className="mb-6 rounded-xl bg-[var(--ork-paper-light)] px-4 py-3 text-sm text-slate-600">Solo tú y Talento humano de {ctx.org.name} ven esta información.</p>
      <Row title="Contacto personal">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Correo personal"><input type="email" name="privateEmail" defaultValue={e.privateEmail ?? ""} autoComplete="email" className={input} /></Field>
          <Field label="Teléfono personal"><input name="privatePhone" defaultValue={e.privatePhone ?? ""} autoComplete="tel" className={input} /></Field>
          <Field label="Dirección de residencia" className="sm:col-span-2"><input name="privateAddress" defaultValue={e.privateAddress ?? ""} autoComplete="street-address" className={input} /></Field>
        </div>
      </Row>
      <Row title="Datos personales">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Fecha de nacimiento"><input type="date" name="birthDate" defaultValue={e.birthDate ? e.birthDate.toISOString().slice(0, 10) : ""} className={input} /></Field>
          <Field label="Documento" hint="Lo actualiza Talento humano."><p className="rounded-lg border border-[var(--ork-rule)] bg-[var(--ork-paper-light)] px-3 py-2 text-sm">{e.documentNumber ?? "—"}</p></Field>
        </div>
      </Row>
      <Row title="Contacto de emergencia" hint="A quién llamamos si te pasa algo en el trabajo.">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Nombre"><input name="emergencyContact" defaultValue={e.emergencyContact ?? ""} className={input} /></Field>
          <Field label="Teléfono"><input name="emergencyPhone" defaultValue={e.emergencyPhone ?? ""} className={input} /></Field>
        </div>
      </Row>
      <div className="pt-6"><SubmitButton className={btn.primary}>Guardar información privada</SubmitButton></div>
    </ActionForm>
  );
}

async function SecurityTab({ mustChange, email, totpSecret, totpEnabledAt }: { mustChange: boolean; email: string; totpSecret: string | null; totpEnabledAt: Date | null }) {
  const ctx = await requireContext();
  const sid = (await readSession())?.sid;
  const [devices, keys] = await Promise.all([
    openDevices(ctx.user.id),
    ctx.db.apiKey.findMany({ where: { createdById: ctx.user.id, revokedAt: null }, orderBy: { createdAt: "desc" } }),
  ]);
  const settingUp = !totpEnabledAt && totpSecret;
  let qr = "";
  let secret = "";
  if (settingUp) {
    secret = decryptSecret(totpSecret);
    qr = await QRCode.toDataURL(otpauthUrl(secret, email), { margin: 1, width: 200 });
  }
  return (
    <div>
      <Row title="Cambiar contraseña" hint="Actualízala si crees que alguien más la conoce.">
        <details open={mustChange} className="group max-w-md">
          <summary className={`${btn.secondary} cursor-pointer list-none`}>Cambiar contraseña</summary>
          {mustChange && <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">Tu contraseña la asignó otra persona. Cámbiala por una que solo tú conozcas.</p>}
          <ActionForm action={changeOwnPassword} className="mt-4 space-y-3">
            <Field label="Contraseña actual"><input name="current" type="password" autoComplete="current-password" required className={input} /></Field>
            <Field label="Nueva contraseña" hint={`Mínimo ${PASSWORD_MIN} caracteres, sin tu correo, nombre ni documento.`}><input name="next" type="password" autoComplete="new-password" minLength={PASSWORD_MIN} maxLength={128} required className={input} /></Field>
            <Field label="Confirmar nueva contraseña"><input name="confirm" type="password" autoComplete="new-password" minLength={PASSWORD_MIN} maxLength={128} required className={input} /></Field>
            <SubmitButton className={btn.primary} pendingText="Guardando…">Guardar contraseña</SubmitButton>
            <p className="text-xs text-stone-500">Al cambiarla se cierra la sesión en tus otros equipos.</p>
          </ActionForm>
        </details>
      </Row>

      <Row title="Verificación en dos pasos" hint="Recomendada: además de la contraseña, pide un código de tu celular.">
        {totpEnabledAt ? (
          <div className="max-w-md">
            <p className="flex items-center gap-2 text-sm font-medium text-emerald-700"><span className="h-2 w-2 rounded-full bg-emerald-500" />Activa desde {when(totpEnabledAt)}</p>
            <details className="mt-3">
              <summary className={`${btn.small} cursor-pointer list-none`}>Desactivar</summary>
              <ActionForm action={disableTwoFactor} className="mt-3 flex items-end gap-2">
                <Field label="Tu contraseña" className="flex-1"><input name="password" type="password" autoComplete="current-password" required className={input} /></Field>
                <SubmitButton className={btn.danger}>Desactivar</SubmitButton>
              </ActionForm>
            </details>
          </div>
        ) : settingUp ? (
          <div className="grid max-w-2xl gap-6 rounded-2xl border border-[var(--ork-rule)] p-5 sm:grid-cols-[200px_1fr]">
            {/* eslint-disable-next-line @next/next/no-img-element -- QR generado en el servidor */}
            <img src={qr} alt="Código QR para la app autenticadora" width={200} height={200} className="rounded-lg bg-white" />
            <div>
              <ol className="list-decimal space-y-1.5 pl-5 text-sm text-slate-600">
                <li>Abre Google Authenticator, Microsoft Authenticator u otra app autenticadora.</li>
                <li>Escanea el código QR. Si no puedes, escribe esta clave: <code className="break-all rounded bg-[var(--ork-paper)] px-1.5 py-0.5 font-mono text-xs">{secret.match(/.{1,4}/g)?.join(" ")}</code></li>
                <li>Escribe el código de 6 dígitos que aparece.</li>
              </ol>
              <ActionForm action={confirmTwoFactor} className="mt-4 flex items-end gap-2">
                <Field label="Código" className="flex-1"><input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required className={`${input} font-mono tracking-[0.3em]`} /></Field>
                <SubmitButton className={btn.primary}>Activar</SubmitButton>
              </ActionForm>
              <form action={cancelTwoFactorSetup} className="mt-2"><button className={btn.ghost}>Cancelar</button></form>
            </div>
          </div>
        ) : (
          <form action={startTwoFactor}><button className={btn.secondary}>Activar la verificación en dos pasos</button></form>
        )}
      </Row>

      <Row title="Claves API" hint="Conectan servicios externos con tu acceso. Cada clave vence.">
        <div className="max-w-2xl space-y-3">
          {keys.length === 0 && <p className="text-sm text-slate-500">No has creado claves API en {ctx.org.name}.</p>}
          {keys.map((k) => (
            <div key={k.id} className="flex items-center justify-between gap-4 rounded-xl border border-[var(--ork-rule)] p-4">
              <div className="min-w-0 text-sm">
                <p><span className="font-semibold">{k.name}</span> <span className="text-slate-500">· {when(k.createdAt)}</span></p>
                <p className="text-slate-600">{k.expiresAt ? `${k.expiresAt < new Date() ? "Venció" : "Vence"} el ${when(k.expiresAt)}` : "Sin vencimiento"} · <span className="font-mono text-xs">{k.prefix}…</span>{k.lastUsedAt && <> · usada {ago(k.lastUsedAt)}</>}</p>
              </div>
              <form action={revokeOwnApiKey}><input type="hidden" name="id" value={k.id} /><button className={btn.small}>Eliminar</button></form>
            </div>
          ))}
          {ctx.can("integrations.manage") && <Link href="/settings/integrations" className={btn.secondary}>Agregar clave API</Link>}
        </div>
      </Row>

      <Row title="Dispositivos" hint="Equipos con tu sesión abierta. Revisa que todos sean tuyos.">
        <div className="max-w-2xl space-y-3">
          {devices.length === 0 && <p className="text-sm text-slate-500">Las sesiones aparecen aquí desde tu próximo ingreso.</p>}
          {devices.map((d) => {
            const dev = deviceName(d.userAgent);
            const current = d.id === sid;
            return (
              <div key={d.id} className="flex items-center gap-4 rounded-xl border border-[var(--ork-rule)] p-4">
                <svg aria-hidden="true" viewBox="0 0 24 24" className="h-8 w-8 shrink-0 text-slate-700" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                  {dev.mobile ? <path d="M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2" /> : <path d="M4 5h16v10H4zM2 19h20" />}
                </svg>
                <div className="min-w-0 flex-1 text-sm">
                  <p className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold">{dev.name}</span>
                    {current ? <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">Este equipo</span>
                      : <span className="text-slate-500">{ago(d.lastSeenAt)}</span>}
                  </p>
                  <p className="text-slate-500">{d.ip ?? "IP desconocida"} · desde {when(d.createdAt)}</p>
                </div>
                {!current && <form action={revokeDevice}><input type="hidden" name="id" value={d.id} /><button className={btn.small}>Cerrar sesión</button></form>}
              </div>
            );
          })}
          {devices.some((d) => d.id !== sid) && <form action={revokeOtherDevices}><button className={btn.danger}>Cerrar sesión en todos los demás equipos</button></form>}
        </div>
      </Row>
    </div>
  );
}
