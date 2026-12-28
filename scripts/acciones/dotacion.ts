import { type Fields, type Kit, load, plus, png } from "./kit";
import { prisma } from "@/lib/core/prisma";
import { createEmployee } from "@/lib/apps/hr";
import { currentSizes, loadBoard } from "@/lib/apps/dotacion/engine";
import { key } from "@/lib/apps/dotacion/rules";
import { workbook } from "@/lib/apps/attendance/xlsx";

const n = (v: unknown) => Number(v ?? 0);

export async function run(k: Kit) {
  const T = await load("app/(app)/dotacion/actions.ts"), db = k.db, hr = "rrhh" as const;
  const firma = `data:image/png;base64,${Buffer.from(await png().arrayBuffer()).toString("base64")}`;

  // ── Preparación y catálogo ──
  await k.call(hr, T.setupAction);
  const items0 = await db.dotacionItem.count();
  await k.call(hr, T.setupAction);
  k.check("setupAction", items0 > 5 && (await db.dotacionItem.count()) === items0 && (await db.dotacionPeriod.count()) === 1 && (await db.warehouse.count({ where: { name: "Dotación" } })) === 1, "preparar dos veces no duplica");
  const item = (name: string) => db.dotacionItem.findFirstOrThrow({ where: { name } });
  await k.act(hr, T.saveItemAction, { name: "Guantes", group: "EPP", preset: "", sizes: "s, m ,L", price: "12.500", aliases: "guante, guantes nitrilo" });
  const g = await item("Guantes");
  k.check("saveItemAction", g.sizes.join() === "S,M,L" && n(g.price) === 12_500 && g.active, "prenda nueva");
  const gf: Fields = { id: g.id, name: "Guantes", group: "EPP", preset: "", sizes: "S, M, L", price: "13000", aliases: "guante", activeField: "1" };
  await k.act(hr, T.saveItemAction, gf);
  k.check("saveItemAction", !(await item("Guantes")).active, "sin la casilla queda inactiva");
  await k.act(hr, T.saveItemAction, { ...gf, active: true, preset: "letters" });
  k.check("saveItemAction", (await item("Guantes")).active && (await item("Guantes")).sizes.length === 7, "juego de tallas");
  await k.act(hr, T.saveItemAction, { ...gf, id: "", name: "guantes" }, { fails: /Ya existe la prenda/ });
  await k.act(hr, T.saveItemAction, { ...gf, sizes: "" }, { fails: /Escribe las tallas/ });
  await k.act(hr, T.saveItemAction, { ...gf, group: "Joyas" }, { fails: /tipo de prenda/ });
  await k.act("ajeno", T.saveItemAction, { ...gf, name: "Robada" }, { fails: /no encontrada/ });
  await k.act("raso", T.saveItemAction, gf, { fails: /Permiso requerido/ });
  await k.act(hr, T.saveItemAction, { ...gf, active: true, sizes: "S, M, L", price: "12.500,50" });
  k.check("saveItemAction", Math.abs(n((await item("Guantes")).price) - 12_500) <= 1, `precio «12.500,50» quedó en ${(await item("Guantes")).price}`);

  // ── Bodega ──
  const cur = async () => (((await prisma.organization.findUniqueOrThrow({ where: { id: k.org.id } })).settings as { dotacion: { warehouseId: string; currentPeriodId: string } }).dotacion);
  const mainWh = (await cur()).warehouseId;
  await k.act(hr, T.warehouseAction, { warehouseId: k.wh2.id });
  k.check("warehouseAction", (await cur()).warehouseId === k.wh2.id, "cambia la bodega");
  await k.act(hr, T.warehouseAction, { warehouseId: "" }, { fails: /Elige una bodega/ });
  await db.warehouse.update({ where: { id: mainWh }, data: { active: false } });
  await k.act(hr, T.warehouseAction, { create: "1" });
  const whId = (await cur()).warehouseId;
  k.check("warehouseAction", ![mainWh, k.wh2.id].includes(whId), "crea otra bodega «Dotación»");

  // ── Periodo, tallas y decisiones ──
  const per = (await cur()).currentPeriodId, polo = await item("Camiseta polo"), boots = await item("Botas de seguridad");
  const kitRow = (i: number, itemId: string, size: string, qty = "1"): Fields => ({ [`item.${i}`]: itemId, [`size.${i}`]: size, [`qty.${i}`]: qty });
  const kitOf = (employeeId: string) => db.employeeKitItem.findMany({ where: { employeeId } });
  const setKit = async (employeeId: string, size: string, qty: string) => { const has = (await kitOf(employeeId)).length > 0; return k.act(hr, T.saveKitAction, has ? { employeeId, row: ["0"], ...kitRow(0, polo.id, size, qty), "add.item": "", "add.size": "", "add.qty": "1", sex: "M", site: "Planta" } : { employeeId, "add.item": polo.id, "add.size": size, "add.qty": qty, sex: "M", site: "Planta" }); };
  await setKit(k.emp.raso.id, "M", "1");
  await k.act(hr, T.saveKitAction, { employeeId: k.emp.raso.id, row: ["0"], ...kitRow(0, polo.id, "M"), "add.item": boots.id, "add.size": "40", "add.qty": "1", sex: "M", site: "Planta" });
  await k.act(hr, T.saveKitAction, { employeeId: k.emp.raso.id, row: ["0"], ...kitRow(0, polo.id, "M"), "add.item": polo.id, "add.size": "L" }, { fails: /ya está en el kit/ });
  await k.act(hr, T.saveKitAction, { employeeId: k.emp.raso.id, row: ["0"], ...kitRow(0, polo.id, "99") }, { fails: /no tiene la talla/ });
  await k.act(hr, T.saveKitAction, { employeeId: k.emp.raso.id, row: ["0"], ...kitRow(0, polo.id, "M", "50") }, { fails: /1 a 20/ });
  const kit = await kitOf(k.emp.raso.id), raso = await db.employee.findUniqueOrThrow({ where: { id: k.emp.raso.id } });
  k.check("saveKitAction", kit.length === 2 && kit.find((x) => x.itemId === polo.id)?.cut === "CABALLERO" && raso.sex === "M" && raso.site === "Planta" && raso.position === "Cargo de prueba", "dos prendas, corte y sede");
  const board = () => loadBoard(k.sys, per), stock = async (size: string) => (await board()).stock.get(key(polo.id, "CABALLERO", size)) ?? 0;
  const person = async (id: string) => (await board()).people.find((p) => p.id === id)!;
  await k.act(hr, T.decideAction, { periodId: per, employeeId: k.emp.raso.id, value: "0", reason: "" }, { fails: /por qué no recibe/ });
  await k.act(hr, T.decideAction, { periodId: per, employeeId: k.emp.raso.id, value: "0", reason: "Licencia" });
  k.check("decideAction", !(await person(k.emp.raso.id)).receives, "no recibe");
  await k.act(hr, T.decideAction, { periodId: per, employeeId: k.emp.raso.id, value: "1" });
  await k.act(hr, T.decideAction, { periodId: per, employeeId: k.emp.raso.id, value: "" });
  k.check("decideAction", (await person(k.emp.raso.id)).receives && !(await db.dotacionPeriodDecision.count()), "vuelve a la regla");
  const mkNew = async (name: string, doc: string) => (await createEmployee(k.sys, { name, documentNumber: doc, position: "Auxiliar", hireDate: new Date(`${plus(-5)}T00:00:00Z`), salaryAmount: 2_000_000 })).employee;
  const [n1, n2] = [await mkNew("Nuevo Uno", "81000001"), await mkNew("Nuevo Dos", "81000002")];
  await k.act(hr, T.newcomersAction, { periodId: per, ids: [n1.id, n2.id], yes: [n1.id] });
  const dec = await db.dotacionPeriodDecision.findMany({ where: { periodId: per } });
  k.check("newcomersAction", dec.length === 2 && dec.find((d) => d.employeeId === n1.id)?.receives === true && dec.find((d) => d.employeeId === n2.id)?.receives === false, "uno recibe y el otro no");

  // ── Comprar ──
  const gk = `${polo.id}~CABALLERO`, buy: Fields = { periodId: per, g: [gk], [`price.${gk}`]: "45.000", supplier: `Confecciones ${k.org.slug}`, note: "Urgente" };
  await k.act(hr, T.purchaseAction, buy, { fails: /permiso de Compras/ });
  await k.act("admin", T.purchaseAction, { ...buy, supplier: "" }, { fails: /Escribe el proveedor/ });
  await k.act("admin", T.purchaseAction, { ...buy, g: [] }, { fails: /al menos una prenda/ });
  await k.act("admin", T.purchaseAction, buy);
  await k.act("admin", T.purchaseAction, buy, { fails: /nada por comprar/ });
  const link = await db.dotacionPurchase.findMany(), po = await db.purchaseOrder.findUniqueOrThrow({ where: { id: link[0].purchaseOrderId }, include: { lines: true } });
  k.check("purchaseAction", link.length === 1 && po.lines.length === 1 && n(po.lines[0].quantity) === 1 && n(po.lines[0].unitPrice) === 45_000 && po.warehouseId === whId && n((await item("Camiseta polo")).price) === 45_000, "una orden por lo que falta");

  // ── Contar ──
  const count: Fields = { itemId: polo.id, cut: "CABALLERO", "e.M": "0", "c.M": "10", "e.L": "0", "c.L": "10", "e.XL": "0", "c.XL": "10", "e.S": "0", "c.S": "", note: "Conteo físico" };
  await k.act(hr, T.countAction, { ...count, "c.M": "-1" }, { fails: /cero o más/ });
  await k.act(hr, T.countAction, count);
  await k.act(hr, T.countAction, count, { fails: /movimientos mientras contabas/ });
  await k.act(hr, T.countAction, { ...count, "e.M": "10", "e.L": "10", "e.XL": "10" }, { fails: /No cambiaste/ });
  k.check("countAction", (await stock("M")) === 10 && (await stock("L")) === 10 && (await stock("XL")) === 10, "10 de cada talla");

  // ── Entregar, cambiar talla y anular ──
  const give = (employeeId: string, size: string, qty = "1", o: Fields = {}): Fields => ({ periodId: per, employeeId, on: [polo.id], [`size.${polo.id}`]: size, [`qty.${polo.id}`]: qty, signature: firma, note: "", ...o });
  const assets = (employeeId: string) => db.employeeAsset.findMany({ where: { employeeId, status: "ENTREGADO", type: "UNIFORME" } });
  const units = async (employeeId: string) => (await assets(employeeId)).reduce((s, a) => s + Number(/ × (\d+)$/.exec(a.name)?.[1] ?? 1), 0);
  const last = (employeeId: string, type = "DELIVERY") => db.dotacionDelivery.findFirstOrThrow({ where: { employeeId, type }, orderBy: { createdAt: "desc" } });
  await k.act(hr, T.deliverAction, give(k.emp.raso.id, "M", "1", { signature: "" }), { fails: /Falta la firma/ });
  await k.act(hr, T.deliverAction, give(k.emp.raso.id, "M", "1", { on: [] }), { fails: /al menos una prenda/ });
  await k.act(hr, T.deliverAction, give(k.emp.raso.id, ""), { fails: /Elige la talla/ });
  await k.act(hr, T.deliverAction, give(n2.id, "M"), { fails: /no recibe dotación/ });
  await k.act("raso", T.deliverAction, give(k.emp.raso.id, "M"), { fails: /Entregar dotación requiere/ });
  await k.act(hr, T.deliverAction, give(k.emp.raso.id, "M"));
  await k.act(hr, T.deliverAction, give(k.emp.raso.id, "M"), { fails: /quedan 0/ });
  const d1 = await last(k.emp.raso.id);
  k.check("deliverAction", (await stock("M")) === 9 && d1.signatureFileId && (await units(k.emp.raso.id)) === 1 && (await person(k.emp.raso.id)).progress.status === "par", "sale una de bodega y queda en la ficha con su firma");
  const change = (employeeId: string, size: string): Fields => ({ periodId: per, employeeId, itemId: polo.id, size, note: "Le quedó pequeña" });
  await k.act(hr, T.exchangeAction, change(k.emp.raso.id, "M"), { fails: /misma talla/ });
  await k.act(hr, T.exchangeAction, change(k.emp.raso.id, "99"), { fails: /no tiene la talla/ });
  await k.act(hr, T.exchangeAction, change(k.emp.raso2.id, "L"), { fails: /no se le ha entregado/ });
  await k.act(hr, T.exchangeAction, change(k.emp.raso.id, "l"));
  k.check("exchangeAction", (await stock("M")) === 10 && (await stock("L")) === 9 && (await units(k.emp.raso.id)) === 1 && (await kitOf(k.emp.raso.id)).find((x) => x.itemId === polo.id)?.size === "L", "vuelve la M, sale la L");
  await k.act(hr, T.cancelDeliveryAction, { id: d1.id, reason: "Error" }, { fails: /Anula primero el cambio/ });
  const x1 = await last(k.emp.raso.id, "EXCHANGE");
  await k.act(hr, T.cancelDeliveryAction, { id: x1.id, reason: "" }, { fails: /por qué se anula/ });
  await k.act("ajeno", T.cancelDeliveryAction, { id: x1.id, reason: "x" }, { fails: /no encontrada/ });
  await k.act(hr, T.cancelDeliveryAction, { id: x1.id, reason: "Le quedó bien la M" });
  k.check("cancelDeliveryAction", (await stock("M")) === 9 && (await stock("L")) === 10 && (await assets(k.emp.raso.id))[0]?.name.includes("talla M") && (await kitOf(k.emp.raso.id)).find((x) => x.itemId === polo.id)?.size === "M", "anular el cambio devuelve la talla M");
  await k.act(hr, T.cancelDeliveryAction, { id: d1.id, reason: "Entrega errada" });
  await k.act(hr, T.cancelDeliveryAction, { id: d1.id, reason: "Entrega errada" }, { fails: /ya estaba anulada/ });
  k.check("cancelDeliveryAction", (await stock("M")) === 10 && (await units(k.emp.raso.id)) === 0, "anular la entrega devuelve todo");

  // Una segunda unidad entregada después (le suben la cantidad del kit) y luego cambio de talla de ambas
  const two = k.emp.raso2.id;
  await setKit(two, "M", "1"); await k.act(hr, T.deliverAction, give(two, "M", "1", { signature: "", paper: true }));
  await setKit(two, "M", "2"); await k.act(hr, T.deliverAction, give(two, "M"));
  await k.act(hr, T.exchangeAction, change(two, "L"));
  k.check("exchangeAction", (await units(two)) === 2, `tras cambiar 2 camisetas la ficha muestra ${await units(two)}: ${(await assets(two)).map((a) => a.name).join(" + ")}`);
  // Dos unidades de tallas distintas: el cambio no puede devolver a bodega más prendas de las que salieron
  const mix = k.emp.lector.id;
  await setKit(mix, "M", "1"); await k.act(hr, T.deliverAction, give(mix, "M"));
  const l0 = await stock("L"), m0 = await stock("M");
  await setKit(mix, "L", "2"); await k.act(hr, T.deliverAction, give(mix, "L"));
  await k.act(hr, T.exchangeAction, change(mix, "XL"));
  k.check("exchangeAction", (await stock("L")) <= l0, `se entregó 1 M y 1 L; al cambiar la L por XL la bodega pasó de ${l0} a ${await stock("L")} L (M: ${m0} → ${await stock("M")})`);
  // Dos cambios seguidos: anular el primero sin anular el segundo
  const seq = k.emp.recepcion.id;
  await setKit(seq, "M", "1"); await k.act(hr, T.deliverAction, give(seq, "M"));
  await k.act(hr, T.exchangeAction, change(seq, "L"));
  const e1 = await last(seq, "EXCHANGE");
  await k.act(hr, T.exchangeAction, change(seq, "XL"));
  await k.act(hr, T.cancelDeliveryAction, { id: e1.id, reason: "Me equivoqué" }, { fails: /Anula primero/ });
  const now = (await currentSizes(k.sys, per, seq)).get(polo.id)?.size, kitNow = (await kitOf(seq))[0].size;
  k.check("cancelDeliveryAction", now === kitNow && (await units(seq)) === 1, `anular el primer cambio dejó: entregado ${now}, kit ${kitNow}, ficha ${(await assets(seq)).map((a) => a.name).join(" + ")}`);

  // ── Cerrar, reabrir y abrir otro periodo ──
  await k.act(hr, T.periodAction, { periodId: per, do: "close" });
  await k.act(hr, T.deliverAction, give(k.emp.raso.id, "M"), { fails: /está cerrado/ });
  await k.act(hr, T.decideAction, { periodId: per, employeeId: n1.id, value: "" }, { fails: /está cerrado/ });
  await k.act(hr, T.periodAction, { periodId: per, do: "open" });
  await k.act("ajeno", T.periodAction, { periodId: per, do: "close" }, { fails: /no encontrado/ });
  k.check("periodAction", !(await db.dotacionPeriod.findUniqueOrThrow({ where: { id: per } })).closedAt, "reabierto");
  await k.act(hr, T.periodAction, { do: "next" });
  k.check("periodAction", (await db.dotacionPeriod.count()) === 2 && (await cur()).currentPeriodId !== per, "abre el siguiente");

  // ── Importar Excel ──
  const rows = [
    ["Nombres", "Cédula", "Fecha de ingreso", "Cargo", "Sexo", "Salario", "Camiseta polo", "Botas", "Gafas"],
    [k.emp.calidad.name, k.emp.calidad.documentNumber, "2020-01-01", "Otro cargo", "F", 9_000_000, "S", 38, "M"],
    ["CARLA IMPORTADA", "81000009", "2025-02-03", "OPERARIA", "F", 1_800_000, "XS", 99, "M"],
  ];
  const file = (name = "dotacion.xlsx") => new File([new Uint8Array(workbook([{ name: "Base", rows }]))], name);
  const before = await db.employee.count();
  await k.act(hr, T.importAction, { file: file(), dryRun: true, createPeople: true, createItems: true });
  k.check("importAction", (await db.employee.count()) === before && !(await db.dotacionItem.count({ where: { name: "Gafas" } })), "solo revisar no guarda");
  await k.act(hr, T.importAction, { file: file(), createPeople: true, createItems: true });
  await k.act(hr, T.importAction, { file: file(), createPeople: true, createItems: true });
  const carla = await db.employee.findMany({ where: { documentNumber: "81000009" } }), cal = await db.employee.findUniqueOrThrow({ where: { id: k.emp.calidad.id } });
  k.check("importAction", carla.length === 1 && carla[0].name === "Carla Importada" && (await kitOf(carla[0].id)).length === 3 && (await kitOf(carla[0].id)).find((x) => x.itemId === boots.id)?.size === "", "crea una vez; la talla inválida queda por confirmar");
  k.check("importAction", n(cal.salaryAmount) === 2_500_000 && cal.position === "Cargo de prueba" && cal.sex === "F" && (await db.dotacionItem.count({ where: { name: "Gafas" } })) === 1, "completa lo vacío sin pisar la ficha");
  await k.act(hr, T.importAction, {}, { fails: /Elige el archivo/ });
  await k.act(hr, T.importAction, { file: new File(["x"], "a.xls") }, { fails: /Excel antiguo/ });
  await k.act(hr, T.importAction, { file: new File(["x"], "a.xlsx") }, { fails: /No se pudo leer/ });
}
