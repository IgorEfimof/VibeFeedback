const PRODUCTION_WORKER_ORIGIN = "https://vibefeedback-api.rromanov2023.workers.dev";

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

export async function onRequest(context) {
  const { request } = context;
  const incoming = new URL(request.url);

  // This route is intentionally limited to the API namespace.
  if (!incoming.pathname.startsWith("/api/")) {
    return jsonError("Not found", 404);
  }

  // Preview deployments must never fall back to the production API. Configure
  // API_ORIGIN in the Cloudflare Pages Preview environment for the preview Worker.
  const isBranchPreview = incoming.hostname.endsWith(".vibefeedback.pages.dev") &&
    incoming.hostname !== "vibefeedback.pages.dev";
  const workerOrigin = context.env?.API_ORIGIN ||
    (isBranchPreview ? "" : PRODUCTION_WORKER_ORIGIN);
  if (!workerOrigin) {
    return jsonError("Preview API is not configured. Set API_ORIGIN for the Pages Preview environment.", 503);
  }
  let target;
  try { target = new URL(incoming.pathname + incoming.search, workerOrigin); }
  catch { return jsonError("API_ORIGIN is invalid.", 500); }
  const headers = new Headers(request.headers);

  // The upstream sees the original Pages origin, which is already allowlisted
  // by the Worker. Cookies and Authorization are forwarded for future sessions
  // and for the current ADMIN_API_KEY workflow.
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

    // The edge runtime may decode an upstream body before returning it.
    // Avoid forwarding stale transport metadata with that body.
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
