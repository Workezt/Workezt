import { notFound } from "next/navigation";
import { requirePermission } from "@/lib/core/context";
import { askEnabled } from "@/lib/intelligence/agent";
import { AskChat } from "./chat";

export const metadata = { title: "Ask Workezt" };

export default async function Ask() {
  const ctx = await requirePermission("intelligence.ask");
  if (!ctx.flags.has("intelligence.ask")) notFound();
  const smart = askEnabled();
  const examples = smart
    ? ["¿Cuánto vendimos este mes y cómo vamos frente al anterior?", "Top 10 clientes del año", "¿Qué vendedor vendió más en septiembre?", "¿Qué productos están por debajo del mínimo?", "Pedidos por facturar de más de $1.000.000", "¿Cuánto hemos producido este mes por producto?"]
    : ["¿Cuánto vendimos este mes?", "¿Cuáles son los productos más vendidos?", "¿Cuánto hemos comprado este trimestre?", "¿Cuánto tenemos en cartera vencida?", "¿Qué productos tienen riesgo de agotarse?", "¿Qué alertas tenemos?"];
  return <AskChat examples={examples} orgName={ctx.org.name} smart={smart} scope={`${ctx.orgId}:${ctx.user.id}`} key={ctx.orgId} />;
}
