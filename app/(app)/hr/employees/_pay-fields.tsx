"use client";

import { useState } from "react";
import { Field, input } from "@/components/ui-base";
import { money } from "@/lib/ui/format";
import { CONTRACT_TYPE, SALARY_PERIOD } from "@/lib/ui/hr-labels";
import { ARL_LABEL, INTEGRAL_MIN_SMMLV, isApprentice, isEmployment, legalMonthlyHours, monthlyBase, monthlyCost, payWindowsOf, type PayrollParams } from "@/lib/apps/payroll";

const sectionTitle = "pr-3 text-sm font-semibold text-[var(--ork-ink)]";
const EPS = ["Sura", "Sanitas", "Nueva EPS", "Compensar", "Salud Total", "Famisanar", "Coosalud", "Mutual Ser", "Aliansalud", "SOS"];
const PENSION = ["Colpensiones", "Porvenir", "Protección", "Colfondos", "Skandia"];
const SEVERANCE = ["Porvenir", "Protección", "Colfondos", "Skandia", "Fondo Nacional del Ahorro"];
const ARL = ["Sura", "Positiva", "Colmena", "Bolívar", "Axa Colpatria", "Liberty", "Equidad"];
const CAJA = ["Compensar", "Cafam", "Colsubsidio", "Comfama", "Comfenalco", "Comfandi", "Cajacopi", "Comfacundi"];
const BANKS = ["Bancolombia", "Davivienda", "BBVA", "Banco de Bogotá", "Nequi", "Daviplata", "Banco de Occidente", "Scotiabank Colpatria", "Banco Popular", "Itaú"];

export type PayEmp = {
  contractType: string; hireDate: string; contractEndDate: string; trialEndDate: string; contractNumber: string; workDescription: string; integralSalary: boolean;
  salaryAmount: string; salaryPeriod: string; bonusAmount: string; transportAllowance: boolean | null; workSchedule: string;
  paymentFrequency: string; payWindows: unknown; contractValue: string; taxId: string; paysOwnSocialSecurity: boolean;
  eps: string; afp: string; severanceFund: string; arl: string; arlRiskLevel: number; compensationFund: string;
  bankName: string; bankAccountType: string; bankAccountNumber: string;
};

function List({ id, items }: { id: string; items: string[] }) {
  return <datalist id={id}>{items.map((x) => <option key={x} value={x} />)}</datalist>;
}

/**
 * Contrato, pago, seguridad social y banco de la ficha. Cambia según el contrato (laboral, aprendiz o prestación
 * de servicios) y muestra al lado el costo mensual para la empresa mientras se escribe.
 */
export function PayFields({ e, canSalary, params }: { e: PayEmp; canSalary: boolean; params: PayrollParams }) {
  const [contract, setContract] = useState(e.contractType || "INDEFINITE");
  const [salary, setSalary] = useState(e.salaryAmount);
  const [period, setPeriod] = useState(e.salaryPeriod || "MONTHLY");
  const [bonus, setBonus] = useState(e.bonusAmount);
  const [transport, setTransport] = useState(e.transportAllowance === null ? "auto" : e.transportAllowance ? "yes" : "no");
  const [risk, setRisk] = useState(e.arlRiskLevel || 1);
  const [freq, setFreq] = useState(e.paymentFrequency || "MONTHLY");
  const [ownSs, setOwnSs] = useState(e.paysOwnSocialSecurity);
  const [integral, setIntegral] = useState(e.integralSalary);
  const employment = isEmployment(contract);
  const apprentice = isApprentice(contract);
  const windows = payWindowsOf(e.payWindows);
  const n = (v: string) => Number(String(v).replace(/[^\d.]/g, "")) || 0;
  const cost = monthlyCost({
    contractType: contract, salaryAmount: n(salary), salaryPeriod: period, bonusAmount: n(bonus), arlRiskLevel: risk,
    transportAllowance: transport === "auto" ? null : transport === "yes", paysOwnSocialSecurity: ownSs, integralSalary: integral && employment && !apprentice,
  }, params);
  const smmlv = params.minimumWage;
  const base = monthlyBase(n(salary), period);
  const parts = freq === "BIWEEKLY" ? 2 : freq === "PER_DELIVERY" ? 0 : 1;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="min-w-0 space-y-5">
        <fieldset className="grid min-w-0 gap-3 border-t border-[var(--ork-rule)] pt-4 sm:grid-cols-2 lg:grid-cols-3">
          <legend className={sectionTitle}>Contrato</legend>
          <Field label="Tipo de contrato">
            <select name="contractType" value={contract} onChange={(ev) => setContract(ev.target.value)} className={input}>
              {Object.entries(CONTRACT_TYPE).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </Field>
          <Field label="Número de contrato"><input name="contractNumber" defaultValue={e.contractNumber} className={input} /></Field>
          <Field label="Fecha de ingreso *"><input type="date" name="hireDate" required defaultValue={e.hireDate} className={input} /></Field>
          {contract !== "INDEFINITE" && (
            <Field label={contract === "WORK_OR_LABOR" ? "Terminación estimada de la obra" : contract === "FIXED_TERM" ? "Fin del contrato pactado *" : "Fin del contrato"}
              hint={contract === "FIXED_TERM" ? "Si no se avisa con 30 días, se renueva por el mismo término (art. 46 C.S.T.)." : undefined}>
              <input type="date" name="contractEndDate" required={contract === "FIXED_TERM"} defaultValue={e.contractEndDate} className={input} />
            </Field>
          )}
          {employment && !apprentice && (
            <Field label="Fin del periodo de prueba" hint="Máximo 2 meses; en término fijo, la quinta parte del contrato">
              <input type="date" name="trialEndDate" defaultValue={e.trialEndDate} className={input} />
            </Field>
          )}
          {contract === "WORK_OR_LABOR" && (
            <Field label="Obra o labor contratada" className="sm:col-span-2 lg:col-span-3"
              hint="Contrato laboral (art. 45 C.S.T.): tiene salario, prestaciones y seguridad social completas, y termina al entregar la obra o labor.">
              <textarea name="workDescription" rows={2} defaultValue={e.workDescription} className={input} placeholder="Ej. Montaje de la nueva línea de empaque. El contrato termina al entregarla." />
            </Field>
          )}
          {employment && (
            <Field label="Jornada">
              <select name="workSchedule" defaultValue={e.workSchedule || "FULL_TIME"} className={input}>
                <option value="FULL_TIME">Tiempo completo</option><option value="PART_TIME">Medio tiempo</option><option value="HOURLY">Por horas</option>
              </select>
            </Field>
          )}
        </fieldset>

        {canSalary && (
          <fieldset className="grid min-w-0 gap-3 border-t border-[var(--ork-rule)] pt-4 sm:grid-cols-2 lg:grid-cols-3">
            <legend className={sectionTitle}>{employment ? "Salario" : "Honorarios"}</legend>
            <Field label={apprentice ? "Apoyo de sostenimiento" : employment ? "Salario" : "Honorarios"}>
              <input name="salaryAmount" inputMode="numeric" value={salary} onChange={(ev) => setSalary(ev.target.value)} className={input} />
            </Field>
            {employment && !apprentice && (
              <label className="flex items-center gap-2 self-end pb-2 text-sm">
                <input type="checkbox" name="integralSalary" checked={integral} onChange={(ev) => setIntegral(ev.target.checked)} />
                Salario integral <span className="text-xs text-slate-500">(≥ {INTEGRAL_MIN_SMMLV} SMMLV)</span>
              </label>
            )}
            <Field label={employment ? "El salario es" : "Los honorarios son"}>
              <select name="salaryPeriod" value={period} onChange={(ev) => setPeriod(ev.target.value)} className={input}>
                {Object.entries(SALARY_PERIOD).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </Field>
            {!apprentice && (
              <Field label={employment ? "Bono mensual extra" : "Bono extra"}
                hint={employment && n(bonus) ? "Va aparte del salario: no suma a prima, cesantías, vacaciones ni parafiscales. Si supera el 40% de lo que gana, el excedente cotiza salud y pensión." : undefined}>
                <input name="bonusAmount" inputMode="numeric" placeholder="0" value={bonus} onChange={(ev) => setBonus(ev.target.value)} className={input} />
              </Field>
            )}
            {employment && !apprentice && !integral && (
              <Field label="Auxilio de transporte">
                <select name="transportAllowance" value={transport} onChange={(ev) => setTransport(ev.target.value)} className={input}>
                  <option value="auto">Automático (hasta 2 salarios mínimos)</option>
                  <option value="yes">Sí</option>
                  <option value="no">No (trabajo remoto o no aplica)</option>
                </select>
              </Field>
            )}
            {!employment && <>
              <Field label="Valor total del contrato"><input name="contractValue" inputMode="numeric" defaultValue={e.contractValue} className={input} /></Field>
              <Field label="NIT o RUT"><input name="taxId" defaultValue={e.taxId} className={input} /></Field>
              <label className="flex items-center gap-2 self-end pb-2 text-sm sm:col-span-2">
                <input type="checkbox" name="paysOwnSocialSecurity" checked={ownSs} onChange={(ev) => setOwnSs(ev.target.checked)} />
                Paga su propia seguridad social (planilla de independiente)
              </label>
            </>}
            {employment && !apprentice && base > 0 && base < smmlv && period !== "HOURLY" && (
              <p className="text-xs text-amber-700 sm:col-span-2 lg:col-span-3">Está por debajo del salario mínimo ({money(smmlv)}): solo es legal con jornada de medio tiempo o por horas.</p>
            )}
            {employment && period === "HOURLY" && n(salary) > 0 && (
              <p className="text-xs text-slate-500 sm:col-span-2 lg:col-span-3">Mes legal de {legalMonthlyHours()} horas (Ley 2101): equivale a {money(base)} al mes.</p>
            )}
            {integral && base > 0 && base < INTEGRAL_MIN_SMMLV * smmlv && (
              <p className="text-xs text-rose-700 sm:col-span-2 lg:col-span-3">El salario integral debe ser de al menos {money(INTEGRAL_MIN_SMMLV * smmlv)}.</p>
            )}
            {integral && <p className="text-xs text-slate-500 sm:col-span-2 lg:col-span-3">Ya incluye las prestaciones: no se le paga prima, cesantías ni auxilio de transporte, y cotiza sobre el 70%.</p>}
          </fieldset>
        )}

        {(employment || ownSs) && (
          <fieldset className="grid min-w-0 gap-3 border-t border-[var(--ork-rule)] pt-4 sm:grid-cols-2 lg:grid-cols-3">
            <legend className={sectionTitle}>Seguridad social{employment ? "" : " (la paga el contratista)"}</legend>
            <Field label="EPS"><input name="eps" list="hr-eps" defaultValue={e.eps} className={input} /></Field>
            <Field label="Fondo de pensiones"><input name="afp" list="hr-afp" defaultValue={e.afp} className={input} /></Field>
            {employment && !apprentice && <Field label="Fondo de cesantías"><input name="severanceFund" list="hr-ces" defaultValue={e.severanceFund} className={input} /></Field>}
            <Field label="ARL"><input name="arl" list="hr-arl" defaultValue={e.arl} className={input} /></Field>
            <Field label="Nivel de riesgo ARL">
              <select name="arlRiskLevel" value={risk} onChange={(ev) => setRisk(Number(ev.target.value))} className={input}>
                {ARL_LABEL.map((l, i) => <option key={l} value={i + 1}>{l}</option>)}
              </select>
            </Field>
            {employment && <Field label="Caja de compensación"><input name="compensationFund" list="hr-caja" defaultValue={e.compensationFund} className={input} /></Field>}
            <List id="hr-eps" items={EPS} /><List id="hr-afp" items={PENSION} /><List id="hr-ces" items={SEVERANCE} /><List id="hr-arl" items={ARL} /><List id="hr-caja" items={CAJA} />
          </fieldset>
        )}

        {canSalary && (
          <fieldset className="grid min-w-0 gap-3 border-t border-[var(--ork-rule)] pt-4 sm:grid-cols-2 lg:grid-cols-3">
            <legend className={sectionTitle}>Pago</legend>
            <Field label="Cada cuánto se le paga">
              <select name="paymentFrequency" value={freq} onChange={(ev) => setFreq(ev.target.value)} className={input}>
                <option value="MONTHLY">Mensual</option><option value="BIWEEKLY">Quincenal</option>
                {!employment && <option value="PER_DELIVERY">Por entrega o cuenta de cobro</option>}
              </select>
            </Field>
            {Array.from({ length: parts }, (_, i) => (
              <Field key={i} label={parts === 2 ? (i ? "Segundo pago" : "Primer pago") : "Se paga"} hint="Días del mes en que se consigna.">
                <div className="flex items-center gap-2 text-sm">
                  <span className="text-slate-500">del día</span>
                  <input name={`payFrom${i}`} type="number" min={1} max={31} placeholder={i ? "15" : "1"} defaultValue={windows[i]?.from || ""} className={`${input} w-16 text-center`} aria-label="Desde el día" />
                  <span className="text-slate-500">al</span>
                  <input name={`payTo${i}`} type="number" min={1} max={31} placeholder={i ? "20" : "5"} defaultValue={windows[i]?.to || ""} className={`${input} w-16 text-center`} aria-label="Hasta el día" />
                </div>
              </Field>
            ))}
            <Field label="Banco"><input name="bankName" list="hr-bank" defaultValue={e.bankName} className={input} /></Field>
            <Field label="Tipo de cuenta">
              <select name="bankAccountType" defaultValue={e.bankAccountType || "SAVINGS"} className={input}><option value="SAVINGS">Ahorros</option><option value="CHECKING">Corriente</option></select>
            </Field>
            <Field label="Número de cuenta"><input name="bankAccountNumber" inputMode="numeric" defaultValue={e.bankAccountNumber} className={input} /></Field>
            <List id="hr-bank" items={BANKS} />
          </fieldset>
        )}
      </div>

      {canSalary && (
        <aside className="h-fit rounded-xl border border-[var(--ork-rule)] p-4 text-sm lg:sticky lg:top-24">
          <CostBox cost={cost} params={params} />
        </aside>
      )}
    </div>
  );
}

/** Costo mensual estimado de la persona para la empresa, línea por línea. */
export function CostBox({ cost, params }: { cost: ReturnType<typeof monthlyCost>; params: PayrollParams }) {
  if (!cost) return <p className="text-xs text-slate-500">Escribe el salario u honorarios para ver cuánto le cuesta a la empresa cada mes.</p>;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-slate-500">{cost.kind === "contractor" ? "Le cuesta a la empresa" : "Costo total empresa"}</span>
        <span className="text-lg font-semibold tabular-nums">{money(cost.company)}</span>
      </div>
      <p className="text-xs text-slate-500">al mes · estimado</p>
      <ul className="flex flex-col gap-1 border-t border-[var(--ork-rule)] pt-2 text-xs">
        {cost.lines.map((l) => (
          <li key={l.label} className="flex justify-between gap-2">
            <span className="text-slate-500">{l.label}{l.hint && <span className="opacity-70"> · {l.hint}</span>}</span>
            <span className="tabular-nums">{money(l.amount)}</span>
          </li>
        ))}
      </ul>
      {cost.kind === "employee" && (
        <div className="flex justify-between gap-2 border-t border-[var(--ork-rule)] pt-2 text-xs">
          <span className="text-slate-500">Le llega a la persona (aprox.)</span><span className="tabular-nums">{money(cost.employeeNet)}</span>
        </div>
      )}
      {cost.reference.map((r) => <p key={r.label} className="text-xs text-slate-500">{r.label}: {money(r.amount)}</p>)}
      <p className="text-[11px] text-slate-500">
        Base {params.year}: salario mínimo {money(params.minimumWage)} · auxilio {money(params.transportAllowance)}
        {cost.kind === "employee" && cost.exempt ? " · exonerada de salud, SENA e ICBF (menos de 10 salarios mínimos)" : ""}. Es una referencia, no reemplaza la liquidación de nómina.
      </p>
    </div>
  );
}
