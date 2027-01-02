import { createSignal, For, Show } from "solid-js";

type Props = { title: string; rows: readonly Row[]; onPick?: (id: number) => void };

/** A list with a count. */
export function List(props: Props) {
  const [open, setOpen] = createSignal(false);
  const count = () => props.rows.length;

  return (
    <section class="list" aria-label={props.title} {...rest}>
      <h2 onClick={() => setOpen((now) => !now)}>
        {props.title} &middot; {count()} rows
      </h2>
      {/* Only when it's open. */}
      <Show when={open()} fallback={<p>It's closed</p>}>
        <For each={props.rows}>
          {(row) => <Row.Cell id={row.id} disabled data-n={`r-${row.id}`} />}
        </For>
      </Show>
      <input type="text" />
    </section>
  );
}

export const Lazy = lazy(async () => {
  const { List } = await import("./sample");
  return { default: List };
});
