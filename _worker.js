const PRODUCTION_WORKER_ORIGIN = "https://vibefeedback-api.rromanov2023.workers.dev";
const PREVIEW_WORKER_ORIGIN = "https://vibefeedback-api-preview.rromanov2023.workers.dev";

const HOP_BY_HOP_HEADERS = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade", "host"
]);

function jsonError(message, status) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}

async function proxyApiRequest(request, env) {
  const incoming = new URL(request.url);
  const isBranchPreview =
    incoming.hostname.endsWith(".vibefeedback.pages.dev") &&
    incoming.hostname !== "vibefeedback.pages.dev";
  const workerOrigin = env.API_ORIGIN ||
    (isBranchPreview ? PREVIEW_WORKER_ORIGIN : PRODUCTION_WORKER_ORIGIN);

  let target;
  try {
    target = new URL(incoming.pathname + incoming.search, workerOrigin);
  } catch {
    return jsonError("API_ORIGIN is invalid.", 500);
  }

  const headers = new Headers(request.headers);
  for (const name of HOP_BY_HOP_HEADERS) headers.delete(name);
  headers.set("x-forwarded-host", incoming.host);
  headers.set("x-forwarded-proto", incoming.protocol.slice(0, -1));

  const init = {
    method: request.method,
    headers,
    redirect: "manual"
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = request.body;
  }

  try {
    const upstream = await fetch(target.toString(), init);
    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.set("cache-control", "no-store");
    responseHeaders.delete("content-length");
    responseHeaders.delete("content-encoding");
    responseHeaders.delete("transfer-encoding");

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders
    });
  } catch {
    return jsonError("API upstream is unavailable", 502);
  }
}

// Pages Advanced Mode: one explicit Worker entry point handles API proxying
// and delegates every non-API request to the Pages static asset binding.
export default {
  async fetch(request, env) {
    const pathname = new URL(request.url).pathname;
    if (pathname.startsWith("/api/")) {
      return proxyApiRequest(request, env);
    }
    return env.ASSETS.fetch(request);
  }
};
