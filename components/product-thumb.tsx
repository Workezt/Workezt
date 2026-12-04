/** Miniatura de producto: su foto si la tiene; si no, iniciales sobre un tono derivado de la categoría. */
const TONES = ["#6f35b5", "#e31572", "#1fc7b6", "#e8a33a", "#32125e", "#3b82f6", "#16a34a"];

export function thumbLook(name: string, category?: string | null) {
  const key = category ?? name;
  const tone = TONES[[...key].reduce((a, c) => a + c.charCodeAt(0), 0) % TONES.length];
  // Se ignoran prefijos entre corchetes/paréntesis («[DEMO GEU] …») y símbolos: solo letras y números cuentan.
  const clean = name.replace(/\[[^\]]*\]|\([^)]*\)/g, " ");
  const words = clean.split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, "")).filter(Boolean);
  const initials = (words.filter((w) => w.length > 2).slice(0, 2).map((w) => w[0]).join("") || words.join("").slice(0, 2) || "?").toUpperCase();
  return { tone, initials };
}

export function ProductThumb({ name, category, imageId, size = 56 }: { name: string; category?: string | null; imageId?: string | null; size?: number }) {
  if (imageId) {
    return <img src={`/files/${imageId}`} alt="" loading="lazy" className="shrink-0 rounded-xl bg-stone-100 object-cover" style={{ width: size, height: size }} />;
  }
  const { tone, initials } = thumbLook(name, category);
  return (
    <span className="grid shrink-0 place-items-center rounded-xl font-semibold text-white" style={{ width: size, height: size, background: `linear-gradient(135deg, ${tone}, ${tone}cc)`, fontSize: size * 0.32 }} aria-hidden="true">
      {initials}
    </span>
  );
}
