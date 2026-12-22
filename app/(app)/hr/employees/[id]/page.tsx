import NextLink from "next/link";
import { notFound } from "next/navigation";
import Link from "@/components/plink";
import { requireModule } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, Field, input, PageHeader, Table, td } from "@/components/ui";
import { calcVacationBalance } from "@/lib/apps/hr";
import { fileUrl } from "@/lib/core/files";
import { money, dateTime } from "@/lib/ui/format";
import {
  ASSET_STATUS, ASSET_TYPE, CONTRACT_TYPE, DEPENDENT_RELATION, DOCUMENT_CATEGORY, EDUCATION_LEVEL, EMPLOYEE_STATUS, MARITAL_STATUS, NOTE_TYPE, PERMIT_SUBTYPE, REQUEST_STATUS, SALARY_PERIOD, SEX, TERMINATION_REASON, TIME_OFF_TYPE, opts, optsT,
} from "@/lib/ui/hr-labels";
import { addEmployeeNote, deleteEmployeeSkill, saveAsset, saveEmployeeSkill, uploadEmployeeDocument } from "../../actions";
import { SKILL_CATEGORIES, SKILL_LEVEL, skillDots } from "@/lib/ui/skill-labels";
import { dday, Kpi, Pill, Select, Tabs } from "../../_ui";
import { EmployeeForm } from "../_form";
import { formOptions } from "../_data";
import { TimeOffForm } from "../../time-off/_form";
import { localToday, monthlyCost, payDetails, payrollParams } from "@/lib/apps/payroll";
import { payProfile } from "@/lib/apps/payroll-run";
import { CostBox } from "../_pay-fields";

export default async function EmployeeDetail({ params, searchParams }: PageProps<"/hr/employees/[id]">) {
  const ctx = await requireModule("hr", "hr.employees.read");
  const { id } = await params;
  const sp = await searchParams;
  const tab = String(sp.tab ?? "ficha");
  const e = await ctx.db.employee.findFirst({
    where: { id },
    include: {
      department: true, manager: { select: { id: true, name: true } }, directReports: { select: { id: true, name: true, position: true }, orderBy: { name: "asc" } },
      timeOffRequests: { orderBy: { startDate: "desc" } },
    },
  });
  if (!e) notFound();
  const canWrite = ctx.can("hr.employees.write");
  const canPayroll = ctx.can("hr.payroll.read") && !ctx.restricted("deny:costs");
  const bal = calcVacationBalance(e.hireDate, e.timeOffRequests, new Date(), e.terminationDate);
  const base = `/hr/employees/${id}`;
  const user = e.userId ? await ctx.db.membership.findFirst({ where: { userId: e.userId }, include: { user: { select: { email: true } }, role: { select: { name: true } } } }) : null;

  return (
    <>
      <PageHeader title={e.name} crumbs={[{ label: "Talento humano", href: "/hr" }, { label: "Colaboradores", href: "/hr/employees" }, { label: e.name }]}
        subtitle={<span className="flex flex-wrap items-center gap-2">{e.position ?? "Sin cargo"} · {e.department?.name ?? "Sin departamento"} <Pill map={EMPLOYEE_STATUS} value={e.status} />
          {user ? <Badge tone="violet">Acceso: {user.user.email} · {user.role.name}</Badge> : <Badge>Sin acceso al portal</Badge>}</span>} />
      {sp.created === "account" && (
        <div className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          Colaborador vinculado con acceso al portal. Su contraseña inicial es su número de documento; pídele cambiarla al ingresar.
        </div>
      )}
      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label="Vacaciones disponibles" value={bal.diasDisponibles} hint={`${bal.diasCausados} causados · ${bal.diasTomados} tomados`} />
        <Kpi label="Días pendientes de aprobar" value={bal.diasPendientes} />
        <Kpi label="Antigüedad" value={`${(bal.diasTrabajados / 365).toFixed(1)} años`} hint={`Desde ${dday(e.hireDate)}`} />
        <Kpi label="Contrato" value={<span className="text-base">{CONTRACT_TYPE[e.contractType]}</span>}
          hint={canPayroll && e.salaryAmount != null ? `${money(e.salaryAmount)} · ${SALARY_PERIOD[e.salaryPeriod]}` : e.site ?? undefined} />
      </div>
      <Tabs active={`${base}?tab=${tab}`} items={[
        { label: "Ficha", href: `${base}?tab=ficha` }, { label: "Ausencias", href: `${base}?tab=ausencias` }, { label: "Bitácora", href: `${base}?tab=notas` },
        { label: "Habilidades", href: `${base}?tab=habilidades` },
        { label: "Dotación", href: `${base}?tab=dotacion` }, { label: "Documentos", href: `${base}?tab=documentos` },
        ...(canPayroll ? [{ label: "Nómina", href: `${base}?tab=nomina` }] : []),
      ]} />
      {tab === "ficha" && <Ficha />}
      {tab === "ausencias" && <Ausencias />}
      {tab === "notas" && <Notas />}
      {tab === "habilidades" && <Habilidades />}
      {tab === "dotacion" && <Dotacion />}
      {tab === "documentos" && <Documentos />}
      {tab === "nomina" && canPayroll && <Nomina />}
    </>
  );

  async function Ficha() {
    // Exámenes médicos del SG-SST de esta persona (ingreso, periódicos, egreso) con su vencimiento.
    // Son datos de salud (Res. 1843/2025, Ley 1581/2012): solo con el permiso confidencial del SG-SST; los anulados no cuentan
    const exams = ctx.hasModule("sst") && ctx.can("sst.read") && ctx.can("sst.confidential")
      ? await ctx.db.sstRecord.findMany({ where: { employeeId: e!.id, formKey: "examen", status: { not: "void" } }, orderBy: { date: "desc" }, take: 5, select: { id: true, code: true, date: true, dueDate: true, data: true } })
      : null;
    const Exams = () => exams && (
      <Card title="Exámenes médicos (SG-SST)" actions={ctx.can("sst.write") && <Link href={`/sst/forms/examen/new?f.employee=${e!.id}`} className={btn.small}>Registrar</Link>}>
        {exams.length === 0 ? <p className="text-sm text-slate-500">Sin exámenes registrados.</p> : (
          <ul className="space-y-2 text-sm">{exams.map((x) => {
            const vencido = x.dueDate && x.dueDate < new Date();
            return <li key={x.id}><Link href={`/sst/records/${x.id}`} className="font-medium hover:underline">{String((x.data as Record<string, unknown>)?.kind ?? "Examen")}</Link> · {dday(x.date)}
              {x.dueDate && <span className={`ml-1 text-xs ${vencido ? "font-semibold text-rose-700" : "text-slate-500"}`}>{vencido ? "venció" : "próximo"} {dday(x.dueDate)}</span>}</li>;
          })}</ul>
        )}
      </Card>
    );
    if (canWrite) {
      const o = await formOptions(ctx, e!.userId);
      return (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-3"><EmployeeForm employee={e!} {...o} canSalary={ctx.can("hr.payroll.write") && !ctx.restricted("deny:costs")} /></Card>
          <Team />
          <Exams />
        </div>
      );
    }
    const L = (m: Record<string, string>, v: string | null) => (v ? m[v] ?? v : null);
    const deps = Array.isArray(e!.dependents) ? (e!.dependents as { name: string; relation: string }[]) : [];
    const rows: [string, string | null | undefined][] = [
      ["Documento", e!.documentNumber ? `${e!.documentType} ${e!.documentNumber}${e!.documentIssuePlace ? ` de ${e!.documentIssuePlace}` : ""}` : null],
      ["Cargo", e!.position], ["Contrato", [CONTRACT_TYPE[e!.contractType], e!.contractNumber && `N.º ${e!.contractNumber}`].filter(Boolean).join(" · ")],
      ["Ingreso", e!.hireDate && dday(e!.hireDate)], ["Fin del contrato", e!.contractEndDate && dday(e!.contractEndDate)], ["Periodo de prueba hasta", e!.trialEndDate && dday(e!.trialEndDate)],
      ["Retiro", e!.terminationDate && `${dday(e!.terminationDate)}${e!.terminationReason ? ` · ${TERMINATION_REASON[e!.terminationReason]}` : ""}`],
      ["Jornada", { FULL_TIME: "Tiempo completo", PART_TIME: "Medio tiempo", HOURLY: "Por horas" }[e!.workSchedule]], ["Centro de costo", e!.costCenter],
      ["Correo", e!.email], ["Teléfono", e!.phone], ["Jefe inmediato", e!.manager?.name], ["Sede", e!.site], ["Ciudad", e!.city],
      ["Nacimiento", [e!.birthDate && dday(e!.birthDate), e!.birthPlace].filter(Boolean).join(" · ")], ["Sexo", L(SEX, e!.sex)], ["Estado civil", L(MARITAL_STATUS, e!.maritalStatus)],
      ["Tipo de sangre", e!.bloodType], ["Estudios", [L(EDUCATION_LEVEL, e!.educationLevel), e!.profession].filter(Boolean).join(" · ")],
      ["EPS", e!.eps], ["Fondo de pensiones", e!.afp], ["Fondo de cesantías", e!.severanceFund],
      ["ARL", e!.arl ? `${e!.arl} · riesgo ${e!.arlRiskLevel}` : null], ["Caja de compensación", e!.compensationFund],
      ["Contacto de emergencia", e!.emergencyContact ? `${e!.emergencyContact}${e!.emergencyRelation ? ` (${e!.emergencyRelation})` : ""} · ${e!.emergencyPhone ?? ""}` : null],
      ["Beneficiarios", deps.map((x) => `${x.name} (${DEPENDENT_RELATION[x.relation] ?? x.relation})`).join(", ")],
    ];
    return (
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2"><dl className="grid gap-3 sm:grid-cols-2">{rows.map(([k, v]) => <div key={k}><dt className="text-xs text-slate-500">{k}</dt><dd className="text-sm">{v || "—"}</dd></div>)}</dl></Card>
        <Team />
        <Exams />
      </div>
    );
  }

  function Team() {
    return (
      <Card title="Organigrama">
        <p className="text-xs text-slate-500">Reporta a</p>
        <p className="mb-3 text-sm">{e!.manager ? <Link href={`/hr/employees/${e!.manager.id}`} className="hover:underline">{e!.manager.name}</Link> : "—"}</p>
        <p className="text-xs text-slate-500">Equipo a cargo ({e!.directReports.length})</p>
        <ul className="mt-1 space-y-1 text-sm">{e!.directReports.map((r) => <li key={r.id}><Link href={`/hr/employees/${r.id}`} className="hover:underline">{r.name}</Link> <span className="text-xs text-slate-500">{r.position}</span></li>)}</ul>
      </Card>
    );
  }

  function Ausencias() {
    return (
      <div className="grid gap-6 lg:grid-cols-3">
        <Card padded={false} className="lg:col-span-2">
          <Table head={["Tipo", "Desde", "Hasta", "Días", "Estado", "Nota"]} empty={e!.timeOffRequests.length === 0}>
            {e!.timeOffRequests.map((r) => (
              <tr key={r.id}>
                <td className={td}>{TIME_OFF_TYPE[r.type]}{r.subType && <div className="text-xs text-slate-500">{PERMIT_SUBTYPE[r.subType]}</div>}{r.incapacityNumber && <div className="font-mono text-xs text-slate-500">{r.incapacityNumber}</div>}</td>
                <td className={td}>{dday(r.startDate)}</td>
                <td className={td}>{dday(r.endDate)}</td>
                <td className={`${td} tabular-nums`}>{r.subType === "HORAS" ? `${r.hours} h` : r.durationDays}</td>
                <td className={td}><Pill map={REQUEST_STATUS} value={r.status} />{r.isPaid === false && <div className="text-xs text-slate-500">No remunerado</div>}</td>
                <td className={`${td} text-xs text-slate-500`}>{r.reviewNote ?? r.reason ?? ""}{r.fileId && <> · <a href={fileUrl(r.fileId)} target="_blank" className="text-[var(--ork-violet)] hover:underline">soporte</a></>}</td>
              </tr>
            ))}
          </Table>
        </Card>
        {ctx.can("hr.timeoff.write") && <Card title="Registrar ausencia"><TimeOffForm employeeId={e!.id} /></Card>}
      </div>
    );
  }

  async function Notas() {
    const notes = await ctx.db.employeeNote.findMany({ where: { employeeId: id }, orderBy: { createdAt: "desc" } });
    const authors = await ctx.db.membership.findMany({ where: { userId: { in: notes.map((n) => n.authorId) } }, include: { user: { select: { name: true } } } });
    const author = (uid: string) => authors.find((a) => a.userId === uid)?.user.name ?? "—";
    return (
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2" title="Bitácora del colaborador">
          {notes.length === 0 ? <p className="text-sm text-slate-400">Sin notas todavía.</p> : (
            <ul className="space-y-4">{notes.map((n) => (
              <li key={n.id} className="border-l-2 border-[var(--ork-rule)] pl-3">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500"><Pill map={NOTE_TYPE} value={n.type} /> {author(n.authorId)} · {dateTime(n.createdAt)}</div>
                <p className="mt-1 whitespace-pre-line text-sm">{n.note}</p>
              </li>
            ))}</ul>
          )}
        </Card>
        {canWrite && (
          <Card title="Nueva nota">
            <ActionForm action={addEmployeeNote} className="space-y-3">
              <input type="hidden" name="employeeId" value={id} />
              <Field label="Tipo"><Select name="type" options={optsT(NOTE_TYPE)} /></Field>
              <Field label="Nota *"><textarea name="note" rows={4} required className={input} /></Field>
              <SubmitButton className={btn.primary}>Guardar nota</SubmitButton>
            </ActionForm>
          </Card>
        )}
      </div>
    );
  }

  async function Habilidades() {
    const [skills, known] = await Promise.all([
      ctx.db.employeeSkill.findMany({ where: { employeeId: id }, orderBy: [{ category: "asc" }, { level: "desc" }, { name: "asc" }] }),
      ctx.db.employeeSkill.findMany({ distinct: ["category", "name"], select: { category: true, name: true }, orderBy: { name: "asc" }, take: 300 }),
    ]);
    const groups = new Map<string, typeof skills>();
    for (const sk of skills) groups.set(sk.category, [...(groups.get(sk.category) ?? []), sk]);
    const categories = [...new Set([...SKILL_CATEGORIES, ...known.map((k) => k.category)])];
    const today = new Date();
    return (
      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2" title="Habilidades">
          {skills.length === 0 ? <p className="text-sm text-slate-400">Sin habilidades registradas. Regístralas para saber quién puede operar cada máquina o proceso.</p> : (
            <div className="space-y-5">{[...groups].map(([cat, list]) => (
              <section key={cat}>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{cat}</h3>
                <ul className="divide-y divide-slate-100">{list.map((sk) => {
                  const expired = sk.expiresAt && sk.expiresAt < today;
                  return (
                    <li key={sk.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                      <span className="font-medium">{sk.name}{sk.expiresAt && <span className={`ml-2 text-xs ${expired ? "font-semibold text-rose-700" : "text-slate-500"}`}>{expired ? "vencida" : "vence"} {dday(sk.expiresAt)}</span>}</span>
                      <span className="flex items-center gap-3">
                        <span className="tracking-widest text-[var(--ork-violet)]" aria-label={`Nivel ${sk.level} de 5`}>{skillDots(sk.level)}</span>
                        <span className="w-24 text-xs text-slate-500">{SKILL_LEVEL[sk.level]}</span>
                        {canWrite && <form action={deleteEmployeeSkill}><input type="hidden" name="id" value={sk.id} /><button className="text-xs text-slate-400 hover:text-[var(--ork-pink)]" aria-label={`Quitar ${sk.name}`}>Quitar</button></form>}
                      </span>
                    </li>
                  );
                })}</ul>
              </section>
            ))}</div>
          )}
        </Card>
        {canWrite && (
          <Card title="Agregar o actualizar">
            <ActionForm action={saveEmployeeSkill} className="space-y-3">
              <input type="hidden" name="employeeId" value={id} />
              <Field label="Tipo *"><input name="category" list="skill-categories" required defaultValue="Máquinas" className={input} /></Field>
              <datalist id="skill-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
              <Field label="Habilidad *" hint="Si ya la tiene, se actualiza el nivel"><input name="name" list="skill-names" required placeholder="Inyectora 250T, Excel, Inglés…" className={input} /></Field>
              <datalist id="skill-names">{[...new Set(known.map((k) => k.name))].map((n) => <option key={n} value={n} />)}</datalist>
              <Field label="Nivel"><select name="level" defaultValue="3" className={input}>{SKILL_LEVEL.slice(1).map((l, i) => <option key={l} value={i + 1}>{i + 1} · {l}</option>)}</select></Field>
              <Field label="Vence (certificaciones)"><input name="expiresAt" type="date" className={input} /></Field>
              <SubmitButton className={btn.primary}>Guardar habilidad</SubmitButton>
            </ActionForm>
          </Card>
        )}
      </div>
    );
  }

  async function Dotacion() {
    const assets = await ctx.db.employeeAsset.findMany({ where: { employeeId: id }, orderBy: { deliveredAt: "desc" } });
    return (
      <div className="grid gap-6 lg:grid-cols-3">
        <Card padded={false} className="lg:col-span-2">
          <Table head={["Elemento", "Tipo", "Serial", "Entrega", "Estado"]} empty={assets.length === 0}>
            {assets.map((a) => (
              <tr key={a.id}><td className={td}>{a.name}</td><td className={td}>{ASSET_TYPE[a.type]}</td><td className={`${td} font-mono text-xs`}>{a.serial ?? "—"}</td>
                <td className={td}>{dday(a.deliveredAt)}</td><td className={td}><Pill map={ASSET_STATUS} value={a.status} /></td></tr>
            ))}
          </Table>
        </Card>
        {canWrite && (
          <Card title="Registrar entrega">
            <ActionForm action={saveAsset} className="space-y-3">
              <input type="hidden" name="employeeId" value={id} />
              <Field label="Elemento *"><input name="name" required className={input} /></Field>
              <Field label="Tipo"><Select name="type" options={opts(ASSET_TYPE)} /></Field>
              <Field label="Serial"><input name="serial" className={input} /></Field>
              <Field label="Fecha de entrega"><input type="date" name="deliveredAt" className={input} /></Field>
              <SubmitButton className={btn.primary}>Registrar</SubmitButton>
            </ActionForm>
          </Card>
        )}
      </div>
    );
  }

  async function Documentos() {
    const docs = await ctx.db.employeeDocument.findMany({ where: { employeeId: id }, orderBy: { createdAt: "desc" } });
    return (
      <div className="grid gap-6 lg:grid-cols-3">
        <Card padded={false} className="lg:col-span-2">
          <Table head={["Documento", "Categoría", "Vence", "Cargado"]} empty={docs.length === 0}>
            {docs.map((d) => (
              <tr key={d.id}><td className={td}><a href={fileUrl(d.fileId)} target="_blank" className="font-medium text-[var(--ork-violet)] hover:underline">{d.name}</a>{d.uploadedBySelf && <span className="ml-1 text-xs text-slate-400">(lo subió el colaborador)</span>}</td>
                <td className={td}>{DOCUMENT_CATEGORY[d.category]}</td><td className={td}>{dday(d.expiresAt)}</td><td className={td}>{dday(d.createdAt)}</td></tr>
            ))}
          </Table>
        </Card>
        {canWrite && (
          <Card title="Cargar documento">
            <ActionForm action={uploadEmployeeDocument} className="space-y-3">
              <input type="hidden" name="employeeId" value={id} />
              <Field label="Nombre"><input name="name" className={input} placeholder="Ej. Contrato 2026" /></Field>
              <Field label="Categoría"><Select name="category" options={opts(DOCUMENT_CATEGORY)} /></Field>
              <Field label="Vence"><input type="date" name="expiresAt" className={input} /></Field>
              <Field label="Archivo *"><input type="file" name="file" required className="text-sm" /></Field>
              <SubmitButton className={btn.primary}>Cargar</SubmitButton>
            </ActionForm>
          </Card>
        )}
      </div>
    );
  }

  async function Nomina() {
    const slips = await ctx.db.payslip.findMany({ where: { employeeId: id }, orderBy: { createdAt: "desc" } });
    const params = payrollParams(ctx.org.settings);
    const profile = payProfile(e!);
    const cost = monthlyCost(profile, params);
    const d = payDetails(profile, params, { today: localToday(), vacationDays: bal.diasDisponibles });
    const day = (v: string) => new Date(`${v}T12:00:00`).toLocaleDateString("es-CO", { day: "numeric", month: "short", year: "numeric" });
    const neg = (v: number) => (v < 0 ? `−${money(-v)}` : money(v));
    return (
      <div className="grid gap-6 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          {d ? (
            <Card title="Cuánto se le paga">
              {d.perDelivery ? (
                <p className="text-sm"><span className="text-2xl font-semibold tabular-nums">{money(d.monthlyNet)}</span> <span className="text-slate-500">por cuenta de cobro, según las entregas</span></p>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  {d.payments.map((pm) => (
                    <div key={pm.label} className="rounded-xl border border-[var(--ork-rule)] p-3 text-sm">
                      <div className="flex items-baseline justify-between gap-2"><span className="font-medium">{pm.label}</span><span className="text-base font-semibold tabular-nums">{money(pm.net)}</span></div>
                      <p className="text-xs text-slate-500">{pm.window ? `Se paga ${pm.window}` : "Sin días de pago en la ficha"}{pm.due ? ` · próximo a más tardar el ${day(pm.due)}` : ""}</p>
                      <ul className="mt-2 space-y-0.5 text-xs">
                        {pm.lines.map((l) => <li key={l.label} className="flex justify-between gap-2"><span className="text-slate-500">{l.label}</span><span className={`tabular-nums ${l.amount < 0 ? "text-amber-700" : ""}`}>{neg(l.amount)}</span></li>)}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
              {!d.perDelivery && d.payments.length > 1 && <p className="mt-3 flex justify-between text-sm"><span className="text-slate-500">Total del mes</span><span className="tabular-nums">{money(d.monthlyNet)}</span></p>}
              <p className="mt-3 text-xs text-slate-500">
                {d.kind === "employee" ? "Neto a consignar: lo devengado menos los aportes de la persona. No incluye retención en la fuente, horas extra, recargos ni incapacidades."
                  : d.kind === "apprentice" ? "El aprendiz SENA no tiene descuentos ni prestaciones." : "Contratista: sin prestaciones. Si aplica, descuenta la retención en la fuente de la cuenta de cobro."}
              </p>
            </Card>
          ) : (
            <Card><p className="text-sm text-slate-500">Escribe el salario u honorarios en la ficha para ver cuánto se le paga, sus prestaciones y su liquidación.</p></Card>
          )}
          {d && d.benefits.length > 0 && (
            <div className="grid gap-6 sm:grid-cols-2">
              <Card title="Prestaciones">
                <ul className="space-y-3 text-sm">
                  {d.benefits.map((b) => (
                    <li key={b.label}>
                      <div className="flex items-baseline justify-between gap-2"><span className="font-medium">{b.label}</span><span className="tabular-nums">{money(b.amount)}</span></div>
                      <p className="text-xs text-slate-500">A más tardar el {day(b.due)} · lleva {money(b.accrued)} a hoy</p>
                      <p className="text-[11px] text-slate-400">{b.note}</p>
                    </li>
                  ))}
                </ul>
              </Card>
              {d.settlement && (
                <Card title="Liquidación si terminara hoy">
                  <p className="text-2xl font-semibold tabular-nums">{money(d.settlement.total)}</p>
                  <ul className="mt-2 space-y-0.5 text-xs">
                    {d.settlement.lines.map((l) => <li key={l.label} className="flex justify-between gap-2"><span className="text-slate-500">{l.label}</span><span className="tabular-nums">{money(l.amount)}</span></li>)}
                  </ul>
                  <p className="mt-2 text-[11px] text-slate-400">Más los días de salario que se deban a la fecha. No incluye indemnización por despido sin justa causa (depende del contrato y la causa). Supone pagadas las primas y cesantías de periodos anteriores.</p>
                </Card>
              )}
            </div>
          )}
          <Card padded={false} actions={<NextLink href="/hr/payroll" className={btn.small}>Ir a nómina</NextLink>} title="Desprendibles">
            <Table head={["Periodo", "Devengado", "Deducciones", "Neto", "Pago"]} empty={slips.length === 0}>
              {slips.map((p) => (
                <tr key={p.id}><td className={td}><NextLink href={`/hr/payroll/${p.id}`} className="font-medium hover:underline">{p.period}</NextLink></td>
                  <td className={`${td} tabular-nums`}>{money(p.grossAmount)}</td><td className={`${td} tabular-nums`}>{money(p.deductions)}</td>
                  <td className={`${td} font-medium tabular-nums`}>{money(p.netAmount)}</td><td className={td}>{p.isPaid ? <Badge tone="emerald">Pagado</Badge> : <Badge tone="amber">Por pagar</Badge>}</td></tr>
              ))}
            </Table>
          </Card>
        </div>
        <Card title="Costo para la empresa"><div className="text-sm"><CostBox cost={cost} params={params} /></div></Card>
      </div>
    );
  }
}
