import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "@/lib/core/prisma";
import { tenantDb } from "@/lib/core/db";
import type { ExecContext, OrgContext } from "@/lib/core/context";
import { ensureBaseRoles, enableModules } from "@/lib/templates/apply";
import { importBatch, parseCsv, suggestMapping, targetFields, validateRows } from "@/lib/import/engine";
import { getProfile } from "@/lib/apps/tax/fiscal";
import { createCustomer } from "@/lib/apps/crm";

/** Importar clientes y proveedores con la ficha completa y su RUT (FiscalProfile), con las mismas reglas del formulario. */
const SLUG = "test-import-partners", EMAIL = "admin@test-import-partners.local";

async function cleanup() {
  await prisma.organization.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { email: EMAIL } });
}

async function main() {
  await cleanup();
  const o = await prisma.organization.create({ data: { slug: SLUG, name: "Test importar terceros", status: "ACTIVE" } });
  try {
    const base: ExecContext = { orgId: o.id, db: tenantDb(o.id), actorId: null };
    await ensureBaseRoles(base);
    await enableModules(base, ["crm", "purchasing"]);
    const admin = await prisma.user.create({ data: { email: EMAIL, name: "Admin", passwordHash: "x" } });
    const ctx = { ...base, actorId: admin.id, user: { id: admin.id, name: "", email: "", isPlatformAdmin: false }, can: () => true, restricted: () => false } as unknown as OrgContext;
    const run = async (entityType: string, csv: string) => {
      const parsed = parseCsv(csv);
      const mapping = suggestMapping(parsed.headers, await targetFields(ctx, entityType));
      const v = await validateRows(ctx, entityType, parsed.rows, mapping);
      const job = await base.db.importJob.create({ data: { organizationId: o.id, entityType, fileName: "x.csv", headers: parsed.headers, rows: parsed.rows, mapping, totalRows: parsed.rows.length, createdById: admin.id, status: "IMPORTING", errors: v.errors as object[], validRows: v.valid.length } });
      const res = await importBatch(ctx, job.id);
      const after = await base.db.importJob.findUniqueOrThrow({ where: { id: job.id } });
      return { mapping, ...v, res, runErrors: (after.errors as { row: number; message: string; run?: boolean }[]).filter((e) => e.run) };
    };

    // ── 1. Proveedores: ficha completa, RUT, DV, banco y correo del contacto ──
    const sup = await run("supplier",
      "Nombre;NIT;Tipo de persona;Tipo de documento;Régimen de IVA;Responsabilidades;Correo factura electrónica;Código DANE;Departamento;Código postal;Ciudad;Dirección;Celular;Banco;Tipo de cuenta;Número de cuenta;Correo del contacto;Contacto;Representante legal;Notas\n" +
      "Distribuidora Alfa;900.123.456-8;Jurídica;NIT;Responsable de IVA;O-13, Autorretenedor;fe@alfa.co;5001;Antioquia;050021;Medellín;Cra 43A # 1-50;300 111 2222;Bancolombia;ahorros;123-456;compras@alfa.co;Luisa;Pedro Pérez;Paga a 30 días\n" +
      "Mal DV;900123456-1;;;;;;;;;;;;;;;;;;\n" + // DV incorrecto
      "Banco raro;800111222;;;;;;;;;;;;;Fiducia;;;;;\n" + // tipo de cuenta inválido
      "Correo malo;;;;;;;;;;;;;;;;no-es-correo;;;\n" +
      "Persona natural;52.123.456;Natural;CC;No responsable;;;;;;Bogotá;;;;;;;;;\n" +
      "Régimen raro;901234567;;;Otro;X-1;;;;;;;;;;;;;;\n" +
      "Sin documento;;;;;;;;;;Cali;;;;CORRIENTE;;;;;\n");
    assert.equal(sup.mapping["Tipo de cuenta"], "bankAccountType");
    assert.equal(sup.mapping["Código DANE"], "rut.cityCode");
    assert.equal(sup.mapping["Celular"], "mobile");
    assert.equal(sup.mapping["Contacto"], "contactName");
    assert.equal(sup.mapping["Responsabilidades"], "rut.responsibilities");
    assert.deepEqual(sup.valid, [0, 4, 6]);
    assert.ok(sup.errors.some((e) => e.row === 3 && /dígito de verificación de ese NIT es 8/.test(e.message)), "DV del proveedor");
    assert.ok(sup.errors.some((e) => e.row === 4 && e.field.startsWith("Tipo de cuenta") && /AHORROS o CORRIENTE/.test(e.message)));
    assert.ok(sup.errors.some((e) => e.row === 5 && /correo del contacto/i.test(e.message)));
    assert.ok(sup.errors.some((e) => e.row === 7 && e.field === "Régimen de IVA"));
    assert.ok(sup.errors.some((e) => e.row === 7 && e.field === "Responsabilidades fiscales" && /X-1/.test(e.message)));
    assert.equal(sup.res.done, 3);
    const alfa = await base.db.supplier.findFirstOrThrow({ where: { name: "Distribuidora Alfa" } });
    assert.equal(alfa.taxId, "900123456-8");
    assert.equal(alfa.bankAccountType, "AHORROS"); assert.equal(alfa.bankName, "Bancolombia"); assert.equal(alfa.bankAccountNumber, "123-456");
    assert.equal(alfa.contactEmail, "compras@alfa.co"); assert.equal(alfa.contactName, "Luisa"); assert.equal(alfa.mobile, "300 111 2222");
    assert.equal(alfa.city, "Medellín"); assert.equal(alfa.address, "Cra 43A # 1-50"); assert.equal(alfa.legalRepName, "Pedro Pérez"); assert.equal(alfa.notes, "Paga a 30 días");
    const pa = await getProfile(base, "supplier", alfa.id);
    assert.ok(pa, "el proveedor importado tiene su RUT");
    assert.equal(pa!.idType, "31"); assert.equal(pa!.idNumber, "900123456"); assert.equal(pa!.dv, "8"); assert.equal(pa!.personType, "JURIDICA");
    assert.deepEqual(pa!.responsibilities, ["O-13", "O-15"]); assert.equal(pa!.einvoiceEmail, "fe@alfa.co");
    assert.equal(pa!.cityCode, "05001", "Excel quitó el cero del código DANE"); assert.equal(pa!.department, "Antioquia"); assert.equal(pa!.postalCode, "050021");
    const nat = await base.db.supplier.findFirstOrThrow({ where: { name: "Persona natural" } });
    assert.equal(nat.taxId, "52123456");
    const pn = await getProfile(base, "supplier", nat.id);
    assert.equal(pn!.idType, "13"); assert.equal(pn!.personType, "NATURAL"); assert.equal(pn!.vatRegime, "NO_RESPONSABLE_IVA"); assert.equal(pn!.dv, "");
    const sin = await base.db.supplier.findFirstOrThrow({ where: { name: "Sin documento" } });
    assert.equal(await getProfile(base, "supplier", sin.id), null, "sin documento no hay RUT");
    assert.equal(sin.bankAccountType, "CORRIENTE");
    // El mismo NIT escrito distinto (sin DV y con puntos) ya existe
    const dup = await run("supplier", "Nombre;NIT\nOtra Alfa;900.123.456\n");
    assert.ok(dup.errors.some((e) => /Ya existe/.test(e.message)));
    console.log("1. Proveedores: ficha completa, banco, contacto, DV, RUT y duplicados");

    // ── 2. Clientes: ficha completa y RUT; NIT sin DV queda con su DV ──
    const cus = await run("customer",
      "Razón social;NIT;DV;Sitio web;Sector;Origen;Representante legal;Dirección;Ciudad;Tipo de documento;Régimen\n" +
      "Comercial Beta S.A.S.;860000123;8;www.beta.co;Comercio;Referido;Ana Gómez;Calle 1;Bogotá;;Simple\n" +
      "DV que no cuadra;860000123-9;;;;;;;;;\n" +
      "Persona con cédula;10.203.040;;;;;;;;CC;\n");
    assert.deepEqual(cus.valid, [0, 2]);
    assert.ok(cus.errors.some((e) => e.row === 3 && /dígito de verificación/.test(e.message)));
    assert.equal(cus.res.done, 2);
    const cc = await base.db.customer.findFirstOrThrow({ where: { name: "Persona con cédula" } });
    assert.equal(cc.taxId, "10203040");
    const pcc = await getProfile(base, "customer", cc.id);
    assert.equal(pcc!.idType, "13"); assert.equal(pcc!.personType, "NATURAL", "con cédula y sin tipo de persona: natural");
    const beta = await base.db.customer.findFirstOrThrow({ where: { name: "Comercial Beta S.A.S." } });
    assert.equal(beta.taxId, "860000123-8"); assert.equal(beta.website, "www.beta.co"); assert.equal(beta.industry, "Comercio");
    assert.equal(beta.source, "Referido"); assert.equal(beta.legalRepName, "Ana Gómez"); assert.equal(beta.address, "Calle 1");
    const pb = await getProfile(base, "customer", beta.id);
    assert.equal(pb!.vatRegime, "SIMPLE"); assert.equal(pb!.legalName, "Comercial Beta S.A.S."); assert.equal(pb!.cityName, "Bogotá"); assert.equal(pb!.address, "Calle 1");
    // Cliente sin documento: sin RUT, y el evento de creación sí sale
    const plain = await run("customer", "Nombre;Celular;Notas\nTienda sin NIT;3001234567;Cliente de mostrador\n");
    assert.equal(plain.res.done, 1);
    const t = await base.db.customer.findFirstOrThrow({ where: { name: "Tienda sin NIT" } });
    assert.equal(t.mobile, "3001234567"); assert.equal(t.notes, "Cliente de mostrador");
    assert.equal(await base.db.fiscalProfile.count({ where: { partnerType: "customer", partnerId: t.id } }), 0);
    assert.equal(await base.db.domainEvent.count({ where: { type: "CustomerCreated", entityId: beta.id } }), 1);
    const jur = await run("customer", "Nombre;NIT;Tipo de persona;Tipo de documento\nX Ltda;10203041;Jurídica;Cédula de ciudadanía\n");
    assert.ok(jur.errors.some((e) => e.field === "Tipo de documento" && /jurídica se identifica con NIT/.test(e.message)));
    console.log("2. Clientes: ficha completa, RUT, DV calculado y sin documento");

    // ── 3. Todo o nada: si el RUT no se puede guardar, el cliente no queda creado a medias ──
    await assert.rejects(createCustomer(ctx, { name: "Medio cliente" }, undefined, async () => { throw new Error("falla simulada"); }), /falla simulada/);
    assert.equal(await base.db.customer.count({ where: { name: "Medio cliente" } }), 0);
    assert.equal(await base.db.domainEvent.count({ where: { type: "CustomerCreated", payload: { path: ["name"], equals: "Medio cliente" } } }), 0);
    console.log("3. Cliente y RUT en una sola transacción");

    // ── 4. La plantilla se mapea sola: cada encabezado va a su campo ──
    for (const e of ["customer", "supplier"]) {
      const fields = await targetFields(ctx, e);
      const mapping = suggestMapping(fields.map((f) => f.label), fields);
      assert.deepEqual(fields.filter((f) => mapping[f.label] !== f.key).map((f) => f.label), [], `plantilla de ${e}`);
    }
    console.log("4. Plantilla: todas las columnas se reconocen");

    console.log("OK: importar clientes y proveedores");
  } finally {
    await cleanup();
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
