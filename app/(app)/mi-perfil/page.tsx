import Link from "@/components/plink";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ThemeToggle } from "@/components/theme-toggle";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { requireContext } from "@/lib/core/context";
import { changeOwnPassword, saveProfileName } from "./actions";
import { getSessionUser } from "@/lib/core/context";
import { PASSWORD_MIN } from "@/lib/core/password";

export const metadata = { title: "Mi perfil" };

export default async function Profile() {
  const { user, role, org } = await requireContext();
  const mustChange = (await getSessionUser())?.mustChangePassword;
  return (
    <>
      <PageHeader title="Mi perfil" subtitle="Tu identidad en Workezt y las preferencias de este navegador." />
      <div className="grid max-w-5xl items-start gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <Card title="Cuenta">
          <ActionForm action={saveProfileName} className="space-y-4">
            <Field label="Nombre visible">
              <input name="name" className={input} autoComplete="name" defaultValue={user.name} minLength={2} maxLength={100} required />
            </Field>
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div><dt className="text-xs text-stone-500">Correo de acceso</dt><dd className="break-all">{user.email}</dd></div>
              <div><dt className="text-xs text-stone-500">Rol en {org.name}</dt><dd>{role.name}</dd></div>
            </dl>
            <SubmitButton className={btn.primary}>Guardar nombre</SubmitButton>
          </ActionForm>
        </Card>
        <section id="contrasena" className="scroll-mt-24 lg:col-start-1">
          <Card title="Contraseña">
            {mustChange && <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">Tu contraseña la asignó otra persona. Cámbiala por una que solo tú conozcas.</p>}
            <ActionForm action={changeOwnPassword} className="space-y-3">
              <Field label="Contraseña actual"><input name="current" type="password" autoComplete="current-password" required className={input} /></Field>
              <Field label="Nueva contraseña" hint={`Mínimo ${PASSWORD_MIN} caracteres, sin tu correo, nombre ni documento.`}><input name="next" type="password" autoComplete="new-password" minLength={PASSWORD_MIN} maxLength={128} required className={input} /></Field>
              <Field label="Confirmar nueva contraseña"><input name="confirm" type="password" autoComplete="new-password" minLength={PASSWORD_MIN} maxLength={128} required className={input} /></Field>
              <SubmitButton className={btn.primary} pendingText="Guardando…">Cambiar contraseña</SubmitButton>
              <p className="text-xs text-stone-500">Al cambiarla se cierra la sesión en tus otros equipos.</p>
            </ActionForm>
          </Card>
        </section>
        <div className="grid gap-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <Card title="Apariencia">
            <ThemeToggle variant="select" />
            <p className="mt-2 text-xs text-stone-500">Automático sigue la apariencia del sistema.</p>
          </Card>
          <section id="atajos" className="scroll-mt-24">
            <Card title="Ayuda y atajos">
              <dl className="space-y-3 text-sm">
                <div><dt className="font-medium">Buscar en Workezt</dt><dd className="text-stone-600">⌘ K en Mac o Ctrl + K en Windows y Linux.</dd></div>
                <div><dt className="font-medium">Cerrar el menú de cuenta</dt><dd className="text-stone-600">Esc</dd></div>
              </dl>
            </Card>
          </section>
          <Card title="Información legal">
            <Link href="/legal" className="text-sm font-medium text-[var(--ork-purple)] underline">Consultar el centro legal de Workezt</Link>
          </Card>
        </div>
      </div>
    </>
  );
}
