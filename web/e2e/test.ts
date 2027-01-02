// Playwright's `test` for the specs that answer a request themselves from the stack's own answer
// (`route.fetch()`). The page may ask for more at any moment: the list reads the selected row's
// neighbours 150 ms after it's drawn (`PRELOAD_REST_MS`, IssueList.tsx), say. If the test is over by
// then, its handler is left between the fetch and the answer as the context closes, which throws
// "Response has been disposed" and fails a test that has passed. So the routes end with the test.
import { test as base } from "@playwright/test";

export const test = base.extend({
  context: async ({ context }, use) => {
    await use(context);
    for (const on of [context, ...context.pages()]) await on.unrouteAll({ behavior: "ignoreErrors" });
  },
});
