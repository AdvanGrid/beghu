// The Order tab's panel, and on a phone what stands in the map's place: loads the order of actions.
import * as stylex from "@stylexjs/stylex";
import { Errored, lazy, Loading } from "solid-js";
import { chunk } from "../common";
import { graph } from "../../tokens.stylex";
import { useNav } from "../nav";
import type { Kit } from "../order/Order";
import { scenarioOf, scenarioWhen, stepWhen } from "../order/state";
import { Ticks, ui, unticked } from "../ui";
import { DrawnAs, Placed } from "./Cards";
import { Legend } from "./Legend";
import { changeKey, kindWord, sizeLine } from "./look";
import { useCanvas } from "./store";

/**
 * The order of actions: its own chunk, loaded the first time its tab is on. It takes what it uses
 * of the view's chunk as one `kit` (order/Order.tsx `Kit`), never importing it back.
 */
const Order = lazy(chunk("the order of actions", () => import("../order/Order")), { export: "Order" });

/** The order of actions (order/Order.tsx), loading its chunk: the Order tab's panel, and the phone's map's place. */
export function OrderTab() {
  const kit: Kit = { nav: useNav(), canvas: useCanvas(), Legend, Placed, DrawnAs, changeKey, kindWord, sizeLine, scenarioOf, scenarioWhen, stepWhen, Ticks, unticked };
  return (
    <div {...stylex.attrs(s.tab)} data-perf="order-tab">
      <Errored
        fallback={(_err, reset) => (
          <p {...stylex.attrs(ui.p, ui.muted, s.failed)} role="alert" data-perf="order-failed">
            Couldn't load the order of actions ·{" "}
            <button type="button" {...stylex.attrs(ui.pick, ui.pickAccent)} onClick={reset}>
              Retry
            </button>
          </p>
        )}
      >
        <Loading fallback={<div {...stylex.attrs(s.loading)} aria-busy="true" data-perf="order-loading" />}>
          <Order kit={kit} />
        </Loading>
      </Errored>
    </div>
  );
}

const s = stylex.create({
  tab: { backgroundColor: graph.canvas, display: "flex", flexDirection: "column", position: "relative", height: "100%", minHeight: 0 },
  loading: { flexGrow: 1 },
  failed: { padding: 24 },
});
