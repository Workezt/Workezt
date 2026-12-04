"use client";

import { useEffect, useRef } from "react";

/**
 * Refleja el tipo de producto elegido en el formulario (data-kind) para mostrar solo los campos que aplican:
 * un servicio no lleva existencias ni stock mínimo. Es solo presentación: el servidor valida igual.
 */
export function KindSync() {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const form = ref.current?.closest("form");
    const select = form?.querySelector<HTMLSelectElement | HTMLInputElement>('[name="kind"]');
    if (!form || !select) return;
    const sync = () => { form.dataset.kind = select.value; };
    sync();
    select.addEventListener("change", sync);
    return () => select.removeEventListener("change", sync);
  }, []);
  return <span ref={ref} hidden />;
}
