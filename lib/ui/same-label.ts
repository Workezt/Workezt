/** Mismo nombre de campo con o sin tildes/mayúsculas/espacios: «Material» = «material ». */
export const sameLabel = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
