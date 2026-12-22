import NextLink from "next/link";
import { requireModule } from "@/lib/core/context";
import { actorOf, loadSettings } from "@/lib/apps/attendance/engine";
import * as R from "@/lib/apps/attendance/rules";
import { Kiosk } from "./_kiosk";

export const metadata = { title: "Marcar asistencia" };

const Stop = ({ title, text }: { title: string; text: string }) => (
  <main className="grid min-h-screen place-items-center p-6 text-center">
    <div className="max-w-md space-y-3">
      <h1 className="text-3xl font-bold">{title}</h1>
      <p className="text-violet-200">{text}</p>
      <NextLink href="/asistencia" className="inline-block rounded-2xl bg-violet-500 px-6 py-3 font-semibold">Volver a Asistencia</NextLink>
    </div>
  </main>
);

/** Kiosco de marcación: lo abre en un equipo de la empresa alguien con permiso; cada persona marca con su cédula y su PIN. */
export default async function KioskPage() {
  const ctx = await requireModule("attendance");
  const actor = await actorOf(ctx);
  if (!actor.kiosk && !actor.decide) return <Stop title="Sin permiso" text="Tu usuario no puede abrir el kiosco de marcación. Pide a Talento Humano el permiso «Abrir el kiosco de marcación»." />;
  const cfg = await loadSettings(ctx);
  const today = R.coKey();
  if (!cfg.startDate) return <Stop title="La marcación aún no empieza" text="Talento Humano debe elegir la fecha de inicio en Asistencia → Configuración." />;
  if (cfg.startDate > today) return <Stop title="La marcación aún no empieza" text={`Empieza el ${R.longDay(cfg.startDate).toLowerCase()}.`} />;
  if (!cfg.kioskExitPinHash) return <Stop title="Falta el código de salida" text="Antes de abrir el kiosco, Talento Humano debe elegir el código para salir de esta pantalla en Asistencia → Configuración." />;
  return <Kiosk org={ctx.org.branding.displayName ?? ctx.org.name} />;
}
