import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Cifrado de las respuestas y resultados individuales de la batería (AES-256-GCM).
 *
 * Clave: PSYCHOSOCIAL_KEY si está configurada (recomendado en producción, para que quien tenga AUTH_SECRET o un respaldo
 * de la base no pueda leerlas); si no, una clave derivada de AUTH_SECRET con un rótulo propio. Cada texto cifrado va
 * atado a la empresa y al registro (datos asociados), así que copiar el campo a otra fila u otra empresa no lo descifra.
 *
 * Alcance: protege frente a quien lee la base de datos (consultas, respaldos, reportes, otras apps de Workezt). No protege
 * frente a quien controla el servidor con las claves; por eso además la aplicación solo descifra para la psicóloga
 * designada y deja auditoría de cada consulta individual (ver campaign.ts).
 */
function secret() {
  const own = process.env.PSYCHOSOCIAL_KEY ?? "";
  if (own.length >= 32) return Buffer.from(own);
  const auth = process.env.AUTH_SECRET ?? "";
  if (auth.length < 32) throw new Error("Falta PSYCHOSOCIAL_KEY o AUTH_SECRET: no se pueden cifrar las respuestas de la batería psicosocial");
  return Buffer.from(auth);
}
const key = () => createHash("sha256").update(secret()).update("workezt:sst-psychosocial:v1").digest();

export function seal(value: unknown, context: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  c.setAAD(Buffer.from(context));
  const data = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return ["v1", ...[iv, c.getAuthTag(), data].map((b) => b.toString("base64url"))].join(".");
}

export function open<T = unknown>(stored: string | null | undefined, context: string): T | null {
  if (!stored) return null;
  const [v, iv, tag, data] = stored.split(".");
  if (v !== "v1" || !iv || !tag || !data) throw new Error("Dato cifrado con formato desconocido");
  const d = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  d.setAAD(Buffer.from(context));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8")) as T;
}

// ───────────── Enlace personal firmado (trabajadores sin acceso al portal) ─────────────

const linkSig = (participantId: string, nonce: string) =>
  createHmac("sha256", key()).update(`psy-link:${participantId}:${nonce}`).digest("base64url").slice(0, 32);

/** Token del enlace: «participante.firma». Cambiar el nonce del participante revoca el enlace anterior. */
export const linkToken = (participantId: string, nonce: string) => `${participantId}.${linkSig(participantId, nonce)}`;

export function parseLinkToken(token: string): { participantId: string; check: (nonce: string) => boolean } | null {
  const [participantId, sig] = (token ?? "").split(".");
  if (!participantId || !sig || !/^[a-z0-9]{10,40}$/i.test(participantId) || sig.length !== 32) return null;
  return {
    participantId,
    check: (nonce) => {
      const want = Buffer.from(linkSig(participantId, nonce)), got = Buffer.from(sig);
      return want.length === got.length && timingSafeEqual(want, got);
    },
  };
}

export const newNonce = () => randomBytes(12).toString("base64url");
export const textHash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
