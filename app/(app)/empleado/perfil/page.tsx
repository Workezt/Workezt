import { ActionForm, SubmitButton } from "@/components/action-form";
import { btn, Card, Field, input, PageHeader } from "@/components/ui";
import { CONTRACT_TYPE, EDUCATION_LEVEL, EMPLOYEE_STATUS, MARITAL_STATUS, SALARY_PERIOD } from "@/lib/ui/hr-labels";
import { money } from "@/lib/ui/format";
import { updateMyProfile } from "../../hr/actions";
import { dday, Pill } from "../../hr/_ui";
import { NoProfile, portal } from "../_me";

export const metadata = { title: "Mi perfil" };

export default async function MyProfile() {
  const { ctx, me } = await portal();
  if (!me) return <NoProfile title="Mi perfil" />;
  const rows: [string, React.ReactNode][] = [
    ["Documento", me.documentNumber ?? "—"], ["Correo", me.email ?? ctx.user.email], ["Cargo", me.position ?? "—"], ["Departamento", me.department?.name ?? "—"],
    ["Jefe inmediato", me.manager?.name ?? "—"], ["Sede", me.site ?? "—"], ["Fecha de ingreso", dday(me.hireDate)], ["Contrato", CONTRACT_TYPE[me.contractType]],
    ...(me.contractEndDate ? [["Fin del contrato", dday(me.contractEndDate)] as [string, React.ReactNode]] : []),
    ["Salario", me.salaryAmount != null ? `${money(me.salaryAmount)} · ${SALARY_PERIOD[me.salaryPeriod]}` : "—"],
    ["EPS", me.eps ?? "—"], ["Fondo de pensiones", me.afp ?? "—"], ["Fondo de cesantías", me.severanceFund ?? "—"], ["ARL", me.arl ?? "—"],
    ["Caja de compensación", me.compensationFund ?? "—"],
    ["Se te paga", me.paymentFrequency === "BIWEEKLY" ? "Quincenal" : me.paymentFrequency === "PER_DELIVERY" ? "Por cuenta de cobro" : "Mensual"],
    ["Cuenta de pago", me.bankName ? `${me.bankName} · ${me.bankAccountType === "CHECKING" ? "corriente" : "ahorros"}${me.bankAccountNumber ? ` terminada en ${me.bankAccountNumber.slice(-4)}` : ""}` : "—"],
    ["Estado", <Pill key="s" map={EMPLOYEE_STATUS} value={me.status} />],
  ];
  return (
    <>
      <PageHeader title={me.name} subtitle="Tus datos laborales. Si algo no está bien, crea una solicitud a talento humano." />
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2" title="Datos laborales">
          <dl className="grid gap-4 sm:grid-cols-2">{rows.map(([k, v]) => <div key={k}><dt className="text-xs text-slate-500">{k}</dt><dd className="text-sm">{v}</dd></div>)}</dl>
        </Card>
        <Card title="Mis datos personales">
          <ActionForm action={updateMyProfile} className="space-y-3">
            <Field label="Teléfono de trabajo"><input name="phone" type="tel" defaultValue={me.phone ?? ""} className={input} /></Field>
            <Field label="Celular personal"><input name="privatePhone" type="tel" defaultValue={me.privatePhone ?? ""} className={input} /></Field>
            <Field label="Correo personal"><input name="privateEmail" type="email" defaultValue={me.privateEmail ?? ""} className={input} /></Field>
            <Field label="Dirección de residencia"><input name="privateAddress" defaultValue={me.privateAddress ?? ""} className={input} /></Field>
            <Field label="Ciudad"><input name="city" defaultValue={me.city ?? ""} className={input} /></Field>
            <p className="pt-2 text-xs font-semibold text-slate-600">En caso de emergencia avisar a</p>
            <Field label="Nombre"><input name="emergencyContact" defaultValue={me.emergencyContact ?? ""} className={input} /></Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Parentesco"><input name="emergencyRelation" defaultValue={me.emergencyRelation ?? ""} placeholder="Madre, pareja…" className={input} /></Field>
              <Field label="Teléfono"><input name="emergencyPhone" type="tel" defaultValue={me.emergencyPhone ?? ""} className={input} /></Field>
            </div>
            <p className="pt-2 text-xs font-semibold text-slate-600">Otros datos</p>
            <Field label="Estado civil"><select name="maritalStatus" defaultValue={me.maritalStatus ?? ""} className={input}><option value="">—</option>{Object.entries(MARITAL_STATUS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
            <Field label="Nivel de estudios"><select name="educationLevel" defaultValue={me.educationLevel ?? ""} className={input}><option value="">—</option>{Object.entries(EDUCATION_LEVEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
            <Field label="Profesión u oficio"><input name="profession" defaultValue={me.profession ?? ""} className={input} /></Field>
            <SubmitButton className={btn.primary}>Guardar</SubmitButton>
            <p className="text-xs text-slate-500">Para cambiar tu cuenta de pago, EPS, fondo de pensiones o sede, crea una solicitud a talento humano.</p>
          </ActionForm>
        </Card>
      </div>
    </>
  );
}
