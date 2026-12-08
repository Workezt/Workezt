const MODES = [
  ["now", "Mover ahora", "Ya está en el destino."],
  ["transit", "Enviar en camino", "Sale ya; el destino confirma cuando llegue."],
  ["pending", "Dejar pendiente", "Bodega lo prepara y lo valida después."],
] as const;

/**
 * Cómo viaja un traslado entre almacenes. Si el destino tiene responsables y quien envía no es uno de ellos,
 * no se ofrece «Mover ahora»: sale en camino y el responsable confirma la llegada.
 */
export function TransferModes({ receiver, dispatcher }: { /** Quién recibe en el destino, si no es quien envía */ receiver?: string; /** Quién despacha desde el origen, si no es quien pide */ dispatcher?: string }) {
  if (dispatcher) {
    // Bodega de origen ajena: solo se puede pedir; su responsable lo despacha
    return (
      <fieldset key={`d-${dispatcher}`} className="space-y-2 text-sm">
        <input type="hidden" name="how" value="pending" />
        <p className="rounded-lg bg-[var(--ork-lavender)]/30 px-3 py-2 text-xs text-stone-700">Esta bodega la maneja <b>{dispatcher}</b>: el traslado queda pendiente y esa persona lo despacha. Le avisamos al crearlo.</p>
      </fieldset>
    );
  }
  const modes = receiver ? MODES.filter(([k]) => k !== "now") : MODES;
  return (
    <fieldset key={receiver ?? "-"} className="space-y-2 text-sm">
      <legend className="mb-1 text-xs font-medium text-stone-700">¿Cómo se hace el traslado?</legend>
      {receiver && <p className="rounded-lg bg-[var(--ork-lavender)]/30 px-3 py-2 text-xs text-stone-700">Esta bodega la recibe <b>{receiver}</b>: el traslado sale en camino y solo esa persona confirma la llegada.</p>}
      {modes.map(([k, title, text], i) => (
        <label key={k} className="flex cursor-pointer items-start gap-2 rounded-lg border border-stone-200 px-3 py-2 has-checked:border-[var(--ork-violet)]">
          <input type="radio" name="how" value={k} defaultChecked={i === 0} className="mt-0.5 accent-[var(--ork-violet)]" />
          <span><b className="font-medium">{title}</b><span className="block text-xs text-stone-500">{k === "transit" && receiver ? `Sale ya; ${receiver} confirma cuando llegue.` : text}</span></span>
        </label>
      ))}
      <label className="flex items-center gap-2 pt-1 text-xs text-stone-600"><input type="checkbox" name="force" value="1" className="accent-[var(--ork-violet)]" /> Usar también lo apartado para otras salidas</label>
    </fieldset>
  );
}
