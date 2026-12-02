// A facet's values as the PR view names them: the one every facet has for what its code doesn't
// settle (the analysis's `unknown`, which takes no colour and is drawn grey), and a part or line
// the analysis gives no value for that facet at all (also grey). The panel, the canvas's and the
// path's keys, the hover cards and the scene all read these, so the words never drift apart.
import type { FacetAssignment } from "../bindings/analysis";

/** The value ID every facet has for the parts or lines its code doesn't settle. */
export const UNKNOWN = "unknown";
/** `UNKNOWN` in words. */
export const UNSETTLED = "Couldn't tell from the code";
/** A part or line with no value at all for a facet, in words. */
export const UNASSIGNED = "No value given";

/**
 * How a part or line stands on `facet`: its values (`UNKNOWN` left out), and when there are none,
 * why: `unsettled` (only `UNKNOWN`) or `unassigned` (no value at all).
 */
export function standing(facets: readonly FacetAssignment[], facet: string): { values: string[]; none?: "unsettled" | "unassigned" } {
  const all = facets.find((f) => f.facet === facet)?.values ?? [];
  const values = all.map((v) => v.value).filter((v) => v !== UNKNOWN);
  if (values.length) return { values };
  return { values, none: all.length ? "unsettled" : "unassigned" };
}
