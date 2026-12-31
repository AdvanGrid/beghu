// The missing state: why something beghu could do isn't there, in its place, and who can change
// that. GitHub lets an installation's owner approve what the App asks for (crates/server/src/
// permissions.rs), and until they do, everything else goes on.
import * as stylex from "@stylexjs/stylex";
import { Match, Show, Switch } from "solid-js";
import type { MissingPermission } from "../bindings/MissingPermission";
import type { PullSection } from "../bindings/PullSection";
import { colors } from "../tokens.stylex";

/** The person's role is too low: what the roles say of it ("You can't merge in this repo"). */
export type RoleTooLow = { cause: { who: "role"; says: string } };
export type WhyMissing = MissingPermission | RoleTooLow;

/** `cant` is what beghu can't do for want of the permission: "read this repo's code". */
export function Missing(props: { cant: string; why: WhyMissing }) {
  const installation = () => {
    const c = props.why.cause;
    return c.who === "installation" ? c : undefined;
  };
  const permission = () => {
    return "permission" in props.why ? props.why.permission : undefined;
  };
  const role = () => {
    const c = props.why.cause;
    return c.who === "role" ? c.says : undefined;
  };
  return (
    <p {...stylex.attrs(s.note)} data-perf="missing" data-who={props.why.cause.who}>
      <Switch>
        <Match when={installation()}>
          {(i) => (
            <>
              beghu can't {props.cant} yet. {i().personal ? i().owner : `An owner of ${i().owner}`}{" "}
              <a href={i().url} target="_blank" rel="noreferrer external" {...stylex.attrs(s.link)}>
                approves it on GitHub ↗
              </a>
            </>
          )}
        </Match>
        <Match when={role()}>{(says) => <>{says()}</>}</Match>
        <Match when={permission()}>{(p) => <>This beghu's GitHub App doesn't ask for {p()}. Whoever runs this beghu adds it.</>}</Match>
      </Switch>
    </p>
  );
}

/** Over what a tab draws from a repo's code: that beghu can't read it, or is reading it for the first time. */
export function CodeState(props: { pull: PullSection | null }) {
  return (
    <>
      <Show when={props.pull?.missing}>{(why) => <Missing cant="read this repo's code" why={why()} />}</Show>
      <Show when={props.pull?.reading === "repo"}>
        <p role="status" {...stylex.attrs(s.note)} data-perf="reading-code">
          Reading this repo's code for the first time…
        </p>
      </Show>
    </>
  );
}

const s = stylex.create({
  note: {
    margin: 0,
    color: colors.muted,
    fontSize: 12,
    lineHeight: "20px",
  },
  link: {
    textDecoration: {
      default: "none",
      ":hover": "underline",
    },
    color: colors.accent,
  },
});
