import NextLink from "next/link";
import type { ReactNode } from "react";
import { requireModule, type OrgContext } from "@/lib/core/context";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, btn, Card, PageHeader } from "@/components/ui";
import { loadBoard, pickPeriod, type Board } from "@/lib/apps/dotacion/engine";
import { daysBetween, periodLabel, type Progress } from "@/lib/apps/dotacion/rules";
import { todayKey } from "@/lib/apps/ops-shared";
import { setupAction } from "./actions";

export type SP = Record<string, string | string[] | undefined>;
export const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
export const N = (v: number) => v.toLocaleString("es-CO");
export const pl = (v: number, s: string, p: string) => `${N(v)} ${v === 1 ? s : p}`;
export const longDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("es-CO", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** Abre una página de Dotación con el permiso pedido; trae el periodo elegido (?p=) y su tablero. */
export async function dotacionPage(sp: SP, permission = "dotacion.read") {
  const ctx = await requireModule("dotacion", permission);
  const { period, all } = await pickPeriod(ctx, one(sp.p));
  const board = period ? await loadBoard(ctx, period.id) : null;
  return { ctx, period, all, board };
}

export const canWrite = (ctx: OrgContext) => ctx.can("dotacion.write");
export const canDeliver = (ctx: OrgContext) => ctx.can("dotacion.deliver") || ctx.can("dotacion.write");

export function Header({ title, subtitle, actions }: { title: string; subtitle: string; actions?: ReactNode }) {
  return <PageHeader crumbs={[{ label: "Administración" }, { label: "Dotación", href: "/dotacion" }]} title={title} subtitle={subtitle} actions={actions} />;
}

/** Sin preparar: catálogo, bodega y periodo se crean con un clic. */
export function SetupNeeded({ ctx }: { ctx: OrgContext }) {
  return (
    <Card>
      <div className="max-w-2xl space-y-3">
        <h2 className="text-lg font-semibold text-slate-900">Empecemos con la dotación</h2>
        <p className="text-sm text-slate-600">
          Workezt crea un catálogo de prendas comunes (camisas, pantalones, botas…), una bodega «Dotación» en Inventario y el periodo de entrega en el que estamos.
          Después cargas las tallas de cada persona, a mano o con el Excel de dotación.
        </p>
        {canWrite(ctx)
          ? <ActionForm action={setupAction}><SubmitButton className={btn.primary} pendingText="Preparando…">Preparar Dotación</SubmitButton></ActionForm>
          : <p className="text-sm text-amber-700">Pide a quien administra la dotación que la prepare.</p>}
      </div>
    </Card>
  );
}

/** Chips de periodos (si hay más de uno). */
export function PeriodChips({ all, current, path, extra = "" }: { all: { id: string; year: number; n: number; closedAt: Date | null }[]; current: string; path: string; extra?: string }) {
  if (all.length < 2) return null;
  return (
    <div className="mb-4 flex gap-2 overflow-x-auto pb-1">
      {all.map((p) => (
        <NextLink key={p.id} href={`${path}?p=${p.id}${extra}`} className={`${btn.small} shrink-0 ${p.id === current ? "border-[var(--ork-violet)] bg-[var(--ork-violet)] text-white hover:text-white" : ""}`}>
          {periodLabel(p)}{p.closedAt ? " · cerrado" : ""}
        </NextLink>
      ))}
    </div>
  );
}

/** Aviso del plazo de ley: días que faltan o vencido, con las personas pendientes. */
export function DeadlineBanner({ board }: { board: Board }) {
  const p = board.period!;
  if (p.closedAt) return <Note tone="info" title={`${periodLabel(p)} cerrado`}>Sus entregas quedan guardadas para consulta. Para hacer cambios, reábrelo en Resumen.</Note>;
  const pending = board.people.filter((x) => x.progress.status === "pen" || x.progress.status === "par").length;
  if (!pending) return null;
  const d = daysBetween(todayKey(), board.deadline);
  if (d < 0) return <Note tone="warn" title={`El plazo de ley venció hace ${pl(-d, "día", "días")}`}>Era el {longDay(board.deadline)}. Falta registrar la entrega completa de {pl(pending, "persona", "personas")}.</Note>;
  return <Note tone="info" title={d ? `Faltan ${pl(d, "día", "días")}` : "Hoy vence el plazo"}>La entrega de ley es el {longDay(board.deadline)}. {pl(pending, "persona pendiente", "personas pendientes")}.</Note>;
}

export function Note({ tone, title, children }: { tone: "warn" | "info" | "ok"; title: string; children?: ReactNode }) {
  const c = tone === "warn" ? "border-amber-200 bg-amber-50 text-amber-900" : tone === "ok" ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-violet-200 bg-violet-50 text-slate-800";
  return (
    <div className={`mb-4 rounded-2xl border px-4 py-3 text-sm ${c}`}>
      <p className="font-semibold">{title}</p>
      {children && <div className="mt-0.5">{children}</div>}
    </div>
  );
}

/** Barra del flujo de la dotación: por comprar → pedidas → en bodega → entregadas. */
export function FlowBar({ board, period }: { board: Board; period: string }) {
  const F = [
    { v: board.bal.buy, label: "Por comprar", color: "bg-rose-500", href: `/dotacion/comprar?p=${period}` },
    { v: board.bal.ordered, label: "Pedidas", color: "bg-amber-400", href: `/dotacion/comprar?p=${period}` },
    { v: board.bal.inStock, label: "En bodega", color: "bg-blue-500", href: `/dotacion/bodega?p=${period}` },
    { v: board.delivered, label: "Entregadas", color: "bg-emerald-500", href: `/dotacion/entregar?p=${period}&f=ok` },
  ];
  return (
    <div>
      <div className="flex h-10 gap-0.5 overflow-hidden rounded-xl bg-slate-100" role="img" aria-label={F.map((x) => `${x.v} ${x.label}`).join(", ")}>
        {F.filter((x) => x.v > 0).map((x) => <i key={x.label} className={`${x.color} block min-w-[6px]`} style={{ flex: x.v }} />)}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {F.map((x) => (
          <NextLink key={x.label} href={x.href} className="rounded-xl px-1 py-1 hover:bg-slate-50">
            <p className="text-2xl font-semibold tabular-nums text-slate-900 sm:text-3xl">{N(x.v)}</p>
            <p className="flex items-center gap-1.5 text-sm text-slate-500"><span className={`inline-block h-2.5 w-2.5 rounded-full ${x.color}`} />{x.label}</p>
          </NextLink>
        ))}
      </div>
    </div>
  );
}

/** Tallas con su cantidad («M 3», «L 2»); en rojo las negativas. */
export function SizeChips({ sizes }: { sizes: { size: string; qty: number }[] }) {
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {sizes.map((s) => (
        <span key={s.size} className={`grid min-w-[52px] justify-items-center rounded-xl px-2 py-1 leading-tight ${s.qty < 0 ? "bg-rose-50 text-rose-700" : "bg-violet-50 text-slate-800"}`}>
          <b className="text-lg tabular-nums">{N(s.qty)}</b><small className="text-xs font-medium text-slate-500">{s.size}</small>
        </span>
      ))}
    </div>
  );
}

export const PROGRESS_TONE: Record<Progress["status"], string> = { pen: "amber", par: "amber", ok: "emerald", no: "slate" };
export function ProgressBadge({ p }: { p: Progress }) {
  return <Badge tone={PROGRESS_TONE[p.status]}>{p.total ? `${p.done} de ${p.total} prendas` : "No recibe"}</Badge>;
}

export const initials = (name: string) => name.split(/\s+/).map((x) => x[0]).slice(0, 2).join("").toUpperCase();
export function Avatar({ name }: { name: string }) {
  return <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-violet-50 text-xs font-bold text-[var(--ork-violet)]">{initials(name)}</span>;
}
