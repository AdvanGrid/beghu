// Lint for the web app, local and in CI: StyleX's own rules, plus beghu's (eslint-rules.js):
// colours only from the token modules, no class or style attributes in JSX but StyleX class
// constants (src/cx.ts) and custom properties, and no CSS import but the escape stylesheet.
import css from "@eslint/css";
import stylex from "@stylexjs/eslint-plugin";
import tsParser from "@typescript-eslint/parser";
import beghu from "./eslint-rules.js";

export default [
  { ignores: ["dist/", "src/bindings/", "test-results/", "playwright-report/"] },
  {
    // The app, and the public site (site/), prerendered with the same tokens and rules.
    files: ["src/**/*.{ts,tsx}", "site/**/*.{ts,tsx}"],
    languageOptions: { parser: tsParser, parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { "@stylexjs": stylex, beghu },
    rules: {
      "@stylexjs/valid-styles": "error",
      "@stylexjs/no-unused": "error",
      "@stylexjs/sort-keys": "error",
      "beghu/no-colour-literals": "error",
      "beghu/no-class-or-style": "error",
      "beghu/one-escape-stylesheet": "error",
    },
  },
  {
    // The token modules are where colours are written: the app's, and the Markdown one, kept
    // apart so its JS rides in the issue panel's lazy chunk rather than first-load JS. Its CSS
    // still goes in the one stylesheet: this splits JS, not CSS.
    files: ["src/tokens.stylex.ts", "src/md/tokens.stylex.ts"],
    rules: { "beghu/no-colour-literals": "off" },
  },
  {
    // The order of actions lens's chunk takes what it uses of the view's as one `kit`
    // (order/Order.tsx `Kit`): a value imported back from the view's modules makes Rolldown keep a
    // namespace helper in highlight.js's chunk, which the view then loads on every open. Types are
    // free. state.ts is the view's own (the canvas imports it), so it's the view's too.
    files: ["src/pr-view/order/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^\\.\\./(?!\\.\\./)",
              allowTypeImports: true,
              message: "The order lens takes the view's modules through its kit (order/Order.tsx `Kit`); import their types only.",
            },
            {
              regex: "^\\./state$",
              allowTypeImports: true,
              message: "order/state.ts is in the view's chunk: take it through the kit (order/Order.tsx `Kit`); import its types only.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/**/*.css"],
    language: "css/css",
    plugins: { css, beghu },
    rules: { "beghu/no-css-colours": "error" },
  },
];
