"use client";

import { usePathname } from "next/navigation";
import type { CSSProperties, ReactNode } from "react";
import { currentApp, type LauncherApp } from "@/lib/launcher";
import { paletteOf } from "@/lib/launcher-categories";

/**
 * Contenido de la página con el color de la app en la que se está: botones principales,
 * enlaces y resaltados toman el color de su área (Operaciones verde azulado, Finanzas azul…).
 * En el inicio se conserva el color de la organización.
 */
export function AppMain({ apps, children }: { apps: LauncherApp[]; children: ReactNode }) {
  const path = usePathname();
  const app = path === "/" ? null : currentApp(apps, path);
  const t = app ? paletteOf(app.key) : null;
  const style = t
    ? ({ "--brand": t.dark, "--ork-purple": t.dark, "--ork-violet": t.base, "--ork-lavender": t.light } as CSSProperties)
    : undefined;
  return (
    <main className="min-w-0 w-full px-3 pb-32 pt-6 sm:px-4" style={style}>
      {children}
    </main>
  );
}
