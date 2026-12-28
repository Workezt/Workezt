"use client";

import { Fragment, useActionState, useEffect, useRef, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";

export type ActionResult = { error?: string; errors?: Record<string, string>; ok?: string } | undefined;

/** El servidor rechaza envíos de más de 4,5 MB antes de poder explicar el motivo: se avisa aquí. */
const MAX_UPLOAD = 4 * 1024 * 1024;

/** Formulario con estado: muestra errores de validación devueltos por la server action. */
export function ActionForm({ action, children, className }: {
  action: (prev: ActionResult, form: FormData) => Promise<ActionResult>;
  children: ReactNode;
  className?: string;
}) {
  const errorMessage = useRef<HTMLDivElement>(null);
  const [state, formAction, pending] = useActionState(action, undefined);
  // Entre el clic y el botón bloqueado hay un instante: un segundo envío en ese momento se descarta
  const sending = useRef(false);
  useEffect(() => { if (!pending) sending.current = false; }, [pending, state]);
  const [tooBig, setTooBig] = useState(false);
  // Al guardar, React devuelve las listas desplegables a su valor anterior: se montan de nuevo con lo recién guardado
  const [saved, setSaved] = useState<{ state: ActionResult; times: number }>({ state: undefined, times: 0 });
  if (saved.state !== state) setSaved({ state, times: saved.times + (state?.ok ? 1 : 0) });

  useEffect(() => {
    if (state?.error) errorMessage.current?.focus();
  }, [state]);

  return (
    <form action={formAction} className={className} onSubmit={(event) => {
      if (sending.current) return event.preventDefault();
      const size = [...event.currentTarget.querySelectorAll<HTMLInputElement>("input[type=file]")].flatMap((field) => [...(field.files ?? [])]).reduce((sum, file) => sum + file.size, 0);
      setTooBig(size > MAX_UPLOAD);
      if (size > MAX_UPLOAD) return event.preventDefault();
      sending.current = true;
    }} onReset={(event) => {
      if (state?.error) event.preventDefault();
    }}>
      {tooBig && <div role="alert" className="col-span-full mb-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">Los archivos no pueden pasar de 4 MB en total. Reduce el tamaño e intenta de nuevo.</div>}
      {state?.error && (
        <div ref={errorMessage} role="alert" tabIndex={-1} className="col-span-full mb-4 scroll-mt-36 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          {state.error}
          {state.errors && (
            <ul className="mt-1 list-inside list-disc text-xs">
              {Object.entries(state.errors).map(([k, v]) => <li key={k}>{v}</li>)}
            </ul>
          )}
        </div>
      )}
      {state?.ok && <div role="status" className="col-span-full mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{state.ok}</div>}
      <Fragment key={saved.times}>{children}</Fragment>
    </form>
  );
}

/** Con `name` y `value`, varios botones comparten un formulario: solo el pulsado muestra que está enviando. */
export function SubmitButton({ children, className, pendingText = "Guardando…", disabled = false, name, value }: { children: ReactNode; className?: string; pendingText?: string; disabled?: boolean; name?: string; value?: string }) {
  const { pending, data } = useFormStatus();
  const mine = pending && (!name || data?.get(name) === value);
  return (
    <button type="submit" name={name} value={value} disabled={pending || disabled} className={className}>
      {mine ? pendingText : children}
    </button>
  );
}
