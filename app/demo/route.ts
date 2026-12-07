import { NextResponse, type NextRequest } from "next/server";
import { isWorkeztOperational, workspaceLoginPath } from "@/lib/core/workezt-environment";
import { prisma } from "@/lib/core/prisma";
import { writeSession } from "@/lib/core/auth";
import { safeRedirectPath } from "@/lib/core/redirect-path";

/** Acceso público de pruebas: si PUBLIC_DEMO_EMAIL está definido, abre sesión como ese usuario sin clave. */
export async function GET(req: NextRequest) {
  if (isWorkeztOperational()) return NextResponse.redirect(new URL(workspaceLoginPath(), req.url));
  const email = process.env.PUBLIC_DEMO_EMAIL?.trim().toLowerCase();
  if (!email) return NextResponse.redirect(new URL("/login", req.url));
  const user = await prisma.user.findUnique({ where: { email } });
  // Nunca sin clave para el administrador de Workezt: con el correo equivocado, cualquiera tendría el control total
  if (!user || user.isPlatformAdmin) return NextResponse.redirect(new URL("/login", req.url));
  const first = await prisma.membership.findFirst({ where: { userId: user.id, status: "ACTIVE" }, orderBy: { createdAt: "asc" } });
  await writeSession({ sub: user.id, org: first?.organizationId }, { newDevice: true });
  const next = req.nextUrl.searchParams.get("next") ?? "";
  return NextResponse.redirect(new URL(safeRedirectPath(next), req.url));
}
