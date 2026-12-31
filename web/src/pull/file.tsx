// A changed file in a list and over its diff: its status's mark, and where it is on GitHub.
import * as stylex from "@stylexjs/stylex";
import { createEffect, createSignal, type Accessor } from "solid-js";
import { colors } from "../tokens.stylex";
import { onGitHub, type Pull } from "./parts";

/** What a file's change is called, its mark, and the mark's colour. */
const STATUS: Record<string, readonly [mark: string, look: "added" | "removed" | "changed" | "moved"]> = {
  added: ["+", "added"],
  removed: ["−", "removed"],
  renamed: ["→", "moved"],
  copied: ["+", "added"],
};

export function FileMark(props: { status: string }) {
  const mark = () => STATUS[props.status] ?? (["~", "changed"] as const);
  return (
    <span role="img" aria-label={props.status} {...stylex.attrs(s.mark, s[mark()[1]])}>
      {mark()[0]}
    </span>
  );
}

/**
 * Where a file's diff is on GitHub: its place on the PR's page is the SHA-256 of its path, which
 * takes the browser a moment, and only a secure page may ask for. Until then, the page.
 */
export function diffAt(d: Accessor<Pick<Pull, "owner" | "repo" | "number">>, path: Accessor<string>): Accessor<string> {
  const [hash, setHash] = createSignal("");
  createEffect(path, (p) => {
    let on = true;
    void crypto.subtle?.digest("SHA-256", new TextEncoder().encode(p)).then((h) => {
      if (on) setHash([...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join(""));
    });
    return () => (on = false);
  });
  return () => onGitHub(d(), `/files${hash() && `#diff-${hash()}`}`);
}

const s = stylex.create({
  mark: {
    flexShrink: 0,
    fontWeight: 700,
    textAlign: "center",
    width: 10,
  },
  added: {
    color: colors.open,
  },
  removed: {
    color: colors.danger,
  },
  changed: {
    color: colors.warn,
  },
  moved: {
    color: colors.muted,
  },
});
