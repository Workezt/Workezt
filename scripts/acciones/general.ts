import { prisma } from "@/lib/core/prisma";
import { createKnowledge } from "@/lib/apps/knowledge";
import { type Kit, load, type Who } from "./kit";
import { persona } from "./plataforma";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function run(k: Kit) {
  const V = await load("app/(app)/media-actions.ts"), H = await load("app/(app)/shell-actions.ts"), F = await load("app/(app)/favorites-actions.ts");
  const O = await load("app/(app)/orca-actions.ts"), Q = await load("app/(app)/ask/actions.ts"), A = await load("app/(app)/approvals/actions.ts");
  const branding = async () => (await prisma.organization.findUniqueOrThrow({ where: { id: k.org.id } })).branding as Any;
  const file = (entityType: string, entityId: string) => k.db.fileObject.create({ data: { organizationId: k.org.id, name: "v.mp4", mimeType: "video/mp4", size: 10, storageKey: `sb:${k.org.id}/x/v.mp4`, entityType, entityId } });
  const has = (id: string) => k.db.fileObject.findUnique({ where: { id } }).then(Boolean);

  // ═══ Videos: sin Supabase configurado se llega hasta el aviso, nada sale a internet ═══
  if (process.env.SUPABASE_URL) throw new Error("La simulación no debe tener Supabase configurado");
  const meta = { name: "video.mp4", type: "video/mp4", size: 1000 }, hero = { kind: "brand", slot: "hero" };
  const doc = await createKnowledge({ ...k.sys, actorId: k.users.calidad.id }, { type: "PROCEDURE", title: "Instructivo con video", body: "Paso a paso", criticality: "MEDIUM" }, { allowRepeat: true }) as Any;
  const art = { kind: "knowledge", itemId: doc.id };
  await k.call("admin", V.requestVideoUpload, [hero, meta], { fails: /aún no está configurado/ });
  await k.call("calidad", V.requestVideoUpload, [art, meta], { fails: /aún no está configurado/ });
  await k.call("ventas", V.requestVideoUpload, [hero, meta], { fails: /Permiso requerido/ });
  await k.call("ajeno", V.requestVideoUpload, [art, meta], { fails: /Artículo no encontrado/ });
  await k.call("admin", V.requestVideoUpload, [{ kind: "brand", slot: "otro" }, meta], { fails: /Destino inválido/ });
  await k.call("admin", V.completeVideoUpload, [hero, { ...meta, path: `${k.other.org.id}/brand/x.mp4` }], { fails: /Ruta de archivo inválida|no está configurado/ });
  await k.call("admin", V.completeVideoUpload, [hero, { ...meta, type: "text/html", path: `${k.org.id}/brand/x.html` }], { fails: /Formato no permitido|no está configurado/ });
  await k.call("ajeno", V.completeVideoUpload, [art, { ...meta, path: `${k.org.id}/knowledge/x.mp4` }], { fails: /Artículo no encontrado/ });
  await k.call("admin", V.completeVideoUpload, [hero, { ...meta, path: `${k.org.id}/brand/x.mp4` }], { fails: /configurad/ });
  const v1 = await file("org_brand_video", k.org.id), v2 = await file("knowledge_video", doc.id), old = await branding();
  await prisma.organization.update({ where: { id: k.org.id }, data: { branding: { ...old, heroVideoId: v1.id, loginVideoId: "otro" } } });
  await k.call("admin", V.removeVideo, [hero]);
  k.check("removeVideo", !(await branding()).heroVideoId && (await branding()).loginVideoId === "otro" && !(await has(v1.id)), "debía quitar solo el video de inicio y borrar el archivo");
  await k.call("ajeno", V.removeVideo, [art, v2.id], { fails: /Artículo no encontrado/ });
  await k.call("calidad", V.removeVideo, [art, v2.id]);
  k.check("removeVideo", !(await has(v2.id)), "debía borrar el video del artículo");
  await k.call("calidad", V.removeVideo, [art, v2.id], { fails: /Video no encontrado/ });
  await k.db.knowledgeItem.update({ where: { id: doc.id }, data: { status: "archived" } });
  await k.call("calidad", V.requestVideoUpload, [art, meta], { fails: /obsoleto/ });
  await k.db.knowledgeItem.delete({ where: { id: doc.id } });
  await prisma.organization.update({ where: { id: k.org.id }, data: { branding: old } });

  // ═══ Cambiar de empresa y avisos ═══
  const two = "dosempresas" as Who, u = await persona(k, two, { orgId: k.org.id, role: "SALES" });
  await persona(k, two, { orgId: k.other.org.id, role: "VIEWER" });
  await k.act(two, H.switchOrganization, { orgId: k.org.id }, { plain: true, open: true });
  k.check("switchOrganization", (await k.ctx(two)).orgId === k.org.id && (await k.ctx(two)).role.key === "SALES", "debía entrar a la primera empresa con su rol");
  await k.act(two, H.switchOrganization, { orgId: k.other.org.id }, { plain: true, open: true });
  k.check("switchOrganization", (await k.ctx(two)).orgId === k.other.org.id && (await k.ctx(two)).role.key === "VIEWER", "debía pasar a la otra empresa con el rol de allá");
  await k.act("raso", H.switchOrganization, { orgId: k.other.org.id }, { plain: true, fails: /No perteneces/ });
  await k.act("raso", H.switchOrganization, {}, { plain: true, fails: /No perteneces/ });
  await prisma.membership.updateMany({ where: { userId: u.id, organizationId: k.org.id }, data: { status: "DISABLED" } });
  await k.act(two, H.switchOrganization, { orgId: k.org.id }, { plain: true, fails: /No perteneces/ });
  const anon = await k.act("anonimo", H.switchOrganization, { orgId: k.org.id }, { plain: true, open: true });
  k.check("switchOrganization", anon.redirect === "/login", "sin sesión debía mandar a ingresar");
  await k.db.notification.createMany({ data: ["raso", "raso2"].map((w) => ({ organizationId: k.org.id, userId: k.users[w as Who].id, title: "Aviso de prueba" })) });
  await k.call("raso", H.markNotificationsRead, [], { open: true });
  const unread = (w: Who) => k.db.notification.count({ where: { userId: k.users[w].id, readAt: null } });
  k.check("markNotificationsRead", (await unread("raso")) === 0 && (await unread("raso2")) > 0, "debía marcar solo los suyos");
  await k.call("anonimo", H.markNotificationsRead, [], { fails: /Sesión no válida/ });

  // ═══ Vistas guardadas ═══
  const fav = { entityType: "customer", path: "/crm/customers", name: " Bogotá ", qs: "q=bogota&page=3&all=1", isDefault: true, shared: false };
  const views = (name: string) => k.db.savedView.findMany({ where: { name } });
  await k.call("ventas", F.saveFavorite, [fav], { open: true });
  let mine = (await views("Bogotá")).find((x) => x.userId === k.users.ventas.id)!;
  k.check("saveFavorite", mine?.isDefault && (mine.filters as Any).qs === "q=bogota", "debía guardarla como suya, sin la página");
  await k.call("ventas", F.saveFavorite, [{ ...fav, name: "Cali" }], { open: true });
  mine = (await k.db.savedView.findUniqueOrThrow({ where: { id: mine.id } }));
  k.check("saveFavorite", !mine.isDefault && (await views("Cali"))[0].isDefault, "solo una vista debía quedar como predeterminada");
  await k.call("ventas", F.saveFavorite, [{ ...fav, name: "  " }], { fails: /Escribe un nombre/ });
  await k.call("ventas", F.saveFavorite, [{ ...fav, name: "Intento", isDefault: false, shared: true }], { open: true });
  k.check("saveFavorite", (await views("Intento")).every((x) => x.userId !== null), "sin permiso de Builder no debía quedar compartida");
  await k.call("admin", F.saveFavorite, [{ ...fav, name: "De todos", shared: true }], { open: true });
  const all = (await views("De todos")).find((x) => x.userId === null)!;
  k.check("saveFavorite", all && (await views("Cali"))[0].isDefault, "la compartida no debía quitar la predeterminada personal");
  await k.call("bodega", F.deleteFavorite, [mine.id, fav.path], { fails: /No puedes borrar/ });
  await k.call("ventas", F.deleteFavorite, [all.id, fav.path], { fails: /No puedes borrar/ });
  await k.call("ajeno", F.deleteFavorite, [mine.id, fav.path], { open: true });
  k.check("deleteFavorite", (await views("Bogotá")).some((x) => x.id === mine.id), "otra empresa no debía borrarla");
  await k.call("ventas", F.deleteFavorite, [mine.id, fav.path]);
  await k.call("admin", F.deleteFavorite, [all.id, fav.path]);
  k.check("deleteFavorite", !(await views("Bogotá")).some((x) => x.id === mine.id) && !(await k.db.savedView.findUnique({ where: { id: all.id } })), "debían borrarse");
  await k.db.savedView.deleteMany({ where: { name: { in: ["Bogotá", "Cali", "Intento", "De todos"] } } });

  // ═══ Guía de Orca y Ask (sin IA configurada) ═══
  await k.call("ventas", O.askOrca, ["/crm", [{ role: "user", text: "¿Cómo creo un cliente?" }]], { fails: /no está configurada/ });
  k.check("askOrca", await niegaCall(k, "anonimo", O.askOrca, ["/crm", []]), "sin sesión no debía responder");
  await prisma.featureFlag.upsert({ where: { key: "intelligence.ask" }, update: { defaultEnabled: true }, create: { key: "intelligence.ask", description: "Ask", defaultEnabled: true } });
  const { money } = await import("@/lib/ui/format");
  const low = await k.db.product.update({ where: { id: k.goods[0].id }, data: { minStock: 1_000_000 } });
  const due = await k.db.invoice.aggregate({ where: { status: "issued", balance: { gt: 0 }, dueDate: { lt: new Date(Date.now() - 864e5) } }, _sum: { balance: true } });
  const say = async (who: Who, q: string, history: Any[] = []) => ((await k.call(who, Q.askOrkest, [history, q])).value ?? {}) as Any;
  const stock = await say("bodega", "¿Qué productos se van a agotar?");
  k.check("askOrkest", stock.mode === "basic" && stock.text?.includes(low.name) && stock.tools[0] === "stock_risk", `por agotarse: ${stock.text}`);
  const cash = await say("finanzas", "¿Cuánta cartera vencida tengo?", [{ role: "user", text: "hola" }]);
  k.check("askOrkest", cash.text?.includes(money(Number(due._sum.balance ?? 0), "COP")) , `cartera: ${cash.text}`);
  for (const q of ["¿Cuánto hemos vendido este mes?", "¿Qué oportunidades necesitan seguimiento?", "¿Qué proveedor tiene más no conformidades?", "¿Qué riesgos hay en Radar?", "¿Qué producto se vende más este año?", "¿Cuánto hemos comprado?", "¿Cuál es la utilidad?", "¿Cómo va la producción?", "¿Cuántos tickets de soporte hay?", "¿Cuántas cotizaciones hay?", "¿Cuánto vale el inventario?", "¿Cuál es la tasa de cierre?", "¿Cómo van las entregas?", "¿Cuánto vendimos en la caja del punto de venta?", "¿Qué hora es?"]) {
    const r = await say("dueno", q);
    k.check("askOrkest", r.text?.length > 20 && !r.error && !/undefined|NaN|\[object/.test(r.text), `«${q}»: ${r.text}`);
  }
  const no = await say("bodega", "¿Cuánta cartera vencida tengo?");
  k.check("askOrkest", /No tienes permiso/.test(no.text ?? "") && !no.tools.length, `bodega no debía ver cartera: ${no.text}`);
  k.check("askOrkest", (await say("dueno", "  ")).text === "Escribe una pregunta.", "vacía debía pedir la pregunta");
  await k.call("raso", Q.askOrkest, [[], "ventas"], { fails: /Permiso requerido/ });
  await k.db.auditLog.createMany({ data: Array.from({ length: 60 }, () => ({ organizationId: k.org.id, actorId: k.users.ventas2.id, action: "IntelligenceQuery", entityType: "intelligence" })) });
  const cap = await k.run("ventas2", () => Q.askOrkest([], "¿Qué productos se van a agotar?")) as Any;
  k.check("askOrkest", cap.error && /límite de 60/.test(cap.text), "debía frenar al llegar a 60 por hora");
  await k.db.auditLog.deleteMany({ where: { actorId: k.users.ventas2.id, action: "IntelligenceQuery" } });
  await k.db.product.update({ where: { id: low.id }, data: { minStock: k.goods[0].minStock } });

  // ═══ Aprobaciones: reintentar lo que falló ═══
  const quote = await k.db.quote.create({ data: { organizationId: k.org.id, number: `COT-R${Date.now().toString(36)}`, customerId: k.customers[0].id, status: "approved", ownerId: k.users.ventas.id, validUntil: new Date() } as Any });
  const mk = (followUpFailed: object) => k.db.approval.create({ data: { organizationId: k.org.id, entityType: "quote", entityId: quote.id, requiredRoleKey: "MANAGEMENT", reason: "Prueba", status: "APPROVED", requestedById: k.users.ventas.id, decidedById: k.users.gerente.id, decidedAt: new Date(), followUpError: "falló", followUpAt: new Date(), followUpFailed } });
  const ok = await mk({ actions: [{ type: "ADD_ACTIVITY", content: "Seguimiento {{number}}" }] }), bad = await mk({ actions: [{ type: "ADD_ACTIVITY", content: "Una sola vez" }, { type: "SET_FIELD", field: "no_existe", value: "1" }] });
  const acts = (content: string) => k.db.activity.count({ where: { entityId: quote.id, content } });
  await k.act("calidad", A.retryFollowUpAction, { approvalId: ok.id }, { fails: /Solo quien puede decidir/ });
  await k.act("ajeno", A.retryFollowUpAction, { approvalId: ok.id }, { fails: /no tiene acciones pendientes/ });
  await k.act("gerente", A.retryFollowUpAction, { approvalId: ok.id });
  k.check("retryFollowUpAction", (await acts(`Seguimiento ${quote.number}`)) === 1 && !(await k.db.approval.findUniqueOrThrow({ where: { id: ok.id } })).followUpError, "debía completar lo pendiente una vez");
  await k.act("gerente", A.retryFollowUpAction, { approvalId: ok.id }, { fails: /no tiene acciones pendientes/ });
  await k.act("gerente", A.retryFollowUpAction, { approvalId: bad.id }, { fails: /Sigue fallando: .*no_existe/ });
  await k.act("gerente", A.retryFollowUpAction, { approvalId: bad.id }, { fails: /Sigue fallando/ });
  k.check("retryFollowUpAction", (await acts("Una sola vez")) === 1, "lo que ya salió bien no se debía repetir");
  await k.db.approval.deleteMany({ where: { id: { in: [ok.id, bad.id] } } }); await k.db.quote.delete({ where: { id: quote.id } });
}
async function niegaCall(k: Kit, who: Who, fn: Any, args: Any[]) { try { await k.run(who, () => fn(...args)); return false; } catch { return true; } }
