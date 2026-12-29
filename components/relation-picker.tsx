"use client";

import { useCallback } from "react";
import { lookupRelated } from "@/app/(app)/lookup-actions";
import { RecordPicker } from "./record-picker";

/** Campo de relación que busca en el servidor. En las líneas, un lote se busca solo entre los de su producto. */
export function RelationPicker({ target, value, valueName, name, onChange, label, productId, required }: {
  target: string; value: string; valueName?: string; name?: string; onChange?: (id: string) => void; label?: string; productId?: string; required?: boolean;
}) {
  const search = useCallback((q: string) => lookupRelated(target, q, productId), [target, productId]);
  return <RecordPicker name={name} label={label} search={search} required={required} floating initial={value ? { id: value, name: valueName ?? "Valor guardado" } : null} onChange={(it) => onChange?.(it?.id ?? "")} />;
}
