import type { NextConfig } from "next";

/** Cabeceras de seguridad para todas las respuestas. */
const COMMON_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
];
/** Toda la app: no se puede incrustar en otros sitios (clickjacking). */
const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  ...COMMON_HEADERS,
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];
/** Formulario de contacto (/f/<empresa>): pensado para incrustarse en el sitio web de cada empresa. */
const EMBED_HEADERS = [
  { key: "Content-Security-Policy", value: "frame-ancestors *" },
  ...COMMON_HEADERS,
];
/** Demás páginas públicas (aceptar cotización, tickets, encuestas, calificaciones, soporte): solo dentro de Workezt. */
const PUBLIC_SELF_HEADERS = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  ...COMMON_HEADERS,
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async headers() {
    return [
      { source: "/((?!f/).*)", headers: SECURITY_HEADERS },
      // Las reglas no se solapan (Next aplica todas las que coinciden): un solo segmento que no sea t/s/c/q = formulario de contacto
      { source: "/f/:slug((?!(?:t|s|c|q)$)[^/]+)", headers: EMBED_HEADERS },
      { source: "/f/:kind(t|s|c|q)", headers: PUBLIC_SELF_HEADERS },
      { source: "/f/:first/:rest+", headers: PUBLIC_SELF_HEADERS },
    ];
  },
  // Workezt es 100% dinámica por request (sesión + organización activa): sin prerender de rutas.
  cacheComponents: false,
  // Adjuntos y documentos (lib/core/files.ts admite hasta 8 MB por archivo); el límite por defecto es 1 MB.
  experimental: { serverActions: { bodySizeLimit: "9mb" } },
};

export default nextConfig;
