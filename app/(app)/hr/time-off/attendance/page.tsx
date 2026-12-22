import { redirect } from "next/navigation";

/** La asistencia ahora vive en su propia app (turnos, marcas, justificaciones y nómina). */
export default function Attendance() {
  redirect("/asistencia");
}
