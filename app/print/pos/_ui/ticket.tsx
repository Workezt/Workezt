"use client";

import { useEffect, type ReactNode } from "react";

/** Tiquete de 80 mm para impresora térmica. Con auto, abre el diálogo de impresión al cargar. */
export function Ticket({ children, auto }: { children: ReactNode; auto?: boolean }) {
  useEffect(() => {
    if (!auto) return;
    const t = setTimeout(() => window.print(), 300);
    return () => clearTimeout(t);
  }, [auto]);
  return (
    <>
      <style>{`@page { size: 80mm auto; margin: 3mm; } @media print { .no-print { display: none !important; } body { background: #fff; } }`}</style>
      <div className="no-print flex justify-center gap-2 py-4">
        <button type="button" onClick={() => window.print()} className="rounded-full bg-[var(--ork-purple)] px-4 py-2 text-sm font-medium text-white">Imprimir</button>
        <button type="button" onClick={() => window.close()} className="rounded-full border border-stone-300 px-4 py-2 text-sm">Cerrar</button>
      </div>
      <main className="mx-auto w-[76mm] bg-white px-1 pb-6 font-mono text-[11px] leading-snug text-black">{children}</main>
    </>
  );
}

export const Row = ({ l, r, bold }: { l: ReactNode; r: ReactNode; bold?: boolean }) => (
  <div className={`flex justify-between gap-2 ${bold ? "text-[13px] font-bold" : ""}`}><span>{l}</span><span className="shrink-0 tabular-nums">{r}</span></div>
);
export const Hr = () => <div className="my-1.5 border-t border-dashed border-black" />;
