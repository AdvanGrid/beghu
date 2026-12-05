// What a conflict card and its agent prompt (conflictPrompt.ts, a lazy chunk) both name.
import type { ConflictKind, Side } from "../bindings/analysis";
import type { Model } from "./model";

export const CONFLICT_KIND: Record<ConflictKind, string> = {
  "stated-code": "stated vs code",
  "purpose-purpose": "purpose vs purpose",
  "purpose-outside": "purpose vs code outside the diff",
};

/** The issue an issue's side quotes, `owner/repo#N`, if the graph says. */
export const issueOf = (m: Model, side: Side) => side.claims.flatMap((id) => m.stubs.get(id)?.issues ?? [])[0];
