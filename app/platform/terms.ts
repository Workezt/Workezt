export const termLabels = {
  users: "Cupo de usuarios",
  storageMb: "Almacenamiento (MB)",
  apiCallsPerDay: "Solicitudes API al día",
  priceMonthly: "Tarifa mensual (COP)",
} as const;

export type Terms = Partial<Record<keyof typeof termLabels, number>>;

export function readTerms(value: unknown): Terms {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const terms: Terms = {};
  for (const key of Object.keys(termLabels) as (keyof Terms)[]) {
    const amount = (value as Record<string, unknown>)[key];
    if (typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0) terms[key] = amount;
  }
  return terms;
}

export function organizationTerms(settings: unknown) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) return {};
  return readTerms((settings as Record<string, unknown>).platformTerms);
}
