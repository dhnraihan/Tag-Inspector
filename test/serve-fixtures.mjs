/*
 * Fixture server (Node, Windows-friendly: no bash, no POSIX-only flags).
 *
 * Serves test/fixtures/index.html and synthesizes "vendor-like" loader files
 * locally so every signature script rule can be exercised without touching
 * any real vendor host. All URLs stay on localhost.
 *
 * Usage: npm run serve:fixtures  →  http://localhost:8765/test/fixtures/index.html
 */
import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PORT = 8765;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml"
};

// 1x1 transparent GIF (pixel beacon)
const PIXEL = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost:" + PORT);
  let path = decodeURIComponent(url.pathname);

  // Synthetic vendor-like files (served locally, fake content).
  if (path.startsWith("/tags/")) {
    return serveSynthetic(path, res);
  }

  // Static fixture files under test/fixtures/ (URL path already includes it).
  const safe = normalize(path).replace(/^([/\\])+/, "");
  const file = join(ROOT, safe);
  if (!file.startsWith(join(ROOT, "test", "fixtures"))) {
    res.writeHead(403);
    return res.end("forbidden");
  }
  if (existsSync(file)) {
    const body = readFileSync(file);
    res.writeHead(200, { "Content-Type": MIME[extname(file)] || "application/octet-stream" });
    return res.end(body);
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("not found: " + path);
});

function serveSynthetic(path, res) {
  // Loader files — content is a minimal stub, the URL shape is what matters.
  const stub = "/* Tag Inspector fixture stub — no vendor code, locally served */";
  if (/\/tags\/(gtm\.js|ns\.html|gtag\.js|fbevents\.js|tiktok-events\.js|hotjar-[\d]+\.js|clarity-tag\.js|insight\.min\.js|pinterest-core\.js|uwt\.js|bat\.js)/.test(path)) {
    res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
    return res.end(stub);
  }
  // Beacon endpoints — respond with a 1x1 pixel / 204.
  if (/\/tags\/(tr\/?|collect|r\/collect|action\/\d*|p\/action\/\d*|v3\/?|user\/?)/.test(path)) {
    res.writeHead(200, { "Content-Type": "image/gif", "Content-Length": PIXEL.length });
    return res.end(PIXEL);
  }
  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("unknown synthetic path: " + path);
}

server.listen(PORT, () => {
  console.log("");
  console.log("  Tag Inspector fixture server");
  console.log("  ---------------------------");
  console.log("  Open:  http://localhost:8765/test/fixtures/index.html");
  console.log("  Stop:  Ctrl+C");
  console.log("");
});
