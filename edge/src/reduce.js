// ARD reduction of HLA typings: G, P, lg, lgx, W, exon, U2 and S (serology), for
// single names and GL Strings. Every per-name answer is precomputed by the Python
// engine (sci_envs/families/nomenclature/reduce.py, export_row) into public/reduce/;
// this file only resolves reported names, looks rows up and composes GL Strings the
// way reduce.reduce_typing() does. The golden fixtures (test/golden.test.mjs) hold
// the two to the same answers.
//
// Composition rules (the conventions py-ard uses, so results compare line by line):
//   ^ | + ~ /  are split in that order. "/" lists are flattened, deduplicated and
//   sorted in nomenclature order; "+" sorts its two sides; "~" keeps its order; "^"
//   and "|" deduplicate and sort.
import { stripPrefix } from "./engine.js";

export const LEVELS = ["G", "P", "lg", "lgx", "W", "exon", "U2", "S"];
export const GP_LOCI = new Set(["A", "B", "C", "DMA", "DMB", "DOA", "DOB", "DPA1", "DPB1", "DQA1", "DQB1",
  "DRA", "DRB1", "DRB3", "DRB4", "DRB5", "E", "F", "G"]);
export const MAX_TYPINGS = 100;
export const MAX_TYPING_CHARS = 20_000;
const EXPR = ["N", "Q", "L", "S"];
const DELIMS = ["^", "|", "+", "~", "/"];
const SHARD_RE = /^([A-Za-z]+[0-9]*)\*(\d{2})/;

const bad = (status, detail) => ({ ok: false, status, detail });
const good = (body, units = 1) => ({ ok: true, body, units });

// reduce.sort_key(): locus, then each field numerically; group/expression suffixes do
// not affect order; ties fall back to the plain string.
function sortKey(a) {
  let base = a.endsWith("ARS") ? a.slice(0, -3) : a.replace(/[PNQLSGg]$/, "");
  if (!a.endsWith("ARS") && a.endsWith("g")) base = base.replace(/[NQLS]$/, ""); // A*02:1016Ng sorts as A*02:1016
  if (base.includes("*") && base.includes(":")) {
    const i = base.indexOf("*");
    const nums = base.slice(i + 1).split(":").map((x) => (/^\d+$/.test(x) ? parseInt(x, 10) : 0));
    return [0, base.slice(0, i), nums, a];
  }
  const m = /^([A-Za-z]+)(\d+)$/.exec(base);
  if (m) return [1, m[1], [parseInt(m[2], 10)], a];
  return [2, base, [], a];
}
function cmpPart(x, y) {
  if (Array.isArray(x)) {
    for (let i = 0; i < Math.min(x.length, y.length); i++) { const c = cmpPart(x[i], y[i]); if (c) return c; }
    return x.length - y.length;
  }
  if (typeof x === "number") return x - y;
  return x < y ? -1 : x > y ? 1 : 0;
}
export function compareNames(a, b) {
  const ka = sortKey(a), kb = sortKey(b);
  for (let i = 0; i < 4; i++) { const c = cmpPart(ka[i], kb[i]); if (c) return c; }
  return 0;
}
export const sortNames = (xs) => [...new Set(xs.filter((x) => x))].sort(compareNames);

class LevelError extends Error {}

export function createReducer({ load, engine, loci }) {
  // load(path) -> parsed JSON or null (cached for the isolate's life, like history.js).
  const cache = new Map();
  const get = (path) => {
    if (!cache.has(path)) cache.set(path, Promise.resolve(load(path)).catch(() => null));
    return cache.get(path);
  };
  const releaseLoci = new Set(loci || []);

  async function row(name) {
    const m = SHARD_RE.exec(name);
    const sero = m ? null : /^([A-Za-z]+)\d/.exec(name);
    if (!m && !sero) return null;
    const file = await get(m ? `reduce/${m[1]}/${m[2]}.json` : `reduce/serology/${sero[1]}.json`);
    if (!file || !Object.prototype.hasOwnProperty.call(file, name)) return null;
    return file[name];
  }

  // One canonical name (a key with a row, or a name at a locus without groups).
  async function leafValue(name, level) {
    const locus = name.includes("*") ? name.slice(0, name.indexOf("*")) : null;
    if (locus !== null && !GP_LOCI.has(locus)) return name;
    const r = await row(name);
    if (!r) throw new LevelError(name);
    // lg is stored only where it is not lgx + "g" per name (the ping rule's few cases).
    const has = (k) => Object.prototype.hasOwnProperty.call(r, k);
    if (level === "lg" && !has("lg")) {
      const x = has("lgx") ? r.lgx : name;
      if (x === "!") throw new LevelError(name);
      return x ? x.split("/").map((y) => y + "g").join("/") : x;
    }
    const v = has(level) ? r[level] : name;
    if (v === "!") throw new LevelError(name);
    return v;
  }

  // reduce.Reducer.reduce_gl() over a GL String whose leaves are already canonical.
  async function reduceGl(gl, level) {
    const s = gl.trim();
    for (const d of DELIMS) {
      if (!s.includes(d)) continue;
      const parts = [];
      for (const p of s.split(d)) parts.push(await reduceGl(p, level));
      if (d === "~") return parts.join("~");
      if (d === "+") return parts.filter((p) => p).sort(compareNames).join("+");
      const flat = [];
      for (const p of parts) flat.push(...p.split(d));
      return sortNames(flat).join(d);
    }
    const pre = s.startsWith("HLA-") ? "HLA-" : "";
    const out = await leafValue(pre ? s.slice(4) : s, level);
    return pre ? out.split("/").filter((x) => x).map((x) => pre + x).join("/") : out;
  }

  // reduce.resolve_leaf(): [name to reduce | null, flags]
  async function resolveLeaf(leaf) {
    const s = leaf.trim();
    const bare = s.startsWith("HLA-") ? s.slice(4) : s;
    if (await row(bare)) return [bare, []];
    const locus = bare.includes("*") ? bare.slice(0, bare.indexOf("*")) : null;
    if (locus !== null && !GP_LOCI.has(locus) && releaseLoci.has(locus)) {
      const [rn] = await engine.resolveName(bare);
      return rn !== null ? [bare, ["no_groups_at_locus"]] : [null, ["nonexistent_allele"]];
    }
    const [rn, rf0] = await engine.resolveName(bare);
    const rf = [...rf0].sort();
    if (rn !== null) {
      if (await row(rn)) return [rn, rf];
      if (rf.includes("xx_code") && await row(rn + ":XX")) return [rn + ":XX", rf];
    }
    if (bare.includes("*") && bare.includes(":")) {
      const base = EXPR.includes(bare.slice(-1)) ? bare.slice(0, -1) : bare;
      for (const c of [...EXPR, ""]) {
        if (base + c !== bare && await row(base + c)) return [base + c, ["expression_suffix_adjusted"]];
      }
    }
    return [null, rf.length ? rf : ["nonexistent_allele"]];
  }

  async function reduceTyping(typing, level) {
    const out = { typing };
    const names = [], unresolved = [], flags = new Set(), rewrite = new Map();
    for (const leaf of typing.split(/[\^|+~/]/)) {
      const [nm, fl] = await resolveLeaf(leaf);
      const lf = leaf.trim();
      if (nm === null) unresolved.push(lf);
      else rewrite.set(leaf, (lf.startsWith("HLA-") ? "HLA-" : "") + nm);
      fl.forEach((f) => flags.add(f));
      if (fl.length || nm === null) names.push({ name: lf, reduced_as: nm, flags: fl });
    }
    const levels = level === null ? LEVELS : [level];
    const results = {};
    if (!unresolved.length) {
      const parts = typing.split(/([\^|+~/])/);
      const canon = parts.map((p, i) => (i % 2 === 0 ? (rewrite.has(p) ? rewrite.get(p) : p) : p)).join("");
      for (const lv of levels) {
        try { results[lv] = await reduceGl(canon, lv); } catch (e) {
          if (!(e instanceof LevelError)) throw e;
          results[lv] = null; flags.add("not_reducible_at_level");
        }
      }
    }
    if (level === null) out.results = Object.fromEntries(LEVELS.map((lv) => [lv, results[lv] ?? null]));
    else { out.level = level; out.result = results[level] ?? null; }
    out.flags = [...flags].sort();
    if (names.length) out.names = names;
    if (unresolved.length) out.unresolved = unresolved;
    return out;
  }

  return { reduceTyping, resolveLeaf, reduceGl };
}

// Request shape: {"typing": "..."} or {"typings": [...]}, optional "level" (omit for
// every level). Returns a handler result like handlers.js.
export async function doReduce(reducer, manifest, body, { cap = MAX_TYPINGS } = {}) {
  const level = body.level === undefined || body.level === null || body.level === "" ? null : body.level;
  if (level !== null && !LEVELS.includes(level))
    return bad(422, `level must be one of ${LEVELS.join(", ")} (or omitted for every level); got ${JSON.stringify(body.level)}`);
  const one = body.typing !== undefined;
  if (one === (body.typings !== undefined)) return bad(422, "send exactly one of \"typing\" (a string) or \"typings\" (a list of strings)");
  const list = one ? [body.typing] : body.typings;
  if (!Array.isArray(list) || !list.length) return bad(422, "typings must be a non-empty list of strings");
  const max = Math.min(cap ?? MAX_TYPINGS, MAX_TYPINGS);
  if (list.length > max) return bad(422, `at most ${max} typings per request`);
  for (const t of list) {
    if (typeof t !== "string" || !t.trim()) return bad(422, "each typing must be a non-empty string");
    if (t.length > MAX_TYPING_CHARS) return bad(422, `each typing must be at most ${MAX_TYPING_CHARS} characters`);
  }
  const rows = [];
  for (const t of list) rows.push(await reducer.reduceTyping(t, level));
  const meta = { release: manifest.release, source: "IPD-IMGT/HLA wmda/hla_nom_g.txt, hla_nom_p.txt, rel_dna_ser.txt, rel_ser_ser.txt" };
  return good(one ? { ...rows[0], ...meta } : { results: rows, ...meta }, list.length);
}
