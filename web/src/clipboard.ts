// Copying to the clipboard, shared by the Analyse button's prompt (Analyse.tsx) and the PR view's
// conflict cards' agent prompts (pr-view/Conflicts.tsx).

/**
 * Copies `text`, or what `text` resolves to, in the click's own gesture: text still being made
 * is handed to the clipboard as a promise (`ClipboardItem`), which Safari needs; a browser
 * without that copies once it's made. Rejects when the clipboard refuses, or `text` does.
 */
export async function copy(text: string | Promise<string>): Promise<void> {
  if (typeof text !== "string" && typeof ClipboardItem !== "undefined" && "supports" in ClipboardItem && ClipboardItem.supports("text/plain")) {
    const blob = text.then((t) => new Blob([t], { type: "text/plain" }));
    // The text's own failure is the caller's to report; the clipboard's is this one.
    blob.catch(() => {});
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    return;
  }
  await navigator.clipboard.writeText(await text);
}
