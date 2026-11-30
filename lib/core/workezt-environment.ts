/** Estas organizaciones contienen datos de prueba en el entorno conectado de Workezt. */
const testOrganizations = ["andina", "demo", "kliniu", "presservac"];

export function isWorkeztOperational() {
  return process.env.WORKEZT_OPERATIONAL === "1";
}

export function operationalSlugs() {
  return { notIn: isWorkeztOperational() ? testOrganizations : testOrganizations.slice(0, 2) };
}

export function operationalWorkspace() {
  return isWorkeztOperational() ? { slug: operationalSlugs() } : {};
}

export function workspaceLoginPath() {
  return isWorkeztOperational() ? "/login/geu" : "/login";
}
