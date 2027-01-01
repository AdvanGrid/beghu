// What the reader did to the open PR's panel: the folders open in Files, the row selected there,
// and whether the whole description shows. Another PR starts with none of it. Coming back to a tab
// finds it as it was.
import { createSignal } from "solid-js";
import { setLastRead } from "./read";

interface State {
  pr: number;
  /** The open folders, by path. */
  open: ReadonlySet<string>;
  /** The selected row in Files (`rowKey`). */
  row?: string;
  /** It was selected from another tab: Files opens with it at the top of the view. */
  show?: boolean;
  /** The whole description. */
  whole: boolean;
}

const fresh = (pr: number): State => ({ pr, open: new Set<string>(), whole: false });
/** The state as last changed: the signal's readers see it once the change has settled. */
let now = fresh(0);
const [state, setState] = createSignal(now);

/** PR `pr`'s state (its GitHub id). Reactive. */
export const stateOf = (pr: number): State => (state().pr === pr ? state() : fresh(pr));

/** The panel shows PR `pr`: what was done to the one before it is forgotten. */
export function enter(pr: number): void {
  if (now.pr !== pr) setState((now = fresh(pr)));
}

export function change(pr: number, to: Partial<State>): void {
  now = { ...(now.pr === pr ? now : fresh(pr)), ...to };
  setState(now);
}

/** A row in Files: a folder's, or a file's. */
export const rowKey = { folder: (path: string) => `d:${path}`, file: (path: string) => `f:${path}` };

/** Opens folder `path` in Files and selects it, for Files to open at. */
export function openIn(pr: number, path: string): void {
  change(pr, { open: new Set([...(now.pr === pr ? now.open : []), path]), row: rowKey.folder(path), show: true });
}

/** The PR view's Files shows `path`: in the panel its row is the selected one, its folder open. */
export function noteRead(where: string, pr: number, path: string, folder: string): void {
  setLastRead(where, path);
  change(pr, { open: new Set([...(now.pr === pr ? now.open : []), folder]), row: rowKey.file(path), show: true });
}
