import Link from "@/components/plink";
import type { getFieldDefs } from "@/lib/core/custom-fields";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { CustomFieldInputs } from "@/components/custom-fields";
import { CustomLines } from "@/components/custom-lines";
import { btn } from "@/components/ui";
import { saveRecord } from "../actions";

type Defs = Awaited<ReturnType<typeof getFieldDefs>>;
type Choice = { id: string; name: string };

export function RecordForm({ ent, defs, lineDefs, relations, users, locked, initial, record }: {
  ent: { key: string; hasLines: boolean }; defs: Defs; lineDefs: Defs; relations: Record<string, Choice[]>; users: Choice[]; locked?: string[];
  /** Valores con los que se abre un registro nuevo (p. ej. desde un pedido) */ initial?: Record<string, unknown>;
  record?: { id: string; /** Versión que se está editando */ seen: string; data: Record<string, unknown>; lines: Record<string, unknown>[] };
}) {
  return (
    <ActionForm action={saveRecord} className="max-w-4xl overflow-hidden rounded-2xl border border-[var(--ork-rule)] bg-white/90 shadow-sm">
      <input type="hidden" name="entityKey" value={ent.key} />
      {record && <><input type="hidden" name="id" value={record.id} /><input type="hidden" name="seen" value={record.seen} /></>}
      <section className="border-t-4 border-[var(--brand)] px-5 py-6 sm:px-8 sm:py-7">
        <h2 className="font-display text-lg font-semibold text-[var(--ork-ink)]">Datos del registro</h2>
        {defs.some((d) => d.required) && <p className="mt-1 text-sm text-slate-500">Los campos con * son obligatorios.</p>}
        <div className="mt-5">
          <CustomFieldInputs defs={defs} values={record?.data ?? initial} locked={locked} users={users} relations={relations} legend={null} recordLayout />
        </div>
      </section>
      {ent.hasLines && (
        <section className="border-t border-[var(--ork-rule)] px-5 py-6 sm:px-8">
          <h2 className="mb-3 font-display text-lg font-semibold text-[var(--ork-ink)]">Líneas del registro</h2>
          <CustomLines defs={lineDefs.map((d) => ({ key: d.key, label: d.label, type: d.type, options: d.options, validation: d.validation, required: d.required }))} relations={relations} users={users} locked={locked} initial={record?.lines} />
        </section>
      )}
      <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--ork-rule)] px-5 py-4 sm:px-8">
        <Link href={record ? `/x/${ent.key}/${record.id}` : `/x/${ent.key}`} className={btn.secondary}>Cancelar</Link>
        <SubmitButton className={btn.primary} pendingText="Guardando…">{record ? "Guardar cambios" : "Crear registro"}</SubmitButton>
      </div>
    </ActionForm>
  );
}
