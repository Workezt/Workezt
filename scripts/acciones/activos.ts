import { type Kit, load, plus } from "./kit";
import { asiento, cuadra, idOf, journal, n, neto, r2, same } from "./contabilidad";
import { addMonths } from "@/lib/apps/finance";

export async function run(k: Kit) {
  const A = await load("app/(app)/accounting/assets/actions.ts");
  const bank = await journal(k, "BANK"), today = plus(0), ym = today.slice(0, 7), p0 = addMonths(ym, -2), p1 = addMonths(ym, -1);
  const days = (p: string) => new Date(Date.UTC(+p.slice(0, 4), +p.slice(5), 0)).getUTCDate();
  const get = (id: string) => k.db.fixedAsset.findUniqueOrThrow({ where: { id } });
  const accum = (await k.db.account.count({ where: { code: "159220", active: true } })) ? "159220" : "1592";

  // ── Alta ──
  const base = { name: "Portátil gerencia", categoryKey: "computers", acquisitionDate: `${p0}-05`, inServiceDate: `${p0}-11`, cost: "6.000.000", salvageValue: "600.000", usefulLife: "5", lifeUnit: "years", area: "admin", location: "Piso 2", employeeId: k.emp.gerente.id, supplierId: k.suppliers[0].id, serial: "SN-1", costCenter: "ADM", notes: "Garantía 3 años", acquisition: "bank", journalId: bank.id };
  const a = idOf(await k.act("finanzas", A.addAsset, base)), x = await get(a);
  k.check("addAsset", same(x.cost, 6_000_000) && same(x.salvageValue, 600_000) && x.usefulLifeMonths === 60 && x.employeeId === k.emp.gerente.id && x.serial === "SN-1" && x.costCenter === "ADM" && x.status === "active", "activo mal guardado");
  await asiento(k, "addAsset", "asset_acquisition", a, { "1528": 6_000_000, "1110": -6_000_000 });
  const b = idOf(await k.act("finanzas", A.addAsset, { ...base, name: "Impresora", cost: "1000000", salvageValue: "", usefulLife: "", oneMonth: true, acquisition: "payable" }));
  await asiento(k, "addAsset", "asset_acquisition", b, { "1528": 1_000_000, "2205": -1_000_000 });
  const c = idOf(await k.act("finanzas", A.addAsset, { ...base, name: "Mostrador", categoryKey: "furniture", inServiceDate: `${p0}-05`, cost: "2.400.000,50", salvageValue: "0", usefulLife: "24", lifeUnit: "months", area: "sales", acquisition: "none" }));
  k.check("addAsset", (await neto(k, "asset_acquisition", c)).count === 0 && (await get(c)).usefulLifeMonths === 24, "sin contabilizar compra no debía crear asiento");
  const bill = await k.db.bill.create({ data: { organizationId: k.org.id, number: "FP-ACT", supplierRef: "ACT-1", supplierId: k.suppliers[0].id, subtotal: 900_000, tax: 171_000, total: 1_071_000, balance: 1_071_000, dueDate: new Date(), lines: { create: [{ description: "Silla", quantity: 1, unitPrice: 900_000, subtotal: 900_000 }] } } });
  const d = idOf(await k.act("finanzas", A.addAsset, { ...base, name: "Silla", categoryKey: "furniture", inServiceDate: today, acquisitionDate: today, cost: "900000", salvageValue: "0", usefulLife: "", acquisition: "bill", billId: bill.id, reclassCode: "6205" }));
  await asiento(k, "addAsset", "asset_acquisition", d, { "1524": 900_000, "6205": -900_000 });
  for (const [o, re] of [[{ name: "" }, /nombre del activo/], [{ categoryKey: "x" }, /categoría/], [{ cost: "0" }, /mayor que cero/], [{ cost: "abc" }, /Valor inválido/], [{ salvageValue: "6000000" }, /residual/], [{ inServiceDate: `${p0}-01` }, /antes de comprarlo/], [{ acquisitionDate: plus(3), inServiceDate: plus(3) }, /futura/], [{ oneMonth: true }, /50 UVT/], [{ usefulLife: "1.5" }, /entero/], [{ journalId: "" }, /banco o caja/], [{ acquisition: "payable", supplierId: "" }, /proveedor/i], [{ acquisition: "bill" }, /factura de proveedor/], [{ employeeId: "x" }, /Responsable no encontrado/]] as const)
    await k.act("finanzas", A.addAsset, { ...base, notes: "Malo", ...o }, { fails: re });
  k.check("addAsset", !(await k.db.fixedAsset.count({ where: { notes: "Malo" } })), "se guardó un activo rechazado");
  await k.act("ventas", A.addAsset, base, { fails: /permiso/i });

  // ── Edición: cambiar una cosa no borra las demás ──
  const edit = { id: a, name: "Portátil gerencia 2", location: "Piso 3", employeeId: k.emp.gerente.id, serial: "SN-1", costCenter: "ADM", notes: "Garantía 3 años", usefulLife: "60", lifeUnit: "months", salvageValue: "600000", area: "admin", oneMonthField: "1" };
  await k.act("finanzas", A.saveAsset, edit);
  const y = await get(a); k.check("saveAsset", y.name === "Portátil gerencia 2" && y.location === "Piso 3" && y.serial === "SN-1" && y.usefulLifeMonths === 60 && same(y.salvageValue, 600_000) && same(y.cost, 6_000_000) && y.supplierId === k.suppliers[0].id, "la edición borró datos");
  await k.act("finanzas", A.saveAsset, { ...edit, name: "" }, { fails: /nombre/ });
  await k.act("finanzas", A.saveAsset, { ...edit, salvageValue: "7000000" }, { fails: /residual/ });
  await k.act("ajeno", A.saveAsset, { ...edit, employeeId: "" }, { fails: /no encontrado/ });

  // ── Categoría ──
  const cat = await k.db.fixedAssetCategory.findFirstOrThrow({ where: { key: "other" } });
  const cf = { key: "other", name: "Otros equipos", years: "2,5", assetCode: cat.assetCode, accumCode: cat.accumCode, expenseCode: cat.expenseCode, expenseSalesCode: cat.expenseSalesCode };
  await k.act("finanzas", A.saveCategory, cf);
  const c2 = await k.db.fixedAssetCategory.findFirstOrThrow({ where: { key: "other" } }); k.check("saveCategory", c2.usefulLifeMonths === 30 && c2.name === "Otros equipos", `vida útil ${c2.usefulLifeMonths}`);
  await k.act("finanzas", A.saveCategory, { ...cf, years: "0" }, { fails: /años/ });
  await k.act("finanzas", A.saveCategory, { ...cf, assetCode: "5195" }, { fails: /no corresponde/ });
  await k.act("lector", A.saveCategory, cf, { fails: /permiso/i });

  // ── Depreciación mensual: a mano, por días en el primer mes ──
  const f0 = (days(p0) - 10) / days(p0), c0 = (days(p0) - 4) / days(p0);
  const A0 = r2((5_400_000 * f0) / 60), A1 = r2((5_400_000 * (f0 + 1)) / 60), C0 = r2((2_400_000.5 * c0) / 24), C1 = r2((2_400_000.5 * (c0 + 1)) / 24);
  await k.act("finanzas", A.runMonth, { period: addMonths(ym, 1) }, { fails: /aún no empieza/ });
  await k.act("finanzas", A.runMonth, { period: "" }, { fails: /Elige el mes/ });
  await k.act("finanzas", A.runMonth, { period: p0 });
  const run0 = await k.db.fixedAssetDepRun.findFirstOrThrow({ where: { period: p0 }, include: { lines: true } }), dep = (id: string, r = run0) => r.lines.find((l) => l.assetId === id)?.amount;
  k.check("runMonth", same(dep(a), A0) && same(dep(b), 1_000_000) && same(dep(c), C0) && dep(d) === undefined && same(run0.total, r2(A0 + 1_000_000 + C0)), `depreciación ${p0}: ${n(dep(a))}/${A0} · ${n(dep(b))} · ${n(dep(c))}/${C0}`);
  await asiento(k, "runMonth", "asset_depreciation", run0.id, { "5160": r2(A0 + 1_000_000), "5260": C0, [accum]: -r2(A0 + 1_000_000 + C0) });
  k.check("runMonth", (await get(b)).status === "fully_depreciated" && same((await get(a)).accumulated, A0), "estado o acumulado");
  await k.act("finanzas", A.runMonth, { period: p0 }, { fails: /ya está registrada/ });
  await k.act("finanzas", A.runMonth, { period: ym }, { fails: /Primero registra/ });
  await k.act("finanzas", A.runMonth, { period: p1 });
  const run1 = await k.db.fixedAssetDepRun.findFirstOrThrow({ where: { period: p1 }, include: { lines: true } });
  k.check("runMonth", same(dep(a, run1), r2(A1 - A0)) && same(dep(c, run1), r2(C1 - C0)) && !dep(b, run1), `depreciación ${p1}`);
  await k.act("finanzas", A.revertRun, { id: run0.id }, { fails: /última corrida/ });
  await k.act("ajeno", A.revertRun, { id: run1.id }, { fails: /no encontrada/ });
  await k.act("finanzas", A.revertRun, { id: run1.id });
  k.check("revertRun", same((await get(a)).accumulated, A0) && same((await get(c)).accumulated, C0) && (await neto(k, "asset_depreciation", run1.id)).count === 0, "no volvió al mes anterior");
  await k.act("finanzas", A.runMonth, { period: p1 });
  k.check("runMonth", same((await get(a)).accumulated, A1), "al repetir la corrida no dio lo mismo");
  await k.act("finanzas", A.saveAsset, { ...edit, usefulLife: "48" }, { fails: /ya tiene depreciación/ });
  await k.act("finanzas", A.saveAsset, { ...edit, notes: "Nota nueva" }); k.check("saveAsset", (await get(a)).notes === "Nota nueva", "con depreciación debía dejar cambiar las notas");

  // ── Borrar y dar de baja ──
  await k.act("finanzas", A.removeAsset, { id: a }, { fails: /no se borra/ });
  await k.act("ajeno", A.removeAsset, { id: d }, { fails: /no encontrado/ });
  await k.act("finanzas", A.removeAsset, { id: d });
  k.check("removeAsset", !(await k.db.fixedAsset.count({ where: { id: d } })) && (await neto(k, "asset_acquisition", d)).count === 0, "quedó el activo o su asiento");
  const D = +today.slice(8) / days(ym), baja = { id: a, date: today, reason: "Venta", proceeds: "5.500.000", proceedsTo: "bank", journalId: bank.id };
  await k.act("finanzas", A.dispose, { ...baja, reason: "" }, { fails: /motivo/ });
  await k.act("finanzas", A.dispose, { ...baja, date: plus(1) }, { fails: /futura/ });
  await k.act("finanzas", A.dispose, { ...baja, date: `${p0}-20` }, { fails: /Ya se registró depreciación/ });
  await k.act("finanzas", A.dispose, { ...baja, proceeds: "-1" }, { fails: /negativo/ });
  await k.act("finanzas", A.dispose, { ...baja, journalId: "" }, { fails: /banco o caja/ });
  await k.act("ajeno", A.dispose, baja, { fails: /no encontrado/ });
  await k.act("finanzas", A.dispose, baja);
  const Az = r2((5_400_000 * (f0 + 1 + D)) / 60), up = r2(Az - A1), util = r2(5_500_000 - (6_000_000 - Az));
  await asiento(k, "dispose", "asset_disposal", a, { "5160": up, [accum]: A1, "1528": -6_000_000, "1110": 5_500_000, ...(util > 0 ? { "4245": -util } : { "5310": -util }) });
  k.check("dispose", (await get(a)).status === "disposed" && same((await get(a)).accumulated, Az), "estado de baja");
  await k.act("finanzas", A.dispose, baja, { fails: /ya se dio de baja/ });
  await k.act("finanzas", A.dispose, { id: c, date: today, reason: "Daño", proceeds: "", proceedsTo: "bank" });
  const Cz = r2((2_400_000.5 * (c0 + 1 + D)) / 24);
  await asiento(k, "dispose", "asset_disposal", c, { "5260": r2(Cz - C1), [accum]: C1, "1524": -2_400_000.5, "5310": r2(2_400_000.5 - Cz) });
  await k.act("finanzas", A.dispose, { id: b, date: today, reason: "Venta a crédito", proceeds: "200000", proceedsTo: "receivable" });
  await asiento(k, "dispose", "asset_disposal", b, { [accum]: 1_000_000, "1528": -1_000_000, "1380": 200_000, "4245": -200_000 });
  await k.act("finanzas", A.revertRun, { id: (await k.db.fixedAssetDepRun.findFirstOrThrow({ where: { period: p1 } })).id }, { fails: /ya se dio de baja/ });
  await cuadra(k, "activos");
}
