import Link from "next/link";
import QRCode from "qrcode";
import type { ReactNode } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Field, input } from "@/components/ui-base";
import { requirePlatformAdmin } from "@/lib/core/context";
import { readSession } from "@/lib/core/auth";
import { prisma } from "@/lib/core/prisma";
import { PASSWORD_MIN } from "@/lib/core/password";
import { decryptSecret, otpauthUrl } from "@/lib/core/totp";
import { ago, deviceName, when } from "@/lib/ui/devices";
import { nowMs } from "@/lib/ui/clock";
import {
  cancelAdminTwoFactorSetup, changeAdminPassword, confirmAdminTwoFactor, disableAdminTwoFactor, revokeAdminDevice, revokeOtherAdminDevices, startAdminTwoFactor,
} from "./actions";

export const metadata = { title: "Mi cuenta · Panel OR-K" };

function Row({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <div className="grid gap-3 border-b border-[var(--ork-rule)] py-6 last:border-0 md:grid-cols-[15rem_1fr] md:gap-8">
      <div><h2 className="font-semibold text-[var(--ork-ink)]">{title}</h2><p className="mt-0.5 text-sm text-slate-500">{hint}</p></div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** Seguridad de la cuenta del administrador de Workezt, sin entrar a ninguna empresa. */
export default async function AdminAccount() {
  const admin = await requirePlatformAdmin("/platform/cuenta");
  const me = await prisma.user.findUniqueOrThrow({ where: { id: admin.id }, select: { totpSecret: true, totpEnabledAt: true, mustChangePassword: true, passwordChangedAt: true } });
  const sid = (await readSession())?.sid;
  const devices = await prisma.userSession.findMany({
    where: { userId: admin.id, revokedAt: null, lastSeenAt: { gte: new Date(nowMs() - 7 * 864e5) } }, orderBy: { lastSeenAt: "desc" }, take: 20,
  });
  const settingUp = !me.totpEnabledAt && me.totpSecret;
  const secret = settingUp ? decryptSecret(me.totpSecret!) : "";
  const qr = settingUp ? await QRCode.toDataURL(otpauthUrl(secret, admin.email), { margin: 1, width: 200 }) : "";

  return (
    <main className="min-h-screen bg-[var(--ork-paper-light)] px-4 py-10">
      <div className="mx-auto max-w-4xl">
        <Link href="/platform" className="text-sm font-medium text-[var(--ork-violet)] underline">‹ Volver al Panel OR-K</Link>
        <h1 className="mt-3 text-3xl font-bold tracking-tight text-[var(--ork-ink)]">Mi cuenta</h1>
        <p className="mt-1 text-sm text-slate-600">{admin.name} · {admin.email} · Administrador global de Workezt</p>
        {!me.totpEnabledAt && (
          <p role="alert" className="mt-5 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <strong>Activa la verificación en dos pasos.</strong> Esta cuenta controla todas las empresas: si alguien obtiene la contraseña, podría suspenderlas, cambiar sus planes o asignarse como administrador.
          </p>
        )}

        <section className="mt-6 rounded-2xl border border-[var(--ork-rule)] bg-white px-6">
          <Row title="Verificación en dos pasos" hint="Además de la contraseña, Workezt pide un código de tu celular al ingresar.">
            {me.totpEnabledAt ? (
              <div className="max-w-md">
                <p className="flex items-center gap-2 text-sm font-medium text-emerald-700"><span className="h-2 w-2 rounded-full bg-emerald-500" />Activa desde {when(me.totpEnabledAt)}</p>
                <details className="mt-3">
                  <summary className={`${btn.secondary} cursor-pointer list-none`}>Desactivar</summary>
                  <ActionForm action={disableAdminTwoFactor} className="mt-3 grid gap-2 sm:grid-cols-[1fr_8rem_auto] sm:items-end">
                    <Field label="Tu contraseña"><input name="password" type="password" autoComplete="current-password" required className={input} /></Field>
                    <Field label="Código actual"><input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required className={`${input} font-mono`} /></Field>
                    <SubmitButton className={btn.secondary}>Desactivar</SubmitButton>
                  </ActionForm>
                </details>
              </div>
            ) : settingUp ? (
              <div className="grid max-w-2xl gap-6 sm:grid-cols-[200px_1fr]">
                {/* eslint-disable-next-line @next/next/no-img-element -- QR generado en el servidor */}
                <img src={qr} alt="Código QR para la app autenticadora" width={200} height={200} className="rounded-lg bg-white" />
                <div>
                  <ol className="list-decimal space-y-1.5 pl-5 text-sm text-slate-600">
                    <li>Abre Google Authenticator, Microsoft Authenticator u otra app autenticadora.</li>
                    <li>Escanea el código QR. Si no puedes, escribe esta clave: <code className="break-all rounded bg-stone-100 px-1.5 py-0.5 font-mono text-xs">{secret.match(/.{1,4}/g)?.join(" ")}</code></li>
                    <li>Escribe el código de 6 dígitos que aparece.</li>
                  </ol>
                  <ActionForm action={confirmAdminTwoFactor} className="mt-4 flex items-end gap-2">
                    <Field label="Código" className="flex-1"><input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required className={`${input} font-mono tracking-[0.3em]`} /></Field>
                    <SubmitButton className={btn.primary}>Activar</SubmitButton>
                  </ActionForm>
                  <form action={cancelAdminTwoFactorSetup} className="mt-2"><button className="text-sm text-slate-500 underline">Cancelar</button></form>
                </div>
              </div>
            ) : (
              <form action={startAdminTwoFactor}><button className={btn.primary}>Activar la verificación en dos pasos</button></form>
            )}
          </Row>

          <Row title="Contraseña" hint={me.passwordChangedAt ? `Último cambio: ${when(me.passwordChangedAt)}.` : "Cámbiala si crees que alguien más la conoce."}>
            <details open={me.mustChangePassword} className="max-w-md">
              <summary className={`${btn.secondary} cursor-pointer list-none`}>Cambiar contraseña</summary>
              <ActionForm action={changeAdminPassword} className="mt-4 space-y-3">
                <Field label="Contraseña actual"><input name="current" type="password" autoComplete="current-password" required className={input} /></Field>
                <Field label="Nueva contraseña" hint={`Mínimo ${PASSWORD_MIN} caracteres, sin tu correo ni tu nombre.`}><input name="next" type="password" autoComplete="new-password" minLength={PASSWORD_MIN} maxLength={128} required className={input} /></Field>
                <Field label="Confirmar nueva contraseña"><input name="confirm" type="password" autoComplete="new-password" minLength={PASSWORD_MIN} maxLength={128} required className={input} /></Field>
                <SubmitButton className={btn.primary}>Guardar contraseña</SubmitButton>
                <p className="text-xs text-slate-500">Al cambiarla se cierra la sesión en tus otros equipos.</p>
              </ActionForm>
            </details>
          </Row>

          <Row title="Dispositivos" hint="Equipos con tu sesión abierta en los últimos 7 días. Revisa que todos sean tuyos.">
            <div className="max-w-2xl space-y-3">
              {devices.length === 0 && <p className="text-sm text-slate-500">Las sesiones aparecen aquí desde tu próximo ingreso.</p>}
              {devices.map((d) => {
                const dev = deviceName(d.userAgent);
                const current = d.id === sid;
                return (
                  <div key={d.id} className="flex items-center gap-4 rounded-xl border border-[var(--ork-rule)] p-4 text-sm">
                    <div className="min-w-0 flex-1">
                      <p className="flex flex-wrap items-center gap-2"><span className="font-semibold">{dev.name}</span>
                        {current ? <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">Este equipo</span> : <span className="text-slate-500">{ago(d.lastSeenAt)}</span>}</p>
                      <p className="text-slate-500">{d.ip ?? "IP desconocida"} · desde {when(d.createdAt)}</p>
                    </div>
                    {!current && <form action={revokeAdminDevice}><input type="hidden" name="id" value={d.id} /><button className={btn.secondary}>Cerrar sesión</button></form>}
                  </div>
                );
              })}
              {devices.length > 1 && <form action={revokeOtherAdminDevices}><button className={btn.secondary}>Cerrar sesión en los demás equipos</button></form>}
            </div>
          </Row>
        </section>
      </div>
    </main>
  );
}
