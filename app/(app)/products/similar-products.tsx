"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
type Hit = { id: string; sku: string; name: string; parentId: string | null };

/**
 * Al crear un producto, mira el nombre que se escribe y, si ya hay productos parecidos,
 * pregunta si es una variante de uno de ellos. No bloquea: solo avisa.
 */
export function SimilarProducts({ search }: { search: (name: string) => Promise<Hit[]> }) {
  const anchor = useRef<HTMLDivElement>(null);
  const [hits, setHits] = useState<Hit[]>([]);

  useEffect(() => {
    const input = anchor.current?.closest("form")?.querySelector<HTMLInputElement>('input[name="name"]');
    if (!input) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let seq = 0;
    const onInput = () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        const mine = ++seq;
        const value = input.value.trim();
        const found = value.length >= 4 ? await search(value).catch(() => []) : [];
        if (mine === seq) setHits(found);
      }, 400);
    };
    input.addEventListener("input", onInput);
    return () => { clearTimeout(timer); input.removeEventListener("input", onInput); };
  }, [search]);

  return (
    <div ref={anchor} aria-live="polite">
      {hits.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p className="font-medium">Ya existen productos parecidos. ¿Es una variante (otra talla, medida o color) de alguno?</p>
          <ul className="mt-1 space-y-0.5">
            {hits.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center gap-x-2">
                <Link href={`/products/${h.id}`} target="_blank" className="hover:underline"><span className="font-mono text-xs">{h.sku}</span> {h.name}</Link>
                <Link href={`/products/variants?product=${h.parentId ?? h.id}`} className="text-xs font-semibold text-[var(--ork-violet)] underline">Crear como variante</Link>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-amber-800">Si es un producto distinto, sigue llenando el formulario y guarda.</p>
        </div>
      )}
    </div>
  );
}
