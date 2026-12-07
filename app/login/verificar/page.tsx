import Link from "next/link";
import { redirect } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Field, input } from "@/components/ui";
import { WorkeztLogo } from "@/components/workezt-logo";
import { verifySecondFactor } from "../actions";
import { readSecondFactor } from "../second-factor";

export const metadata = { title: "Verificación en dos pasos", robots: { index: false } };

export default async function VerifyPage() {
  if (!(await readSecondFactor())) redirect("/login");
  return (
    <main className="grid min-h-screen place-items-center bg-[var(--ork-paper-light)] p-6">
      <div className="w-full max-w-sm rounded-3xl border border-[var(--ork-rule)] bg-white p-8 shadow-sm [html[data-mode=dark]_&]:bg-[var(--ork-paper)]">
        <WorkeztLogo size={26} />
        <h1 className="mt-8 font-display text-3xl font-bold leading-none">Verificación en dos pasos</h1>
        <p className="mt-2 text-sm text-stone-500">Abre tu app autenticadora y escribe el código de 6 dígitos de Workezt.</p>
        <ActionForm action={verifySecondFactor} className="mt-6 space-y-4">
          <Field label="Código">
            <input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} required autoFocus
              className={`${input} text-center font-mono text-2xl tracking-[0.4em]`} />
          </Field>
          <SubmitButton className={`${btn.primary} w-full py-2.5`} pendingText="Verificando…">Verificar →</SubmitButton>
        </ActionForm>
        <p className="mt-5 text-xs text-stone-500">
          ¿Perdiste tu celular? Pide al administrador de tu empresa que restablezca tu acceso: te dará una contraseña temporal y quitará la verificación en dos pasos.{" "}
          <Link href="/login" className="underline">Volver</Link>
        </p>
      </div>
    </main>
  );
}
