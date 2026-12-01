import http from "node:http";
import { pathToFileURL } from "node:url";
import worker from "../worker/src/index.js";
import { createPostgresDatabase, createPostgresPool } from "./postgres/adapter.js";

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const MAX_BODY_BYTES = 30 * 1024;
const TRUST_PROXY = process.env.TRUST_PROXY === "true";

const pool = createPostgresPool(process.env.DATABASE_URL);
const env = {
  DB: createPostgresDatabase(pool),
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS || "",
  ADMIN_API_KEY: process.env.ADMIN_API_KEY || ""
};

function clientAddress(request) {
  if (TRUST_PROXY) {
    // Safe only when this service is bound to localhost and reached through
    // a trusted reverse proxy (for example, Caddy on the same server).
    const forwarded = request.headers["x-forwarded-for"];
    const first = Array.isArray(forwarded) ? forwarded[0] : String(forwarded || "").split(",")[0];
    if (first && first.trim()) return first.trim();
  }
  return request.socket.remoteAddress || "unknown";
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error("Request body too large");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const server = http.createServer(async (incoming, outgoing) => {
  try {
    const body = incoming.method === "GET" || incoming.method === "HEAD"
      ? undefined
      : await readBody(incoming);
    const host = incoming.headers.host || "localhost";
    const protocol = TRUST_PROXY
      ? (incoming.headers["x-forwarded-proto"] || "https").toString().split(",")[0].trim()
      : "http";
    const url = new URL(incoming.url || "/", protocol + "://" + host);
    const headers = new Headers();
    for (const [name, value] of Object.entries(incoming.headers)) {
      if (["connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
        "te", "trailer", "transfer-encoding", "upgrade"].includes(name)) continue;
      if (Array.isArray(value)) headers.set(name, value.join(", "));
      else if (typeof value === "string") headers.set(name, value);
    }
    headers.set("CF-Connecting-IP", clientAddress(incoming));

    const request = new Request(url, {
      method: incoming.method,
      headers,
      ...(body === undefined ? {} : { body })
    });
    const response = await worker.fetch(request, env);

    outgoing.statusCode = response.status;
    outgoing.statusMessage = response.statusText;
    const setCookies = typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : null;
    for (const [name, value] of response.headers) {
      if (name.toLowerCase() === "set-cookie" && setCookies) continue;
      outgoing.setHeader(name, value);
    }
    if (setCookies?.length) outgoing.setHeader("Set-Cookie", setCookies);
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    const status = Number(error?.statusCode) || 500;
    outgoing.statusCode = status;
    outgoing.setHeader("content-type", "application/json; charset=utf-8");
    outgoing.setHeader("cache-control", "no-store");
    outgoing.end(JSON.stringify({
      error: status === 413 ? "Request is too large" : "Internal server error"
    }));
    if (status === 500) console.error("VibeFeedback server error:", error?.message || "unknown error");
  }
});

server.listen(PORT, HOST, () => {
  console.log("VibeFeedback API listening on http://" + HOST + ":" + PORT);
});

async function shutdown(signal) {
  console.log(signal + ": shutting down VibeFeedback API");
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // The server starts on import by design; this guard documents the entry point.
}
