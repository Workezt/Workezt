import Image from "next/image";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { ThemeToggle } from "@/components/theme-toggle";
import { logout } from "@/app/login/actions";
import { requirePlatformAdmin } from "@/lib/core/context";
import { operationalSlugs, operationalWorkspace } from "@/lib/core/workezt-environment";
import { prisma } from "@/lib/core/prisma";
import { getModule } from "@/lib/modules/registry";
import { date, dateTime, money } from "@/lib/ui/format";
import { nowMs } from "@/lib/ui/clock";
import { organizationTerms, readTerms, termLabels, type Terms } from "./terms";
import { platformApiScopes } from "./api-scopes";
import { addPlatformOrgAdmin, createPlatformApiKey, platformOrgAction, removePlatformOrgAdmin, revokePlatformApiKey, savePlatformTerms } from "./actions";
import styles from "./platform.module.css";
import { usableOrgStatus } from "@/lib/core/org-status";

export const metadata = { title: "Administración de plataforma" };

const format = new Intl.NumberFormat("es-CO");
const limitLabels: Record<string, string> = {
  users: "Usuarios", storageMb: "Almacenamiento (MB)", apiCallsPerDay: "Solicitudes API al día",
};

const subscriptionLabels: Record<string, string> = {
  ACTIVE: "Activa", TRIAL: "En prueba", PAST_DUE: "Pago pendiente", CANCELED: "Cancelada",
};
const auditLabels: Record<string, string> = {
  "org.status": "Cambio de estado", "org.plan": "Cambio de plan", "org.flag": "Cambio de función", "org.terms": "Cambio de condiciones comerciales",
  "org.api_key_created": "Clave API generada", "org.api_key_revoked": "Clave API revocada",
  "org.admin_added": "Administrador asignado", "org.admin_removed": "Acceso retirado",
};

const organizationSections = [
  ["resumen", "Resumen"],
  ["administradores", "Administradores"],
  ["condiciones", "Condiciones"],
  ["planes", "Planes"],
  ["apps", "Apps y funciones"],
  ["integraciones", "Integraciones"],
  ["auditoria", "Auditoría"],
] as const;

export default async function Platform({ searchParams }: PageProps<"/platform">) {
  const admin = await requirePlatformAdmin();
  const [hasCompanies, security] = await Promise.all([
    // Mismo filtro que «Elige tu empresa»: si no, el enlace llevaría a una lista vacía que devuelve al panel
    prisma.membership.count({ where: { userId: admin.id, status: "ACTIVE", organization: { status: usableOrgStatus(), ...operationalWorkspace() } } }).then((n) => n > 0),
    prisma.user.findUniqueOrThrow({ where: { id: admin.id }, select: { totpEnabledAt: true, mustChangePassword: true } }),
  ]);
  const params = await searchParams;
  const search = typeof params.q === "string" ? params.q.trim().slice(0, 100) : "";
  const filter = params.estado === "activas" || params.estado === "suspendidas" || params.estado === "sin-actividad" || params.estado === "creandose" ? params.estado : "";
  const operationalOrganization = { slug: operationalSlugs() };
  const cutoff = new Date(nowMs() - 30 * 86400000);
  const [organizations, plans, flags, users, activity] = await Promise.all([
    prisma.organization.findMany({
      where: operationalOrganization,
      orderBy: { name: "asc" },
      include: {
        subscription: { include: { plan: true } },
        featureFlags: true,
        _count: { select: { memberships: true, modules: { where: { enabled: true } } } },
      },
    }),
    prisma.plan.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    prisma.featureFlag.findMany({ orderBy: { key: "asc" } }),
    prisma.user.count({
      where: { memberships: { some: { organization: operationalOrganization } } },
    }),
    prisma.domainEvent.groupBy({ by: ["organizationId"], where: { createdAt: { gte: cutoff } }, _count: { _all: true } }),
  ]);
  const platformView = params.vista === "actividad" || params.vista === "auditoria" ? params.vista : "organizaciones";
  const section = organizationSections.find(([key]) => key === params.seccion)?.[0] ?? "resumen";
  const selectedId = organizations.find((org) => org.id === params.org)?.id;
  const [audit, enabledModules, apiKeys, orgAdmins] = await Promise.all([
    prisma.platformAuditLog.findMany({
      where: selectedId ? { targetOrg: selectedId } : undefined,
      orderBy: { createdAt: "desc" },
      take: 12,
    }),
    selectedId ? prisma.organizationModule.findMany({
      where: { organizationId: selectedId, enabled: true },
      select: { moduleKey: true },
    }) : [],
    selectedId ? prisma.apiKey.findMany({
      where: { organizationId: selectedId },
      select: { id: true, name: true, prefix: true, scopes: true, lastUsedAt: true, revokedAt: true },
      orderBy: { createdAt: "desc" },
    }) : [],
    selectedId && params.seccion === "administradores" ? prisma.membership.findMany({
      where: { organizationId: selectedId, status: "ACTIVE", role: { key: { in: ["OWNER", "ADMIN"] } } },
      select: {
        id: true, role: { select: { name: true } },
        user: { select: { name: true, email: true, _count: { select: { memberships: { where: { status: "ACTIVE" } } } } } },
      },
      orderBy: { createdAt: "asc" },
    }) : [],
  ]);
  const apiScopes = platformApiScopes(new Set(enabledModules.map((module) => module.moduleKey)));
  const apps = enabledModules.map(({ moduleKey }) => ({ key: moduleKey, name: getModule(moduleKey)?.name ?? moduleKey })).sort((a, b) => a.name.localeCompare(b.name, "es"));
  const [actors, auditOrgs] = audit.length ? await Promise.all([
    prisma.user.findMany({
      where: { id: { in: audit.map((entry) => entry.actorId) } },
      select: { id: true, name: true },
    }),
    prisma.organization.findMany({
      where: { id: { in: audit.flatMap((entry) => entry.targetOrg ? [entry.targetOrg] : []) } },
      select: { id: true, name: true },
    }),
  ]) : [[], []];
  const actorNames = new Map(actors.map((actor) => [actor.id, actor.name]));
  const eventCounts = new Map(activity.map((row) => [row.organizationId, row._count._all]));
  const orgs = organizations.map((org) => ({ ...org, events: eventCounts.get(org.id) ?? 0 }));
  const orgNames = new Map(auditOrgs.map((org) => [org.id, org.name]));
  const selected = orgs.find((org) => org.id === selectedId);
  const customTerms = organizationTerms(selected?.settings);
  const catalogTerms = readTerms(selected?.subscription?.plan.limits);
  const catalogPrice = selected?.subscription?.plan.priceMonthly;
  if (catalogPrice && catalogPrice > 0) catalogTerms.priceMonthly = catalogPrice;
  const active = orgs.filter((org) => org.status === "ACTIVE").length;
  const suspended = orgs.filter((org) => org.status === "SUSPENDED").length;
  const creating = orgs.filter((org) => org.status === "CREATING").length;
  const idle = orgs.filter((org) => org.events === 0).length;
  const subscriptions = orgs.filter((org) => org.subscription?.status === "ACTIVE").length;
  const trials = orgs.filter((org) => org.subscription?.status === "TRIAL").length;
  const events = orgs.reduce((sum, org) => sum + org.events, 0);
  const leaders = orgs.filter((org) => org.events > 0).sort((a, b) => b.events - a.events).slice(0, 5);
  const matches = orgs.filter((org) =>
    [org.name, org.slug, org.industry].some((value) => value?.toLocaleLowerCase("es-CO").includes(search.toLocaleLowerCase("es-CO"))) &&
    (filter !== "activas" || org.status === "ACTIVE") &&
    (filter !== "suspendidas" || org.status === "SUSPENDED") &&
    (filter !== "creandose" || org.status === "CREATING") &&
    (filter !== "sin-actividad" || org.events === 0),
  );
  const directoryQuery = new URLSearchParams();
  if (search) directoryQuery.set("q", search);
  if (filter) directoryQuery.set("estado", filter);
  const directoryLink = directoryQuery.size ? `/platform?${directoryQuery}` : "/platform";
  const organizationHref = (id: string, sectionKey: typeof section) => {
    const query = new URLSearchParams(directoryQuery);
    query.set("org", id);
    if (sectionKey !== "resumen") query.set("seccion", sectionKey);
    return `/platform?${query}`;
  };
  const directoryHref = (view: string, state = filter) => {
    const query = new URLSearchParams(directoryQuery);
    if (view !== "organizaciones") query.set("vista", view);
    if (state) query.set("estado", state);
    else query.delete("estado");
    return query.size ? `/platform?${query}` : "/platform";
  };

  return (
    <main className={styles.shell}>
      <header className={styles.top}>
        <div className={styles.wrap + " " + styles.topInner}>
          <Link href="/platform" className={styles.brand}>
            <Image src="/brand/ork-logo-white.png" alt="OR-K" width={78} height={29} className={`h-auto w-[78px] ${styles.logoDark}`} />
            <Image src="/brand/ork-logo-violet.png" alt="OR-K" width={78} height={29} className={`h-auto w-[78px] ${styles.logoLight}`} />
            <span>Workezt</span>
          </Link>
          <nav aria-label="Panel de plataforma" className={styles.nav}>
            <Link href={`${directoryLink}#organizaciones`}>Organizaciones</Link>
            {selected ? <Link href={organizationHref(selected.id, "auditoria")}>Auditoría</Link> : <Link href={directoryHref("auditoria")}>Auditoría</Link>}
          </nav>
          <div className={styles.account}>
            <ThemeToggle className={`${styles.secondary} ${styles.themeToggle}`} />
            <details className={styles.profile}>
              <summary>
                <Image src="/brand/workezt-app-icon.png" alt="" width={36} height={36} className={styles.profileIcon} />
                <span><strong>{admin.name}</strong><small>Administrador global</small></span>
                <span className={styles.chevron} aria-hidden="true" />
              </summary>
              <div className={styles.profileMenu}>
                <p>Cuenta de plataforma</p>
                <strong>{admin.email}</strong>
                <Link href="/platform/cuenta" className={styles.secondary}>Mi cuenta y seguridad</Link>
                {hasCompanies && <Link href="/empresas" className={styles.secondary}>Ir a mis empresas</Link>}
                <form action={logout}><button className={styles.secondary}>Cerrar sesión</button></form>
              </div>
            </details>
          </div>
        </div>
      </header>

      <div className={styles.wrap + " " + styles.body}>
        {(!security.totpEnabledAt || security.mustChangePassword) && (
          <p role="alert" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <strong>{security.mustChangePassword ? "Cambia tu contraseña temporal." : "Tu cuenta no tiene verificación en dos pasos."}</strong>{" "}
            Esta cuenta controla todas las empresas de Workezt. <Link href="/platform/cuenta" className="font-semibold underline">Protégela en Mi cuenta</Link>.
          </p>
        )}
        {selected ? (
              <section className={styles.panel} id="configuracion" key={selected.id}>
                <div className={styles.heading}>
                  <div>
                    <Link href={`${directoryLink}#organizaciones`} className={styles.backLink}>‹ Organizaciones</Link>
                    <h1>{selected.name}</h1>
                    <p>{[selected.industry, selected.slug].filter(Boolean).join(" · ")}</p>
                    {params.aviso === "incompleta" && (
                      <p role="alert" className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">Esta empresa quedó incompleta al crearse y no se puede reactivar. Créala de nuevo desde «+ Crear organización».</p>
                    )}
                  </div>
                  <span className={styles.badge} data-status={selected.status}>{selected.status === "ACTIVE" ? "Activa" : selected.status === "SUSPENDED" ? "Suspendida" : selected.status === "CREATING" ? "Creándose" : selected.status}</span>
                </div>
                <nav className={styles.organizationNav} aria-label="Secciones de la organización">
                  {organizationSections.map(([key, label]) => (
                    <Link key={key} href={organizationHref(selected.id, key)} aria-current={section === key ? "page" : undefined}>
                      {label}
                    </Link>
                  ))}
                </nav>
                <div className={styles.settings}>
                  {section === "resumen" && <section aria-labelledby="subscription-heading" className={styles.detailSection}>
                    <h2 id="subscription-heading">Suscripción</h2>
                    <dl className={styles.factGrid}>
                      <div><dt>Plan actual</dt><dd>{selected.subscription?.plan.name ?? "Sin plan"}</dd></div>
                      <div><dt>Estado</dt><dd>{selected.subscription ? subscriptionLabels[selected.subscription.status] ?? selected.subscription.status : "Sin suscripción"}</dd></div>
                      <div><dt>Inicio</dt><dd>{date(selected.subscription?.startedAt)}</dd></div>
                      <div><dt>Próxima renovación</dt><dd>{selected.subscription?.renewsAt ? date(selected.subscription.renewsAt) : "Sin fecha registrada"}</dd></div>
                      <div><dt>Miembros registrados</dt><dd>{format.format(selected._count.memberships)}</dd></div>
                      <div><dt>Eventos en 30 días</dt><dd>{format.format(selected.events)}</dd></div>
                    </dl>
                  </section>}
                  {section === "condiciones" && <section aria-labelledby="terms-heading" className={styles.detailSection}>
                    <h2 id="terms-heading">Condiciones de la empresa</h2>
                    <p>Deja vacío un campo para usar el valor del plan. El cupo de usuarios se aplica: al completarse no se pueden agregar ni reactivar accesos. Los demás valores solo registran lo acordado.</p>
                    <ActionForm action={savePlatformTerms} className={styles.termsForm}>
                      <input type="hidden" name="orgId" value={selected.id} />
                      <div className={styles.termsGrid} key={JSON.stringify(customTerms)}>
                        {(Object.keys(termLabels) as (keyof Terms)[]).map((key) => {
                          const catalog = catalogTerms[key];
                          return (
                            <label key={key} className={styles.field}>
                              {termLabels[key]}
                              <input className={styles.control} type="number" name={key} min={0} max={2147483647} step={1} defaultValue={customTerms[key]} placeholder="Heredar del plan" />
                              <small>{catalog === undefined ? "Sin valor en el plan" : `Plan: ${format.format(catalog)}`}</small>
                            </label>
                          );
                        })}
                      </div>
                      <SubmitButton className={styles.primary}>Guardar condiciones</SubmitButton>
                    </ActionForm>
                  </section>}
                  {section === "planes" && <section aria-labelledby="plans-heading" className={styles.detailSection}>
                    <h2 id="plans-heading">Comparar planes</h2>
                    <p>Precios y límites del catálogo. Las apps habilitadas se muestran por separado.</p>
                    <div className={styles.planGrid}>
                      {plans.map((plan) => {
                        const current = plan.key === selected.subscription?.planKey;
                        const limits = plan.limits && typeof plan.limits === "object" && !Array.isArray(plan.limits) ? plan.limits : {};
                        return (
                          <article key={plan.key} className={styles.plan} data-current={current}>
                            <header><h3>{plan.name}</h3>{current && <span className={styles.badge}>Plan actual</span>}</header>
                            <p>{plan.priceMonthly > 0 ? `${money(plan.priceMonthly)} COP / mes` : "Sin tarifa publicada"}</p>
                            <dl>{Object.entries(limitLabels).map(([key, label]) => (
                              <div key={key}><dt>{label}</dt><dd>{typeof limits[key] === "number" ? format.format(limits[key]) : "Sin dato"}</dd></div>
                            ))}</dl>
                            <details className={styles.includedApps}>
                              <summary>{plan.modules.includes("*") ? "Todas las apps incluidas" : `${plan.modules.length} apps incluidas`}</summary>
                              {plan.modules.includes("*") ? <p>El catálogo de este plan incluye todas las apps.</p> : (
                                <ul>{plan.modules.map((key) => <li key={key}>{getModule(key)?.name ?? key}</li>)}</ul>
                              )}
                            </details>
                            {!current && <details className={styles.planAction}>
                              <summary>Elegir {plan.name}</summary>
                              <form action={platformOrgAction}>
                                <input type="hidden" name="orgId" value={selected.id} />
                                <input type="hidden" name="op" value="plan" />
                                <input type="hidden" name="planKey" value={plan.key} />
                                <button className={styles.primary}>Confirmar plan {plan.name}</button>
                              </form>
                            </details>}
                          </article>
                        );
                      })}
                    </div>
                    {!plans.length && <p>No hay planes disponibles para asignar.</p>}
                  </section>}
                  {section === "apps" && <section aria-labelledby="apps-heading" className={styles.detailSection}>
                    <h2 id="apps-heading">Apps habilitadas ({apps.length})</h2>
                    {apps.length ? <ul className={styles.appList}>{apps.map((app) => <li key={app.key}>{app.name}</li>)}</ul> : <p>Esta organización aún no tiene apps habilitadas.</p>}
                  </section>}
                  {section === "administradores" && <section aria-labelledby="admins-heading" className={styles.detailSection}>
                    <h2 id="admins-heading">Administradores de la empresa</h2>
                    <p>Asigna el mismo correo en varias empresas: al iniciar sesión, esa persona elige con cuál trabajar.</p>
                    {params.aviso === "acceso-inexistente" && (
                      <p role="status" className="rounded-lg border border-stone-300 bg-stone-50 px-3 py-2 text-sm text-stone-700">Esa persona ya no tenía acceso a esta empresa: no hubo cambios.</p>
                    )}
                    {params.aviso === "ultimo-propietario" && (
                      <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">No se quitó: es el único propietario de la empresa y nadie más podría administrarla. Asigna otro administrador primero.</p>
                    )}
                    <div className={styles.apiGrid}>
                      <div>
                        {orgAdmins.length ? (
                          <ul className={styles.apiKeys}>{orgAdmins.map((m) => (
                            <li key={m.id}>
                              <strong>{m.user.name}</strong>
                              <small>{m.user.email} · {m.role.name}</small>
                              <small>{m.user._count.memberships === 1 ? "1 empresa asignada" : `${m.user._count.memberships} empresas asignadas`}</small>
                              <details className={styles.status}>
                                <summary>Quitar de esta empresa</summary>
                                <form action={removePlatformOrgAdmin}>
                                  <input type="hidden" name="orgId" value={selected.id} />
                                  <input type="hidden" name="id" value={m.id} />
                                  <button className={styles.secondary}>Confirmar</button>
                                </form>
                              </details>
                            </li>
                          ))}</ul>
                        ) : <p className={styles.apiHint}>Esta empresa todavía no tiene administradores.</p>}
                      </div>
                      <ActionForm action={addPlatformOrgAdmin} className={styles.apiForm}>
                        <input type="hidden" name="orgId" value={selected.id} />
                        <label className={styles.field}>Correo del administrador
                          <input className={styles.control} name="email" type="email" required placeholder="nombre@empresa.com" />
                        </label>
                        <label className={styles.field}>Nombre (si es una cuenta nueva)
                          <input className={styles.control} name="name" maxLength={100} />
                        </label>
                        <SubmitButton className={styles.primary}>Asignar a esta empresa</SubmitButton>
                      </ActionForm>
                    </div>
                  </section>}
                  {section === "integraciones" && <section aria-labelledby="api-heading" className={styles.detailSection}>
                    <h2 id="api-heading">Integraciones y claves API</h2>
                    <p>Conecta un sistema externo con una clave propia. Los permisos se limitan a esta empresa.</p>
                    <div className={styles.apiGrid}>
                      <div>
                        <h3 className={styles.apiTitle}>Claves de la empresa</h3>
                        {apiKeys.length ? (
                          <ul className={styles.apiKeys}>{apiKeys.map((key) => (
                            <li key={key.id}>
                              <strong>{key.name}</strong>
                              <small><code>ok_{key.prefix}_…</code> · {key.revokedAt ? "Revocada" : "Activa"}</small>
                              <small>{key.scopes.join(", ")}</small>
                              <small>Último uso: {key.lastUsedAt ? dateTime(key.lastUsedAt) : "Nunca"}</small>
                              {!key.revokedAt && <details className={styles.status}>
                                <summary>Revocar clave</summary>
                                <form action={revokePlatformApiKey}>
                                  <input type="hidden" name="orgId" value={selected.id} />
                                  <input type="hidden" name="id" value={key.id} />
                                  <button className={styles.secondary}>Confirmar revocación</button>
                                </form>
                              </details>}
                            </li>
                          ))}</ul>
                        ) : <p className={styles.apiHint}>Esta organización todavía no tiene claves.</p>}
                        <h3 className={styles.apiTitle}>Cómo conectar</h3>
                        <p className={styles.apiHint}>Usa la URL HTTPS de tu instalación y envía este encabezado en cada solicitud.</p>
                        <pre className={styles.apiExample}>{`GET /api/v1
Authorization: Bearer <CLAVE_API>`}</pre>
                        <p className={styles.apiHint}>La respuesta devuelve los recursos permitidos para la clave.</p>
                      </div>
                      {selected.status === "ACTIVE" && apiScopes.size > 0 ? (
                        <ActionForm action={createPlatformApiKey} className={styles.apiForm}>
                          <input type="hidden" name="orgId" value={selected.id} />
                          <label className={styles.field}>Nombre de la integración
                            <input className={styles.control} name="name" maxLength={100} required placeholder="Ej. ERP del cliente" />
                          </label>
                          <label className={styles.field}>Vence en
                            <select className={styles.control} name="days" defaultValue="365"><option value="30">30 días</option><option value="90">90 días</option><option value="365">1 año</option></select>
                          </label>
                          <fieldset className={styles.scopeList}>
                            <legend>Permisos de la clave</legend>
                            {Array.from(apiScopes, ([scope, endpoints]) => (
                              <label key={scope}>
                                <input type="checkbox" name="scopes" value={scope} />
                                <span>{scope}<small>{endpoints.join(" · ")}</small></span>
                              </label>
                            ))}
                          </fieldset>
                          <SubmitButton className={styles.primary}>Generar clave API</SubmitButton>
                        </ActionForm>
                      ) : <p className={styles.apiHint}>Para generar claves, la empresa debe estar activa y tener apps con recursos API habilitados.</p>}
                    </div>
                  </section>}
                  {section === "resumen" && <details className={styles.status}>
                    <summary>{selected.status === "SUSPENDED" ? "Reactivar organización" : "Suspender organización"}</summary>
                    <form action={platformOrgAction}>
                      <input type="hidden" name="orgId" value={selected.id} /><input type="hidden" name="op" value="status" />
                      <input type="hidden" name="status" value={selected.status === "SUSPENDED" ? "ACTIVE" : "SUSPENDED"} />
                      <p>{selected.status === "SUSPENDED" ? "Confirma la reactivación de esta organización." : "Confirma la suspensión de esta organización."}</p>
                      <button className={styles.secondary}>Confirmar {selected.status === "SUSPENDED" ? "reactivación" : "suspensión"}</button>
                    </form>
                  </details>}
                  {section === "apps" && <div className={styles.flags}>
                    <h3>Funciones</h3>
                    {flags.map((flag) => {
                      const enabled = selected.featureFlags.find((override) => override.flagKey === flag.key)?.enabled ?? flag.defaultEnabled;
                      return (
                        <form action={platformOrgAction} key={flag.key}>
                          <input type="hidden" name="orgId" value={selected.id} /><input type="hidden" name="op" value="flag" />
                          <input type="hidden" name="flagKey" value={flag.key} /><input type="hidden" name="enabled" value={enabled ? "0" : "1"} />
                          <div><strong>{flag.description}</strong><small>{enabled ? "Activa" : "Inactiva"}</small></div>
                          <button className={styles.secondary} aria-label={`${enabled ? "Desactivar" : "Activar"} ${flag.description}`}>{enabled ? "Desactivar" : "Activar"}</button>
                        </form>
                      );
                    })}
                    {!flags.length && <p>No hay funciones configurables.</p>}
                  </div>}
                </div>
              </section>
        ) : (

          <>
        <section className={styles.pageHeading}>
          <div>
            <h1>Administración de plataforma</h1>
          </div>
          <Link href="/onboarding/new" className={styles.primary}>+ Crear organización</Link>
        </section>

        <section className={styles.metrics} aria-label="Indicadores de plataforma">
          {[
            ["Organizaciones", orgs.length, `${active} activas · ${suspended} suspendidas`],
            ["Cuentas de usuario", users, "Vinculadas a estas organizaciones"],
            ["Suscripciones activas", subscriptions, `${trials} en prueba`],
            ["Eventos", events, "Últimos 30 días"],
          ].map(([label, value, detail]) => (
            <div className={styles.metric} key={label}>
              <p>{label}</p><strong>{format.format(Number(value))}</strong><small>{detail}</small>
            </div>
          ))}
        </section>

        <nav className={`${styles.organizationNav} ${styles.platformViews}`} aria-label="Vistas de plataforma">
          {([["organizaciones", "Organizaciones"], ["actividad", "Actividad y seguimiento"], ["auditoria", "Auditoría"]] as const).map(([view, label]) => (
            <Link key={view} href={directoryHref(view)} aria-current={platformView === view ? "page" : undefined}>{label}</Link>
          ))}
        </nav>
        {platformView === "organizaciones" && (
            <section className={styles.panel} id="organizaciones">
              <div className={styles.heading}>
                <div><h2>Organizaciones</h2><p>{matches.length} de {orgs.length} organizaciones</p></div>
              </div>
              <div className={styles.directoryToolbar}>
                <form action="/platform" className={styles.filters} key={search}>
                  {filter && <input type="hidden" name="estado" value={filter} />}
                  <input className={styles.control} type="search" name="q" defaultValue={search} maxLength={100} placeholder="Nombre, URL o industria" aria-label="Buscar organizaciones" />
                  <button className={styles.secondary}>Buscar</button>
                  {search && <Link className={styles.secondary} href={filter ? `/platform?estado=${filter}` : "/platform"}>Limpiar búsqueda</Link>}
                </form>
                <nav className={styles.directoryFilters} aria-label="Filtrar organizaciones">
                  {([["", "Todas", orgs.length], ["activas", "Activas", active], ["suspendidas", "Suspendidas", suspended], ...(creating ? [["creandose", "Creándose", creating] as const] : []), ["sin-actividad", "Sin actividad", idle]] as const).map(([key, label, count]) => (
                    <Link key={key} href={directoryHref("organizaciones", key)} aria-current={filter === key ? "page" : undefined}>
                      {label} <span>{format.format(count)}</span>
                    </Link>
                  ))}
                </nav>
              </div>
              <div className={styles.tableScroll}>
                <table className={styles.table}>
                  <thead><tr>{["Organización", "Estado", "Suscripción", "Miembros", "Apps activas", "Eventos (30 d)", "Configuración"].map((title) => <th key={title} scope="col">{title}</th>)}</tr></thead>
                  <tbody>{matches.map((org) => (
                    <tr key={org.id}>
                      <th scope="row"><Link className={styles.directoryName} href={organizationHref(org.id, "resumen")}>{org.name}</Link><small>{[org.industry, org.slug].filter(Boolean).join(" · ")}</small></th>
                      <td><span className={styles.badge} data-status={org.status}>{org.status === "ACTIVE" ? "Activa" : org.status === "SUSPENDED" ? "Suspendida" : org.status === "CREATING" ? "Creándose" : org.status}</span></td>
                      <td><strong>{org.subscription?.plan.name ?? "Sin plan"}</strong>{org.subscription && <small>{subscriptionLabels[org.subscription.status] ?? org.subscription.status}</small>}</td>
                      <td>{format.format(org._count.memberships)}</td>
                      <td>{format.format(org._count.modules)}</td>
                      <td>{format.format(org.events)}</td>
                      <td><Link className={styles.secondary} aria-label={`Gestionar ${org.name}`} href={organizationHref(org.id, "resumen")}>Gestionar <span aria-hidden="true">›</span></Link></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              {!matches.length && <p className={styles.empty}>No hay organizaciones que coincidan con la búsqueda.</p>}
            </section>

        )}
        {platformView === "actividad" && <div className={styles.workspace} aria-label="Actividad y seguimiento">
            <section className={styles.panel} aria-labelledby="activity-heading">
              <div className={styles.heading}>
                <div><h2 id="activity-heading">Actividad por organización</h2><p>Hasta cinco organizaciones con más eventos en los últimos 30 días.</p></div>
              </div>
              {leaders.length ? (
                <ol className={styles.activity}>
                  {leaders.map((org) => (
                    <li key={org.id}>
                      <div><Link href={organizationHref(org.id, "resumen")}>{org.name}</Link><span>{format.format(org.events)}</span></div>
                      <progress aria-label={`Eventos de ${org.name}, proporción del total`} value={org.events} max={events} />
                    </li>
                  ))}
                </ol>
              ) : <p className={styles.empty}>Sin eventos en los últimos 30 días.</p>}
            </section>
            <section className={styles.panel} aria-labelledby="review-heading">
              <div className={styles.heading}><div><h2 id="review-heading">Seguimiento</h2><p>Accesos rápidos para revisar el estado de las empresas.</p></div></div>
              <div className={styles.shortcuts}>
                <Link href={directoryHref("organizaciones", "sin-actividad")}><span>Sin eventos en 30 días</span><strong>{idle} <span aria-hidden="true">↗</span></strong></Link>
                <Link href={directoryHref("organizaciones", "suspendidas")}><span>Organizaciones suspendidas</span><strong>{suspended} <span aria-hidden="true">↗</span></strong></Link>
              </div>
            </section>
        </div>}

          </>
        )}

        {(selected ? section === "auditoria" : platformView === "auditoria") && <section className={styles.panel} id="auditoria">
          <div className={styles.heading}><div><h2>{selected ? `Auditoría de ${selected.name}` : "Auditoría de plataforma"}</h2><p>Últimos 12 cambios en organizaciones, planes y funciones.</p></div></div>
          {audit.length ? (
            <ul className={styles.audit}>{audit.map((entry) => (
              <li key={entry.id}>
                <div><strong>{auditLabels[entry.action] ?? entry.action}</strong><small>{orgNames.get(entry.targetOrg ?? "") ?? "Organización no disponible"} · {actorNames.get(entry.actorId) ?? "Operador no disponible"}</small></div>
                <time dateTime={entry.createdAt.toISOString()}>{dateTime(entry.createdAt)}</time>
              </li>
            ))}</ul>
          ) : <p className={styles.empty}>Aún no hay cambios registrados.</p>}
        </section>}
      </div>
    </main>
  );
}
