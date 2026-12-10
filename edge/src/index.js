// HLA-Verify API on Cloudflare Workers — routing, keys, rate limits, usage metering.
// Deterministic, no LLM: every verdict is a lookup into tables precomputed from
// the pinned IPD-IMGT/HLA release by the HLA-Bench grader engine (see engine.js).
// Stores nothing: request bodies are processed in memory and discarded; usage
// metering records counts per key label, never content — including the counts
// of request SHAPES the service could not fully serve (unmet.js), which are
// small integers per class, never the strings that produced them.
// Licence: PolyForm Noncommercial 1.0.0 (edge/LICENSE).

import { createEngine, FRAMEWORKS } from "./engine.js";
import { summarizeUnmet, rejectionUnmet, callerBucket, EMPTY as NO_UNMET } from "./unmet.js";
import manifest from "../public/manifest.json" with { type: "json" };
import { pinInfo } from "./pin.js";
import { DOCS_HTML, openapi, PRICING_HTML, CHECKOUT_SUCCESS_HTML } from "./docs.js";
import { parseKeys, TIER_LIMITS, limitsFor } from "./keys.js";
import { doVerify, doNormalize, doAllele, doMatch, doTypingCheck, doCompat, doGlString, doCrosscheck,
  doBetaSignup, doResearchAccess, doReport, doReportStatus, RESERVED_PREFIXES } from "./handlers.js";
import { handleMcp } from "./mcp.js";
import { handleDiscovery } from "./discovery.js";
import { handleStripeWebhook, resolveCheckoutSuccess } from "./stripe.js";
import { getPricing, createCheckoutSession } from "./pricing.js";
import { oauthConfig, handleOAuth, authorizeMcp } from "./oauth.js";
import { DailyQuota, spendQuota, quotaHeaders, quotaDetail, retryAfterSeconds, isBillablePath,
  BILLABLE_TOOLS } from "./quota.js";
import { handleUsageRequest, handleAdminUsageRequest } from "./usage.js";
import { createPgx, doPgxTable, doPgxScreen, doPgxPair } from "./pgx.js";
import { createHistory } from "./history.js";
import { createReducer, doReduce } from "./reduce.js";

let STARTED = 0; // Workers freeze the clock at module load; start it on the first request
const PRICING_NOTE = "see https://api.hlaverify.com/pricing";
const ANON_LIMIT_NOTE = `${TIER_LIMITS.free.calls} calls/day per IP and 60 requests/minute without an API key — ` +
  `a free key (${TIER_LIMITS.free_key.calls.toLocaleString("en-US")} calls/day) is issued instantly at https://hlaverify.com/research; ${PRICING_NOTE}`;

let engine = null;
function getEngine(env) {
  if (!engine) {
    engine = createEngine({
      manifest,
      loadShard: async (sh) => {
        const r = await env.ASSETS.fetch(`https://assets.local/data/${sh}.json`);
        return r.ok ? r.json() : null;
      },
    });
  }
  return engine;
}

// The pharmacogenomics table (pgx.js), loaded once per isolate from the bundle
// pgx_export.py vendors beside the release tables. Absent bundle: pgx routes 503.
let pgx = null;
function getPgx(env) {
  if (!pgx) {
    pgx = createPgx(async (e) => {
      const r = await e.ASSETS.fetch("https://assets.local/pgx.json");
      return r.ok ? r.json() : null;
    });
  }
  return pgx.get(env);
}

// ARD reduction (reduce.js), from the rows edge_export.export_reduce writes to
// public/reduce/; read only by /v1/reduce and the reduce_typing MCP tool.
let reducer = null;
function getReducer(env) {
  if (!reducer) {
    reducer = createReducer({
      engine: getEngine(env),
      loci: manifest.loci,
      load: async (path) => {
        const r = await env.ASSETS.fetch(`https://assets.local/${path}`);
        return r.ok ? r.json() : null;
      },
    });
  }
  return reducer;
}

// IPD-IMGT/HLA release history (history.js), loaded lazily per isolate from the files
// history_export.py writes beside the release tables. Absent files: those routes 503.
let history = null;
function getHistory(env) {
  if (!history) {
    history = createHistory(async (path) => {
      const r = await env.ASSETS.fetch(`https://assets.local/${path}`);
      return r.ok ? r.json() : null;
    });
  }
  return history;
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, x-api-key, authorization, mcp-protocol-version, mcp-method, mcp-name",
  "access-control-max-age": "86400",
  // Without this, browser JS can read none of the headers below — including the
  // whole quota contract /docs tells callers to read. Same mechanism the Server
  // Card (discovery.js) and the OAuth challenge (oauth.js) already use.
  "access-control-expose-headers": "x-hla-verify-release, x-hla-verify-tier, x-hla-verify-daily-limit, " +
    "x-hla-verify-daily-remaining, x-hla-verify-daily-reset, x-hla-verify-max-typings, retry-after",
};
function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
      "x-hla-verify-release": manifest.release, ...CORS, ...extra },
  });
}
const err = (status, detail, extra = {}) => json({ detail }, status, extra);
const tierHeader = (who) => ({ "x-hla-verify-tier": who.tier });

// Tier -> per-minute rate-limit binding (the burst dial; the daily quota is
// quota.js). "free" (anonymous) is metered by IP on RL; "enterprise" is
// uncapped; the rest are metered by the presented key. "pro" is the legacy name
// for "lab" and shares its limiter; "academic" has Lab's published limits
// (keys.js TIER_LIMITS) and shares its limiter too. "free_key" (the instant
// self-serve key) has the same 60/min burst as starter, counted per key.
function limiterFor(env, tier) {
  if (tier === "starter" || tier === "free_key") return env.RL_STARTER;
  if (tier === "lab" || tier === "pro" || tier === "academic") return env.RL_LAB;
  if (tier === "scale") return env.RL_SCALE;
  return null;
}

async function authorize(req, env) {
  let presented = req.headers.get("x-api-key") || "";
  const bearer = req.headers.get("authorization") || "";
  if (!presented && bearer.toLowerCase().startsWith("bearer ")) presented = bearer.slice(7).trim();

  if (presented) return authorizeKey(presented, env);

  if (env.PUBLIC_ACCESS === "0") return err(401, "missing or invalid X-API-Key");
  if (env.RL) {
    const ip = req.headers.get("cf-connecting-ip") || "unknown";
    try {
      const { success } = await env.RL.limit({ key: ip });
      if (!success) return err(429, `rate limited: ${ANON_LIMIT_NOTE}`);
    } catch (_) { /* limiter unavailable: fail open */ }
  }
  return { label: "anonymous", tier: "free", keyed: false };
}

// A presented API key -> caller identity or a 401/429 Response. Shared by
// authorize() and by OAuth access tokens on /mcp (oauth.js), which carry a key.
// `keyRef` is the presented key itself; it never leaves the request beyond
// quota.js, which hashes it into this caller's daily-counter name so two keys
// can never share a counter and an OAuth token counts against its own key.
async function authorizeKey(presented, env) {
  const keys = parseKeys(env.HLA_VERIFY_API_KEYS);
  if (keys.has(presented)) {
    const { label, tier } = keys.get(presented);
    return { label, tier, keyed: true, keyRef: presented };
  }
  if (env.KEYS) {
    // The KEYS namespace also holds records that are not keys: the free-beta
    // list under "beta/" and research access applications under "research/"
    // (handlers.js RESERVED_PREFIXES). Any KV value that parses as truthy JSON
    // is treated below as a starter key, so a prefixed record must never be
    // looked up as one: without this guard, presenting
    // "beta/someone@example.com" or "research/someone@example.com" as an
    // X-API-Key would authenticate. Issued keys are "hlv_" + base64url and
    // contain no "/". A new prefix in that namespace belongs in that list.
    if (RESERVED_PREFIXES.some((p) => presented.startsWith(p))) return err(401, "missing or invalid X-API-Key");
    let rec = null;
    try {
      const raw = await env.KEYS.get(presented);
      rec = raw ? JSON.parse(raw) : null;
    } catch (_) { /* malformed record: treat as absent */ }
    if (rec) {
      if (rec.status === "revoked") return err(401, "API key revoked");
      // Trial keys (scripts/founding_lab.py) carry `expires`; past it the key
      // stops, and the refusal says how to keep going. A record without
      // `expires`, or with one that does not parse, never expires.
      if (rec.expires && Date.parse(rec.expires) <= Date.now()) {
        return err(401, `API key expired on ${String(rec.expires).slice(0, 10)}: this was a trial key. ` +
          `HLA-Verify is free: get a free key instantly at https://hlaverify.com/research ` +
          `(details: https://api.hlaverify.com/pricing), or email hello@hlaverify.com`);
      }
      const tier = rec.tier || "starter";
      const rl = limiterFor(env, tier);
      if (rl) {
        try {
          const { success } = await rl.limit({ key: presented });
          if (!success) return err(429, `rate limited for the ${tier} tier (${limitsFor(tier).burst}) — upgrade, ${PRICING_NOTE}`);
        } catch (_) { /* limiter unavailable: fail open */ }
      }
      return { label: rec.label || "self-serve", tier, keyed: true, keyRef: presented };
    }
  }
  return err(401, "missing or invalid X-API-Key");
}

// One Analytics Engine data point per request. Schema (read back by usage.js):
//   index1            key label
//   blob1..blob6      label, endpoint, release, status, "keyed"|"anon", tier
//   blob7             caller bucket (unmet.js callerBucket: the label, or a per-day
//                     salted digest for anonymous callers — never an address)
//   blob8             "class=value" for the one unmet class that carries a value
//                     (a locus prefix, a framework spec, a tool name), or ""
//   double1, double2  units, ms
//   double3..         one small integer per unmet class (unmet.js UNMET_CLASSES)
function meter(env, ctx, who, endpoint, status, units, ms, unmet = NO_UNMET) {
  if (!env.USAGE) return;
  try {
    env.USAGE.writeDataPoint({
      indexes: [who.label],
      blobs: [who.label, endpoint, manifest.release, String(status), who.keyed ? "keyed" : "anon", who.tier,
        who.bucket || "", unmet.value || ""],
      doubles: [units, ms, ...unmet.counts],
    });
  } catch (_) { /* metering must never break a verdict */ }
}

// `extra` is the caller's quota headers: a request rejected here has already
// been charged, so it must still be told what it has left.
async function readJson(req, extra = {}) {
  const ct = req.headers.get("content-type") || "";
  if (!ct.includes("application/json")) return [null, err(415, "send application/json", extra)];
  let body;
  try { body = await req.json(); } catch (_) { return [null, err(400, "malformed JSON body", extra)]; }
  if (!body || typeof body !== "object" || Array.isArray(body)) return [null, err(422, "body must be a JSON object", extra)];
  return [body, null];
}

// Per-route time budgets (ms of Worker wall time, measured around the whole handler).
// A request over its budget writes one `slow_request` line to Workers Logs (observability
// is on in wrangler.jsonc), so a stall shows up server-side and not only as a client
// timeout. The log line carries the route TEMPLATE, timings and Cloudflare's own ids —
// never a path parameter, query string or body, so no allele name or text is recorded.
// Heavy routes get a looser budget than a single lookup.
export const SLOW_BUDGET_MS = { default: 1000, "/v1/normalize": 3000, "/v1/releases/diff": 3000,
  "/v1/translate": 3000, "/v1/verify": 3000, "/v1/glstring": 3000, "/v1/crosscheck": 3000, "/v1/reduce": 3000, "/v1/pgx/screen": 3000, "/v1/pgx/pair": 3000 };
export function routeLabel(path) {
  if (path.startsWith("/v1/allele/")) return path.endsWith("/history") ? "/v1/allele/{name}/history" : "/v1/allele/{name}";
  if (path.startsWith("/v1/report/")) return "/v1/report/{id}";
  if (path.startsWith("/v1/") || path === "/mcp" || path === "/healthz") return path;
  return "other";
}
let WORKER_BORN = 0; // wall time of this isolate's first request, for isolate age and cold-start flags
let REQUESTS_SEEN = 0;

async function timed(req, env, ctx) {
  const t0 = Date.now();
  if (!WORKER_BORN) WORKER_BORN = t0;
  const nth = ++REQUESTS_SEEN;
  const url = new URL(req.url);
  const route = routeLabel(url.pathname.replace(/\/+$/, "") || "/");
  let resp, threw = null;
  try { resp = await handle(req, env, ctx); } catch (ex) { threw = ex; }
  const ms = Date.now() - t0;
  const budget = SLOW_BUDGET_MS[route] ?? SLOW_BUDGET_MS.default;
  if (threw || ms > budget) {
    try {
      console.warn(JSON.stringify({ event: threw ? "request_threw" : "slow_request", route, method: req.method,
        status: resp ? resp.status : 500, ms, budget_ms: budget, first_in_isolate: nth === 1,
        isolate_age_s: Math.floor((t0 - WORKER_BORN) / 1000), isolate_requests: nth,
        colo: req.cf?.colo || null, ray: req.headers.get("cf-ray") || null, error: threw ? String(threw.name || "Error") : undefined }));
    } catch (_) { /* logging must never break a response */ }
  }
  if (threw) throw threw;
  return resp;
}

async function handle(req, env, ctx) {
  {
    if (!STARTED) STARTED = Date.now();
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    // Pre-connection MCP discovery (Server Card + AI Catalog); owns its own
    // CORS/ETag handling, including preflight, so it routes before OPTIONS.
    const discovery = await handleDiscovery(req, path);
    if (discovery) return discovery;
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });

    // Never serve the precomputed tables directly: the API is the product; the
    // reference data are CC-BY-ND and not redistributed in bulk.
    if (path.startsWith("/data/") || path.startsWith("/reduce/") || path === "/manifest.json" || path === "/pgx.json") return err(404, "Not Found");

    // exported_at is the build marker: the tables are regenerated on every deploy,
    // so their export time identifies the deployment serving the request — that is
    // how edge-deploy.yml knows the build it just pushed is live before smoke-testing it.
    if (path === "/healthz")
      return json({ ok: true, release: manifest.release, alleles: manifest.alleles, exported_at: manifest.exported_at,
        uptime_s: Math.floor((Date.now() - STARTED) / 1000) });
    // /docs, /openapi.json and /pricing all read the same cached Stripe answer:
    // the pricing page publishes it, and the other two only use it to decide
    // whether to claim self-serve checkout works. getPricing() never throws and
    // never blocks on Stripe once the cache is warm.
    if (path === "/" || path === "/docs")
      return new Response(DOCS_HTML(manifest, await getPricing(env)), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300", ...CORS } });
    if (path === "/openapi.json")
      return json(openapi(manifest, await getPricing(env)), 200, { "cache-control": "public, max-age=300" });
    if (path === "/llms.txt") return Response.redirect("https://hlaverify.com/llms.txt", 302);

    // Prices come from Stripe (pricing.js), so the page is cached for a minute
    // rather than five: the server-side cache already holds Stripe calls down to
    // one per ten minutes, and a short browser cache is what makes "change the
    // price in Stripe, reload the page" behave the way the owner expects.
    if (path === "/pricing") {
      if (req.method !== "GET") return err(405, "GET /pricing");
      return new Response(PRICING_HTML(manifest, await getPricing(env)),
        { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=60", ...CORS } });
    }

    // Landing page after Stripe Checkout redirects back; shows the issued key once.
    if (path === "/checkout/success") {
      if (req.method !== "GET") return err(405, "GET /checkout/success?session_id=...");
      const result = await resolveCheckoutSuccess(url.searchParams.get("session_id") || "", env);
      return new Response(CHECKOUT_SUCCESS_HTML(manifest, result),
        { status: result.status === "not_found" ? 404 : 200,
          headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...CORS } });
    }

    // Self-serve key issuance: verifies its own signature, no API key needed.
    if (path === "/webhooks/stripe") {
      if (req.method !== "POST") return err(405, "POST (signed webhook)");
      return handleStripeWebhook(req, env);
    }

    // OAuth sign-in for /mcp (oauth.js). Off unless OAUTH_ENABLED=1 plus its
    // secret and KV binding; otherwise these paths fall through to the 404 below.
    if (path.startsWith("/.well-known/oauth-") || path.startsWith("/oauth/")) {
      const oauth = oauthConfig(env);
      if (oauth) return handleOAuth(req, env, oauth, url, path, { json, err });
    }

    // Remote MCP endpoint: stateless Streamable HTTP transport, one JSON
    // response per POST. Same keys, same rate limits, same engine as /v1/*.
    if (path === "/mcp") {
      if (req.method === "GET")
        return json({ detail: "GET not supported on /mcp", hint: "POST a JSON-RPC 2.0 message (MCP Streamable HTTP transport)." }, 405);
      if (req.method !== "POST") return err(405, "POST JSON-RPC 2.0 to /mcp");
      const oauth = oauthConfig(env);
      const who = oauth ? await authorizeMcp(req, env, oauth, url, { authorize, authorizeKey, err }) : await authorize(req, env);
      if (who instanceof Response) return who;
      who.bucket = await callerBucket(who, req, env);
      const t0 = Date.now();
      const eng = getEngine(env);
      // The daily quota is charged per billable tools/call, not per POST, so an
      // initialize handshake, tools/list or server/discover costs nothing — the
      // same rule the REST side applies to /docs and /openapi.json. handleMcp
      // calls spend() before running the tool and renders a refusal as a tool
      // error, so an over-quota agent gets a readable frame, never a broken one.
      let q = null;
      const spend = async (tool) => {
        if (!BILLABLE_TOOLS.has(tool)) return null;
        q = await spendQuota(env, who, req);
        return q.ok ? null : quotaDetail(q);
      };
      const resp = await handleMcp(req, eng, who, manifest,
        (tool, status, units, unmet) => meter(env, ctx, who, `mcp:${tool}`, status, units, Date.now() - t0, unmet), env, spend,
        () => getPgx(env), () => getHistory(env), () => getReducer(env));
      const body = await resp.text();
      return new Response(body || null, {
        status: resp.status,
        headers: {
          ...(body ? { "content-type": resp.headers.get("content-type") || "application/json; charset=utf-8" } : {}),
          "x-hla-verify-release": manifest.release,
          ...(q ? quotaHeaders(q) : tierHeader(who)),
          ...(q && !q.ok ? { "retry-after": String(retryAfterSeconds(q)) } : {}),
          ...CORS,
        },
      });
    }

    // Operator dashboard: its own secret (ADMIN_TOKEN), never a customer key,
    // so it is routed before the /v1/* authorize() gate rather than through it.
    // Rate limited the same way anonymous /v1/* traffic is (env.RL, per IP,
    // fail open) since it carries no tier of its own to pick a limiter with.
    if (path === "/admin/usage") {
      const t0 = Date.now();
      if (env.RL) {
        const ip = req.headers.get("cf-connecting-ip") || "unknown";
        try {
          const { success } = await env.RL.limit({ key: `admin:${ip}` });
          if (!success) {
            meter(env, ctx, { label: "admin", tier: "admin", keyed: true }, "admin:usage", 429, 0, Date.now() - t0);
            return err(429, "rate limited: 60 requests/minute per IP on /admin/usage");
          }
        } catch (_) { /* limiter unavailable: fail open */ }
      }
      const resp = await handleAdminUsageRequest(req, env, manifest, { json, err, CORS });
      meter(env, ctx, { label: "admin", tier: "admin", keyed: true }, "admin:usage", resp.status, 0, Date.now() - t0);
      return resp;
    }

    // The whole pharmacogenomics table (pgx.js): open data under CC BY-SA, so
    // no key, not billable and cacheable for a day — routed before the
    // authorize() gate the way /docs is. JSON by default, ?format=csv for the file.
    if (path === "/v1/pgx/table") {
      if (req.method !== "GET") return err(405, "GET /v1/pgx/table[?format=csv]");
      const table = await getPgx(env);
      if (!table) return err(503, "pharmacogenomics table not available on this deployment");
      const t0 = Date.now();
      const r = doPgxTable(manifest, table, url.searchParams.get("format") === "csv" ? "csv" : "json");
      meter(env, ctx, { label: "anonymous", tier: "free", keyed: false }, "pgx/table", 200, 0, Date.now() - t0);
      const cache = { "cache-control": "public, max-age=86400" };
      if (r.csv) return new Response(r.csv, { headers: { "content-type": "text/csv; charset=utf-8",
        "content-disposition": "inline; filename=\"hla_pgx.csv\"", "x-hla-verify-release": manifest.release, ...CORS, ...cache } });
      return json(r.body, 200, cache);
    }

    if (!path.startsWith("/v1/")) return err(404, "Not Found");

    const who = await authorize(req, env);
    if (who instanceof Response) return who;
    who.bucket = await callerBucket(who, req, env);
    const t0 = Date.now();

    // Daily quota. Charged once per request to a billable route, before the
    // body is validated — the same rule the per-minute limiter already uses, so
    // a malformed request costs what a good one does. /v1/beta-signup and an
    // unknown /v1/* path are not billable and never reach this.
    // Metering records counts, never content: /v1/allele/{name} carries the
    // requested name in its path, so the endpoint label is the route, not the path.
    const endpoint = path.startsWith("/v1/allele/") ? "allele" : path.slice(4);
    let q = null;
    if (isBillablePath(path)) {
      q = await spendQuota(env, who, req);
      if (!q.ok) {
        const headers = { ...quotaHeaders(q), "retry-after": String(retryAfterSeconds(q)) };
        meter(env, ctx, who, endpoint, 429, 0, Date.now() - t0, rejectionUnmet("quota_exceeded"));
        return err(429, quotaDetail(q), headers);
      }
    }
    const hdrs = q ? quotaHeaders(q) : tierHeader(who);

    const eng = getEngine(env);

    // Renders a handler result (handlers.js) and meters it. A refusal is metered
    // with the reason it carries, if it is a product signal (r.unmet). A verdict
    // is metered with a summary of what the request asked for that the service
    // could not fully serve (unmet.js) — computed from the result and, for the
    // strings that did not resolve, the input; after the response has gone out
    // where the runtime allows it, so classification never adds to latency.
    // `label`, when given, is the endpoint name metered (pgx/screen) while `ep`
    // stays the classification rule applied (normalize): the pgx routes are
    // normalize-shaped underneath and classify their unresolved names the same way.
    const finish = async (ep, r, input, label = ep) => {
      const ms = Date.now() - t0;
      if (!r.ok) {
        meter(env, ctx, who, label, r.status, 0, ms, r.unmet ? rejectionUnmet(r.unmet.code, r.unmet.value) : NO_UNMET);
        return err(r.status, r.detail, hdrs);
      }
      const status = r.status ?? 200;
      const classified = label === ep ? r.body
        : { rows: [...(r.body.alleles || []), ...(r.body.recipient?.alleles || []), ...(r.body.donor?.alleles || [])] };
      const record = summarizeUnmet(eng, manifest, ep, input, classified)
        .then((unmet) => meter(env, ctx, who, label, status, r.units, ms, unmet));
      if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(record); else await record;
      return json(r.body, status, hdrs);
    };
    try {
      // A keyed caller's own usage (usage.js), scoped to their label; not
      // billable against the daily quota (checking usage must never cost a
      // call), but still metered so operator traffic to it shows up.
      if (path === "/v1/usage") {
        if (req.method !== "GET") return err(405, "GET /v1/usage", hdrs);
        const resp = await handleUsageRequest(req, env, who, manifest, { json, err });
        meter(env, ctx, who, "usage", resp.status, 0, Date.now() - t0);
        return resp;
      }
      if (path === "/v1/verify") {
        if (req.method !== "POST") return err(405, "POST {\"text\": ...}", hdrs);
        const [body, e] = await readJson(req, hdrs); if (e) return e;
        return finish("verify", await doVerify(eng, manifest, body.text), { text: body.text });
      }
      if (path === "/v1/normalize") {
        if (req.method !== "POST") return err(405, "POST {\"typings\": [...]}", hdrs);
        const [body, e] = await readJson(req, hdrs); if (e) return e;
        return finish("normalize", await doNormalize(eng, manifest, body.typings, { tier: who.tier, cap: q.maxTypings }),
          { typings: body.typings });
      }
      // Release history (history.js): the release list is metadata and free; translate,
      // diff and an allele's history are lookups and billable like /v1/allele.
      const answer = (label, r) => {
        meter(env, ctx, who, label, r.ok ? 200 : r.status, r.ok ? r.units : 0, Date.now() - t0);
        return r.ok ? json(r.body, 200, hdrs) : err(r.status, r.detail, hdrs);
      };
      if (path === "/v1/releases") {
        if (req.method !== "GET") return err(405, "GET /v1/releases", hdrs);
        const r = await getHistory(env).releases();
        if (r.ok) r.body.pin = pinInfo(manifest);
        return answer("releases", r);
      }
      if (path === "/v1/releases/diff") {
        if (req.method !== "GET") return err(405, "GET /v1/releases/diff?from=3.58.0&to=3.66.0[&locus=A][&limit=500]", hdrs);
        const p = url.searchParams;
        return answer("releases/diff", await getHistory(env).diff(p.get("from"), p.get("to"),
          { locus: p.get("locus"), limit: p.get("limit") }));
      }
      if (path === "/v1/translate") {
        if (req.method !== "POST") return err(405, "POST {\"names\": [...], \"from\": \"3.39.0\", \"to\": \"3.66.0\"}", hdrs);
        const [body, e] = await readJson(req, hdrs); if (e) return e;
        return answer("translate", await getHistory(env).translate(body.names, body.from, body.to,
          { cap: q ? q.maxTypings : 250, tier: who.tier }));
      }
      if (path.startsWith("/v1/allele/") && path.endsWith("/history")) {
        if (req.method !== "GET") return err(405, "GET /v1/allele/{name}/history[?as_of=3.40.0]", hdrs);
        let name;
        try { name = decodeURIComponent(url.pathname.slice("/v1/allele/".length, -"/history".length)); } catch (_) { return err(400, "bad name encoding", hdrs); }
        return answer("allele/history", await getHistory(env).history(name, url.searchParams.get("as_of")));
      }
      if (path.startsWith("/v1/allele/")) {
        if (req.method !== "GET") return err(405, "GET /v1/allele/{name}", hdrs);
        let name;
        try { name = decodeURIComponent(url.pathname.slice("/v1/allele/".length)); } catch (_) { return err(400, "bad name encoding", hdrs); }
        return finish("allele", await doAllele(eng, manifest, name), { name });
      }
      if (path === "/v1/match") {
        if (req.method !== "POST") return err(405, "POST {\"framework\": \"8/8\", \"recipient\": {...}, \"donor\": {...}}", hdrs);
        const [body, e] = await readJson(req, hdrs); if (e) return e;
        return finish("match", await doMatch(eng, manifest, body.framework, body.recipient, body.donor),
          { framework: body.framework, recipient: body.recipient, donor: body.donor });
      }
      if (path === "/v1/typing/check") {
        if (req.method !== "POST") return err(405, "POST {\"typing\": {...}}", hdrs);
        const [body, e] = await readJson(req, hdrs); if (e) return e;
        return finish("typing/check", await doTypingCheck(eng, manifest, body.typing), { typing: body.typing });
      }
      if (path === "/v1/compat") {
        if (req.method !== "POST") return err(405, "POST {\"recipient\": {...}, \"donor\": {...}}", hdrs);
        const [body, e] = await readJson(req, hdrs); if (e) return e;
        return finish("compat", await doCompat(eng, manifest, body.recipient, body.donor),
          { recipient: body.recipient, donor: body.donor });
      }
      // ARD reduction (reduce.js): one typing or a list, at one level or every level.
      // A lookup per name like /v1/normalize, billed one call per request.
      if (path === "/v1/reduce") {
        let body;
        if (req.method === "GET") {
          const p = url.searchParams;
          if (!p.get("typing")) return err(422, "GET /v1/reduce?typing=A*01:01:01:01&level=G (or POST {\"typing\": \"...\", \"level\": \"G\"})", hdrs);
          body = { typing: p.get("typing"), level: p.get("level") };
        } else if (req.method === "POST") {
          const [b, e] = await readJson(req, hdrs); if (e) return e;
          body = b;
        } else return err(405, "POST {\"typing\": \"A*02:01+A*24:02\", \"level\": \"G\"} or GET /v1/reduce?typing=...&level=...", hdrs);
        return answer("reduce", await doReduce(getReducer(env), manifest, body, { cap: q ? q.maxTypings : undefined }));
      }
      if (path === "/v1/glstring") {
        if (req.method !== "POST") return err(405, "POST {\"gl\": \"...\"}", hdrs);
        const [body, e] = await readJson(req, hdrs); if (e) return e;
        return finish("glstring", await doGlString(eng, manifest, body.gl), { gl: body.gl });
      }
      if (path === "/v1/crosscheck") {
        if (req.method !== "POST") return err(405, "POST {\"items\": [{\"kind\": \"two_field\", \"input\": \"...\", \"claim\": \"...\"}]}", hdrs);
        const [body, e] = await readJson(req, hdrs); if (e) return e;
        return finish("crosscheck", await doCrosscheck(eng, manifest, body.items, { tier: who.tier, cap: q.maxTypings }), {});
      }
      // Pharmacogenomics (pgx.js): every name goes through the normalizer first,
      // then joins the vendored CPIC/PharmGKB table. Billed like /v1/normalize
      // and /v1/match; unmet-request classification reads the normalize rows the
      // same way it does for /v1/normalize.
      if (path === "/v1/pgx/screen" || path === "/v1/pgx/pair") {
        if (req.method !== "POST") return err(405, path === "/v1/pgx/screen"
          ? "POST {\"typing\": {...}} or {\"alleles\": [...]}" : "POST {\"recipient\": {...}, \"donor\": {...}}", hdrs);
        const table = await getPgx(env);
        if (!table) return err(503, "pharmacogenomics table not available on this deployment", hdrs);
        const [body, e] = await readJson(req, hdrs); if (e) return e;
        if (path === "/v1/pgx/screen") {
          const r = await doPgxScreen(eng, manifest, table, body);
          return finish("normalize", r, { typings: r.ok ? r.body.alleles.map((a) => a.reported) : [] }, "pgx/screen");
        }
        const r = await doPgxPair(eng, manifest, table, body);
        return finish("normalize", r, { typings: r.ok ? [...r.body.recipient.alleles, ...r.body.donor.alleles].map((a) => a.reported) : [] },
          "pgx/pair");
      }
      // Starts a Stripe Checkout Session for a paid tier and hands back the
      // hosted url. Not billable — buying a bigger quota must not cost a call
      // out of the small one you have — but it goes through the same authorize()
      // above, so the anonymous 60/min per-IP limiter already rate-limits it.
      if (path === "/v1/checkout") {
        if (req.method !== "POST") return err(405, "POST {\"tier\": \"starter\"|\"lab\"|\"scale\"}");
        const [body, e] = await readJson(req, hdrs); if (e) return e;
        // success_url and cancel_url must land back on THIS Worker.
        // hlaverify.com only routes /v1/* here — /checkout/success on that host
        // is the marketing site — so an apex or www request is sent home to
        // api.hlaverify.com. Any other host (wrangler dev, a preview) keeps its
        // own origin so local checkout redirects locally.
        const origin = /(^|\.)hlaverify\.com$/.test(url.hostname) ? "https://api.hlaverify.com" : url.origin;
        const r = await createCheckoutSession(env, body, { origin });
        if (!r.ok) {
          meter(env, ctx, who, "checkout", r.status, 0, Date.now() - t0);
          return err(r.status, r.detail, hdrs);
        }
        meter(env, ctx, who, "checkout", 200, 0, Date.now() - t0);
        return json({ url: r.url, session_id: r.id, tier: r.tier, price: r.price, amount: r.amount,
          currency: r.currency, interval: r.interval, promotion_code_applied: r.promotion_code_applied }, 200, hdrs);
      }
      // Free public beta notification list. Same anonymous limiter as every
      // other /v1/* route, so it cannot be spammed faster than 60/min per IP —
      // but not billable: joining the list must never cost a caller a call.
      if (path === "/v1/beta-signup") {
        if (req.method !== "POST") return err(405, "POST {\"email\": \"...\"}");
        const [body, e] = await readJson(req, hdrs); if (e) return e;
        const r = await doBetaSignup(env, manifest, body, req.headers.get("cf-ipcountry"));
        if (!r.ok) return err(r.status, r.detail);
        meter(env, ctx, who, "beta-signup", 200, r.units, Date.now() - t0);
        return json(r.body, 200, hdrs);
      }
      // Instant free keys, and Lab-tier applications with {"tier": "lab"}
      // (handlers.js doResearchAccess). /v1/keys is an alias. The anonymous
      // limiter covers it, plus a per-IP daily cap on new keys (quota.js
      // spendIssuance); it is never billable (getting a key must not cost a
      // call), and the research/ record it writes is not a key (RESERVED_PREFIXES).
      // The response carries a freshly minted key, so it must never be cached.
      if (path === "/v1/research-access" || path === "/v1/keys") {
        if (req.method !== "POST") return err(405, "POST {\"email\": \"...\"} for a free key now, or add \"tier\": \"lab\", \"institution\" and \"use_case\" to apply for the Lab tier");
        const [body, e] = await readJson(req, hdrs); if (e) return e;
        const r = await doResearchAccess(env, manifest, body, req.headers.get("cf-ipcountry"), req.headers.get("cf-connecting-ip"));
        if (!r.ok) return err(r.status, r.detail);
        meter(env, ctx, who, "research-access", 200, r.units, Date.now() - t0);
        return json(r.body, 200, hdrs);
      }
      // Support reports ("this answer looks wrong"). Never billable; the
      // anonymous limiter covers it, plus REPORTS_PER_DAY per IP. Records live in
      // their own REPORTS namespace, never in KEYS. GET /v1/report/{id} shows only
      // the public status, never the input or the email.
      if (path === "/v1/report") {
        if (req.method !== "POST") return err(405, "POST {\"input\": \"...\", \"expected\": \"...\", \"kind\": \"wrong_result\"}");
        const [body, e] = await readJson(req, hdrs); if (e) return e;
        const r = await doReport(env, manifest, body, req.headers.get("cf-ipcountry"), req.headers.get("cf-connecting-ip"));
        if (!r.ok) return err(r.status, r.detail);
        meter(env, ctx, who, "report", 200, r.units, Date.now() - t0);
        return json(r.body, 200, hdrs);
      }
      if (path.startsWith("/v1/report/")) {
        if (req.method !== "GET") return err(405, "GET /v1/report/{id}");
        const r = await doReportStatus(env, path.slice("/v1/report/".length));
        meter(env, ctx, who, "report-status", r.ok ? 200 : r.status, 0, Date.now() - t0);
        if (!r.ok) return err(r.status, r.detail);
        return json(r.body, 200, hdrs);
      }
      return err(404, "Not Found");
    } catch (ex) {
      meter(env, ctx, who, endpoint, 500, 0, Date.now() - t0);
      return err(500, "internal error computing the verdict; nothing was stored", hdrs);
    }
  }
}

export default {
  fetch: timed,
};

export { FRAMEWORKS };
// The daily-quota counter. A Durable Object class has to be exported from the
// Worker's entrypoint for the binding in wrangler.jsonc to find it.
export { DailyQuota };
