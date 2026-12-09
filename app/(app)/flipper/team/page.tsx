import { requireFlipperInternal } from "@/lib/apps/flipper/server";
import { TeamView } from "../_ui/views-admin";

export const metadata = { title: "Equipo y costos · Flipper" };

export default async function Page() {
  await requireFlipperInternal();
  return <TeamView />;
}
