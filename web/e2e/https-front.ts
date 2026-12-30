// An HTTPS front to the ./dev-ctl stack, for WebKit (playwright.config.ts's `phone-webkit`).
//
// beghu's cookies are `Secure` and `__Host-`, always. Chromium sends those to http://localhost;
// WebKit, as Safari, doesn't, so it can't sign in to the dev stack. Rather than weaken the
// cookies, the browser is given what production gives it: https. This listens on
// https://localhost:<port> with a certificate made for the run (openssl, in a temporary folder,
// deleted once it's read; the project ignores that nobody signed it) and passes everything on to
// the app, which stays as it is and sees its own origin.
//
// Sign-in leaves the app for Fake GitHub and comes back to the app's public URL, which is http. So
// the way there goes through this too (`/__fake/`), and every redirect to the app's URL is to this
// one's: GitHub's callback then reaches the browser over https, with its cookie.
//
// Playwright starts it (`webServer`) and stops it. It serves loopback only.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { APP, status } from "./stack.ts";

/** Where the front answers for itself: it's up. */
const UP = "/__front";
/** Under it, Fake GitHub's pages. */
const FAKE = "/__fake";

/** A key and a certificate for localhost, good for a day and kept nowhere. */
function certificate(): { key: Buffer; cert: Buffer } {
  const dir = mkdtempSync(join(tmpdir(), "beghu-front-"));
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  try {
    const subject = ["-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"];
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert, ...subject], { stdio: ["ignore", "ignore", "pipe"] });
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

const port = Number(process.argv[2]);
const front = `https://localhost:${port}`;
/** Fake GitHub's address, read once the first sign-in needs it: the stack may start after this. */
let fake: string | undefined;
const fakeUrl = () => (fake ??= status().urls.fake);

/** A redirect the browser follows through here: to the app, or to Fake GitHub. */
function redirect(to: string): string {
  if (to.startsWith(`${APP}/`)) return front + to.slice(APP.length);
  if (/^https?:/.test(to) && to.startsWith(`${fakeUrl()}/`)) return front + FAKE + to.slice(fakeUrl().length);
  return to;
}

/** Where a request goes, and its headers there: the app's own origin, as a browser on it sends. */
function onward(req: http.IncomingMessage): { url: URL; headers: http.IncomingHttpHeaders } {
  const path = req.url ?? "/";
  const url = path.startsWith(`${FAKE}/`) ? new URL(fakeUrl() + path.slice(FAKE.length)) : new URL(APP + path);
  const headers = { ...req.headers, host: url.host };
  if (headers.origin === front) headers.origin = APP;
  if (headers.referer?.startsWith(front)) headers.referer = APP + headers.referer.slice(front.length);
  return { url, headers };
}

const server = https.createServer(certificate(), (req, res) => {
  if (req.url === UP) return void res.end("up");
  const failed = (e: unknown) => {
    if (res.headersSent) return void res.destroy();
    res.writeHead(502).end(String(e));
  };
  try {
    const { url, headers } = onward(req);
    const on = http.request(url, { method: req.method, headers }, (got) => {
      const { location } = got.headers;
      res.writeHead(got.statusCode!, location === undefined ? got.headers : { ...got.headers, location: redirect(location) });
      // A stream's first bytes go as they come (the live stream sends its headers, then waits).
      res.flushHeaders();
      got.pipe(res);
    });
    on.on("error", failed);
    // The tab left: so does its request (a live stream never ends by itself).
    res.on("close", () => on.destroy());
    req.pipe(on);
  } catch (e) {
    failed(e);
  }
});

// Vite's hot reload is a WebSocket.
server.on("upgrade", (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
  const { url, headers } = onward(req);
  const on = http.request(url, { headers });
  const end = () => void (on.destroy(), socket.destroy());
  on.on("error", end);
  socket.on("error", end);
  on.on("response", end);
  on.on("upgrade", (got, up, first) => {
    const lines = Object.entries(got.headers).flatMap(([k, v]) => [v ?? []].flat().map((x) => `${k}: ${x}`));
    socket.write(`HTTP/1.1 101 Switching Protocols\r\n${lines.join("\r\n")}\r\n\r\n`);
    up.write(head);
    socket.write(first);
    up.on("error", end).on("close", end).pipe(socket).on("close", end).pipe(up);
  });
  on.end();
});

server.listen(port, "localhost");
