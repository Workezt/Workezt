"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Imagen principal del producto dentro de su formulario: clic para elegir, vista previa inmediata
 * y opción de quitarla. Se guarda junto con el resto de la ficha (botón Guardar).
 */
export function ImagePicker({ currentUrl, initials, tone, size = 84, disabled }: { currentUrl?: string; initials: string; tone: string; size?: number; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<string | undefined>(currentUrl);
  const [removed, setRemoved] = useState(false);
  useEffect(() => () => { if (preview?.startsWith("blob:")) URL.revokeObjectURL(preview); }, [preview]);

  const pick = (f?: File) => {
    if (!f) return;
    setPreview(URL.createObjectURL(f));
    setRemoved(false);
  };
  const shown = removed ? undefined : preview;

  return (
    <div className="flex shrink-0 flex-col items-center gap-1">
      <button type="button" disabled={disabled} onClick={() => input.current?.click()} title={disabled ? undefined : "Cambiar imagen"}
        className="group relative grid place-items-center overflow-hidden rounded-xl font-semibold text-white ring-[var(--ork-violet)] transition hover:ring-2 disabled:cursor-default disabled:hover:ring-0"
        style={{ width: size, height: size, background: shown ? undefined : `linear-gradient(135deg, ${tone}, ${tone}cc)`, fontSize: size * 0.32 }}>
        {shown ? <img src={shown} alt="Imagen del producto" className="h-full w-full object-cover" /> : <span aria-hidden="true">{initials}</span>}
        {!disabled && <span className="absolute inset-x-0 bottom-0 bg-black/55 py-0.5 text-[10px] font-medium opacity-0 transition group-hover:opacity-100">{shown ? "Cambiar" : "Subir foto"}</span>}
      </button>
      <input ref={input} type="file" name="image" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
      {removed && <input type="hidden" name="removeImage" value="1" />}
      {shown && !disabled && (
        <button type="button" className="text-[11px] text-stone-500 hover:text-rose-600" onClick={() => { setRemoved(true); if (input.current) input.current.value = ""; }}>Quitar foto</button>
      )}
    </div>
  );
}
