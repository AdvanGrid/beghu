// A conflict's agent prompt: the Markdown a conflict card's "Copy agent prompt" copies, for a
// coding agent to investigate the conflict in a clone of the repo. It holds everything the card
// shows and opens to: the PR and the commits the analysis read, the question, the shared cause,
// each side whole with its claims and their evidence (code lines with their snippets, quotes of
// the description or an issue), a broken rule with its sites and search. Like the card it gives
// no verdict: the agent is asked to reach one from the code at head, not from the analysis.
import type { Claim, Conflict, ConflictKind, Evidence, Rule, Side } from "../bindings/analysis";
import type { Model } from "./model";
import { purposesOf } from "./purposes";

export const CONFLICT_KIND: Record<ConflictKind, string> = {
  "stated-code": "stated vs code",
  "purpose-purpose": "purpose vs purpose",
  "purpose-outside": "purpose vs code outside the diff",
};

/** What each kind sets against what, for the prompt. */
const KIND_MEANS: Record<ConflictKind, string> = {
  "stated-code": "what the PR description or an issue says, against what the code does",
  "purpose-purpose": "what one of the PR's purposes needs, against what another needs from the same code",
  "purpose-outside": "a rule one of the PR's purposes sets, against code outside the diff that breaks it",
};

/** The issue an issue's side quotes, `owner/repo#N`, if the graph says. */
export const issueOf = (m: Model, side: Side) => side.claims.flatMap((id) => m.stubs.get(id)?.issues ?? [])[0];

/** Who says it, written out for a reader with no view: the purpose's name, the issue's full ref. */
function speaker(m: Model, side: Side): string {
  switch (side.who) {
    case "purpose": {
      const name = side.purpose !== undefined ? purposesOf(m).byId.get(side.purpose)?.name : undefined;
      return name ? `The purpose "${name}"` : "A purpose";
    }
    case "description":
      return "The PR description";
    case "issue":
      return `Issue ${issueOf(m, side) ?? "(unknown)"}`;
    case "code":
      return "The code";
    case "outside":
      return "Code outside the diff";
  }
}

/** A fence longer than any run of backticks in `text`. */
const fence = (text: string) => "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((r) => r[0].length + 1)));

/** `text` as a Markdown block quote. */
const quote = (text: string) =>
  text
    .trim()
    .split("\n")
    .map((l) => (l ? `> ${l}` : ">"))
    .join("\n");

/** Indents every line of `text` by `n` spaces. */
const indent = (text: string, n: number) =>
  text
    .split("\n")
    .map((l) => (l ? " ".repeat(n) + l : l))
    .join("\n");

function evidence(e: Evidence): string {
  switch (e.kind) {
    case "code": {
      const lang = e.path.includes(".") ? e.path.slice(e.path.lastIndexOf(".") + 1) : "";
      const f = fence(e.snippet);
      return [`- \`${e.path}:${e.start}-${e.end}\` at ${e.side}: ${e.note}`, indent(`${f}${lang}\n${e.snippet.replace(/\n$/, "")}\n${f}`, 2)].join("\n");
    }
    case "description":
      return [`- Quoted from the PR description: ${e.note}`, indent(quote(e.quote), 2)].join("\n");
    case "issue":
      return [`- Quoted from ${e.repo}#${e.number}: ${e.note}`, indent(quote(e.quote), 2)].join("\n");
  }
}

/** A list of claims, each with its evidence under it. */
function claimList(ids: readonly string[], claims: ReadonlyMap<string, Claim>): string {
  return ids
    .map((id) => {
      const c = claims.get(id);
      if (!c) return `- (claim ${id} is missing from the claims file)`;
      const head = c.status === "undetermined" ? `- Couldn't determine: ${c.text}` : `- ${c.text}`;
      const looked = c.lookedAt ? [indent(`Looked at: ${c.lookedAt}`, 2)] : [];
      return [head, ...looked, ...c.evidence.map((e) => indent(evidence(e), 2))].join("\n");
    })
    .join("\n");
}

function side(m: Model, label: "A" | "B", s: Side, rule: Rule | undefined, claims: ReadonlyMap<string, Claim>): string {
  const out = [`## Side ${label}: ${speaker(m, s)} says "${s.says}"`, "", s.text];
  if (s.claims.length > 0) out.push("", "Evidence:", "", claimList(s.claims, claims));
  if (s.sites) {
    const all = s.sites.claims.length + s.sites.more;
    out.push("", `Sites where it breaks: ${all} found${s.sites.more > 0 ? `, the first ${s.sites.claims.length} listed` : ""}.`, "", claimList(s.sites.claims, claims));
    if (rule) out.push("", `Found by: ${rule.checked.searched}`);
  }
  return out.join("\n");
}

/** The prompt for conflict `k`, with the claims file's claims by ID. */
export function conflictPrompt(m: Model, k: Conflict, claims: ReadonlyMap<string, Claim>): string {
  const pr = m.a.pr;
  const rule = k.rule == null ? undefined : m.a.purposes.flatMap((p) => p.rules ?? []).find((r) => r.id === k.rule);
  const cause = k.cause == null ? undefined : m.a.causes.find((c) => c.id === k.cause);
  const out = [
    `Investigate a conflict in pull request ${pr.repo}#${pr.number}, "${pr.title}" (${pr.url}).`,
    "",
    `An analysis of the PR found two facts about it that don't agree: ${KIND_MEANS[k.kind]}. It sets them side by side with their evidence and gives no verdict. Your job is to find out which side is right, from the code, and what should change.`,
    "",
    "The analysis read these commits:",
    "",
    `- Head: \`${pr.headSha}\``,
    `- Base (the merge base): \`${pr.baseSha}\``,
    "",
    `## The question: ${k.question}`,
    "",
    `Kind: ${CONFLICT_KIND[k.kind]}.`,
  ];
  if (rule) out.push("", `The rule it breaks: ${rule.text}`, `Where the rule applies: ${rule.scope}`, "", claimList(rule.sources, claims));
  if (cause) out.push("", "## A cause it shares with other conflicts", "", cause.text, "", claimList(cause.claims, claims));
  out.push(
    "",
    side(m, "A", k.a, rule, claims),
    "",
    side(m, "B", k.b, rule, claims),
    "",
    "## What to do",
    "",
    `1. Work in a clone of ${pr.repo} at the head commit (\`git checkout ${pr.headSha}\`); quote base lines from \`${pr.baseSha}\`. If the PR has moved on since, say so and check whether the newer commits settle it.`,
    "2. Treat the analysis as leads, not facts: read the code each side cites, and follow it beyond the quoted lines (callers, config, tests) until you can tell what it actually does.",
    "3. Decide which side holds: A, B, both in part, or neither because the analysis misread something. If you can't tell, say what you looked at and what's missing.",
    "4. Say what should change to resolve it: the code, the PR description or the issue, and why.",
    "",
    "Report your verdict in one or two sentences, then the evidence for it as `path:line` at head with a short quote each, then the change you propose. Don't change any files or push anything until asked.",
  );
  return out.join("\n") + "\n";
}
