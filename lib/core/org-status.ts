/**
 * Estados de una organización que impiden trabajar en ella:
 * - SUSPENDED: la suspendió OR-K.
 * - CREATING: se está creando desde el asistente; pasa a ACTIVE solo al terminar.
 * (ONBOARDING es el valor por defecto del esquema y lo usan empresas reales creadas por scripts e
 *  importaciones: no bloquea.)
 */
export const BLOCKED_ORG_STATUSES = ["SUSPENDED", "CREATING"];

/** Filtro de Prisma: solo organizaciones donde se puede trabajar. */
export const usableOrgStatus = () => ({ notIn: BLOCKED_ORG_STATUSES });

export const isOrgBlocked = (status: string) => BLOCKED_ORG_STATUSES.includes(status);
