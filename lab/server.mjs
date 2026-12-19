import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { engine } from "./engine.mjs";
import { check, history, snapshot } from "./registry.mjs";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");

export function dashboard(data) {
  // Bundle the same pure functions as the CLI. The only variable data is JSON.
  const scorer = stripTypeScriptTypes(read("../web/src/lib/reliability.ts"));
  const code = [scorer, engine.toString(), read("./board.js")].join("\n");
  if (/<\/script/i.test(code)) throw new Error("Unexpected script boundary");
  return read("./board.html")
    .replace("LAB_CODE", () => code)
    .replace("LAB_DATA", () => JSON.stringify(data).replaceAll("<", "\\u003c"));
}

export function api(db) {
  return createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    function send(status, value) {
      res.writeHead(status);
      res.end(JSON.stringify(value));
    }
    if (req.headers.host !== "127.0.0.1:" + req.socket.localPort) return send(403, { error: "Loopback only" });
    if (req.method !== "GET") return send(405, { error: "Read-only API" });
    try {
      const { pathname, searchParams: query } = new URL(req.url, "http://127.0.0.1");
      if (pathname === "/" || pathname === "/index.html") {
        const html = dashboard(null);
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        return res.end(html);
      }
      if (pathname === "/api/snapshot") return send(200, snapshot(db));
      if (pathname === "/api/history") return send(200, history(db, query.get("model")));
      if (pathname === "/api/decisions") return send(200, snapshot(db).decisions);
      if (pathname === "/api/review") {
        const policy = JSON.parse(query.get("policy") ?? "{}");
        return send(200, check(db, query.get("target"), policy));
      }
      return send(404, { error: "Unknown route" });
    } catch (err) {
      return send(422, { error: err.message });
    }
  });
}
