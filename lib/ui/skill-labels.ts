/** Niveles de habilidad (1–5) y tipos sugeridos, compartidos por la ficha del colaborador y la matriz. */
export const SKILL_LEVEL = ["", "Básico", "En formación", "Competente", "Avanzado", "Experto"] as const;
export const SKILL_CATEGORIES = ["Máquinas", "Procesos", "Software", "Idiomas", "Certificaciones", "Habilidades blandas"];
export const skillDots = (level: number) => "●".repeat(level) + "○".repeat(5 - level);
