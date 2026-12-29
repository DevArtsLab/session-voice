import { env } from "cloudflare:workers";

// Catch-all proxy for the FastAPI backend (app.py). In dev the vite server
// proxy handles /api/* before this route; in the deployed Worker it forwards
// to the API_ORIGIN binding (VM/container hosting app.py).

type RouteContext = { params: Promise<{ path: string[] }> };

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

async function proxy(req: Request, ctx: RouteContext) {
  const { path } = await ctx.params;
  const url = new URL(req.url);
  const invalid = path.some(
    (segment) =>
      !segment || segment === "." || segment === ".." || segment.includes("/") || segment.includes("?") || segment.includes("#"),
  );
  if (invalid) {
    return Response.json({ detail: "invalid api path" }, { status: 400 });
  }
  const encodedPath = path.map((segment) => encodeURIComponent(segment)).join("/");
  const target = `${env.API_ORIGIN}/api/${encodedPath}${url.search}`;

  const headers = new Headers();
  req.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key.toLowerCase()) && key.toLowerCase() !== "host") {
      headers.set(key, value);
    }
  });
  headers.set("x-forwarded-host", url.host);
  headers.set("x-sv-via-proxy", "1");
  // workerd strips cf-* headers on outbound subrequests; re-send under
  // custom names so the FastAPI auth layer can still see them.
  const cfIp = req.headers.get("cf-connecting-ip");
  // workerd injects cf-connecting-ip even for local preview traffic; only
  // forward it when it marks a real remote (tunnel) client.
  if (cfIp && cfIp !== "127.0.0.1" && cfIp !== "::1")
    headers.set("x-sv-cf-connecting-ip", cfIp);
  const cfJwt = req.headers.get("cf-access-jwt-assertion");
  if (cfJwt) headers.set("x-sv-cf-access-jwt-assertion", cfJwt);

  const res = await fetch(target, {
    method: req.method,
    headers,
    body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
    redirect: "manual",
    // Required for streaming request bodies.
    duplex: "half",
  } as RequestInit);

  const resHeaders = new Headers();
  res.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key.toLowerCase())) resHeaders.set(key, value);
  });
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers: resHeaders,
  });
}

export {
  proxy as DELETE,
  proxy as GET,
  proxy as HEAD,
  proxy as OPTIONS,
  proxy as PATCH,
  proxy as POST,
  proxy as PUT,
};
