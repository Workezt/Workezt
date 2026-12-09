import { requireFlipperInternal } from "@/lib/apps/flipper/server";
import { ProfitView } from "../_ui/views-admin";

export const metadata = { title: "Rentabilidad · Flipper" };

export default async function Page() {
  await requireFlipperInternal();
  return <ProfitView />;
}
