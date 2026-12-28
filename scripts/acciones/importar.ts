import { prisma } from "@/lib/core/prisma";
import { buildXlsx } from "@/lib/apps/dotacion/xlsx";
import { type Kit, load } from "./kit";
import { at, idOf, num } from "./productos";

/** Importar: subir, asignar columnas, validar e importar clientes, contactos, productos, proveedores y colaboradores. */
export async function run(k: Kit) {
  const A = await load("app/(app)/import/actions.ts"), w = "admin" as const, db = k.db;
  const csv = (text: string | Uint8Array, name = "datos.csv") => new File([text as BlobPart], name, { type: "text/csv" });
  const job = (id: string) => db.importJob.findUniqueOrThrow({ where: { id } });
  const up = async (entityType: string, file: File) => { const r = await k.act(w, A.uploadFile, { entityType, file }); return job(idOf(r.redirect)); };
  const maps = (j: { id: string; headers: string[]; mapping: unknown }) => ({ id: j.id, ...Object.fromEntries(j.headers.map((h) => [`map_${h}`, (j.mapping as Record<string, string>)[h] ?? ""])) });

  // Productos: precios colombianos, una fila mala
  const pr = await up("product", csv("SKU;Nombre;Precio;Costo;IVA %;Existencia;Unidad\nIMP-1;Tornillo;1.234,50;800;19;25;UND\nIMP-2;Tuerca;500;300;19;10;UND\nIMP-1;Repetido;1;1;19;0;UND\n;Sin código;1;1;19;0;UND\n"));
  k.check("uploadFile", pr.totalRows === 4 && (pr.mapping as Record<string, string>).Precio === "price", `asignación sugerida: ${JSON.stringify(pr.mapping)}`);
  await k.call(w, A.runImport, [pr.id, false], { fails: /Primero valida/ });
  await k.act(w, A.validateJob, maps(pr), { fails: /error\(es\)/ });
  k.check("validateJob", (await job(pr.id)).validRows === 2, `2 filas válidas (${(await job(pr.id)).validRows})`);
  await k.call(w, A.runImport, [pr.id, false], { fails: /Hay errores/ });
  await k.call("ajeno", A.runImport, [pr.id, true], { fails: /no encontrad/i });
  await k.call(w, A.runImport, [pr.id, true]);
  const i1 = await db.product.findFirst({ where: { sku: "IMP-1" } });
  k.check("runImport", num(i1?.price) === 1234.5 && num(i1?.stock) === 25 && (await at(k, i1!.id)) === 25 && (await db.product.count({ where: { sku: { startsWith: "IMP-" } } })) === 2, `1.234,50 y 25 de existencia: ${num(i1?.price)} / ${num(i1?.stock)}`);
  k.check("runImport", (await job(pr.id)).status === "IMPORTED" && (await job(pr.id)).importedRows === 2, "termina con 2");
  await k.call(w, A.runImport, [pr.id, true]);
  k.check("runImport", (await db.product.count({ where: { sku: { startsWith: "IMP-" } } })) === 2, "repetir no duplica");
  await k.act(w, A.validateJob, maps(pr), { fails: /ya se ejecutó/ });

  // Clientes con tildes de Excel viejo (windows-1252), contactos, proveedores
  const cu = await up("customer", csv(Buffer.from("Nombre / Razón social;NIT / Documento;Email;Ciudad\nPanadería Peña;900111222-3;pena@prueba.local;Bogotá\n", "latin1")));
  await k.act("ajeno", A.validateJob, maps(cu), { fails: /no encontrad/i });
  const val = await k.act(w, A.validateJob, maps(cu), { fails: /error|dígito/i }); // DV equivocado
  k.check("validateJob", !val.ok, "el dígito de verificación equivocado se avisa");
  const cu2 = await up("customer", csv(Buffer.from("Nombre / Razón social;NIT / Documento;Email;Ciudad\nPanadería Peña;900111222;pena@prueba.local;Bogotá\n", "latin1")));
  await k.act(w, A.validateJob, maps(cu2));
  await k.call(w, A.runImport, [cu2.id, false]);
  const pan = await db.customer.findFirst({ where: { name: "Panadería Peña" } });
  k.check("runImport", pan?.city === "Bogotá" && pan.taxId?.startsWith("900"), `tildes y NIT: ${pan?.city} ${pan?.taxId}`);
  for (const [type, text, find] of [
    ["contact", "Nombre,Email,Teléfono,Cargo\nRosa Contacto,rosa@prueba.local,3001112233,Compras\n", () => db.contact.count({ where: { name: "Rosa Contacto" } })],
    ["supplier", "Nombre,NIT,Email,Ciudad,Banco\nFerretería Uno,901222333,ferre@prueba.local,Cali,Bancolombia\n", () => db.supplier.count({ where: { name: "Ferretería Uno", bankName: "Bancolombia" } })],
    ["employee", `Nombre,Cargo,Documento,Fecha de ingreso,Salario base\nJulia Importada,Auxiliar,55${String(Date.now()).slice(-7)},2025-02-01,"2.000.000"\n`, () => db.employee.count({ where: { name: "Julia Importada", salaryAmount: 2_000_000 } })],
  ] as const) {
    const who = type === "employee" ? "dueno" : w;
    const r = await k.act(who, A.uploadFile, { entityType: type, file: csv(text) }), j = await job(idOf(r.redirect));
    await k.act(who, A.validateJob, maps(j));
    await k.call(who, A.runImport, [j.id, false]);
    k.check("runImport", (await find()) === 1, `${type}: no quedó el registro (${JSON.stringify((await job(j.id)).errors)})`);
  }

  // Excel: solo donde está habilitado (aquí se enciende para esta empresa)
  const xlsx = new File([buildXlsx([{ name: "Hoja", rows: [["SKU", "Nombre", "Precio"], ["XLS-1", "Desde Excel", 7500]] }]) as BlobPart], "datos.xlsx");
  await k.act(w, A.uploadFile, { entityType: "product", file: xlsx }, { fails: /no está habilitada/ });
  await prisma.featureFlag.upsert({ where: { key: "import.xlsx" }, create: { key: "import.xlsx", description: "Excel", defaultEnabled: false }, update: {} });
  await prisma.organizationFeatureFlag.create({ data: { organizationId: k.org.id, flagKey: "import.xlsx", enabled: true } });
  const x = await up("product", xlsx);
  await k.act(w, A.validateJob, maps(x));
  await k.call(w, A.runImport, [x.id, false]);
  k.check("runImport", num((await db.product.findFirst({ where: { sku: "XLS-1" } }))?.price) === 7500, "producto desde Excel");
  await k.act(w, A.uploadFile, { entityType: "product", file: new File(["no es excel"], "malo.xlsx") }, { fails: /No se pudo leer/ });

  await k.act(w, A.uploadFile, { entityType: "product" }, { fails: /Selecciona un archivo/ });
  await k.act(w, A.uploadFile, { entityType: "invoice", file: csv("a\n1\n") }, { fails: /no importable/ });
  await k.act(w, A.uploadFile, { entityType: "product", file: csv("SKU,Nombre\n") }, { fails: /no tiene filas/ });
  await k.act(w, A.uploadFile, { entityType: "product", file: csv("x", "foto.pdf") }, { fails: /no soportado/ });
  await k.act("bodega", A.uploadFile, { entityType: "product", file: csv("SKU,Nombre\nA,B\n") }, { fails: /permiso/i });
}
