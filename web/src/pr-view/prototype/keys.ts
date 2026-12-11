// PROTOTYPE. The variants' keys: a list of what's on offer, one listener in front of the app's own
// (keys.ts). The real ones become touchpoints there (KeyAction, rebindable on the setup page).
import { createSignal, onCleanup, untrack } from "solid-js";
import { isTextField } from "../../keys";

export interface Offer {
  /** "x", "Shift+x", "Mod+Enter", "Mod+Shift+Enter", "Escape". */
  key: string;
  says: () => string;
  run: () => void;
  group: string;
  /** Takes the key only while this holds. */
  when?: () => boolean;
}
const [offers, setOffers] = createSignal<Offer[]>([]);
export { offers };

/** Offers a key while the component is there; the last offered wins. */
export function useKey(group: string, key: string, says: string | (() => string), run: () => void, when?: () => boolean) {
  const o: Offer = { key, says: typeof says === "string" ? () => says : says, run, group, when };
  queueMicrotask(() => setOffers((l) => [...l, o]));
  onCleanup(() => queueMicrotask(() => setOffers((l) => l.filter((x) => x !== o))));
}

const MAC = /Mac|iP(hone|ad|od)/.test(navigator.platform);
export const show = (k: string) => k.replace("Mod+", MAC ? "⌘" : "Ctrl ").replace("Shift+", "⇧").replace("Enter", "↵").replace("Escape", "Esc").replace(/(^|[⇧⌘ ])([a-z])$/, (_, a: string, b: string) => a + b.toUpperCase());

const named = (e: KeyboardEvent) => {
  const mods = (e.ctrlKey || e.metaKey ? "Mod+" : "") + (e.shiftKey && (e.key.length > 1 || /[a-z]/i.test(e.key)) ? "Shift+" : "");
  return mods + (e.key.length === 1 ? e.key.toLowerCase() : e.key);
};

window.addEventListener(
  "keydown",
  (e) => {
    if (e.defaultPrevented || e.altKey || e.isComposing) return;
    const k = named(e);
    const typing = isTextField(document.activeElement);
    if (typing && !k.startsWith("Mod+") && k !== "Escape") return;
    const o = untrack(() => offers().findLast((x) => x.key === k && (x.when?.() ?? true)));
    if (!o) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    o.run();
  },
  true,
);

/** j and k over the rows (`data-row`) of `root`: moves the focus, so Enter opens the row. */
export function moveRow(root: ParentNode, d: 1 | -1) {
  const rows = [...root.querySelectorAll<HTMLElement>("[data-row]")].filter((r) => r.offsetParent !== null);
  if (!rows.length) return;
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const to = rows[at < 0 ? (d > 0 ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + d))]!;
  to.focus({ preventScroll: true });
  to.scrollIntoView({ block: "nearest" });
}
