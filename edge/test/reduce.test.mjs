// The ARD reduction endpoint (edge/src/reduce.js), driven through index.js's real fetch
// handler on the tables sci_envs/service/edge_export.py writes to public/reduce/ from the
// official G and P group files and the DNA-to-serology tables. Golden parity with the
// Python oracle (sci_envs/families/nomenclature/reduce.py) is in golden.test.mjs.
//
//   GET  /v1/reduce?typing=...&level=G
//   POST /v1/reduce {"typing": "...", "level": "lgx"} or {"typings": [...]}
//
// Facts asserted here are IPD-IMGT/HLA's own: A*01:01:01:01 is in A*01:01:01G and
// A*01:01P, and its serology is A1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

import worker from "../src/index.js";
import { compareNames, sortNames, LEVELS } from "../src/reduce.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const pub = path.join(here, "..", "public");
const manifest = JSON.parse(await readFile(path.join(pub, "manifest.json"), "utf8"));

const ASSETS = {
  async fetch(url) {
    const rel = new URL(url).pathname.replace(/^\//, "");
    try {
      return new Response(await readFile(path.join(pub, rel), "utf8"), { status: 200, headers: { "content-type": "application/json" } });
    } catch (e) {
      if (e.code === "ENOENT") return new Response(null, { status: 404 });
      throw e;
    }
  },
};

function env() {
  const spends = [];
  return {
    PUBLIC_ACCESS: "1",
    KEYS: { async get() { return null; }, async put() {} },
    RL: { async limit() { return { success: true }; } },
    QUOTA: {
      idFromName: (n) => n,
      get: (n) => ({ async fetch(_u, init) { const { day, limit } = JSON.parse(init.body); spends.push(n);
        return new Response(JSON.stringify({ count: spends.length, limit, day, over: false })); } }),
      spends,
    },
    QUOTA_IP_SALT: "0123456789abcdef0123456789abcdef",
    ASSETS,
  };
}
async function call(e, method, p, body) {
  const init = { method, headers: { "cf-connecting-ip": "203.0.113.7" } };
  if (body !== undefined) { init.body = JSON.stringify(body); init.headers["content-type"] = "application/json"; }
  const resp = await worker.fetch(new Request("https://api.hlaverify.com" + p, init), e, {});
  const text = await resp.text();
  return { status: resp.status, json: text ? JSON.parse(text) : null };
}
const reduce = (body, e = env()) => call(e, "POST", "/v1/reduce", body);

test("a single allele at one level", async () => {
  const r = await reduce({ typing: "A*01:01:01:01", level: "G" });
  assert.equal(r.status, 200);
  assert.equal(r.json.result, "A*01:01:01G");
  assert.equal(r.json.level, "G");
  assert.equal(r.json.release, manifest.release);
  assert.deepEqual(r.json.flags, []);
});

test("GET works the same as POST", async () => {
  const r = await call(env(), "GET", "/v1/reduce?typing=" + encodeURIComponent("A*01:01:01:01") + "&level=P");
  assert.equal(r.status, 200);
  assert.equal(r.json.result, "A*01:01P");
});

test("every level at once when level is left out", async () => {
  const r = await reduce({ typing: "A*01:01:01:01" });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json.results).sort(), [...LEVELS].sort());
  assert.equal(r.json.results.lgx, "A*01:01");
  assert.equal(r.json.results.lg, "A*01:01g");
  assert.equal(r.json.results.S, "A1");
});

test("a GL String keeps its structure; '+' is ordered, '~' is not", async () => {
  const r = await reduce({ typing: "A*24:02:01:01+A*01:01:01:01", level: "lgx" });
  assert.equal(r.json.result, "A*01:01+A*24:02");
  const p = await reduce({ typing: "HLA-A*24:02:01:01+HLA-A*01:01:01:01", level: "lgx" });
  assert.equal(p.json.result, "HLA-A*01:01+HLA-A*24:02", "an HLA- prefix is kept, as py-ard keeps it");
  const h = await reduce({ typing: "B*08:01:01:01~A*01:01:01:01", level: "lgx" });
  assert.equal(h.json.result, "B*08:01~A*01:01");
});

test("serology and XX codes expand to the alleles they stand for", async () => {
  const s = await reduce({ typing: "A1", level: "S" });
  assert.equal(s.status, 200);
  assert.ok(s.json.result.split("/").includes("A1"));
  const x = await reduce({ typing: "A*01:XX", level: "lgx" });
  assert.ok(x.json.result.split("/").includes("A*01:01"));
});

test("an old-style or Cw name is read as today's name and flagged", async () => {
  const r = await reduce({ typing: "Cw*0702", level: "lgx" });
  assert.equal(r.status, 200);
  assert.equal(r.json.result, "C*07:02");
  assert.ok(r.json.flags.length > 0, "a rewritten name always leaves a flag");
});

test("a name the release does not know comes back unresolved, not as an error", async () => {
  const r = await reduce({ typing: "A*99:99", level: "G" });
  assert.equal(r.status, 200);
  assert.equal(r.json.result, null);
  assert.deepEqual(r.json.unresolved, ["A*99:99"]);
});

test("a gene with no G or P groups is returned as given", async () => {
  const r = await reduce({ typing: "MICA*005", level: "G" });
  assert.equal(r.status, 200);
  assert.equal(r.json.result, "MICA*005");
});

test("a list of typings, billed as one call", async () => {
  const e = env();
  const r = await reduce({ typings: ["A*01:01:01:01", "B*08:01:01:01"], level: "lgx" }, e);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.results.map((x) => x.result), ["A*01:01", "B*08:01"]);
  assert.equal(e.QUOTA.spends.length, 1);
});

test("bad requests are refused with a reason", async () => {
  assert.equal((await reduce({ typing: "A*01:01", level: "X" })).status, 422);
  assert.equal((await reduce({ level: "G" })).status, 422);
  assert.equal((await reduce({ typing: "A*01:01", typings: ["A*01:01"] })).status, 422);
  assert.equal((await reduce({ typings: Array(101).fill("A*01:01") })).status, 422);
  assert.equal((await reduce({ typing: "" })).status, 422);
  assert.equal((await call(env(), "PUT", "/v1/reduce", {})).status, 405);
});

test("the reduction tables are not served as public files", async () => {
  const r = await call(env(), "GET", "/reduce/A/01.json");
  assert.equal(r.status, 404);
});

test("names sort in nomenclature order, with the g and expression suffixes ignored", () => {
  assert.deepEqual(sortNames(["A*02:10g", "A*02:1016Ng", "A*02:2g", "A*02:2g"]), ["A*02:2g", "A*02:10g", "A*02:1016Ng"]);
  assert.ok(compareNames("B*07:02", "A*99:01") > 0);
});
