// PROTOTYPE (README.md). View.tsx mounts this in place of its own top bar, passing today's
// explorers as they are.
import * as stylex from "@stylexjs/stylex";
import { Errored, Loading, type Accessor, type Element } from "solid-js";
import { useNavigate } from "@solidjs/router";
import type { IssueDetail } from "../../api";
import type { Graph } from "../../analysis";
import { parseAt } from "../../at";
import { links } from "../../IssuePanel";
import { Markdown } from "../../md/Markdown";
import type { Nav } from "../nav";
import { KeySheet, Toast } from "./bits";
import { WithData, type VP } from "./shell";
import { TheView } from "./TheView";

export function ProtoView(props: { where: string; detail: Accessor<IssueDetail>; graph: Accessor<Graph>; nav: Accessor<Nav | undefined>; back: string; explorers: () => Element }) {
  const navigate = useNavigate();
  const n = () => parseAt(props.where)?.number ?? 0;
  const d = () => props.detail();
  return (
    <Errored fallback={(e) => <p>The prototype broke: {String(e())}</p>}>
      <Loading fallback={null}>
        <WithData number={n()}>
          {(data) => {
            const vp: VP = {
              data,
              get title() { return d().title; },
              get repo() { return `${d().owner}/${d().repo}`; },
              get number() { return n(); },
              get head() { return d().pr?.head ?? "branch"; },
              get base() { return d().pr?.base ?? "main"; },
              get back() { return props.back; },
              description: () => <Markdown md={d().body} links={links(d(), d().refs, d().media, "")} terms={[]} />,
              leave: () => navigate(props.back),
              explorers: props.explorers,
              nav: props.nav,
              graph: props.graph,
            };
            return (
              <div {...stylex.attrs(s.fill)} data-proto>
                <TheView {...vp} />
                <KeySheet />
                <Toast />
              </div>
            );
          }}
        </WithData>
      </Loading>
    </Errored>
  );
}
const s = stylex.create({ fill: { display: "flex", flexDirection: "column", flexGrow: 1, minHeight: 0, minWidth: 0 } });
