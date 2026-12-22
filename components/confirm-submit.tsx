"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";

/** Botón de envío que pide confirmación antes de una acción que no se deshace (anular, reversar). */
export function ConfirmSubmit({ children, message, className, pendingText = "…" }: { children: ReactNode; message: string; className?: string; pendingText?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className={className} onClick={(e) => { if (!window.confirm(message)) e.preventDefault(); }}>
      {pending ? pendingText : children}
    </button>
  );
}
