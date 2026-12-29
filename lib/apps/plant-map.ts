/** Mapa de la planta: carga y posiciones. Sin dependencias de servidor (lo usan el servidor y la pantalla). */
export type Load = { minutes: number; days: number; saturated: boolean };

/** Días de trabajo que hay en cola según cuántos trabajos atiende a la vez y sus horas al día. Avisa solo si se configuró el límite. */
export function centerLoad(c: { capacity: number; hoursPerDay: unknown; alertDays: number | null }, minutes: number): Load {
  const days = Math.round((minutes / 60 / (Math.max(1, c.capacity) * (Number(c.hoursPerDay ?? 0) || 8))) * 10) / 10;
  return { minutes, days, saturated: c.alertDays !== null && days > c.alertDays };
}

export type Route = { from: string; to: string };
/** Rutas de las listas de materiales → conexiones entre áreas (sin repetir) y puesto promedio de cada una en su ruta. */
export function plantRoutes(routes: string[][]) {
  const links = new Map<string, Route>(), at = new Map<string, number[]>();
  for (const r of routes) r.forEach((id, i) => {
    at.set(id, [...(at.get(id) ?? []), r.length > 1 ? i / (r.length - 1) : 0]);
    if (i && r[i - 1] !== id) links.set(`${r[i - 1]}>${id}`, { from: r[i - 1], to: id });
  });
  return { links: [...links.values()], rank: new Map([...at].map(([id, v]) => [id, v.reduce((a, b) => a + b, 0) / v.length])) };
}

/** Medidas del dibujo. «top»: espacio sobre cada tarjeta (personas). «rows»: cuántas áreas en paralelo van una sobre otra antes de abrir otra columna. MINI es la vista resumida de las plantas grandes. */
export type Size = { w: number; gapX: number; gapY: number; top: number; lane: number; rows: number };
export const FULL: Size = { w: 212, gapX: 56, gapY: 24, top: 58, lane: 16, rows: 3 }, MINI: Size = { w: 116, gapX: 28, gapY: 18, top: 0, lane: 9, rows: 5 };
export type Placed = { x: number; y: number; h: number };

/** Columnas de izquierda a derecha según la ruta. Las conexiones que saltan columnas o regresan van por debajo de las tarjetas. */
export function layoutPlant(nodes: { id: string; h: number }[], links: Route[], rank: Map<string, number>, size: Size = FULL) {
  const { w, gapX, gapY, top, lane, rows } = size;
  const order = [...nodes].sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0)), pos = new Map(order.map((n, i) => [n.id, i]));
  const known = links.filter((l) => pos.has(l.from) && pos.has(l.to)), ahead = known.filter((l) => pos.get(l.from)! < pos.get(l.to)!), col = new Map<string, number>();
  // Solo cuentan las conexiones hacia adelante: un reproceso (vuelta atrás) no puede dejar el cálculo dando vueltas
  for (const n of order) col.set(n.id, Math.max(0, ...ahead.filter((l) => l.to === n.id).map((l) => col.get(l.from)! + 1)));
  // Cada área queda junto a la que la recibe: una ruta corta no empieza lejos de donde se une a las demás
  for (const n of [...order].reverse()) { const next = ahead.filter((l) => l.from === n.id).map((l) => col.get(l.to)!); if (next.length) col.set(n.id, Math.max(col.get(n.id)!, Math.min(...next) - 1)); }
  const count = Math.max(-1, ...col.values()) + 1, columns = Array.from({ length: count }, (_, i) => order.filter((n) => col.get(n.id) === i));
  const tall = (c: typeof nodes) => c.reduce((s, n) => s + n.h + top, 0) + gapY * (c.length - 1);
  // Muchas en paralelo (doce inyectoras) se reparten en varias columnas parejas en lugar de una muy alta
  const split = (c: typeof nodes) => { const parts = Math.ceil(c.length / rows), per = Math.ceil(c.length / parts); return Array.from({ length: parts }, (_, i) => c.slice(i * per, (i + 1) * per)); };
  const body = Math.max(0, ...columns.flatMap((c) => split(c).map(tall))), at = new Map<string, Placed>(), edge: { left: number; right: number }[] = [];
  // Dentro de la columna, a la altura de las áreas de donde recibe: menos líneas cruzadas
  const source = (id: string) => { const ys = ahead.filter((l) => l.to === id && at.has(l.from)).map((l) => at.get(l.from)!.y); return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : body; };
  let x = 0;
  for (const c of columns) {
    const key = new Map(c.map((n) => [n.id, source(n.id)])), left = x;
    for (const part of split(c.sort((a, b) => key.get(a.id)! - key.get(b.id)!))) {
      let y = (body - tall(part)) / 2;
      for (const n of part) { at.set(n.id, { x, y: y + top, h: n.h }); y += n.h + top + gapY; }
      x += w + gapX;
    }
    edge.push({ left, right: x - gapX });
  }
  let lanes = 0;
  const paths = known.map((l) => {
    const a = at.get(l.from)!, b = at.get(l.to)!, x1 = a.x + w, y1 = a.y + a.h / 2, x2 = b.x, y2 = b.y + b.h / 2, k = gapX / 2;
    if (col.get(l.to)! - col.get(l.from)! === 1) {
      // Si hay otras columnas de la misma etapa en medio, la línea pasa por el espacio entre filas y no detrás de una tarjeta
      const right = edge[col.get(l.from)!].right, left = edge[col.get(l.to)!].left, ya = right > x1 ? a.y + a.h + gapY / 2 : y1, yb = left < x2 ? b.y + b.h + gapY / 2 : y2;
      const out = right > x1 ? ` C${x1 + k} ${y1} ${x1} ${ya} ${x1 + k} ${ya} L${right} ${ya}` : "", into = left < x2 ? ` L${x2 - k} ${yb} C${x2} ${yb} ${x2 - k} ${y2} ${x2} ${y2}` : "";
      return { ...l, d: `M${x1} ${y1}${out} C${right + k} ${ya} ${left - k} ${yb} ${left} ${yb}${into}` };
    }
    const y = body + lane * ++lanes;
    return { ...l, d: `M${x1} ${y1} C${x1 + k} ${y1} ${x1 + k / 2} ${y} ${x1 + k} ${y} L${x2 - k} ${y} C${x2 - k / 2} ${y} ${x2 - k} ${y2} ${x2} ${y2}` };
  });
  return { at, paths, width: Math.max(0, x - gapX), height: body + lane * (lanes + 1) };
}
