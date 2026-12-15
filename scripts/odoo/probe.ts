/* eslint-disable @typescript-eslint/no-explicit-any -- prueba suelta de conexión */
/** Prueba de conexión con Odoo (solo lectura): empresa, versión y cantidad de registros por modelo. */
import { odoo } from "@/lib/integrations/odoo/client";
async function main() {
  const ver = await fetch(process.env.ODOO_URL + "/xmlrpc/2/common", { method: "POST", headers: { "content-type": "text/xml" }, body: '<?xml version="1.0"?><methodCall><methodName>version</methodName><params/></methodCall>' }).then((r) => r.text());
  console.log("Versión:", ver.match(/server_version<\/name><value><string>([^<]+)/)?.[1]);
  const companies = await odoo<any[]>("res.company", "search_read", [[]], { fields: ["name", "vat"] });
  console.log("Empresas:", companies.map((c) => `${c.name} (${c.vat || "sin NIT"})`).join(" · "));
  const since = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10);
  const models: [string, unknown[]][] = [
    ["product.product", []], ["res.partner", ["|", ["customer_rank", ">", 0], ["supplier_rank", ">", 0]]], ["stock.warehouse", []], ["stock.quant", [["location_id.usage", "=", "internal"]]],
    ["stock.lot", []], ["sale.order", [["date_order", ">=", since]]], ["sale.order", []], ["purchase.order", [["date_order", ">=", since]]],
    ["account.move", [["move_type", "in", ["out_invoice", "out_refund"]], ["invoice_date", ">=", since]]], ["account.move", [["move_type", "in", ["out_invoice", "out_refund"]]]],
    ["account.payment", [["date", ">=", since]]], ["mrp.production", []], ["mrp.bom", []],
  ];
  for (const [m, d] of models) {
    try { console.log(`  ${m.padEnd(18)} ${d.length ? (JSON.stringify(d).includes(since) ? "(12 meses)" : "(filtro)  ") : "(todo)    "} ${await odoo<number>(m, "search_count", [d], { context: { active_test: false } })}`); }
    catch (e) { console.log(`  ${m.padEnd(18)} ✖ ${(e as Error).message.slice(0, 120)}`); }
  }
  const [first] = await odoo<any[]>("sale.order", "search_read", [[]], { fields: ["date_order"], order: "date_order asc", limit: 1 });
  console.log("Pedido más antiguo:", first?.date_order);
}
main().catch((e) => { console.error("✖", e.message); process.exit(1); });
