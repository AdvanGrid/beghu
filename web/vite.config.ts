// The dev server and the production build. `./dev-ctl start` runs Vite with BEGHU_SERVER pointing
// at the beghu server, which answers everything that isn't the web app.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import solid from "@solidjs/vite-plugin";
import stylex from "@stylexjs/unplugin";
import { writeCompressedSiblings } from "./compress.ts";
import { parserIn } from "./markdown-parsers.ts";
import { sitePlugin } from "./site/build.ts";
import { tabOf } from "./src/viewUrl.ts";

const server = process.env.BEGHU_SERVER ?? "http://localhost:3000";
const proxy = Object.fromEntries(
  // The CLI's downloads too (`/cli/install.sh`, `/cli/manifest.json`, `/cli/<os>-<arch>/beghu`),
  // but not `/cli/login`, the app's own route, nor the site's `/cli` page.
  ["/api", "/auth", "/healthz", "/readyz", "/webhook", "^/cli/(install\\.sh|manifest\\.json|[a-z]+-[a-z0-9_]+/beghu)$"].map((path) => [path, { target: server }]),
);

const PRELOAD = "<!--beghu:preload-->";
const THEME = "<!--beghu:theme-->";

/**
 * The same preloads the server's shell writes for a URL (crates/server/src/shell.rs): the data,
 * and on an issue's URL the panel's code (in Tree mode the tree's; on a PR view's, the view's and
 * its tab's), which Vite serves from its source path in dev.
 */
function preloads(url: string): string {
  const q = url.includes("?") ? url.slice(url.indexOf("?")) : "";
  const path = url.includes("?") ? url.slice(0, url.indexOf("?")) : url;
  const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const fetches = (hrefs: string[]) => hrefs.map((href) => `<link rel="preload" href="${attr(href)}" as="fetch" crossorigin>`).join("");
  // A PR view (`/acme/web/pull/7/view`): no list or filter bar, so their reads aren't preloaded;
  // the PR's detail and what its tab draws are, with the code of the view and of the tab.
  if (/^\/[^/]+\/[^/]+\/pull\/[^/]+\/view$/.test(path)) {
    const tab = tabOf(q);
    const files = tab === "files";
    const own = { files: "files/Files", canvas: "canvas/Canvas", path: "path/Path", order: "order/Order" }[tab];
    const code = ["View", ...(files ? [] : ["Explorers"]), own].map((m) => `<link rel="modulepreload" crossorigin href="/src/pr-view/${m}.tsx">`).join("");
    const view = /^\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/pull\/(\d+)\/view$/.exec(path);
    const number = view ? BigInt(view[3]!) : undefined;
    if (!view || number! > 2n ** 63n - 1n) return fetches(["/api/me"]) + code;
    const of = `/api/${view[1]}/${view[2]}/pulls/${number}`;
    const file = q.slice(1).split("&").find((p) => p.startsWith("file="));
    return fetches(["/api/me", `/api/at/${view[1]}/${view[2]}/${number}`, files ? `${of}/opening${file ? `?${file}` : ""}` : `${of}/analysis`]) + code;
  }
  // An issue's URL (`/acme/web/issues/12`, `/pull/` for a PR): its detail by where it is, in the
  // canonical form the app fetches (leading zeros dropped), only for a number in range and an
  // owner and repo GitHub would name.
  const at = /^\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/(?:issues|pull)\/(\d+)$/.exec(path);
  const number = at ? BigInt(at[3]!) : undefined;
  const issue = at && number! <= 2n ** 63n - 1n ? [`/api/at/${at[1]}/${at[2]}/${number}`] : [];
  // Tree mode (`mode=tree`) fetches the tree first, not the list.
  const tree = q.slice(1).split("&").includes("mode=tree");
  const data = fetches(["/api/me", "/api/facets", `/api/${tree ? "tree" : "issues"}${q.length > 1 ? q : ""}`, ...issue]);
  const panel = /^\/[^/]+\/[^/]+\/(?:issues|pull)\/[^/]+$/.test(path) ? '<link rel="modulepreload" crossorigin href="/src/IssuePanel.tsx">' : "";
  const treeCode = tree ? '<link rel="modulepreload" crossorigin href="/src/IssueTree.tsx">' : "";
  return data + panel + treeCode;
}

/**
 * The shell: theme.js inlined in both dev and the build. In dev, Vite serves the shell, so it
 * also fills in the per-URL preloads (and the StyleX dev stylesheet); the build keeps the
 * preload marker for the server.
 */
function shell(): Plugin {
  const theme = () => `<script>${readFileSync(new URL("./theme.js", import.meta.url), "utf8")}</script>`;
  return {
    name: "beghu-shell",
    transformIndexHtml: {
      order: "pre",
      handler(html, ctx) {
        let out = html.replace(THEME, theme());
        if (ctx.server) {
          out = out
            .replace(PRELOAD, preloads(ctx.originalUrl ?? "/"))
            .replace("</head>", '<link rel="stylesheet" href="/virtual:stylex.css" /></head>')
            .replace("</body>", '<script type="module" src="/@id/virtual:stylex:runtime"></script></body>');
        }
        return out;
      },
    },
  };
}

/**
 * In dev, a file rewritten with the content it already had updates nothing. `cargo test`
 * rewrites every file in `src/bindings/` (ts-rs exports them whole, changed or not), and Vite
 * took each rewrite for an edit: every open page reloaded or swapped modules mid-use, which broke
 * e2e tests whenever cargo test ran beside them. Each module's source is noted as it's first
 * served; an update whose source is the same is dropped.
 */
function unchangedUpdatesNothing(): Plugin {
  const seen = new Map<string, string>();
  return {
    name: "beghu-unchanged-updates-nothing",
    apply: "serve",
    enforce: "pre",
    transform(_code, id) {
      const file = id.split("?")[0]!;
      if (file.startsWith("/") && !file.includes("/node_modules/") && !seen.has(file)) {
        try {
          seen.set(file, readFileSync(file, "utf8"));
        } catch {
          // Not a file on disk (a virtual module).
        }
      }
    },
    hotUpdate: {
      order: "pre",
      async handler({ type, file, read }) {
        if (type !== "update" || !seen.has(file)) return;
        const now = await read();
        if (now === seen.get(file)) return [];
        seen.set(file, now);
      },
    },
  };
}

/** `.br` and `.gz` next to each built asset (compress.ts). */
function precompress(): Plugin {
  return {
    name: "beghu-precompress",
    apply: "build",
    writeBundle(options, bundle) {
      const dir = options.dir ?? "dist";
      for (const name of Object.keys(bundle)) {
        if (!name.startsWith("assets/") || !/\.(js|css|svg|json|txt)$/.test(name)) continue;
        writeCompressedSiblings(join(dir, name));
      }
    },
  };
}

/**
 * Fails the build if the shell links a same-origin file production doesn't serve: the server
 * mounts only `/assets/` (crates/server/src/lib.rs), so a file in `public/` would be a 404 there
 * even though Vite serves it in dev.
 */
function onlyAssets(): Plugin {
  return {
    name: "beghu-only-assets",
    apply: "build",
    writeBundle(options) {
      const html = readFileSync(join(options.dir ?? "dist", "index.html"), "utf8");
      const urls = [...html.matchAll(/\s(?:href|src)="(\/[^"]*)"/g)].map((m) => m[1]!);
      const outside = urls.filter((u) => !u.startsWith("/assets/") && !u.startsWith("/api/"));
      if (outside.length) this.error(`index.html links ${outside.join(", ")}, which production doesn't serve`);
    },
  };
}

/**
 * highlight.js's core, in a chunk group of its own (it was one already), so Rolldown gives its
 * runtime (a few helpers: highlight.js's CommonJS wrapper, a module namespace's object) a tiny
 * chunk of its own. Left in the chunk of the first module needing a helper, the runtime sat in
 * highlight.js's core, and the PR view loaded all of it (8 KB) once Path (#184), its own chunk,
 * imported the canvas from the view's chunk: the router's import of the view then needs a
 * namespace object.
 */
const HLJS_CORE = { name: "hljs", test: /[\\/]highlight\.js[\\/](es|lib)[\\/]core\.js$/ };

/**
 * Keeps first-load JS in one file. Everything the entry reaches through static imports goes in
 * the entry chunk, so only code reached solely through a dynamic import (the issue panel, the
 * router's forms support) is split off. Without this, Rolldown hoists the code those lazy chunks
 * share with the entry into a common chunk: a second first-load request that also compresses
 * worse than one file. `test` is the code-splitting group's test; the plugin fills its set, and
 * fails the build if the set came out empty or the entry chunk still imports another chunk
 * statically (either means the grouping silently stopped working).
 */
function firstLoadInEntry(): { plugin: Plugin; test: (id: string) => boolean } {
  const entryGraph = new Set<string>();
  return {
    test: (id) => entryGraph.has(id),
    plugin: {
      name: "beghu-first-load-in-entry",
      apply: "build",
      buildEnd() {
        entryGraph.clear();
        const todo = [...this.getModuleIds()].filter((id) => this.getModuleInfo(id)?.isEntry);
        for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
          if (entryGraph.has(id)) continue;
          entryGraph.add(id);
          todo.push(...(this.getModuleInfo(id)?.importedIds ?? []));
        }
        if (entryGraph.size === 0) this.error("first-load-in-entry: found no modules reachable from the entry");
      },
      generateBundle(_options, bundle) {
        const entries = Object.values(bundle).filter((c) => c.type === "chunk" && c.isEntry);
        if (entries.length === 0) this.error("first-load-in-entry: the build has no entry chunk");
        for (const c of entries) {
          if (c.type === "chunk" && c.imports.length > 0) {
            this.error(`first-load-in-entry: entry ${c.fileName} statically imports ${c.imports.join(", ")}: first-load JS is split`);
          }
        }
      },
    },
  };
}

/**
 * Fails the build if any chunk holds a Markdown parser or an HTML sanitiser, or if first-load
 * JS holds the Markdown code (src/md/), which only the lazily loaded issue panel needs.
 */
function noMarkdownParser(): Plugin {
  return {
    name: "beghu-no-markdown-parser",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const c of Object.values(bundle)) {
        if (c.type !== "chunk") continue;
        const ids = Object.keys(c.modules).map((id) => id.replace(/\\/g, "/"));
        const parser = ids.map(parserIn).find((p) => p !== undefined);
        if (parser) this.error(`no-markdown-parser: ${c.fileName} bundles ${parser}: Markdown is rendered on the server`);
        const md = ids.find((id) => id.includes("/src/md/"));
        if (c.isEntry && md) this.error(`no-markdown-parser: first-load JS (${c.fileName}) holds ${md}: keep it in the issue panel's chunk`);
      }
    },
  };
}

/**
 * Writes `.vite/modules.json` beside Vite's manifest: each chunk's file (`assets/…js`) and the
 * source modules whose code it holds (paths from `web/`, `src/pr-view/View.tsx`; a dependency's
 * as `node_modules/…`), modules tree-shaken to nothing left out. The perf harness reads it to count
 * the PR view's modules in whatever the list's cold load fetches, the entry chunk included
 * (`browser.cold.pr-view-modules`): a chunk list can't see view code inlined into the entry.
 */
function moduleList(): Plugin {
  const root = fileURLToPath(new URL(".", import.meta.url)).replace(/\\/g, "/");
  const rel = (id: string) => {
    const p = id.replace(/\\/g, "/").split("?")[0]!;
    const at = p.lastIndexOf("/node_modules/");
    if (at >= 0) return p.slice(at + 1);
    return p.startsWith(root) ? p.slice(root.length) : p;
  };
  return {
    name: "beghu-module-list",
    apply: "build",
    generateBundle(_options, bundle) {
      const out: Record<string, string[]> = {};
      for (const c of Object.values(bundle)) {
        if (c.type !== "chunk") continue;
        out[c.fileName] = Object.entries(c.modules)
          .filter(([, m]) => m.renderedLength > 0)
          .map(([id]) => rel(id))
          .sort();
      }
      this.emitFile({ type: "asset", fileName: ".vite/modules.json", source: `${JSON.stringify(out, null, 1)}\n` });
    },
  };
}

const firstLoad = firstLoadInEntry();

/**
 * What the PR view's tabs that draw the analysis share, in one chunk: src/pr-view/Explorers.tsx,
 * with all it imports statically but what the view's shell or the PR panel has too, and what the
 * canvas and Path both draw with. Each tab's own (canvas/Canvas.tsx, path/Path.tsx,
 * order/Order.tsx) is a chunk beside it. Left alone, Rolldown takes out of it what those share
 * with each other, in more files that compress worse and are never loaded without it. It holds
 * Explorers.tsx itself, so Vite's manifest has no entry of that name: what reads the manifest
 * (crates/server/src/shell.rs, the perf harness) finds it as what the canvas's chunk imports.
 */
function explorersInOne(): { plugin: Plugin; test: (id: string) => boolean } {
  const own = new Set<string>();
  return {
    test: (id) => own.has(id),
    plugin: {
      name: "beghu-explorers-in-one",
      apply: "build",
      buildEnd() {
        const ids = [...this.getModuleIds()];
        const reached = (module: string) => {
          const from = ids.find((id) => id.split("?")[0]!.endsWith(module));
          if (from === undefined) this.error(`explorers-in-one: the build has no ${module}`);
          const all = new Set<string>();
          const todo = [from];
          for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
            if (all.has(id)) continue;
            all.add(id);
            todo.push(...(this.getModuleInfo(id)?.importedIds ?? []));
          }
          return all;
        };
        const others = ["/src/pr-view/View.tsx", "/src/Pull.tsx"].map(reached);
        own.clear();
        const path = reached("/src/pr-view/path/Path.tsx");
        const both = [...reached("/src/pr-view/canvas/Canvas.tsx")].filter((id) => path.has(id));
        for (const id of [...reached("/src/pr-view/Explorers.tsx"), ...both]) if (!others.some((o) => o.has(id))) own.add(id);
      },
    },
  };
}

const explorers = explorersInOne();

/**
 * With `BEGHU_BUILD_ID` set, a comment at the top of the entry chunk names the build (after
 * minifying, so it stays, and before hashing, so it counts). Two commits' builds differ in their
 * entry, and so in every chunk that imports it, as a deploy's do: `./dev-ctl deploy` builds two
 * versions of one tree this way. Without it the build is reproducible.
 */
const BUILD = process.env.BEGHU_BUILD_ID;
const banner = (chunk: { isEntry: boolean }) => (BUILD && chunk.isEntry ? `/*! beghu ${BUILD.replace(/[^\w.-]/g, "")} */` : "");

export default defineConfig({
  plugins: [unchangedUpdatesNothing(), sitePlugin(), stylex.vite({ devMode: "full" }), solid(), shell(), precompress(), onlyAssets(), firstLoad.plugin, explorers.plugin, noMarkdownParser(), moduleList()],
  // The router's Solid server functions support, which beghu (a Rust server) never uses: kept
  // out of first-load JS (see src/no-server-functions.ts). Exact match only, so the router's
  // lazy `…/server-functions/server` import is untouched.
  resolve: {
    alias: [
      {
        find: /^@solidjs\/web\/server-functions$/,
        replacement: fileURLToPath(new URL("./src/no-server-functions.ts", import.meta.url)),
      },
    ],
  },
  // Every bare import the app's code reaches, pre-bundled at startup. Vite's scan of index.html
  // misses the ones that only show up once a plugin has transformed a module (StyleX's runtime,
  // Solid's refresh, the list's virtualizer): it found those on the first page loads instead,
  // bundled them again and reloaded every open tab, mid-test on a fresh `./dev-ctl start`.
  // @solidjs/router ships JSX, which the Solid plugin compiles as source.
  //
  // Vite would hold them back until the first page's modules are all compiled, and StyleX's plugin
  // compiles none before the packages it imports are there: a request in the server's first 50 ms
  // (./dev-ctl asks whether it's up) left both waiting for good, and every page with them.
  optimizeDeps: {
    holdUntilCrawlEnd: false,
    include: ["solid-js", "solid-js/refresh", "@solidjs/web", "@stylexjs/stylex", "@tanstack/virtual-core"],
  },
  server: { proxy, strictPort: true },
  build: {
    target: ["chrome123", "firefox120", "safari17.5"],
    // Every target supports <link rel="modulepreload">: no polyfill in first-load JS.
    modulePreload: { polyfill: false },
    manifest: true,
    rolldownOptions: { output: { postBanner: banner, codeSplitting: { groups: [{ name: "index", test: firstLoad.test }, HLJS_CORE, { name: "explorers", test: explorers.test, includeDependenciesRecursively: false }] } } },
  },
});
