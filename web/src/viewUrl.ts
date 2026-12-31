// The PR view's address (#226, "The URL"), as far as the code outside its chunks needs it: which
// tab a link opens, and the file and line Files shows. The canvas's own parameters are
// pr-view/state.ts's; crates/server/src/shell.rs (`view_tab`) reads the tab as `tabOf` does.
//
// - `tab`: `files`, `canvas`, `path` or `order`, always written. A link without one is Files', or
//   the canvas's if it carries any of the canvas's parameters: those were written before Files was
//   there (and `lens=order` before the order of actions was a tab);
// - `file` and `line` (`R120`, a line of the new file, or `L120`, of the old) under `tab=files`.
//   `at` and `sel` stay in the address meanwhile, so the canvas comes back as it was.
import type { At } from "./at.ts";

export const VIEW_TABS = ["files", "canvas", "path", "order"] as const;
export type Tab = (typeof VIEW_TABS)[number];

/** The canvas's parameters: any of them makes a link without a tab the canvas's. */
const CANVAS = ["at", "sel", "lens", "show", "colour", "boxes", "outlines", "lines", "scenario", "chapter", "path"];

/** The tab the view's query string `search` names. */
export function tabOf(search: string): Tab {
  const p = new URLSearchParams(search);
  const tab = VIEW_TABS.find((t) => t === p.get("tab"));
  if (tab) return tab;
  if (!CANVAS.some((k) => p.has(k))) return "files";
  return p.get("lens") === "order" ? "order" : "canvas";
}

/** `p` as a query string, what a reader may see in it (typed IDs, paths, trails) left unescaped. */
export function queryOf(p: URLSearchParams): string {
  const s = p.toString().replace(/%3A/g, ":").replace(/%2C/g, ",").replace(/%2F/g, "/").replace(/%7E/g, "~");
  return s ? `?${s}` : "";
}

/** `search` on `tab`, with Files' file and line if it's that, the rest as it is. */
export function onTab(search: string, tab: Tab, at: { file?: string; line?: string } = {}): string {
  const p = new URLSearchParams();
  p.set("tab", tab);
  if (tab === "files" && at.file !== undefined) p.set("file", at.file);
  if (tab === "files" && at.line !== undefined) p.set("line", at.line);
  for (const [k, v] of new URLSearchParams(search)) if (k !== "tab" && k !== "file" && k !== "line") p.append(k, v);
  return queryOf(p);
}

/** The PR view's path: `/acme/web/pull/7/view`. */
export function viewPath(a: At): string {
  return `/${a.owner}/${a.repo}/pull/${a.number}/view`;
}

/** Whether an app path is a PR view's (`/acme/web/pull/7/view`). */
export function isViewPath(path: string): boolean {
  return /^\/[^/]+\/[^/]+\/pull\/[^/]+\/view$/.test(path);
}
