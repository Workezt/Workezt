const MODES = [
  ["now", "Mover ahora", "Ya está en el destino."],
  ["transit", "Enviar en camino", "Sale ya; el destino confirma cuando llegue."],
  ["pending", "Dejar pendiente", "Bodega lo prepara y lo valida después."],
] as const;

/** Cómo viaja un traslado entre almacenes. */
export function TransferModes() {
  return (
    <fieldset className="space-y-2 text-sm">
      <legend className="mb-1 text-xs font-medium text-stone-700">¿Cómo se hace el traslado?</legend>
      {MODES.map(([k, title, text], i) => (
        <label key={k} className="flex cursor-pointer items-start gap-2 rounded-lg border border-stone-200 px-3 py-2 has-checked:border-[var(--ork-violet)]">
          <input type="radio" name="how" value={k} defaultChecked={i === 0} className="mt-0.5 accent-[var(--ork-violet)]" />
          <span><b className="font-medium">{title}</b><span className="block text-xs text-stone-500">{text}</span></span>
        </label>
      ))}
      <label className="flex items-center gap-2 pt-1 text-xs text-stone-600"><input type="checkbox" name="force" value="1" className="accent-[var(--ork-violet)]" /> Usar también lo apartado para otras salidas</label>
    </fieldset>
  );
}
