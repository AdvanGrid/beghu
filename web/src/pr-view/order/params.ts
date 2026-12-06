// The order of actions' URL values (written only under its tab, `tab=order`, #219) and the zoom
// levels' picker, for its own chunk (Order.tsx) alone: nothing in the view's chunk imports them
// (see Kit in Order.tsx).
//
// `scenario` names a scenario without its `scenario:` prefix, as `sel=step:` does; `chapter` lists
// the open chapters, 1-based (`chapter=1,3`).

/** The lifelines' zoom levels, as the picker offers them. */
export const LEVELS: readonly { level: number; name: string }[] = [
  { level: 1, name: "Top-level parts" },
  { level: 2, name: "One level in" },
  { level: 3, name: "Two levels in" },
  { level: 0, name: "As written" },
];

/** A scenario's ID as `scenario` writes it. */
export const scenarioParam = (id: string) => (id.startsWith("scenario:") ? id.slice("scenario:".length) : id);

/** The open chapters `chapter` lists (0-based), of `count`. */
export function parseChapters(v: string | undefined, count: number): Set<number> {
  const out = new Set<number>();
  for (const x of (v ?? "").split(",")) {
    const n = Number(x);
    if (Number.isInteger(n) && n >= 1 && n <= count) out.add(n - 1);
  }
  return out;
}

/** The open chapters as `chapter` writes them (undefined: all folded). */
export function chaptersParam(open: ReadonlySet<number>): string | undefined {
  return open.size ? [...open].sort((a, b) => a - b).map((k) => k + 1).join(",") : undefined;
}
