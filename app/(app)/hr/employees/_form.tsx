import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Field, input } from "@/components/ui";
import { BLOOD_TYPES, DEPENDENT_RELATION, EDUCATION_LEVEL, EMPLOYEE_STATUS, MARITAL_STATUS, optsT, SEX, TERMINATION_REASON } from "@/lib/ui/hr-labels";
import type { PayrollParams } from "@/lib/apps/payroll";
import { saveEmployee } from "../actions";
import { isoDay, Select } from "../_ui";
import { PayFields } from "./_pay-fields";

const DOC_TYPES = [["CC", "Cédula de ciudadanía"], ["CE", "Cédula de extranjería"], ["TI", "Tarjeta de identidad"], ["PPT", "Permiso por protección temporal"], ["PASAPORTE", "Pasaporte"], ["NIT", "NIT"]];
const txt = (v: unknown) => (v == null ? "" : String(v));

const sectionTitle = "pr-3 text-sm font-semibold text-[var(--ork-ink)]";

type Emp = {
  id: string; name: string; email: string | null; documentNumber: string | null; phone: string | null; position: string | null; departmentId: string | null;
  managerId: string | null; contractType: string; status: string; site: string | null; hireDate: Date | null; terminationDate: Date | null;
  salaryAmount: unknown; salaryPeriod: string; eps: string | null; afp: string | null; arl: string | null; userId: string | null;
  documentType: string; city: string | null; birthDate: Date | null; privateEmail: string | null; privatePhone: string | null; privateAddress: string | null;
  emergencyContact: string | null; emergencyRelation: string | null; emergencyPhone: string | null; workDescription: string | null; workSchedule: string;
  arlRiskLevel: number; severanceFund: string | null; compensationFund: string | null; transportAllowance: boolean | null; bonusAmount: unknown;
  paymentFrequency: string; payWindows: unknown; contractValue: unknown; taxId: string | null; paysOwnSocialSecurity: boolean;
  bankName: string | null; bankAccountType: string; bankAccountNumber: string | null; hrNotes: string | null;
  contractNumber: string | null; contractEndDate: Date | null; trialEndDate: Date | null; terminationReason: string | null; integralSalary: boolean; costCenter: string | null;
  sex: string | null; maritalStatus: string | null; bloodType: string | null; nationality: string | null; birthPlace: string | null;
  documentIssueDate: Date | null; documentIssuePlace: string | null; educationLevel: string | null; profession: string | null; dependents: unknown;
};
const opts = (m: Record<string, string>) => Object.entries(m).map(([value, label]) => ({ value, label }));
type Dep = { name: string; relation: string; documentNumber?: string; birthDate?: string };

export function EmployeeForm({ employee, departments, managers, users, canSalary, candidate, params }: {
  employee?: Emp; departments: { id: string; name: string }[]; managers: { id: string; name: string }[];
  /** Usuarios de la organización sin ficha (para vincular acceso existente) */
  users: { id: string; name: string; email: string }[]; canSalary: boolean; params: PayrollParams;
  /** Candidato de Selección que se está contratando: precarga sus datos */
  candidate?: { id: string; fullName: string; email: string | null; phone: string | null; position: string } | null;
}) {
  const e = employee;
  return (
    <ActionForm action={saveEmployee} className="space-y-5">
      {e && <input type="hidden" name="id" value={e.id} />}
      {candidate && <input type="hidden" name="candidateId" value={candidate.id} />}
      <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <legend className={sectionTitle}>Datos del colaborador</legend>
        <Field label="Nombre completo *"><input name="name" required defaultValue={e?.name ?? candidate?.fullName} className={input} /></Field>
        <Field label="Tipo de documento"><Select name="documentType" defaultValue={e?.documentType ?? "CC"} options={DOC_TYPES.map(([value, label]) => ({ value, label }))} /></Field>
        <Field label="Número de documento"><input name="documentNumber" defaultValue={e?.documentNumber ?? ""} className={input} /></Field>
        <Field label="Correo"><input type="email" name="email" defaultValue={e?.email ?? candidate?.email ?? ""} className={input} /></Field>
        <Field label="Teléfono"><input name="phone" type="tel" autoComplete="tel" defaultValue={e?.phone ?? candidate?.phone ?? ""} className={input} /></Field>
        <Field label="Cargo *"><input name="position" required defaultValue={e?.position ?? candidate?.position ?? ""} className={input} /></Field>
        <Field label="Departamento"><Select name="departmentId" defaultValue={e?.departmentId} empty="—" options={departments.map((d) => ({ value: d.id, label: d.name }))} /></Field>
        <Field label="Jefe inmediato"><Select name="managerId" defaultValue={e?.managerId} empty="— Sin jefe (cabeza del organigrama)" options={managers.filter((m) => m.id !== e?.id).map((m) => ({ value: m.id, label: m.name }))} /></Field>
        <Field label="Sede"><input name="site" defaultValue={e?.site ?? ""} className={input} /></Field>
        <Field label="Centro de costo"><input name="costCenter" defaultValue={e?.costCenter ?? ""} placeholder="Administración, Producción…" className={input} /></Field>
        <Field label="Estado" hint={e ? "Al marcarlo como retirado se desactiva su acceso." : undefined}><Select name="status" defaultValue={e?.status ?? "ACTIVE"} options={optsT(EMPLOYEE_STATUS)} /></Field>
      </fieldset>
      {e && (
        <details className="rounded-lg border border-[var(--ork-rule)] p-4" open={e.status === "TERMINATED"}>
          <summary className="cursor-pointer text-sm font-semibold">Retiro</summary>
          <p className="mt-2 text-xs text-slate-500">Solo si cambias el estado a Retirado. La fecha es la del último día trabajado (no la del fin del contrato); si la dejas vacía se usa hoy.</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="Fecha de retiro"><input type="date" name="terminationDate" defaultValue={isoDay(e.terminationDate)} className={input} /></Field>
            <Field label="Motivo del retiro"><Select name="terminationReason" defaultValue={e.terminationReason} empty="—" options={opts(TERMINATION_REASON)} /></Field>
          </div>
        </details>
      )}
      {/* Sin permiso de nómina los valores de pago no se envían al navegador (no basta con ocultar los campos); al guardar, el servidor no los toca */}
      <PayFields canSalary={canSalary} params={params} e={{
        contractType: e?.contractType ?? "INDEFINITE", hireDate: isoDay(e?.hireDate), contractEndDate: isoDay(e?.contractEndDate), trialEndDate: isoDay(e?.trialEndDate),
        contractNumber: txt(e?.contractNumber), integralSalary: canSalary && Boolean(e?.integralSalary), workDescription: txt(e?.workDescription),
        salaryAmount: canSalary && e?.salaryAmount != null ? String(Number(e.salaryAmount)) : "", salaryPeriod: e?.salaryPeriod ?? "MONTHLY",
        bonusAmount: canSalary && e?.bonusAmount != null ? String(Number(e.bonusAmount)) : "", transportAllowance: canSalary ? e?.transportAllowance ?? null : null, workSchedule: e?.workSchedule ?? "FULL_TIME",
        paymentFrequency: e?.paymentFrequency ?? "MONTHLY", payWindows: canSalary ? e?.payWindows ?? [] : [], contractValue: canSalary && e?.contractValue != null ? String(Number(e.contractValue)) : "",
        taxId: canSalary ? txt(e?.taxId) : "", paysOwnSocialSecurity: e?.paysOwnSocialSecurity ?? false, eps: txt(e?.eps), afp: txt(e?.afp), severanceFund: txt(e?.severanceFund),
        arl: txt(e?.arl), arlRiskLevel: e?.arlRiskLevel ?? 1, compensationFund: txt(e?.compensationFund),
        bankName: canSalary ? txt(e?.bankName) : "", bankAccountType: e?.bankAccountType ?? "SAVINGS", bankAccountNumber: canSalary ? txt(e?.bankAccountNumber) : "",
      }} />
      <details className="rounded-lg border border-[var(--ork-rule)] p-4" open={!e}>
        <summary className="cursor-pointer text-sm font-semibold">Datos personales, beneficiarios y contacto de emergencia</summary>
        <p className="mt-2 text-xs text-slate-500">La persona también puede actualizar su contacto y dirección desde el portal.</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <Field label="Fecha de expedición del documento"><input type="date" name="documentIssueDate" defaultValue={isoDay(e?.documentIssueDate)} className={input} /></Field>
          <Field label="Lugar de expedición"><input name="documentIssuePlace" defaultValue={txt(e?.documentIssuePlace)} className={input} /></Field>
          <Field label="Nacionalidad"><input name="nationality" defaultValue={txt(e?.nationality) || (e ? "" : "Colombiana")} className={input} /></Field>
          <Field label="Fecha de nacimiento"><input type="date" name="birthDate" defaultValue={isoDay(e?.birthDate)} className={input} /></Field>
          <Field label="Lugar de nacimiento"><input name="birthPlace" defaultValue={txt(e?.birthPlace)} className={input} /></Field>
          <Field label="Sexo"><Select name="sex" defaultValue={e?.sex} empty="—" options={opts(SEX)} /></Field>
          <Field label="Estado civil"><Select name="maritalStatus" defaultValue={e?.maritalStatus} empty="—" options={opts(MARITAL_STATUS)} /></Field>
          <Field label="Tipo de sangre (RH)" hint="Para brigadas y emergencias"><Select name="bloodType" defaultValue={e?.bloodType} empty="—" options={BLOOD_TYPES.map((b) => ({ value: b, label: b }))} /></Field>
          <Field label="Nivel de estudios"><Select name="educationLevel" defaultValue={e?.educationLevel} empty="—" options={opts(EDUCATION_LEVEL)} /></Field>
          <Field label="Profesión u oficio"><input name="profession" defaultValue={txt(e?.profession)} className={input} /></Field>
          <Field label="Correo personal"><input type="email" name="privateEmail" defaultValue={txt(e?.privateEmail)} className={input} /></Field>
          <Field label="Celular personal"><input name="privatePhone" type="tel" defaultValue={txt(e?.privatePhone)} className={input} /></Field>
          <Field label="Ciudad"><input name="city" defaultValue={txt(e?.city)} className={input} /></Field>
          <Field label="Dirección de residencia" className="sm:col-span-2"><input name="privateAddress" defaultValue={txt(e?.privateAddress)} className={input} /></Field>
          <Field label="Contacto de emergencia"><input name="emergencyContact" defaultValue={txt(e?.emergencyContact)} className={input} /></Field>
          <Field label="Parentesco"><input name="emergencyRelation" placeholder="Madre, pareja…" defaultValue={txt(e?.emergencyRelation)} className={input} /></Field>
          <Field label="Teléfono de emergencia"><input name="emergencyPhone" type="tel" defaultValue={txt(e?.emergencyPhone)} className={input} /></Field>
        </div>
        <DependentsFields rows={Array.isArray(e?.dependents) ? (e.dependents as Dep[]) : []} />
      </details>
      <Field label="Notas de Talento humano (privadas)"><textarea name="hrNotes" rows={2} defaultValue={txt(e?.hrNotes)} className={input} /></Field>
      <fieldset className="grid min-w-0 gap-3 border-t border-[var(--ork-rule)] pt-4 sm:grid-cols-2">
        <legend className={sectionTitle}>Acceso al portal</legend>
        <Field label="Usuario de Workezt vinculado" hint="Da acceso al portal del colaborador con su propio usuario.">
          <Select name="userId" defaultValue={e?.userId} empty="— Sin usuario" options={users.map((u) => ({ value: u.id, label: `${u.name} · ${u.email}` }))} />
        </Field>
        {!e && (
          <label className="flex items-start gap-2 self-end pb-2 text-sm text-slate-700">
            <input type="checkbox" name="createAccount" className="mt-1" />
            <span>Crear acceso al portal con su correo (rol Colaborador; contraseña inicial = documento)</span>
          </label>
        )}
      </fieldset>
      <SubmitButton className={btn.primary}>{e ? "Guardar cambios" : "Vincular colaborador"}</SubmitButton>
    </ActionForm>
  );
}

/** Beneficiarios (caja de compensación, EPS y deducción por dependientes): los guardados más dos filas vacías. */
function DependentsFields({ rows }: { rows: Dep[] }) {
  const all = [...rows, { name: "", relation: "HIJO" }, { name: "", relation: "HIJO" }];
  return (
    <div className="mt-4">
      <input type="hidden" name="dependentsPresent" value="1" />
      <p className="mb-2 text-xs font-medium text-slate-600">Beneficiarios <span className="font-normal text-slate-400">· para dejar uno, borra su nombre</span></p>
      <div className="space-y-2">
        {all.map((d, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-[2fr_1.3fr_1fr_1fr]">
            <input name="depName" aria-label="Nombre del beneficiario" placeholder="Nombre completo" defaultValue={d.name} className={input} />
            <select name="depRelation" aria-label="Parentesco" defaultValue={d.relation} className={input}>{Object.entries(DEPENDENT_RELATION).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            <input name="depDocument" aria-label="Documento" placeholder="Documento" defaultValue={d.documentNumber ?? ""} className={input} />
            <input name="depBirthDate" type="date" aria-label="Fecha de nacimiento" defaultValue={d.birthDate ?? ""} className={input} />
          </div>
        ))}
      </div>
    </div>
  );
}
