import { requireFlipperInternal } from "@/lib/apps/flipper/server";
import { SettingsView } from "../_ui/views-admin";

export const metadata = { title: "Configuración · Flipper" };

export default async function Page() {
  await requireFlipperInternal();
  return <SettingsView />;
}
