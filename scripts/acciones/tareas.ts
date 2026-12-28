import { type Kit, load, plus } from "./kit";

export async function run(k: Kit) {
  const A = await load("app/(app)/tasks/actions.ts");
  await k.act("ventas", A.saveTask, { title: "Llamar al cliente", assigneeId: k.users.ventas.id, dueDate: plus(3) });
  const t = await k.db.task.findFirstOrThrow({ where: { title: "Llamar al cliente" } });
  await k.act("ventas", A.saveTask, { id: t.id, title: "Llamar hoy", assigneeId: k.users.bodega.id });
  await k.act("ventas", A.saveTask, { title: "" }, { fails: /título/ });
  await k.act("bodega", A.toggleTask, { id: t.id, done: "1" });
  k.check("toggleTask", (await k.db.task.findUniqueOrThrow({ where: { id: t.id } })).status !== t.status, "la tarea debía cambiar de estado");
  await k.act("ajeno", A.deleteTask, { id: t.id }, { fails: /no encontrad|404/i });
  await k.act("ventas", A.deleteTask, { id: t.id });
}
