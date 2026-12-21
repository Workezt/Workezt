import { NextResponse, type NextRequest } from "next/server";
import { jwtVerify } from "jose";

/** Páginas del sitio público (ruta exacta: /aplicaciones/<área> es del producto y exige sesión). */
const SITE = ["/aplicaciones", "/industrias", "/precios", "/ayuda"];
const PUBLIC = ["/login", "/demo", "/api/v1", "/api/cron", "/_next", "/favicon", "/brand", "/f/"];

/** Exige sesión válida para toda la app. La autorización fina se hace en el servidor (context.ts). */
export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (SITE.includes(pathname)) return NextResponse.next();
  if (pathname === "/legal" || pathname.startsWith("/legal/")) return NextResponse.next();
  if (PUBLIC.some((p) => pathname.startsWith(p))) return NextResponse.next();
  const token = req.cookies.get("orkest_session")?.value;
  const secret = process.env.AUTH_SECRET ?? "";
  if (token && secret.length >= 32) {
    try {
      const { payload } = await jwtVerify(token, new TextEncoder().encode(secret));
      // El token del segundo paso (2FA) no es una sesión
      if (payload.purpose === undefined && payload.aud === undefined) return NextResponse.next();
    } catch {}
  }
  const url = new URL("/login", req.url);
  if (pathname !== "/") url.searchParams.set("next", pathname);
  return NextResponse.redirect(url);
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:png|svg|jpg|ico)$).*)"] };
