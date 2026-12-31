// The key that runs an action, as a cap on its button. On its own, so the PR view's shell loads no
// more of the PR's panel than this.
import * as stylex from "@stylexjs/stylex";
import { Show } from "solid-js";
import { showBinding } from "./keyNames";
import { keymap, type Action } from "./keys";
import { colors, fonts, media } from "./tokens.stylex";

/** The key that runs `action` now, as a cap; nothing while it has none. */
export function Cap(props: { action: Action }) {
  const shown = () => {
    const k = keymap()[props.action][0];
    if (k === undefined) return undefined;
    const word = showBinding(k).replace("Shift+", "⇧");
    return word.length === 1 ? word.toUpperCase() : word;
  };
  return (
    <Show when={shown()}>
      {(k) => (
        <kbd aria-hidden="true" {...stylex.attrs(s.cap)}>
          {k()}
        </kbd>
      )}
    </Show>
  );
}

const s = stylex.create({
  cap: {
    borderColor: colors.line,
    borderRadius: 4,
    borderStyle: "solid",
    borderWidth: 1,
    paddingInline: 4,
    color: colors.muted,
    display: { default: "none", [media.keys]: "inline-block" },
    fontFamily: fonts.mono,
    fontSize: 10.5,
    fontWeight: 500,
    lineHeight: "15px",
    textAlign: "center",
    whiteSpace: "nowrap",
    minWidth: 8,
  },
});
