// The file the PR view's Files last showed of each PR, by where the PR is (at.ts, `atString`): where
// `P`, and the view's own tab, open it.
import { createSignal } from "solid-js";

const [read, setRead] = createSignal<ReadonlyMap<string, string>>(new Map());

/** The last one of the PR at `where`. Reactive. */
export const lastRead = (where: string): string | undefined => read().get(where.toLowerCase());

export const setLastRead = (where: string, path: string): void => void setRead((m) => new Map(m).set(where.toLowerCase(), path));
