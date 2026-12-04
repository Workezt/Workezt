import { redirect } from "next/navigation";

type Props = { searchParams: Promise<{ next?: string }> };

/** Los logins por empresa (/login/<empresa>) se unificaron: todos entran por /login y eligen empresa después. */
export default async function OrgLoginPage({ searchParams }: Props) {
  const { next } = await searchParams;
  redirect(typeof next === "string" && next ? `/login?next=${encodeURIComponent(next)}` : "/login");
}
