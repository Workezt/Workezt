"use client";

import { useMemo, useState } from "react";
import { Field, input } from "@/components/ui-base";
import { money } from "@/lib/ui/format";
import { ARL_LABEL, monthlyCost, type PayProfile, type PayrollParams } from "@/lib/apps/payroll";

type Kind = "employee" | "services" | "apprentice";

const profileFor = (kind: Kind, salary: number, risk: number, transport: boolean | null): PayProfile => ({
  contractType: kind === "employee" ? "INDEFINITE" : kind === "services" ? "CIVIL" : "APPRENTICESHIP",
  salaryAmount: salary, salaryPeriod: "MONTHLY", arlRiskLevel: risk, transportAllowance: transport, paysOwnSocialSecurity: true,
});

/** El salario más alto cuyo costo total para la empresa cabe en `budget`. */
function salaryForBudget(budget: number, kind: Kind, risk: number, transport: boolean | null, params: PayrollParams) {
  const cost = (s: number) => monthlyCost(profileFor(kind, s, risk, transport), params)?.company ?? 0;
  // El costo da un salto en 2 salarios mínimos (deja de pagarse el auxilio): se busca a cada lado y se queda el mejor
  const search = (a: number, b: number) => {
    let lo = a, hi = b;
    if (cost(lo) > budget) return 0;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (cost(mid) <= budget) lo = mid; else hi = mid;
    }
    return lo;
  };
  const line = 2 * params.minimumWage;
  const best = Math.max(search(0, Math.min(budget, line)), budget > line ? search(line + 1, budget) : 0);
  return Math.floor(best / 1000) * 1000;
}

/** "Si ofrezco X, ¿cuánto le cuesta a la empresa?" y al revés, desde un presupuesto. */
export function SalarySimulator({ params }: { params: PayrollParams }) {
  const [mode, setMode] = useState<"offer" | "budget">("offer");
  const [amount, setAmount] = useState(3_000_000);
  const [kind, setKind] = useState<Kind>("employee");
  const [risk, setRisk] = useState(1);
  const [remote, setRemote] = useState(false);
  const [open, setOpen] = useState(false);

  const t = remote ? false : null;
  const salary = mode === "offer" ? amount : salaryForBudget(amount, kind, risk, t, params);
  const cost = useMemo(() => monthlyCost(profileFor(kind, salary, risk, t), params), [kind, salary, risk, t, params]);
  const asContractor = monthlyCost(profileFor("services", salary, risk, t), params);
  const smmlv = params.minimumWage;

  return (
    <div className="grid gap-3 text-sm">
      <div className="inline-flex rounded-lg border border-[var(--ork-rule)] p-0.5 text-xs">
        {([["offer", "Si ofrezco…"], ["budget", "Tengo un presupuesto de…"]] as const).map(([m, l]) => (
          <button key={m} type="button" onClick={() => setMode(m)}
            className={`flex-1 rounded-md px-2 py-1 ${mode === m ? "bg-[var(--ork-paper-light)] font-medium" : "text-slate-500"}`}>{l}</button>
        ))}
      </div>
      <Field label={mode === "offer" ? (kind === "services" ? "Honorarios mensuales" : "Salario mensual") : "Costo total mensual que puede asumir la empresa"}>
        <input inputMode="numeric" value={amount ? amount.toLocaleString("es-CO") : ""} onChange={(e) => setAmount(Number(e.target.value.replace(/\D/g, "")) || 0)} className={input} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Contrato">
          <select value={kind} onChange={(e) => setKind(e.target.value as Kind)} className={input}>
            <option value="employee">Laboral (indefinido, fijo u obra)</option>
            <option value="services">Prestación de servicios</option>
            <option value="apprentice">Aprendiz SENA</option>
          </select>
        </Field>
        <Field label="Riesgo ARL">
          <select value={risk} onChange={(e) => setRisk(Number(e.target.value))} disabled={kind === "services"} className={input}>
            {ARL_LABEL.map((l, i) => <option key={l} value={i + 1}>{l}</option>)}
          </select>
        </Field>
      </div>
      {kind === "employee" && salary <= 2 * smmlv && (
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={remote} onChange={(e) => setRemote(e.target.checked)} /> Trabajo 100% remoto (sin auxilio de transporte)
        </label>
      )}

      {cost ? (
        <div className="grid gap-2 rounded-xl border border-[var(--ork-rule)] p-3">
          {mode === "budget" && (
            <div className="flex items-baseline justify-between gap-2"><span className="text-slate-500">Puedes ofrecer hasta</span><span className="text-lg font-semibold tabular-nums">{money(salary)}</span></div>
          )}
          <div className="flex items-baseline justify-between gap-2"><span className="text-slate-500">Le cuesta a la empresa</span><span className="text-xl font-semibold tabular-nums">{money(cost.company)}</span></div>
          <div className="flex justify-between gap-2 text-xs text-slate-500">
            <span>al mes{salary ? ` · ${(cost.company / salary).toFixed(2)}× el ${kind === "services" ? "honorario" : "salario"}` : ""}</span>
            <span className="tabular-nums">{money(cost.company * 12)} al año</span>
          </div>
          {cost.kind === "employee" && (
            <div className="flex justify-between gap-2 border-t border-[var(--ork-rule)] pt-2 text-xs">
              <span className="text-slate-500">Le llega a la persona (aprox., antes de retención)</span><span className="tabular-nums">{money(cost.employeeNet)}</span>
            </div>
          )}
          {kind === "employee" && asContractor && (
            <p className="text-xs text-slate-500">
              Por prestación de servicios, el mismo valor cuesta {money(asContractor.company)} (la persona paga su seguridad social y no tiene prestaciones).
              Ojo: si cumple horario y recibe órdenes, la ley lo considera contrato laboral.
            </p>
          )}
          <button type="button" className="justify-self-start text-xs text-[var(--ork-accent,#7c3aed)] hover:underline" onClick={() => setOpen((o) => !o)}>
            {open ? "Ocultar detalle" : "Ver de dónde sale"}
          </button>
          {open && (
            <ul className="flex flex-col gap-1 border-t border-[var(--ork-rule)] pt-2 text-xs">
              {cost.lines.map((l) => (
                <li key={l.label} className="flex justify-between gap-2"><span className="text-slate-500">{l.label}{l.hint && <span className="opacity-70"> · {l.hint}</span>}</span><span className="tabular-nums">{money(l.amount)}</span></li>
              ))}
              {cost.reference.map((r) => <li key={r.label} className="flex justify-between gap-2 text-slate-500"><span>{r.label}</span><span className="tabular-nums">{money(r.amount)}</span></li>)}
            </ul>
          )}
        </div>
      ) : <p className="text-xs text-slate-500">Escribe un valor para simular.</p>}

      {kind === "employee" && salary > 0 && salary < smmlv && <p className="text-xs text-amber-700">Está por debajo del salario mínimo ({money(smmlv)}): no es legal para tiempo completo.</p>}
      {kind === "employee" && salary >= 13 * smmlv && <p className="text-xs text-slate-500">Desde 13 salarios mínimos se puede pactar salario integral (sin prima ni cesantías); este cálculo usa salario ordinario.</p>}
      <p className="text-[11px] text-slate-500">Base {params.year}: salario mínimo {money(smmlv)} · auxilio {money(params.transportAllowance)}. Estimado; no reemplaza la liquidación de nómina.</p>
    </div>
  );
}
