// HLA-Verify edge engine — tokenize, convert legacy strings, look rows up.
// Every fact comes from shards precomputed by sci_envs/service/edge_export.py
// with the same Python engine that grades HLA-Bench; this file only mirrors the
// decision *order* of that engine (documented inline against the Python source).
// Licence: PolyForm Noncommercial 1.0.0 (edge/LICENSE).

export const ALLELE_RE = /^(?:HLA-)?([A-Z]+[0-9]*)\*(\d{2,}(?::\d{2,}){0,3})([NLSCAQ]?)$/;
export const LEGACY_RE = /^(?:HLA-)?([A-Za-z]+[0-9]*)\*(\d{4,})([NLSCAQ]?)$/;
// Python \w is Unicode-aware; mirror it with \p{L}\p{N}_ under the u flag. A trailing
// lowercase g is the two-field "lg" notation (A*02:01g) — see imgt.ALLELE_TOKEN_RE. The
// leading boundary stops a match starting inside another word (KIR3DL1*001 → "DL1*001").
// The optional lowercase w in the locus is the legacy Cw* label (Cw*0702, Cw*07:02): without
// it a C-locus name in the old style never tokenised, so a fabricated Cw*9999 went unseen.
export const ALLELE_TOKEN_RE = /(?<![\p{L}\p{N}_])(?:HLA-)?[A-Z]+w?[0-9]*\*\d{2,}(?::\d{2,}){0,3}[NLSCAQGPg]?(?![\p{L}\p{N}_:])/gu;
// NMDP multiple allele codes (A*02:AB) and the XX code (A*02:XX) — imgt.MAC_TOKEN_RE.
export const MAC_TOKEN_RE = /(?<![\p{L}\p{N}_])(?:HLA-)?[A-Z]+w?[0-9]*\*\d{2,}:[A-Z]{2,5}(?![\p{L}\p{N}_:])/gu;
// KIR allele names (KIR2DL1*0010101, 3DL1*001): outside IPD-IMGT/HLA, reported as
// out_of_scope rather than checked — imgt.KIR_TOKEN_RE.
export const KIR_TOKEN_RE = /(?<![\p{L}\p{N}_])(?:KIR)?[23]D[LSP]\d[A-Z]?\*\d+(?::\d+)*(?![\p{L}\p{N}_:])/gu;
export const GROUP_RE = /^([A-Z]+[0-9]*)\*(\d{2,}(?::\d{2,}){0,2})([GP])$/;
// Reported-typing shorthands accepted as input — imgt.MAC_RE / XX_RE / LG_RE.
export const MAC_RE = /^(?:HLA-)?([A-Z]+[0-9]*)\*(\d{2,}):([A-Z]{2,5})$/;
export const XX_RE = /^(?:HLA-)?([A-Z]+[0-9]*)\*(\d{2,}):XX$/;
export const LG_RE = /^(?:HLA-)?([A-Z]+[0-9]*)\*(\d{2,}):(\d{2,})g$/;
const SHARD_RE = /^(?:HLA-)?([A-Za-z]+[0-9]*)\*(\d{2})/;

export const STATUS_HELP = {
  valid: "assigned in this release (or a valid lower-resolution prefix)",
  group: "a G/P group name in this release",
  deleted: "was assigned once, no longer current — see successor",
  fabricated_group: "shaped like a G/P group but no such group exists",
  hallucinated: "no such name in any release back to 1.05.0 — fabricated",
  mac_code: "an NMDP multiple allele code (reporting shorthand for an allele list) — not expanded or checked here",
  out_of_scope: "a KIR allele name (IPD-KIR) — a gene family outside IPD-IMGT/HLA, not checked here",
};

// imgt.strip_prefix(): names in the release files carry no 'HLA-'.
export function stripPrefix(name) {
  const n = name.trim();
  return n.startsWith("HLA-") ? n.slice(4) : n;
}
const CLS = { v: "valid", g: "group", d: "deleted" };

export const FRAMEWORKS = {
  "6/6": [["A", "antigen"], ["B", "antigen"], ["DRB1", "allele"]],
  "8/8": [["A", "allele"], ["B", "allele"], ["C", "allele"], ["DRB1", "allele"]],
  "10/10": [["A", "allele"], ["B", "allele"], ["C", "allele"], ["DRB1", "allele"], ["DQB1", "allele"]],
  "12/12": [["A", "allele"], ["B", "allele"], ["C", "allele"], ["DRB1", "allele"], ["DQB1", "allele"], ["DPB1", "allele"]],
  antigen: [["A", "antigen"], ["B", "antigen"], ["C", "antigen"], ["DRB1", "antigen"], ["DQB1", "antigen"]],
};
const NULL = "∅", UNCERTAIN = "?";
// rules.py serologic and slash-list match input (R1)
const SEROLOGY_INPUT_LOCI = ["A", "B", "C", "DRB1", "DQB1"];
const SER_PREFIX = { A: "A", B: "B", C: "C", CW: "C", DR: "DRB1", DQ: "DQB1" };
const SER_RE = /^(?:HLA-)?(A|B|CW|C|DR|DQ)([0-9]{1,2})$/i;
const SER_BARE_RE = /^[0-9]{1,2}$/;
const LIST_FIELDS_RE = /^[0-9]{2,}(?::[0-9]{2,}){0,3}[A-Za-z]?$/;

// -------------------------------------------------------------- lab toolkit
export const MAX_GL_CHARS = 100_000, MAX_GL_ALLELES = 5_000;
// nomenclature/hats.py: Table 5 of the 2026 WHO report (doi:10.1111/tan.70595), and the
// common DQ heterodimer names. Change both files together.
export const WHO_TABLE5_DQ = [
  "DQA01~DQ5", "DQA01~DQ6", "DQA02~DQ2", "DQA02~DQ9",
  "DQA03~DQ2", "DQA03~DQ4", "DQA03~DQ7", "DQA03~DQ8", "DQA03~DQ9",
  "DQA04~DQ4", "DQA04~DQ7", "DQA05~DQ2", "DQA05~DQ7", "DQA05~DQ9", "DQA06~DQ7",
];
export const DQ_COMMON_NAMES = [
  { name: "DQ2.5", antigen: "DQA05~DQ2" },
  { name: "DQ2.2", pair: ["DQA1*02:01", "DQB1*02:02"] },
  { name: "DQ8.1", pair: ["DQA1*03:01", "DQB1*03:02"] },
];
export const CROSSCHECK_KINDS = ["two_field", "g_group", "hats", "dq_heterodimer"];
export const MAX_CROSSCHECK_INPUT = 256, MAX_CROSSCHECK_CLAIM = 64;
const LOCUS_PREFIX_RE = /^(?:HLA-)?([A-Za-z]+[0-9]*)\*/;

export const PETERSDORF_RULE =
  "Petersdorf 2020 (Blood): for a single HLA-B mismatch, leader-matched when the " +
  "mismatched recipient and donor HLA-B alleles share the -21 M/T leader residue. " +
  "Decision support only; not a medical device.";
export const KIR_RULE =
  "Ligand-ligand model: a KIR ligand class (C1, C2, Bw4) present in one party and " +
  "absent in the other. Requires complete A, B and C typing. Decision support only; " +
  "not a medical device.";

const DRB1_FAMILY = {
  "15": "DRB5", "16": "DRB5",
  "03": "DRB3", "11": "DRB3", "12": "DRB3", "13": "DRB3", "14": "DRB3",
  "04": "DRB4", "07": "DRB4", "09": "DRB4",
  "01": "none", "08": "none", "10": "none",
};

export function canonicalLocus(key) {
  let k = String(key).trim();
  if (k.startsWith("HLA-")) k = k.slice(4);
  return k === "Cw" ? "C" : k;
}
function regexLocus(s) {
  const m = LOCUS_PREFIX_RE.exec(s);
  if (!m) return null;
  return m[1] === "Cw" ? "C" : m[1];
}
// normalize.name_parts()[0]: locus of an allele name, a prefix, or a G/P group name.
function localeOf(name) {
  const m = ALLELE_RE.exec(name) ?? GROUP_RE.exec(name);
  return m ? m[1] : null;
}
// normalize.name_parts()[1][0]: first field of an allele name or a G/P group name.
function firstFieldOf(name) {
  const m = ALLELE_RE.exec(name) ?? GROUP_RE.exec(name);
  return m ? m[2].split(":")[0] : null;
}
function issue(severity, locus, code, detail) {
  return { severity, locus, code, detail };
}
function setsEqual(a, b) {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

// count_gl_tokens(): every split allele slot, including empty ones from a
// doubled separator (the 5000-allele 422 and glstring unit metering).
export function countGlTokens(s) {
  let n = 0;
  for (const block of s.split("^"))
    for (const alt of block.split("|"))
      for (const geno of alt.split("+"))
        for (const hap of geno.split("~")) n += hap.split("/").length;
  return n;
}

export function shardOf(name) {
  const m = SHARD_RE.exec(name);
  return m ? `${m[1]}/${m[2]}` : null;
}
export function isLegacy(name) {
  const n = name.trim();
  return !n.includes(":") && LEGACY_RE.test(n);
}
export function legacyToColon(s) {
  const m = LEGACY_RE.exec(s.trim());
  if (!m) return null;
  const loc = m[1] === "Cw" ? "C" : m[1];
  const digits = m[2];
  if (digits.length % 2) return null;
  const parts = [];
  for (let i = 0; i < digits.length; i += 2) parts.push(digits.slice(i, i + 2));
  return `${loc}*${parts.join(":")}${m[3]}`;
}
// imgt.cw_to_c(): the legacy Cw locus label on a colon-style name, 'Cw*07:02' -> 'C*07:02'
// (accepted as a deprecated name, never produced); null for anything else.
export function cwToC(name) {
  const n = stripPrefix(name);
  return n.startsWith("Cw*") && n.includes(":") ? "C" + n.slice(2) : null;
}
function suffixOf(name) {
  if (name == null || isLegacy(name)) return null;
  const m = ALLELE_RE.exec(name.trim());
  return m ? m[3] : null;
}
// Standard field-count meanings (issue #102): what each resolution level does and does
// not distinguish. 4-field (full_sequence) is deliberately left out — optional, and no
// caller of resolutionOf() below asks for it, since only names with fewer than four
// fields carry the ambiguity this field exists to explain.
const RESOLUTION_LEVELS = {
  1: ["allele_group", "the allele group (first field) only; not protein, coding or non-coding differences"],
  2: ["protein", "protein sequence differences; not synonymous coding or non-coding differences"],
  3: ["coding_sequence", "synonymous coding differences; not intron/UTR differences"],
};
function resolutionOf(fields) {
  const r = RESOLUTION_LEVELS[fields];
  return r ? { fields, level: r[0], distinguishes: r[1] } : null;
}
// normalize.name_parts() field count, reported-shorthand-aware (legacy spellings, the old
// Cw label, two-field lg notation) so a caller gets the same number regardless of which
// era they typed in. null for anything that isn't a plain allele name (XX/MAC codes,
// G/P groups) — those are not what this field is for.
function fieldsOf(raw) {
  const t = stripPrefix(raw).trim();
  if (LG_RE.test(t)) return 2;
  const c = cwToC(t) ?? (isLegacy(t) ? legacyToColon(t) : t);
  const m = c ? ALLELE_RE.exec(c) : null;
  return m ? m[2].split(":").length : null;
}
const sortedUnique = (arr) => Array.from(new Set(arr)).sort();
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

export function createEngine({ loadShard, manifest }) {
  // shard -> Promise of its rows. The promise is cached, not the rows, so concurrent
  // requests in one isolate share a single fetch+parse of a cold shard; a failed load is
  // dropped so the next request retries it.
  const cache = new Map();
  function shardRows(sh) {
    let p = cache.get(sh);
    if (p === undefined) {
      p = Promise.resolve(loadShard(sh)).then((rows) => rows ?? {});
      p.catch(() => { if (cache.get(sh) === p) cache.delete(sh); });
      cache.set(sh, p);
    }
    return p;
  }
  async function lookup(name) {
    const sh = shardOf(name);
    if (!sh) return null;
    const rows = await shardRows(sh);
    return hasOwn(rows, name) ? rows[name] : null;
  }
  // Start the shard loads a set of reported names can need, all at once, so a cold
  // batch pays one round of fetches instead of one per shard in turn. Only a speed-up:
  // it covers the name itself and each shorthand's target, and whatever it misses is
  // loaded by lookup() as before. Never throws; lookup() surfaces a load failure.
  async function warm(names) {
    const shards = new Set();
    for (const raw of names) {
      const s = stripPrefix(String(raw).trim());
      const tc = cwToC(s);
      for (const k of [s, tc, s.endsWith("g") ? s.slice(0, -1) : null, isLegacy(s) ? legacyToColon(s) : null]) {
        const sh = k ? shardOf(k) : null;
        if (sh) shards.add(sh);
        const x = k ? XX_RE.exec(k) : null;
        const xs = x ? shardOf(`${x[1]}*${x[2]}`) : null;
        if (xs) shards.add(xs);
        const g = k ? LG_RE.exec(k) : null;
        const gs = g ? shardOf(`${g[1]}*${g[2]}:${g[3]}`) : null;
        if (gs) shards.add(gs);
      }
    }
    await Promise.allSettled([...shards].map(shardRows));
  }

  // normalize.resolve_name(): strip 'HLA-' -> Cw -> MAC -> XX -> lg -> row (allele, prefix,
  // deleted, G/P group) -> legacy -> nonexistent. A row's rn/rf were computed by
  // resolve_name() on that exact key, so any hit is final. The shorthand conversions
  // return the row of the name they stand for plus the flag resolve_name() adds; a
  // colon-less legacy name (A*0201) is the colon form resolved the same way, so one whose
  // colon form was itself deleted follows that successor. A pre-2010 rollover name (A*9201,
  // whose 2010 name is A*02:101, not A*92:01) always has a row — every name in the release
  // history is exported — carrying the resolution resolve_name() made through
  // imgt.rollover_of(); the mechanical legacyToColon() fallback below is only reached by a
  // legacy spelling no release ever used, which cannot be a rollover.
  function shorthand(s) {
    const c = cwToC(s);
    if (c !== null) return { kind: "deprecated_name", cand: c };
    if (MAC_RE.test(s) && !XX_RE.test(s)) return { kind: "mac_code", cand: null };
    let m = XX_RE.exec(s);
    if (m) return { kind: "xx_code", cand: `${m[1]}*${m[2]}` };
    m = LG_RE.exec(s);
    if (m) return { kind: "lg_notation", cand: `${m[1]}*${m[2]}:${m[3]}` };
    return null;
  }
  async function resolveName(reported) {
    const s = stripPrefix(reported);
    const sh = shorthand(s);
    if (sh) {                    // the name the shorthand stands for, resolved like any reported name
      if (!sh.cand) return [null, ["mac_code"], null];
      const [rn, rf, crow] = await resolveName(sh.cand);
      return [rn, sortedUnique([sh.kind, ...rf]), crow];
    }
    const row = await lookup(s);
    if (row) return [row.rn ?? null, row.rf ?? [], row];
    if (isLegacy(s)) {
      const cand = legacyToColon(s);
      if (cand === null) return [null, ["deprecated_name", "nonexistent_allele"], null];
      const [rn, rf, crow] = await resolveName(cand);
      return [rn, sortedUnique(["deprecated_name", ...rf]), crow];
    }
    return [null, ["nonexistent_allele"], null];
  }

  // normalize.normalize(): {allele_2field, g_group, flags[]}
  async function normalizeOne(reported) {
    const s = stripPrefix(reported);
    const sh = shorthand(s);
    if (sh) {
      if (!sh.cand) return { allele_2field: "UNRESOLVABLE", g_group: "UNRESOLVABLE", flags: ["mac_code"] };
      const n = await normalizeOne(sh.cand);
      return { ...n, flags: sortedUnique([sh.kind, ...n.flags]) };
    }
    const row = await lookup(s);
    if (row) return { allele_2field: row.n2, g_group: row.ng, flags: row.nf ?? [] };
    if (isLegacy(s)) {
      const cand = legacyToColon(s);
      if (cand === null) return { allele_2field: "UNRESOLVABLE", g_group: "UNRESOLVABLE", flags: ["deprecated_name", "nonexistent_allele"] };
      const n = await normalizeOne(cand);
      return { ...n, flags: sortedUnique(["deprecated_name", ...n.flags]) };
    }
    return { allele_2field: "UNRESOLVABLE", g_group: "UNRESOLVABLE", flags: ["nonexistent_allele"] };
  }

  // normalize.format_candidates() / lenient_form(): typing inputs (normalize batch, typing
  // check, compat, match) also accept a formatting variant of a name that does not resolve as
  // written (a*02:01, A*02 :01, DRB1 04:01, A0201, cw*07:02), read as the cleaned name with
  // format_variant. A name that resolves as written never changes; GL strings, verify,
  // crosscheck and reduce stay strict.
  function formatCandidates(reported) {
    let t = String(reported).trim();
    if (t.startsWith("HLA-")) t = t.slice(4);
    const plain = t;
    if (t.slice(0, 4).toLowerCase() === "hla-") t = t.slice(4);
    if (/\s/.test(t)) {
      if (!t.includes("*") && /^[A-Za-z]+[0-9]*\s+\d/.test(t)) t = t.replace(/^([A-Za-z]+[0-9]*)\s+/, "$1*");
      t = t.replace(/\s+/g, "");
    }
    if (!t.includes("*")) {
      const m = /^([A-Za-z]+[0-9]?)(\d{4,})([NLSCAQnlscaq]?)$/.exec(t);
      if (m) t = `${m[1]}*${m[2]}${m[3]}`;
    }
    const lg = t.endsWith("g");
    let upper = (lg ? t.slice(0, -1) : t).toUpperCase();
    if (upper.startsWith("CW*")) upper = "Cw" + upper.slice(2);
    const out = [];
    for (const c of lg ? [upper + "g", upper + "G"] : [upper]) if (c !== plain && !out.includes(c)) out.push(c);
    return out;
  }
  async function lenientForm(reported) {
    const [name, flags] = await resolveName(reported);
    if (name != null || flags.includes("mac_code")) return [reported, false];
    for (const cand of formatCandidates(reported)) {
      if ((await resolveName(cand))[0] != null) return [cand, true];
    }
    return [reported, false];
  }
  async function resolveLenient(reported) {
    const [form, fv] = await lenientForm(reported);
    const [rn, rf, row] = await resolveName(form);
    return [rn, fv ? sortedUnique([...rf, "format_variant"]) : rf, row];
  }
  async function normalizeLenient(reported) {
    const [form, fv] = await lenientForm(reported);
    const n = await normalizeOne(form);
    return fv ? { ...n, flags: sortedUnique([...n.flags, "format_variant"]) } : n;
  }

  // rules.antigen_of()
  async function antigenOf(reported) {
    const [, , row] = await resolveLenient(reported);
    return row ? row.ag : UNCERTAIN;
  }

  // ---------------------------------------------------------------- /v1/verify
  // imgt.classify_tokens() + app.verify(): allele-shaped tokens, then MAC/XX-shaped ones,
  // then KIR-shaped ones (surfaced as out_of_scope, never looked up).
  //
  // imgt._classify_allele_token(): lg -> Cw*07:02 (the C name) -> own row (allele, prefix,
  // group, Deleted_alleles.txt) -> fabricated group -> legacy spelling (A*0201: the row of
  // its colon form, flagged deprecated_name) -> historical name -> hallucinated. A legacy
  // name's own row is only a historical one (s=d without dl); its current form answers
  // for it, the way resolve_name() reads it, so a 1990s report is valid, not fabricated.
  async function classifyAlleleToken(t) {
    if (t.endsWith("g")) {         // lg notation: classified by the two-field name it abbreviates
      const row = await lookup(t.slice(0, -1));
      return { row, status: row && row.s === "v" ? "valid" : "hallucinated", flag: "lg_notation" };
    }
    const c = cwToC(t);
    if (c !== null) {
      const row = await lookup(c);
      return { row, status: row ? CLS[row.s] : (GROUP_RE.test(c) ? "fabricated_group" : "hallucinated"), flag: "deprecated_name" };
    }
    const own = await lookup(t);
    if (own && (own.s !== "d" || own.dl || !isLegacy(t))) return { row: own, status: CLS[own.s], flag: null };
    if (!own && GROUP_RE.test(t)) return { row: null, status: "fabricated_group", flag: null };
    const cand = isLegacy(t) ? legacyToColon(t) : null;
    const crow = cand ? await lookup(cand) : null;
    if (crow) return { row: crow, status: CLS[crow.s], flag: "deprecated_name", successor: own?.succ ?? crow.succ };
    if (own) return { row: own, status: "deleted", flag: null };   // a historical name with no current form
    return { row: null, status: "hallucinated", flag: null };
  }
  async function verify(text) {
    const toks = new Set(text.match(ALLELE_TOKEN_RE) ?? []);
    const macToks = new Set(text.match(MAC_TOKEN_RE) ?? []);
    const kirToks = new Set(text.match(KIR_TOKEN_RE) ?? []);
    const seen = { valid: [], deleted: [], group: [], fabricated_group: [], hallucinated: [], mac_code: [], out_of_scope: [] };
    await warm([...toks, ...macToks]);
    const rowsByTok = new Map();   // token -> {row, flag, successor?}: the row that answers for it
    for (const tok of toks) {
      const t = stripPrefix(tok);
      const r = await classifyAlleleToken(t);
      seen[r.status].push(t);
      rowsByTok.set(t, r);
    }
    for (const tok of macToks) {
      const t = stripPrefix(tok);
      const tc = cwToC(t);         // Cw*07:XX / Cw*07:AB: the C-locus code it stands for
      const m = XX_RE.exec(tc ?? t);
      if (m) {                     // XX code: the first-field prefix
        const row = await lookup(`${m[1]}*${m[2]}`);
        const status = row && row.s === "v" ? "valid" : "hallucinated";
        seen[status].push(t);
        rowsByTok.set(t, { row, flag: "xx_code", extraFlag: tc !== null ? "deprecated_name" : null });
      } else {
        seen.mac_code.push(t);
        rowsByTok.set(t, { row: null, flag: null });
      }
    }
    for (const t of kirToks) {
      seen.out_of_scope.push(t);
      rowsByTok.set(t, { row: null, flag: null });
    }
    for (const k in seen) seen[k].sort();
    const tokens = [];
    for (const status of Object.keys(seen)) {
      for (const t of seen[status]) {
        const out = { token: t, status, note: STATUS_HELP[status] };
        const { row, flag, extraFlag, successor } = rowsByTok.get(t);
        if (status === "deleted") {
          const succ = successor ?? row?.succ;
          if (succ) out.successor = succ;
        }
        if ((status === "valid" || status === "deleted") && row.n2 !== "UNRESOLVABLE") {
          out.current_2field = row.n2;
          out.g_group = row.ng;
          const added = [flag, extraFlag].filter((f) => f != null);
          const flags = added.length ? sortedUnique([...added, ...(row.nf ?? [])]) : (row.nf ?? []);
          if (flags.length) out.flags = flags;
        }
        if (status === "valid") {
          const fields = fieldsOf(t);
          if (fields != null && fields < 4) out.resolution = resolutionOf(fields);
        }
        tokens.push(out);
      }
    }
    tokens.sort((a, b) => (a.token < b.token ? -1 : a.token > b.token ? 1 : 0));
    const counts = {};
    for (const k in seen) counts[k] = seen[k].length;
    return {
      release: manifest.release, tokens, counts,
      clean: counts.hallucinated === 0 && counts.fabricated_group === 0 && counts.deleted === 0,
      attribution: manifest.attribution,
    };
  }

  // ------------------------------------------------------------- /v1/normalize
  async function normalizeBatch(typings) {
    await warm(typings);
    const rows = [];
    for (const s of typings) {
      const [name] = await resolveLenient(s);
      const n = await normalizeLenient(s);
      rows.push({ reported: s, current_name: name ?? "UNRESOLVABLE", allele_2field: n.allele_2field,
        g_group: n.g_group, flags: n.flags });
    }
    return { release: manifest.release, rows, attribution: manifest.attribution };
  }

  // --------------------------------------------------------- /v1/allele/{name}
  // app._reported_form(): the shorthands /v1/normalize accepts, Cw -> MAC -> XX -> lg -> legacy.
  // The legacy Cw locus label (Cw*07:02, Cw*07:XX) adds deprecated_name to whatever the C name is.
  function reportedForm(bare) {
    const c = cwToC(bare);
    if (c !== null) {
      const inner = reportedForm(c);
      if (inner && inner.forms.length === 1 && inner.forms[0] === "mac_code") return inner;
      return { forms: ["deprecated_name", ...(inner ? inner.forms : [])], standsFor: inner ? inner.standsFor : c };
    }
    const sh = shorthand(bare);
    if (sh) return { forms: [sh.kind], standsFor: sh.cand };
    if (isLegacy(bare)) return { forms: ["deprecated_name"], standsFor: legacyToColon(bare) };
    return null;
  }
  // app.allele(): a shorthand answers with the facts of the name it stands for, plus the
  // flag and `resolves_to`, so nothing is converted silently.
  async function allele(rawName) {
    const name = rawName.trim();
    const bare = stripPrefix(name);
    const rf = reportedForm(bare);
    if (rf && rf.forms.length === 1 && rf.forms[0] === "mac_code")
      return { status: 200, body: { release: manifest.release, name, status: "mac_code",
        note: STATUS_HELP.mac_code, flags: ["mac_code"], attribution: manifest.attribution } };
    if (rf) {
      if (!rf.standsFor)
        return { status: 404, body: { detail: `'${name}' is not assigned in release ${manifest.release}` } };
      const inner = await alleleFacts(rf.standsFor, rf.standsFor);
      if (inner.status !== 200)
        return { status: 404, body: { detail:
          `'${name}' stands for '${rf.standsFor}', which is not assigned in release ${manifest.release}` } };
      return { status: 200, body: { ...inner.body, name, resolves_to: rf.standsFor, flags: rf.forms } };
    }
    return alleleFacts(name, name);
  }
  async function alleleFacts(key, name) {
    const row = await lookup(key);
    const base = { release: manifest.release, name };
    if (row?.dl)
      return { status: 200, body: { ...base, status: "deleted", successor: row.succ ?? null, attribution: manifest.attribution } };
    if (row?.s === "g") {
      const out = { ...base, status: "group", group_type: name.endsWith("G") ? "G" : "P",
        members_count: row.mc ?? 0, members_sample: row.ms ?? [], attribution: manifest.attribution };
      if (row.hs !== undefined) out.hats = row.hs;
      if (row.lg !== undefined) out.ligands = row.lg;
      return { status: 200, body: out };
    }
    if (row?.ex) {
      const out = { ...base, status: "assigned", attribution: manifest.attribution,
        g_group: row.g ?? null, p_group: row.p ?? null, first_release: row.fr ?? null, confirmed: !!row.c };
      if (row.se !== undefined) out.serology = row.se;
      if (suffixOf(name) === "N") out.null_allele = true;
      if (row.hs !== undefined) out.hats = row.hs;
      if (row.lg !== undefined) out.ligands = row.lg;
      return { status: 200, body: out };
    }
    if (row?.s === "v") {
      const out = { ...base, status: "valid_prefix", attribution: manifest.attribution,
        members_count: row.mc ?? 0, members_sample: row.ms ?? [] };
      const fields = fieldsOf(name);
      const resolution = fields != null ? resolutionOf(fields) : null;
      if (resolution) out.resolution = resolution;
      if (row.hs !== undefined) out.hats = row.hs;
      if (row.lg !== undefined) out.ligands = row.lg;
      return { status: 200, body: out };
    }
    return { status: 404, body: { detail: `'${name}' is not assigned in release ${manifest.release}` } };
  }

  // --------------------------------------------------------- lab toolkit §2
  async function antigenFor(reported) {
    const raw = await antigenOf(reported);
    return raw === NULL ? "null" : raw === UNCERTAIN ? "uncertain" : raw;
  }

  // ----------------------------------------------- /v1/typing/check (§3)
  async function checkOneString(s) {
    const [name, flags] = await resolveLenient(s);
    const n = await normalizeLenient(s);
    const status = name == null ? "unresolvable" : flags.includes("deprecated_name") ? "renamed" : "ok";
    const current_name = name ?? "UNRESOLVABLE";
    const row = {
      reported: s, status, current_name,
      allele_2field: n.allele_2field, g_group: n.g_group, flags: n.flags,
      antigen: await antigenFor(s),
    };
    if (name != null) {
      const nrow = await lookup(name);
      if (nrow && nrow.lg !== undefined) row.ligands = nrow.lg;
    }
    return row;
  }

  function rowsForCanon(typing, rowLookup, canonicalLookup, canon) {
    const rows = [];
    for (const key of Object.keys(typing)) if (canonicalLookup[key] === canon) rows.push(...rowLookup[key]);
    return rows;
  }
  function leaderSlot(row) {
    const ligs = row.ligands;
    if (!ligs) return "?";
    const v = ligs.leader_21;
    return v === "M" || v === "T" ? v : "?";
  }
  function cSlot(row) {
    const ligs = row.ligands;
    if (!ligs) return "?";
    const kl = ligs.kir_ligand;
    if (kl === "C1" || kl === "C2") return kl;
    if (ligs.expressed === false) return "none";
    return "?";
  }
  function buildProfile(typing, rowLookup, canonicalLookup) {
    const keys = Object.keys(typing);
    const has = {};
    for (const c of ["A", "B", "C"]) has[c] = keys.some((k) => canonicalLookup[k] === c);
    const rowsByCanon = {};
    for (const c of ["A", "B", "C"]) rowsByCanon[c] = rowsForCanon(typing, rowLookup, canonicalLookup, c);

    let bLeaderGenotype = null;
    if (has.B) {
      const slots = rowsByCanon.B.slice(0, 2).map(leaderSlot);
      while (slots.length < 2) slots.push("?");
      const order = { M: 0, T: 1, "?": 2 };
      slots.sort((a, b) => order[a] - order[b]);
      bLeaderGenotype = slots.join("/");
    }
    let cKirGenotype = null;
    if (has.C) {
      const slots = rowsByCanon.C.slice(0, 2).map(cSlot);
      while (slots.length < 2) slots.push("?");
      const order = { C1: 0, C2: 1, none: 2, "?": 3 };
      slots.sort((a, b) => order[a] - order[b]);
      cKirGenotype = slots.join("/");
    }
    const kirSet = new Set(["C1", "C2", "Bw4", "Bw4-80I", "Bw4-80T"]);
    const present = new Set();
    for (const c of ["A", "B", "C"])
      for (const r of rowsByCanon[c]) {
        const ligs = r.ligands;
        if (ligs && kirSet.has(ligs.kir_ligand)) present.add(ligs.kir_ligand);
      }
    const kirLigandsPresent = Array.from(present).sort();

    let complete = has.A && has.B && has.C;
    outer: if (complete) {
      for (const c of ["A", "B", "C"]) {
        const rs = rowsByCanon[c];
        if (rs.length !== 2) { complete = false; break outer; }
        for (const r of rs) {
          const ligs = r.ligands;
          if (!ligs || ligs.kir_ligand === "unknown" || ligs.kir_ligand === "ambiguous") { complete = false; break outer; }
        }
      }
    }
    return {
      b_leader_genotype: bLeaderGenotype,
      c_kir_ligand_genotype: cKirGenotype,
      kir_ligands_present: kirLigandsPresent,
      kir_ligand_status: complete ? "complete" : "incomplete",
    };
  }

  function drb1Family(row) {
    if (row.current_name === "UNRESOLVABLE") return "unknown";
    const firstField = firstFieldOf(row.current_name);
    if (firstField == null) return "unknown";
    return DRB1_FAMILY[firstField] ?? "unknown";
  }
  function buildDrb345(typing, rowLookup, canonicalLookup, issues) {
    const keys = Object.keys(typing);
    if (!keys.some((k) => canonicalLookup[k] === "DRB1")) return null;
    const drb1Rows = rowsForCanon(typing, rowLookup, canonicalLookup, "DRB1");
    const families = drb1Rows.map(drb1Family);
    const expectedSet = new Set(families.filter((f) => f === "DRB3" || f === "DRB4" || f === "DRB5"));
    const expected = Array.from(expectedSet).sort();
    const determinate = drb1Rows.length === 2 && families.every((f) => f !== "unknown");

    const reportedSet = new Set();
    for (const L of ["DRB3", "DRB4", "DRB5"]) {
      const rs = rowsForCanon(typing, rowLookup, canonicalLookup, L);
      if (rs.some((r) => r.status !== "unresolvable")) reportedSet.add(L);
    }
    const reported = Array.from(reportedSet).sort();

    const allLoci = Array.from(new Set([...expected, ...reportedSet])).sort();
    for (const L of allLoci) {
      if (determinate && reportedSet.has(L) && !expectedSet.has(L))
        issues.push(issue("warning", L, "drb345_unexpected", `${L} reported but neither DRB1 allele is normally carried with ${L}`));
      if (expectedSet.has(L) && !reportedSet.has(L)) {
        const names = drb1Rows.filter((r, i) => families[i] === L).map((r) => r.current_name).join(", ");
        issues.push(issue("info", L, "drb345_not_reported", `${L} is normally carried with ${names} but was not reported`));
      }
    }
    return { expected, reported, determinate };
  }

  async function check(typing) {
    const release = manifest.release;
    const lociOut = {};
    const rowLookup = {};
    const canonicalLookup = {};
    const issues = [];

    for (const key of Object.keys(typing)) {
      const canon = canonicalLocus(key);
      canonicalLookup[key] = canon;
      const rows = [];
      for (const s of typing[key]) {
        const row = await checkOneString(s);
        rows.push(row);

        const name = row.current_name === "UNRESOLVABLE" ? null : row.current_name;
        const stringLocus = name != null ? localeOf(name) : regexLocus(s.trim());

        if (row.status === "unresolvable" && row.flags.includes("mac_code"))
          issues.push(issue("error", key, "mac_code",
            `'${s}' is an NMDP multiple allele code; this service does not expand MAC codes — report the allele list it stands for`));
        else if (row.status === "unresolvable")
          issues.push(issue("error", key, "unresolvable", `'${s}' is not a name in release ${release}`));
        if (row.status === "renamed")
          issues.push(issue("warning", key, "deprecated_name", `'${s}' is an outdated name; current name is ${row.current_name}`));
        if (name != null && row.flags.includes("format_variant"))
          issues.push(issue("warning", key, "format_variant", `'${s}' is not written in standard form; read as ${row.current_name}`));
        if (stringLocus != null && stringLocus !== canon)
          issues.push(issue("error", key, "locus_mismatch", `${s} is a ${stringLocus} allele listed under ${key}`));
        if (row.flags.includes("null_allele"))
          issues.push(issue("warning", key, "null_allele", `${row.current_name} is a null allele (not expressed)`));
      }
      lociOut[key] = rows;
      rowLookup[key] = rows;

      if (rows.length > 2)
        issues.push(issue("warning", key, "too_many_alleles", `${rows.length} alleles listed; a genotype has at most 2 per locus`));
      if (rows.length === 1)
        issues.push(issue("info", key, "single_allele", "one allele listed: homozygous or incomplete typing"));
      if (rows.length === 2 && rows[0].allele_2field === rows[1].allele_2field && rows[0].allele_2field !== "UNRESOLVABLE")
        issues.push(issue("info", key, "homozygous", `both alleles are ${rows[0].allele_2field}`));
    }

    const profile = buildProfile(typing, rowLookup, canonicalLookup);
    const drb345 = buildDrb345(typing, rowLookup, canonicalLookup, issues);

    const counts = { error: 0, warning: 0, info: 0 };
    for (const iss of issues) counts[iss.severity]++;
    const valid = counts.error === 0;

    const response = { release, valid, loci: lociOut, issues, counts, profile, drb345, attribution: manifest.attribution };
    return [response, rowLookup, canonicalLookup];
  }

  async function checkTyping(typing) {
    return (await check(typing))[0];
  }

  // -------------------------------------------------------------- /v1/compat (§4)
  function multisetMatch(recRows, donRows) {
    const donPool = donRows.map((r) => r.allele_2field);
    const donUnmatched = [...donRows];
    const recUnmatched = [];
    let matched = 0;
    for (const r of recRows) {
      const v = r.allele_2field;
      const idx = donPool.indexOf(v);
      if (idx >= 0) { donPool.splice(idx, 1); donUnmatched.splice(idx, 1); matched += 1; }
      else recUnmatched.push(r);
    }
    return { matched, recUnmatched, donUnmatched };
  }
  function buildBLeader(recResp, donResp, recRowsB, donRowsB) {
    let bMismatches = null, leaderMatch = null;
    if (recRowsB.length >= 1 && recRowsB.length <= 2 && donRowsB.length >= 1 && donRowsB.length <= 2 &&
        recRowsB.every((r) => r.allele_2field !== "UNRESOLVABLE") && donRowsB.every((r) => r.allele_2field !== "UNRESOLVABLE")) {
      const { matched, recUnmatched, donUnmatched } = multisetMatch(recRowsB, donRowsB);
      const slots = Math.max(recRowsB.length, donRowsB.length);
      bMismatches = slots - matched;
      if (bMismatches === 1 && recRowsB.length === 2 && donRowsB.length === 2 && recUnmatched.length === 1 && donUnmatched.length === 1) {
        const rLeader = recUnmatched[0].ligands?.leader_21;
        const dLeader = donUnmatched[0].ligands?.leader_21;
        if ((rLeader === "M" || rLeader === "T") && (dLeader === "M" || dLeader === "T")) leaderMatch = rLeader === dLeader;
      }
    }
    return {
      recipient: recResp.profile.b_leader_genotype,
      donor: donResp.profile.b_leader_genotype,
      b_mismatches: bMismatches,
      leader_match: leaderMatch,
      rule: PETERSDORF_RULE,
    };
  }
  function kirClass(v) {
    return v.startsWith("Bw4") ? "Bw4" : v;
  }
  function buildKirLigands(recResp, donResp) {
    const recClasses = sortedUnique(recResp.profile.kir_ligands_present.map(kirClass));
    const donClasses = sortedUnique(donResp.profile.kir_ligands_present.map(kirClass));
    const missingInRecipient = sortedUnique(donClasses.filter((c) => !recClasses.includes(c)));
    const missingInDonor = sortedUnique(recClasses.filter((c) => !donClasses.includes(c)));
    const status = recResp.profile.kir_ligand_status === "complete" && donResp.profile.kir_ligand_status === "complete" ? "complete" : "incomplete";
    return { recipient: recClasses, donor: donClasses, missing_in_recipient: missingInRecipient, missing_in_donor: missingInDonor, status, rule: KIR_RULE };
  }
  async function compat(recipient, donor) {
    const [recResp, recRows, recCanon] = await check(recipient);
    const [donResp, donRows, donCanon] = await check(donor);
    const recRowsB = rowsForCanon(recipient, recRows, recCanon, "B");
    const donRowsB = rowsForCanon(donor, donRows, donCanon, "B");
    return {
      release: manifest.release,
      b_leader: buildBLeader(recResp, donResp, recRowsB, donRowsB),
      kir_ligands: buildKirLigands(recResp, donResp),
      recipient_valid: recResp.valid,
      donor_valid: donResp.valid,
      issues: { recipient: recResp.issues, donor: donResp.issues },
      attribution: manifest.attribution,
    };
  }

  // ------------------------------------------------------------- /v1/glstring (§5)
  async function isGroupName(base) {
    const row = await lookup(base);
    return row?.s === "g";
  }
  async function processToken(release, rawTok, issues, allelesByText, orderList) {
    const t = rawTok.trim();
    const base = t.startsWith("HLA-") ? t.slice(4) : t;
    let status, currentName, locus, flags = [];

    if ([...t].some((c) => /\s/.test(c))) {
      status = "unresolvable";
      currentName = null;
      locus = regexLocus(base);
      issues.push({ severity: "error", code: "whitespace_in_name", detail: `'${t}' contains whitespace` });
    } else if (await isGroupName(base)) {
      status = "group";
      currentName = base;
      locus = base.split("*")[0];
    } else {
      const [name, fl] = await resolveName(base);
      flags = fl;
      if (name == null) { status = "unresolvable"; currentName = null; locus = regexLocus(base); }
      else if (flags.includes("deprecated_name")) { status = "renamed"; currentName = name; locus = localeOf(name); }
      else { status = "valid"; currentName = name; locus = localeOf(name); }
    }

    if (status === "unresolvable" && flags.includes("mac_code"))
      issues.push({ severity: "error", code: "mac_code",
        detail: `'${t}' is an NMDP multiple allele code; this service does not expand MAC codes — write the allele list it stands for` });
    else if (status === "unresolvable")
      issues.push({ severity: "error", code: "unresolvable_allele", detail: `'${t}' is not a name in release ${release}` });
    else if (status === "renamed")
      issues.push({ severity: "warning", code: "renamed_allele", detail: `'${t}' is outdated; current name is ${currentName}` });

    const norm = status === "renamed" ? (t.startsWith("HLA-") ? "HLA-" : "") + currentName : t;

    const entry = { token: t, status, current_name: currentName, locus };
    if (!hasOwn(allelesByText, t)) { allelesByText[t] = entry; orderList.push(t); }
    return { t, locus, norm };
  }
  async function parseList(release, rawText, issues, allelesByText, orderList) {
    const pieces = rawText.split("/");
    const normPieces = [];
    const loci = new Set();
    for (const piece of pieces) {
      const t = piece.trim();
      if (t === "") {
        issues.push({ severity: "error", code: "empty_element", detail: `empty element in '${rawText}'` });
        normPieces.push("");
        continue;
      }
      const tok = await processToken(release, piece, issues, allelesByText, orderList);
      normPieces.push(tok.norm);
      if (tok.locus != null) loci.add(tok.locus);
    }
    const normText = normPieces.join("/");
    if (loci.size > 1)
      issues.push({ severity: "error", code: "mixed_locus_allele_list", detail: `'${rawText}' mixes loci ${Array.from(loci).sort().join(", ")}` });
    return { norm: normText, loci };
  }
  async function parseHaplotype(release, rawText, issues, allelesByText, orderList) {
    const pieces = rawText.split("~");
    const lists = [];
    for (const p of pieces) lists.push(await parseList(release, p, issues, allelesByText, orderList));
    const normText = lists.map((l) => l.norm).join("~");
    const counts = {};
    for (const l of lists) for (const lo of l.loci) counts[lo] = (counts[lo] || 0) + 1;
    const loci = new Set(Object.keys(counts));
    const repeated = Object.keys(counts).filter((lo) => counts[lo] > 1).sort();
    if (repeated.length)
      issues.push({ severity: "error", code: "haplotype_repeats_locus", detail: `'${rawText}' repeats locus ${repeated[0]}` });
    return { norm: normText, loci };
  }
  async function parseGenotype(release, rawText, issues, allelesByText, orderList) {
    const pieces = rawText.split("+");
    const haps = [];
    for (const p of pieces) haps.push(await parseHaplotype(release, p, issues, allelesByText, orderList));
    const normText = haps.map((h) => h.norm).join("+");
    const loci = new Set();
    for (const h of haps) for (const lo of h.loci) loci.add(lo);
    if (haps.length > 2)
      issues.push({ severity: "warning", code: "more_than_two_haplotypes", detail: `'${rawText}' has ${haps.length} haplotypes` });
    const hapLociSets = haps.map((h) => h.loci);
    if (hapLociSets.length > 1 && hapLociSets.slice(1).some((s) => !setsEqual(s, hapLociSets[0])))
      issues.push({ severity: "error", code: "genotype_loci_differ", detail: `'${rawText}' pairs different loci` });
    return { norm: normText, loci };
  }
  async function parseBlock(release, rawText, issues, allelesByText, orderList) {
    const pieces = rawText.split("|");
    const genos = [];
    for (const p of pieces) genos.push(await parseGenotype(release, p, issues, allelesByText, orderList));
    const normText = genos.map((g) => g.norm).join("|");
    const loci = new Set();
    for (const g of genos) for (const lo of g.loci) loci.add(lo);
    const genoLociSets = genos.map((g) => g.loci);
    if (genoLociSets.length > 1 && genoLociSets.slice(1).some((s) => !setsEqual(s, genoLociSets[0])))
      issues.push({ severity: "warning", code: "genotype_list_loci_differ", detail: `'${rawText}' lists genotypes over different loci` });
    return { norm: normText, loci };
  }
  async function glString(gl) {
    const s = gl.trim();
    const release = manifest.release;
    const issues = [];
    const allelesByText = {};
    const orderList = [];

    const blocksRaw = s.split("^");
    const blocks = [];
    for (const p of blocksRaw) blocks.push(await parseBlock(release, p, issues, allelesByText, orderList));
    const normText = blocks.map((b) => b.norm).join("^");

    const blockCounts = {};
    for (const b of blocks) for (const lo of b.loci) blockCounts[lo] = (blockCounts[lo] || 0) + 1;
    for (const lo of Object.keys(blockCounts).filter((lo) => blockCounts[lo] > 1).sort())
      issues.push({ severity: "warning", code: "locus_repeated_across_blocks", detail: `locus ${lo} appears in more than one ^ block` });

    const counts = { error: 0, warning: 0 };
    for (const iss of issues) counts[iss.severity]++;
    const valid = counts.error === 0;

    const lociOut = sortedUnique(Object.values(allelesByText).map((e) => e.locus).filter((l) => l != null));
    const allelesOut = orderList.map((t) => allelesByText[t]);

    const out = {
      release, valid, normalized_gl: normText, changed: normText !== s,
      loci: lociOut, alleles: allelesOut, issues, counts,
    };
    const dq = await dqHeterodimers(s, allelesByText);
    if (dq.length) out.dq_heterodimers = dq;
    out.attribution = manifest.attribution;
    return out;
  }

  // ------------------------------------------ DQ heterodimers (nomenclature/hats.py)
  // hats.dq_heterodimers(): one cis entry per haplotype with exactly one DQA1 list and one
  // DQB1 list whose names all resolve, plus two trans entries for a genotype of two such.
  async function hatsOf(name) {
    const row = await lookup(stripPrefix(name));
    return row?.hs ?? [];
  }
  async function dqChain(entries) {
    const hats = new Set(), twoField = [], unmapped = [];
    for (const e of entries) {
      const hs = await hatsOf(e.current_name);
      if (hs.length) for (const h of hs) hats.add(h);
      else unmapped.push(e.token);
      twoField.push((await normalizeOne(e.current_name)).allele_2field);
    }
    return { hats: Array.from(hats).sort(), twoField, unmapped };
  }
  function dqCommonNames(antigens, dqa2f, dqb2f) {
    const names = [];
    for (const alias of DQ_COMMON_NAMES) {
      if (alias.antigen !== undefined) {
        if (antigens.length === 1 && antigens[0] === alias.antigen) names.push(alias.name);
      } else {
        const [a, b] = alias.pair;
        if (dqa2f.length && dqb2f.length && dqa2f.every((x) => x === a) && dqb2f.every((x) => x === b))
          names.push(alias.name);
      }
    }
    return names;
  }
  async function dqEntry(phase, dqa, dqb) {
    const a = await dqChain(dqa.entries), b = await dqChain(dqb.entries);
    const antigens = [];
    for (const x of a.hats) for (const y of b.hats) antigens.push(`${x}~${y}`);
    antigens.sort();
    const out = { phase, dqa1: dqa.text, dqb1: dqb.text, antigens,
      who_table5: antigens.filter((g) => WHO_TABLE5_DQ.includes(g)),
      names: dqCommonNames(antigens, a.twoField, b.twoField) };
    const unmapped = [...a.unmapped, ...b.unmapped];
    if (unmapped.length) out.unmapped = unmapped;
    return out;
  }
  function dqSide(hapText, allelesByText) {
    const sides = { DQA1: [], DQB1: [] };
    for (const lst of hapText.split("~")) {
      const toks = lst.split("/").map((p) => p.trim());
      const entries = toks.map((t) => (hasOwn(allelesByText, t) ? allelesByText[t] : undefined));
      if (toks.some((t, i) => t === "" || entries[i] === undefined || entries[i].current_name == null)) continue;
      const loci = new Set(entries.map((e) => e.locus));
      if (loci.size === 1) {
        const locus = [...loci][0];
        if (hasOwn(sides, locus)) sides[locus].push({ text: lst.trim(), entries });
      }
    }
    if (sides.DQA1.length === 1 && sides.DQB1.length === 1) return { dqa: sides.DQA1[0], dqb: sides.DQB1[0] };
    return null;
  }
  async function dqHeterodimers(s, allelesByText) {
    const out = [];
    for (const block of s.split("^")) {
      for (const genotype of block.split("|")) {
        const haps = genotype.split("+").map((h) => dqSide(h, allelesByText));
        for (const h of haps) if (h) out.push(await dqEntry("cis", h.dqa, h.dqb));
        if (haps.length === 2 && haps[0] && haps[1]) {
          const [h0, h1] = haps;
          out.push(await dqEntry("trans", h0.dqa, h1.dqb));
          out.push(await dqEntry("trans", h1.dqa, h0.dqb));
        }
      }
    }
    return out;
  }

  // ------------------------------------------------------------- /v1/crosscheck
  // service/crosscheck.py: another tool's results, one verdict each.
  async function crosscheckExpected(kind, inp) {
    if (kind === "two_field" || kind === "g_group") {
      const n = await normalizeOne(inp);
      const v = kind === "two_field" ? n.allele_2field : n.g_group;
      return v === "UNRESOLVABLE" ? null : v;
    }
    if (kind === "hats") {
      const [name] = await resolveName(inp);
      const hs = name ? await hatsOf(name) : [];
      return hs.length ? hs : null;
    }
    const g = await glString(inp);
    const set = new Set();
    for (const e of g.dq_heterodimers ?? []) for (const x of [...e.antigens, ...e.names]) set.add(x);
    return set.size ? Array.from(set).sort() : null;
  }
  async function crosscheck(items) {
    await warm(items.filter((it) => it.kind !== "dq_heterodimer").map((it) => it.input));
    const rows = [], counts = { pass: 0, fail: 0, unresolvable: 0 };
    for (const it of items) {
      const kind = it.kind, inp = it.input.trim(), claim = it.claim.trim();
      const exp = await crosscheckExpected(kind, inp);
      let verdict;
      if (exp === null) verdict = "unresolvable";
      else if (kind === "g_group" && exp === "NONE") {
        // an allele in no G group: NONE, or the allele itself as reduction tools write it
        const [name] = await resolveName(inp);
        verdict = ["NONE", name].includes(stripPrefix(claim)) ? "pass" : "fail";
      } else if (kind === "two_field" || kind === "g_group") verdict = stripPrefix(claim) === exp ? "pass" : "fail";
      else verdict = exp.includes(stripPrefix(claim)) ? "pass" : "fail";
      counts[verdict] += 1;
      rows.push({ kind, input: inp, claim, verdict, expected: exp });
    }
    return { release: manifest.release, items: rows, counts,
      all_pass: rows.length > 0 && counts.pass === rows.length, attribution: manifest.attribution };
  }

  // ---------------------------------------------------------------- /v1/match
  // rules.two_field()
  async function twoField(reported) {
    const n = await normalizeLenient(reported);
    if (n.allele_2field === "UNRESOLVABLE") return null;
    // a first-field-only typing (A*02, A*02:XX) cannot be compared at allele level unless
    // that one-field name is itself an assigned allele (MICA*008)
    if (!n.allele_2field.split("*", 2)[1].includes(":")) {
      const row = await lookup(n.allele_2field);
      if (!row?.ex) return null;
    }
    return n.allele_2field;
  }
  // rules.serology_antigen(): the antigen a serologic typing (A2, Cw6, DR4, or a bare
  // number under its locus key) stands for, UNCERTAIN when it cannot be compared (another
  // locus's antigen, a broad with splits, one no allele maps to), null when not serology.
  function serologyAntigen(locus, reported) {
    const t = reported.trim();
    const m = SER_RE.exec(t);
    let a;
    if (m) {
      if (SER_PREFIX[m[1].toUpperCase()] !== locus) return UNCERTAIN;
      a = String(parseInt(m[2], 10));
    } else if (SER_BARE_RE.test(t) && SEROLOGY_INPUT_LOCI.includes(locus)) {
      a = String(parseInt(t, 10));
    } else return null;
    const sets = manifest.serology_inputs?.[locus];
    if (!sets || sets.broad.includes(a) || !sets.antigens.includes(a)) return UNCERTAIN;
    return a;
  }
  // rules.list_pieces(): the names in a slash list (A*02:01/A*02:05, A*02:01/02:05)
  function listPieces(reported) {
    if (!reported.includes("/")) return null;
    const pieces = reported.trim().split("/").map((p) => p.trim());
    if (pieces.length < 2 || !pieces[0].includes("*") || pieces.some((p) => !p)) return null;
    const loc = pieces[0].split("*")[0];
    return [pieces[0], ...pieces.slice(1).map((p) =>
      p.includes("*") ? p : (LIST_FIELDS_RE.test(p) ? `${loc}*${p}` : p))];
  }
  // rules.slot_token() -> [token, flags]
  async function slotToken(locus, reported, level) {
    const pieces = listPieces(reported);
    if (pieces !== null) {
      const toks = [];
      for (const p of pieces) toks.push((await slotToken(locus, p, level))[0]);
      const bad = level === "allele" ? null : UNCERTAIN;
      if (toks.some((t) => t === null || t === UNCERTAIN) || new Set(toks).size !== 1)
        return [bad, ["allele_list"]];
      return [toks[0], ["allele_list"]];
    }
    if (level === "allele") {
      const t = await twoField(reported);
      if (t === null && serologyAntigen(locus, reported) !== null) return [null, ["serology_input"]];
      return [t, []];
    }
    const t = await antigenOf(reported);
    if (t === UNCERTAIN) {
      const a = serologyAntigen(locus, reported);
      if (a !== null) return [a, ["serology_input"]];
    }
    return [t, []];
  }
  async function pairTokens(pair, level, locus) {
    const out = [];
    for (const reported of pair) {
      const [t] = await slotToken(locus, reported, level);
      if (level === "allele") {
        if (t === null) return null;
      } else {
        if (t === UNCERTAIN) return null;
        if (t === NULL) continue;
      }
      out.push(t);
    }
    return out;
  }
  async function locusVerdict(locus, level, recipient, donor) {
    const flags = [];
    for (const reported of [...recipient, ...donor]) {
      const [name, fl] = await resolveLenient(reported);
      if (name && suffixOf(name) === "N") flags.push("null_allele");
      if (fl.includes("format_variant")) flags.push("format_variant");
      flags.push(...(await slotToken(locus, reported, level))[1]);
    }
    const r = await pairTokens(recipient, level, locus);
    const d = await pairTokens(donor, level, locus);
    if (r === null || d === null)
      return { locus, level, verdict: "potential", mismatches: 0, hvg: 0, gvh: 0,
        flags: sortedUnique([...flags, "resolution_insufficient"]) };
    const rr = [...r].sort(), dd = [...d].sort();
    let matched = 0;
    const pool = [...dd];
    for (const t of rr) {
      const i = pool.indexOf(t);
      if (i >= 0) { pool.splice(i, 1); matched += 1; }
    }
    const slots = Math.max(rr.length, dd.length, 1);
    const mism = slots - matched;
    const hvg = dd.filter((t) => !rr.includes(t)).length;
    const gvh = rr.filter((t) => !dd.includes(t)).length;
    if (level === "antigen" && flags.includes("null_allele") && mism === 0) flags.push("null_allele_mismatch");
    return { locus, level, verdict: mism === 0 ? "match" : "mismatch", mismatches: mism, hvg, gvh,
      flags: sortedUnique(flags) };
  }
  async function match(framework, recipient, donor) {
    const verdicts = {};
    let total = 0, matched = 0;
    const flags = new Set();
    for (const [locus, level] of FRAMEWORKS[framework]) {
      if (!hasOwn(recipient, locus) || !hasOwn(donor, locus)) {
        verdicts[locus] = { locus, level, verdict: "potential", mismatches: 0, hvg: 0, gvh: 0, flags: ["resolution_insufficient"] };
        flags.add("resolution_insufficient");
        continue;
      }
      const lv = await locusVerdict(locus, level, recipient[locus], donor[locus]);
      verdicts[locus] = lv;
      for (const f of lv.flags) flags.add(f);
      if (lv.verdict === "potential") continue;
      total += 2;
      matched += 2 - lv.mismatches;
    }
    const live = Object.values(verdicts).filter((v) => v.verdict !== "potential");
    const out = { release: manifest.release, framework, count: total ? `${matched}/${total}` : "UNRESOLVABLE",
      verdicts: {}, hvg_mismatches: live.reduce((a, v) => a + v.hvg, 0),
      gvh_mismatches: live.reduce((a, v) => a + v.gvh, 0), flags: Array.from(flags).sort(),
      attribution: manifest.attribution };
    for (const [k, v] of Object.entries(verdicts)) out.verdicts[k] = v.verdict;
    return out;
  }

  return { lookup, resolveName, normalizeOne, resolveLenient, normalizeLenient, antigenOf, slotToken, verify, normalizeBatch, allele, match, crosscheck,
    checkTyping, compat, glString };
}
