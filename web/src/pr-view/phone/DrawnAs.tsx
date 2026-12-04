// "Drawn as" by touch (#170 §9): the end of the phone's Details tab, folded, holding what the
// desktop's hover card says of the selection as drawn: a part's or a block's card (its face, size,
// and how the key draws it), or the line's (each connection, then "a line, riding N trunks" and
// its key rows). Nothing when the selection isn't drawn.
import * as stylex from "@stylexjs/stylex";
import { createMemo, Show } from "solid-js";
import { colors } from "../../tokens.stylex";
import { ItemCard, LineCard } from "../canvas/Cards";
import { useCanvas } from "../canvas/store";
import { useNav } from "../nav";
import { Fold } from "../ui";

export function DrawnAsFold() {
  const nav = useNav();
  const c = useCanvas();
  /** What the selection is drawn as: its block, or its first line drawn. */
  const drawn = createMemo((): { item?: string; line?: string } | undefined => {
    const s = nav.sel(), sc = c.scene();
    if (s?.kind === "part" && s.ids.length === 1) {
      const id = sc.holder(s.ids[0]!);
      return id === undefined ? undefined : { item: id };
    }
    if (s?.kind === "group") return sc.items.has(s.id) ? { item: s.id } : undefined;
    if (s?.kind === "line") {
      const line = s.ids.flatMap((id) => sc.drawnAs.get(id) ?? []).find((l) => sc.lines.has(l));
      return line === undefined ? undefined : { line };
    }
    return undefined;
  });
  return (
    <Show when={drawn()} keyed>
      {(d) => (
        <div {...stylex.attrs(s.wrap)}>
          <Fold summary="Drawn as" perf="phone-drawn-as">
            <div {...stylex.attrs(s.card)}>
              <Show when={d.item !== undefined && c.scene().items.get(d.item)} keyed>
                {(it) => <ItemCard it={it} />}
              </Show>
              <Show when={d.line !== undefined && c.scene().lines.get(d.line)} keyed>
                {(l) => <LineCard l={l} />}
              </Show>
            </div>
          </Fold>
        </div>
      )}
    </Show>
  );
}

const s = stylex.create({
  wrap: { paddingBlock: 8, paddingInline: 14, borderTopColor: colors.line, borderTopStyle: "solid", borderTopWidth: 1 },
  card: { fontSize: 13, paddingTop: 6, },
});
