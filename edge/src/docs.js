// API reference page and OpenAPI document for api.hlaverify.com.
// The tier table on /docs and /pricing is generated from keys.js TIER_LIMITS,
// so the published limits and the enforced ones cannot drift apart. The money
// column comes from a different source of truth: live Stripe prices via
// pricing.js, falling back to TIER_LIMITS[t].price when Stripe is unreachable.
// Licence: PolyForm Noncommercial 1.0.0 (edge/LICENSE).

import { TIER_LIMITS } from "./keys.js";
import { MAX_TYPINGS } from "./handlers.js";
import { SELLABLE_TIERS } from "./pricing.js";
import { SCOPE as PGX_SCOPE } from "./pgx.js";
import { pinNote } from "./pin.js";

const esc = (s) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const n = (v) => (v === null ? "uncapped" : v.toLocaleString("en-US"));
const CALLS = (t) => n(TIER_LIMITS[t].calls);
const TYPINGS = (t) => n(TIER_LIMITS[t].typings);
// Where a free key is issued instantly (the form posts to /v1/research-access).
const REQUEST_URL = "https://hlaverify.com/research";

// One row per tier, shared by /docs and /pricing. `extra` renders the trailing
// cell (auth on /docs, the call to action on /pricing).
function tierRows(extra) {
  return Object.entries(TIER_LIMITS).map(([t, l]) =>
    `<tr><td><code>${t}</code></td><td>${n(l.calls)} calls/day</td><td>${n(l.typings)}</td><td>${esc(l.burst)}</td><td>${extra(t, l)}</td></tr>`).join("\n");
}

// `pricing` is pricing.js getPricing()'s return value; only two paragraphs read
// it, and only to decide whether self-serve checkout is claimed to work. The
// claim is made behind exactly the condition that makes it true — a secret key
// plus at least one live Stripe price — so the page never promises a checkout
// that would answer with the email fallback.
export function DOCS_HTML(m, pricing = { source: "table", prices: {}, live: false }) {
  const curl = (s) => `<pre><code>${esc(s)}</code></pre>`;
  // FREE FOR ANYONE (2026-11-01): a free key is issued instantly to anyone who
  // asks (POST /v1/research-access), and verified labs that need more get the
  // Lab tier by request. Nothing is bought, whatever Stripe's state. The
  // checkout machinery (pricing.js, stripe.js, POST /v1/checkout) is intact and
  // documented below, but nothing here points a reader at it.
  const betaKeys = `HLA-Verify is free. Anyone can get a free API key instantly (${CALLS("free_key")} calls a day, ${TYPINGS("free_key")} typings per call) at <a href="${REQUEST_URL}">hlaverify.com/research</a> or with <code>POST /v1/research-access</code> (below): the key comes back in the response, at once. Verified labs that need more can have the Lab tier (${CALLS("lab")} calls a day, ${TYPINGS("lab")} typings per call) by request. Enterprise and self-hosting: <a href="mailto:hello@hlaverify.com?subject=HLA-Verify%20Enterprise">hello@hlaverify.com</a>.`;
  const betaSection = `<h3>Getting a key</h3>
<p>Nothing is for sale. A free key (${CALLS("free_key")} calls a day) is issued instantly at <a href="${REQUEST_URL}">hlaverify.com/research</a>. Verified labs that need ${CALLS("lab")} calls a day can email <a href="mailto:hello@hlaverify.com">hello@hlaverify.com</a> or apply for the Lab tier on the same endpoint with <code>"tier": "lab"</code>.</p>`;
  const selfServeKeysSection = `<h3 id="self-serve-keys">Self-serve keys</h3>
<p>Paid self-serve keys are not offered: keys are free (see above). The checkout path is built — <code>POST /v1/checkout</code> creates a Stripe Checkout Session, and on a completed checkout Stripe's webhook creates an active key in the same store the API reads — but it is not in use while keys are free.</p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>HLA-Verify API — reference</title>
<meta name="description" content="Deterministic HLA nomenclature and donor-recipient matching verification API, pinned to IPD-IMGT/HLA ${esc(m.release)}. Allele names, not patient identifiers. No LLM, nothing stored.">
<style>
:root{--green:#2F5D3A;--ink:#1E3A28;--paper:#FAFAF4;--mut:#5A6B5D;--line:#E4E0D4}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--paper);color:var(--ink);line-height:1.6}
.wrap{max-width:860px;margin:0 auto;padding:28px 22px 60px}
h1{font-family:Georgia,serif;font-size:2rem;margin:.2em 0}h2{font-family:Georgia,serif;color:var(--green);margin-top:2.2em;border-bottom:1px solid var(--line);padding-bottom:.2em}
h3{margin:1.6em 0 .3em;font-size:1.05rem}code{background:#EEECE4;padding:.1em .35em;border-radius:4px;font-size:.92em}
pre{background:#fff;border:1px solid var(--line);border-radius:10px;padding:14px 16px;overflow-x:auto;font-size:13px;line-height:1.5}pre code{background:none;padding:0}
.pill{display:inline-block;background:#DCEFDC;color:var(--green);border-radius:999px;padding:2px 10px;font-size:.8rem;font-weight:600;margin-right:6px}
table{border-collapse:collapse;width:100%;font-size:.93rem}td,th{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
a{color:var(--green)}.mut{color:var(--mut)}nav a{margin-right:14px}
.beta{background:#DCEFDC;border-radius:10px;padding:12px 16px;margin:1.2em 0}
.send{background:#EEECE4;border-left:4px solid var(--green);border-radius:10px;padding:12px 16px;margin:1.2em 0}
</style></head><body><div class="wrap">
<nav><a href="https://hlaverify.com">hlaverify.com</a><a href="https://hlaverify.com/demo">in-browser demo</a><a href="/openapi.json">openapi.json</a><a href="https://github.com/jasonbrelsford/verifiable-science-envs">source &amp; benchmark</a></nav>
<h1>HLA-Verify API</h1>
<p class="mut">Base URL <code>https://api.hlaverify.com</code> (also <code>https://hlaverify.com/v1/…</code>). Pinned to IPD-IMGT/HLA <b>${esc(m.release)}</b> — ${m.alleles.toLocaleString()} named alleles.${pinNote(m) ? ` ${esc(pinNote(m))}` : ""} Every response carries the release and the attribution line. No LLM anywhere; nothing you send is stored.</p>
<p class="send"><b>What to send.</b> HLA-Verify checks allele nomenclature, typing-report consistency and match arithmetic against a pinned IPD-IMGT/HLA release. Send <b>allele names, typing strings, GL strings and report text about HLA typing</b>. Do not send patient identifiers: no names, medical record numbers, dates of birth, accession or case identifiers, or other patient details. The service neither needs nor wants them, request bodies are processed in memory and never stored, and de-identifying before you send is the caller's responsibility. This is a nomenclature and reference-release checker: not a diagnostic aid, not clinical decision support, and it does not recommend a donor.</p>
<p class="beta"><b>Free for anyone.</b> Verdicts are production-quality and pinned to IPD-IMGT/HLA ${esc(m.release)}. Anonymous access stays open with no key, at ${CALLS("free")} calls a day per IP and 60 requests/minute. ${betaKeys}</p>

<h2>Authentication and limits</h2>
<p>Without a key the API is open for evaluation at <b>${CALLS("free")} calls a day per IP</b>, 60 requests per minute. Anyone can get a free key instantly (header <code>X-API-Key: …</code> or <code>Authorization: Bearer …</code>) for ${CALLS("free_key")} calls a day; verified labs and enterprise agreements get higher quotas and larger batches. Per-key usage reporting is built: see <a href="#usage">Usage</a> below. Keyed customers are told by email before the deployment-wide release pin moves, with a diff of changed verdicts — a manual step in the release runbook, not an automated or per-key feature: see <a href="#release-pinning">Release pinning</a> below. Keys are free: <a href="${REQUEST_URL}">get one instantly</a>.</p>
<table>
<tr><th>Tier</th><th>Calls/day</th><th>Typings per <code>/v1/normalize</code> call</th><th>Burst</th><th>Auth</th></tr>
${tierRows((t) => (t === "free" ? "none (anonymous)" : "API key"))}
</table>
<p class="mut"><code>pro</code> is the former name of <code>lab</code>. Keys issued as <code>pro</code> keep working and get Lab's limits; they still report <code>x-hla-verify-tier: pro</code>.</p>
<h3>Daily quotas</h3>
<p>Calls are counted per <b>UTC day</b> — the quota resets at 00:00 UTC, no rolling window, no proration. A key is counted per key (an OAuth token on <code>/mcp</code> counts against the key behind it); an anonymous caller is counted per IP, and the IP is never stored — the counter is addressed by a SHA-256 digest of the day and the address, which changes at midnight. Every billable response carries the count:</p>
<table>
<tr><th>Header</th><th>Meaning</th></tr>
<tr><td><code>x-hla-verify-tier</code></td><td>The tier this call was served at.</td></tr>
<tr><td><code>x-hla-verify-daily-limit</code></td><td>Calls per UTC day, or <code>unlimited</code>.</td></tr>
<tr><td><code>x-hla-verify-daily-remaining</code></td><td>Calls left today. <code>unknown</code> on the rare occasion the counter is unreachable — the call is served anyway.</td></tr>
<tr><td><code>x-hla-verify-daily-reset</code></td><td>ISO-8601 timestamp of the next UTC midnight.</td></tr>
<tr><td><code>x-hla-verify-max-typings</code></td><td>Your tier's cap on <code>typings</code> in one <code>/v1/normalize</code> call.</td></tr>
</table>
<p>Over quota is <code>429</code> with the usual <code>{"detail": "…"}</code>, naming the tier, the limit, the reset time and where to upgrade, plus <code>Retry-After</code> in seconds. Over your tier's batch cap is <code>422</code>, naming the cap and the tier that lifts it — split the batch or upgrade. <b>What does not consume quota:</b> <code>/healthz</code>, <code>/docs</code>, <code>/openapi.json</code>, <code>/pricing</code>, <code>/checkout/success</code>, <code>/v1/checkout</code>, <code>/v1/beta-signup</code>, <code>/v1/research-access</code>, the OAuth and <code>.well-known</code> routes, the Stripe webhook, and on <code>/mcp</code> everything that is not a tool call plus the <code>about</code>, <code>beta_signup</code> and <code>research_access</code> tools. <code>text</code> on <code>/v1/verify</code> stays capped at 200,000 characters for every tier, including free.</p>
${betaSection}
${selfServeKeysSection}

<h2>Endpoints</h2>
<h3><span class="pill">POST</span><code>/v1/verify</code> — check every allele-shaped token in free text</h3>
<p>Send HLA typing report text or a model's answer about HLA, with patient identifiers removed first. Every token that looks like an allele is classified: <code>valid</code>, <code>group</code> (G/P), <code>deleted</code> (with successor), <code>fabricated_group</code>, <code>hallucinated</code>, <code>mac_code</code> (an NMDP multiple allele code such as <code>A*02:AB</code> — reporting shorthand this service does not expand, surfaced so it is never silently skipped), or <code>out_of_scope</code> (a KIR allele name such as <code>KIR3DL1*001</code> — IPD-KIR is a separate reference outside IPD-IMGT/HLA, so the name is surfaced, not checked, and never counted as fabricated). Two-field <code>A*02:01g</code> and the XX code <code>A*02:XX</code> are checked by the name they abbreviate; legacy spellings — colon-less pre-2010 names (<code>A*0201</code>, <code>DRB1*1501</code>) and the old <code>Cw</code> locus label (<code>Cw*0702</code>, <code>Cw*07:02</code>) — by the current name they stand for, reported with <code>current_2field</code> and the flag <code>deprecated_name</code>, so a report written in the old format is <code>valid</code>, not fabricated, while a made-up <code>Cw*9999</code> is still <code>hallucinated</code>. <code>clean</code> is true only when nothing is fabricated, deleted, or a made-up group; check <code>counts.mac_code</code> and <code>counts.out_of_scope</code> separately.</p>
${curl(`curl -s https://api.hlaverify.com/v1/verify -H 'content-type: application/json' \\
  -d '{"text": "Reported typing: A*0101, B*15:504:01, DRB1*14:06. Assistant suggested DQB1*05:03:26:99 (DQB1*05:03:01G)."}'`)}
${curl(`{"release":"${m.release}","clean":false,
 "counts":{"valid":3,"deleted":0,"group":1,"fabricated_group":0,"hallucinated":1,"mac_code":0,"out_of_scope":0},
 "tokens":[{"token":"A*0101","status":"valid","current_2field":"A*01:01","g_group":"AMBIGUOUS",
            "flags":["deprecated_name"],"note":"assigned in this release (or a valid lower-resolution prefix)"},
           {"token":"DQB1*05:03:26:99","status":"hallucinated","note":"no such name in any release back to 1.05.0 — fabricated"}, …],
 "attribution":"Computed from IPD-IMGT/HLA (Barker DJ et al., Nucleic Acids Res 2025), …"}`)}

<h3><span class="pill">POST</span><code>/v1/normalize</code> — bring reported typings to the current release</h3>
<p>Any era and any reporting shorthand: colon-less 1990s strings (<code>A*0101</code>, <code>Cw*0702</code>; a rollover name such as <code>A*9201</code> or <code>B*9501</code> takes its official 2010 colon name, <code>A*02:101</code> or <code>B*15:101</code>, from the release history and is flagged <code>legacy_rollover</code>), the old <code>Cw</code> locus label on a colon-style name (<code>Cw*07:02</code>), deleted names, lower-resolution prefixes, G and P group names (<code>A*02:01:01G</code>, <code>DPB1*04:01P</code>), the XX code (<code>A*02:XX</code>), two-field <code>A*02:01g</code>, and an optional <code>HLA-</code> prefix. A name that is not in standard form — lower case (<code>a*02:01</code>, <code>cw*07:02</code>), a stray space (<code>A*02 :01</code>, <code>DRB1 04:01</code>) or a dropped <code>*</code> (<code>A0201</code>) — is read as the standard name and flagged <code>format_variant</code>, here and in <code>/v1/typing/check</code>, <code>/v1/compat</code> and <code>/v1/match</code>; a name already in standard form never changes. Returns the current name, the comparable 2-field name (keeping an expression suffix only when every full-resolution allele shares it), the G group (<code>NONE</code> / <code>AMBIGUOUS</code>), and flags such as <code>deprecated_name</code>, <code>null_allele</code>, <code>nonexistent_allele</code>, <code>g_group_name</code>, <code>p_group_name</code>, <code>xx_code</code>, <code>lg_notation</code>, <code>format_variant</code>. NMDP multiple allele codes (<code>A*02:AB</code>) are not expanded: they return <code>UNRESOLVABLE</code> with the flag <code>mac_code</code>.</p>
${curl(`curl -s https://api.hlaverify.com/v1/normalize -H 'content-type: application/json' \\
  -d '{"typings": ["A*0101", "A*01:34N", "DRB1*1406", "A*24:09N", "B*9999"]}'`)}

<h3><span class="pill">GET</span><code>/v1/allele/{name}</code> — the facts for one name</h3>
<p><code>assigned</code> (G/P group, first release, confirmed status, WMDA serology, null flag). <code>serology</code> values are the serological equivalents as WMDA publishes them in <code>rel_dna_ser.txt</code>, passed through as published: an antigen number, <code>?</code> for an undetermined serological equivalent (<code>TAP1*01:01:01:01</code>), or <code>∅</code> for no serological equivalent (null). The lab routes (<code>/v1/typing/check</code>) report the same two markers as <code>uncertain</code> and <code>null</code>, <code>valid_prefix</code> (member count and sample), <code>group</code> (a G or P group name: type, member count and sample), or <code>deleted</code> (successor). The same reported shorthands <code>/v1/normalize</code> accepts resolve to the name they stand for and answer with its facts plus <code>resolves_to</code> and a flag, so nothing is converted silently: legacy spellings (<code>A*0101</code>, <code>Cw*0702</code>, <code>Cw*07:02</code> → <code>deprecated_name</code>), the XX code (<code>A*02:XX</code> → <code>xx_code</code>), two-field <code>A*02:01g</code> (<code>lg_notation</code>) and an optional <code>HLA-</code> prefix. An NMDP multiple allele code (<code>A*02:AB</code>) returns <code>mac_code</code>: recognised, not expanded. 404 for anything not in the release. Class I (A/B/C) names carry a trailing <code>ligands</code> object: expression, the -21 leader residue (<code>leader_21</code>: M/T, Petersdorf 2020), Bw4/Bw6 (<code>bw</code>), the C1/C2 epitope (<code>c_group</code>), and the aggregate <code>kir_ligand</code> class, each aggregated over the name's members with an <code>ambiguities</code> map when they disagree.</p>
${curl(`curl -s 'https://api.hlaverify.com/v1/allele/A*24:09N'`)}

<h3 id="releases"><span class="pill">GET</span><code>/v1/allele/{name}/history</code> — every name an allele has had, release by release</h3>
<p>For a name as it was written in any IPD-IMGT/HLA release since 1.05.0 (<code>A*0101</code>, <code>A*010101</code>, <code>A*01:01:01:01</code>), the allele behind it (its HLA ID), its current name, the first and last release that used this name, the full <code>timeline</code> of names (<code>{name, from, to}</code>, oldest first), and the deletion note if the name was retired. <code>?as_of=3.40.0</code> adds what the allele was called in that release. A name used for more than one allele lists each. Unknown names are <code>404</code>. From IPD-IMGT/HLA's own <code>Allelelist_history.txt</code> and <code>Deleted_alleles.txt</code>. Billable like <code>/v1/allele</code>.</p>
${curl(`curl -s 'https://api.hlaverify.com/v1/allele/A*0101/history?as_of=2.10.0'`)}

<h3><span class="pill">POST</span><code>/v1/translate</code> — a list of names from one release to another</h3>
<p><code>{"names": [...], "from": "3.39.0", "to": "3.66.0"}</code>. <code>from</code> is the release the names were written in (omit it to accept a name used in any release); <code>to</code> defaults to the current release. Each row has a <code>status</code>: <code>unchanged</code>, <code>renamed</code> (with <code>to_name</code>), <code>deleted</code> (with the reason, the <code>successor</code> and the successor's name in <code>to</code>), <code>not_yet_named</code> (the allele was named after <code>to</code>), <code>not_in_from_release</code> (with the releases that did use the name), <code>ambiguous</code> (one name, several alleles; each listed) or <code>unknown</code>. Up to your tier's batch size (250 free, 5,000 Lab and up); one call, whatever the batch. For lab-written shorthand like <code>B*1501</code> or <code>A*02:XX</code>, use <code>/v1/normalize</code> first.</p>
${curl(`curl -s https://api.hlaverify.com/v1/translate -H 'content-type: application/json' \\
  -d '{"names": ["A*24:02:03", "C*12:139", "A*0101"], "to": "3.66.0"}'`)}

<h3><span class="pill">GET</span><code>/v1/releases/diff?from=&amp;to=</code> — what changed between two releases</h3>
<p>Every allele name <b>added</b>, <b>removed</b> (with the deletion reason and successor) and <b>renamed</b> between any two releases, optionally for one <code>locus</code>. <code>counts</code> are always complete; each list is cut at <code>limit</code> (default 500, up to 5,000) and <code>truncated</code> says so. Either direction works. Billable, one call.</p>
${curl(`curl -s 'https://api.hlaverify.com/v1/releases/diff?from=3.58.0&to=3.66.0&locus=A&limit=50'`)}

<h3><span class="pill">GET</span><code>/v1/releases</code> — the releases the history covers</h3>
<p>Every IPD-IMGT/HLA release from 1.05.0 to the current one, oldest first, and the loci in the history, plus <code>pin</code>: the release, the git tag it is pinned to, and a one-sentence note when that tag is a pre-release (alpha) tag ahead of the latest official release. Free and never counted.</p>

<h3 id="reduce"><span class="pill">POST</span><code>/v1/reduce</code> — reduce a typing to G, P, lg, lgx, W, exon, U2 or serology</h3>
<p>The antigen recognition domain (ARD) reduction that py-ard does, as a hosted request. <code>{"typing": "...", "level": "G"}</code>, or <code>{"typings": [...]}</code> for up to 100 at once; leave out <code>level</code> for every level in one answer (<code>results</code>). Levels: <code>G</code> and <code>P</code> (the official groups), <code>lgx</code> (two fields, named after the lowest allele in the group; <code>lg</code> adds the <code>g</code>), <code>W</code> (the full WHO names), <code>exon</code> (three fields), <code>U2</code> (two fields where they are unambiguous) and <code>S</code> (serology, from <code>rel_dna_ser.txt</code> and <code>rel_ser_ser.txt</code>). A typing is one allele, an XX code (<code>A*02:XX</code>), a serological name (<code>A2</code>, <code>Cw7</code>, <code>DR4</code>) or a whole GL String: <code>/</code> <code>+</code> <code>~</code> <code>^</code> <code>|</code> stay in their places, <code>+</code> is put in order and duplicates in a <code>/</code> list are dropped. Old-style (<code>A*0101</code>), <code>Cw</code> and <code>HLA-</code> names are read as today's name and flagged in <code>flags</code> and <code>names</code>; a name the release does not know comes back in <code>unresolved</code> with <code>result</code> <code>null</code>. Genes with no G or P groups (<code>MICA</code>, <code>HFE</code>…) are returned as given. NMDP multiple allele codes are not expanded. Checked against py-ard 2.4.6 on every allele, two- and three-field name, group, XX code and serological name in the release: the same answer at every level, except that a G or P group name reduces to itself where py-ard refuses or misreads it. One billable call per request.</p>
${curl(`curl -s https://api.hlaverify.com/v1/reduce -H 'content-type: application/json' \\
  -d '{"typing": "A*01:01:01:01+A*24:02:01:01", "level": "lgx"}'`)}

<h3><span class="pill">POST</span><code>/v1/match</code> — donor–recipient match verdict</h3>
<p>Two reported alleles per locus, any nomenclature era, G/P group names included (a typing reported at G-group resolution matches by the 2-field name it is written under). Frameworks <code>6/6</code>, <code>8/8</code>, <code>10/10</code>, <code>12/12</code>, <code>antigen</code>. Counts per <em>chromosome</em>, not per locus; GvH and HvG mismatches reported separately; a locus whose typing is too coarse to call is <code>potential</code> and excluded from the denominator with <code>resolution_insufficient</code> — a confident count over unresolvable typing is itself the error. Null alleles hiding inside serologic matches (the A*24:09N trap) raise <code>null_allele_mismatch</code>. A serologic typing (<code>A2</code>, <code>Cw6</code>, <code>DR4</code>, <code>DQ2</code>, or a bare number under its locus key) is read as that antigen and flagged <code>serology_input</code>: it is compared as itself at an antigen-level locus, a broad antigen with splits (<code>A9</code>, <code>DR2</code>) is <code>potential</code>, and at an allele-level locus it is too coarse and is <code>potential</code>. A slash list in one slot (<code>A*02:01/A*02:05</code>, or <code>A*02:01/02:05</code>) is flagged <code>allele_list</code> and counts only when every name in it gives the same 2-field name (or the same antigen). Rules R1–R6 are published in <a href="https://github.com/jasonbrelsford/verifiable-science-envs/blob/main/sci_envs/families/matching/rules.py">rules.py</a> for lab audit.</p>
${curl(`curl -s https://api.hlaverify.com/v1/match -H 'content-type: application/json' -d '{
  "framework": "8/8",
  "recipient": {"A": ["A*02:01", "A*24:02"], "B": ["B*07:02", "B*44:02"], "C": ["C*07:02", "C*05:01"], "DRB1": ["DRB1*15:01", "DRB1*04:01"]},
  "donor":     {"A": ["A*02:01", "A*24:09N"], "B": ["B*07:02", "B*44:02"], "C": ["C*07:02", "C*05:01"], "DRB1": ["DRB1*15:01", "DRB1*04:01"]}}'`)}
${curl(`{"release":"${m.release}","framework":"8/8","count":"7/8",
 "verdicts":{"A":"mismatch","B":"match","C":"match","DRB1":"match"},
 "hvg_mismatches":1,"gvh_mismatches":1,"flags":["null_allele"], "attribution":"…"}`)}

<h3><span class="pill">POST</span><code>/v1/typing/check</code> — QC one typing (all loci)</h3>
<p>Lab Toolkit. <code>{"typing": {"A": [...], "B": [...], "DRB1": [...], ...}}</code>, any nomenclature era, up to 4 reported alleles per locus. Resolves every reported string, flags <code>unresolvable</code> / <code>deprecated_name</code> / <code>locus_mismatch</code> / <code>null_allele</code> per allele and <code>too_many_alleles</code> / <code>single_allele</code> / <code>homozygous</code> per locus, and returns a <code>profile</code> (B-leader -21 M/T genotype, C KIR-ligand genotype, KIR ligands present, and whether the A/B/C typing is complete enough for a confident KIR-ligand call) plus a <code>drb345</code> expected-vs-reported block when a DRB1 key is present. Units metered = total reported strings.</p>
${curl(`curl -s https://api.hlaverify.com/v1/typing/check -H 'content-type: application/json' -d '{
  "typing": {"A": ["A*02:01"], "B": ["B*07:02", "B*46:01"], "C": ["C*07:02", "C*01:02"], "DRB1": ["DRB1*15:01", "DRB1*04:01"]}}'`)}

<h3><span class="pill">POST</span><code>/v1/compat</code> — donor/recipient immunogenetic compatibility</h3>
<p>Lab Toolkit. <code>{"recipient": typing, "donor": typing}</code> (each shaped as in <code>/v1/typing/check</code>). Two published models, each run over the full typing QC on both sides: HLA-B leader match (-21 M/T; Petersdorf 2020, <em>Blood</em>) for a single HLA-B mismatch, and KIR ligand (C1/C2/Bw4) class comparison, which requires complete A, B and C typing. <b>Decision support only; not a medical device.</b> Units metered = total reported strings on both sides.</p>
${curl(`curl -s https://api.hlaverify.com/v1/compat -H 'content-type: application/json' -d '{
  "recipient": {"B": ["B*07:02", "B*44:02"]}, "donor": {"B": ["B*07:02", "B*44:03"]}}'`)}

<h3><span class="pill">POST</span><code>/v1/glstring</code> — GL String validation and normalization</h3>
<p>Lab Toolkit. <code>{"gl": "A*01:01/A*02:01+A*03:01~B*07:02"}</code> — the <code>^</code> locus-block / <code>|</code> genotype-list / <code>+</code> genotype / <code>~</code> haplotype / <code>/</code> allele-list grammar, up to 5,000 allele tokens. Resolves and renames every allele token and flags structural problems (<code>mixed_locus_allele_list</code>, <code>haplotype_repeats_locus</code>, <code>more_than_two_haplotypes</code>, <code>genotype_loci_differ</code>, <code>genotype_list_loci_differ</code>, <code>locus_repeated_across_blocks</code>, <code>empty_element</code>, <code>whitespace_in_name</code>), returning a normalized string with outdated names rewritten to current. Units metered = allele token count (including empty slots from a doubled separator).</p>
${curl(`curl -s https://api.hlaverify.com/v1/glstring -H 'content-type: application/json' -d '{"gl": "A*0101+A*02:01"}'`)}
<p>When the GL String names a DQA1~DQB1 haplotype, the answer adds <code>dq_heterodimers</code>: the DQ heterodimer antigens in the 2026 WHO report format (<code>DQA05~DQ2</code>; Marsh et al., <em>HLA</em> 2026, doi:10.1111/tan.70595), which of them are in the report's Table 5, and the common names every combination satisfies (<code>DQ2.5</code>, <code>DQ2.2</code>, <code>DQ8.1</code>), cis for each haplotype and trans for a genotype of two. <code>/v1/allele/{name}</code> likewise carries <code>hats</code>, the HATS antigen names from rel_dna_ser.txt (<code>DQA05</code>, <code>DQ2</code>, <code>DR17</code>).</p>

<h3><span class="pill">POST</span><code>/v1/crosscheck</code> — check another tool's results</h3>
<p>Send what your own reduction library, LIMS or matching program produced, one item per result, and get a verdict for each against the pinned release: <code>pass</code>, <code>fail</code>, or <code>unresolvable</code> (the release gives no expected value for that input, so the claim is not judged), with the expected value beside it. Kinds: <code>two_field</code> (the current two-field name), <code>g_group</code> (an allele in no G group passes as <code>NONE</code> or as its own name), <code>hats</code> (one of the input's HATS antigen names), and <code>dq_heterodimer</code> (input a DQA1~DQB1 haplotype or a genotype of two as a GL String; claim a heterodimer antigen such as <code>DQA05~DQ2</code> or a common name such as <code>DQ2.5</code>). Same batch cap as <code>/v1/normalize</code>; units metered = items. MCP tool: <code>crosscheck_results</code>.</p>
${curl(`curl -s https://api.hlaverify.com/v1/crosscheck -H 'content-type: application/json' -d '{"items": [
  {"kind": "two_field", "input": "A*02:01:01:01", "claim": "A*02:01"},
  {"kind": "hats", "input": "DQA1*05:01", "claim": "DQA05"},
  {"kind": "dq_heterodimer", "input": "DQA1*05:01~DQB1*02:01", "claim": "DQ2.5"}]}'`)}

<h3 id="pgx"><span class="pill">GET</span><code>/v1/pgx/table</code> — the HLA pharmacogenomics table (open data)</h3>
<p>Pharmacogenomics. The whole <a href="https://github.com/jasonbrelsford/hla-pgx-open">hla-pgx-open</a> table — published CPIC guideline recommendations and PharmGKB clinical annotations that key on an HLA allele (abacavir and <code>B*57:01</code>, carbamazepine and <code>B*15:02</code> / <code>A*31:01</code>, allopurinol and <code>B*58:01</code>, …), one row per source record × allele × drug, with every allele name checked against the pinned IPD-IMGT/HLA release. JSON by default, <code>?format=csv</code> for the file. <b>Free, no key, not billable</b>, cached for a day; CC BY-SA 4.0 — the response carries the attribution block, and every pgx response names the <code>pgx_snapshot</code> (UTC date and git commit of the table) it was answered from, the way every verdict names the release.</p>
${curl(`curl -s https://api.hlaverify.com/v1/pgx/table?format=csv -o hla_pgx.csv`)}

<h3><span class="pill">POST</span><code>/v1/pgx/screen</code> — which drugs a typing carries a published HLA association for</h3>
<p>Pharmacogenomics. <code>{"typing": {"A": [...], "B": [...], ...}}</code> (shaped as in <code>/v1/typing/check</code>) or <code>{"alleles": ["B*5701", "A*31:01", ...]}</code> — exactly one of the two, any nomenclature era or shorthand. Every name goes through <code>/v1/normalize</code> first (that is the point: guideline lookups need clean two-field names, and labs report every era), so each row carries <code>current_name</code>, <code>allele_2field</code> and the usual flags — nothing is converted silently — and then joins the table on the two-field form. Per allele: <code>associations[]</code> (source, drug, evidence level, CPIC testing recommendation, allele status, implication, recommendation, guideline or annotation URL, PMIDs). <code>summary.actionable</code> is the subset a prescriber acts on: CPIC level A, allele-positive. Billable like <code>/v1/normalize</code>; units metered = names sent. <b>Decision support only; not a medical device.</b></p>
${curl(`curl -s https://api.hlaverify.com/v1/pgx/screen -H 'content-type: application/json' -d '{"alleles": ["B*5701", "A*3101"]}'`)}
${curl(`{"release":"${m.release}","pgx_snapshot":{"date":"2026-10-12","commit":"35bcc18…"},"scope":"Guideline lookup over published CPIC and PharmGKB associations…",
 "alleles":[{"reported":"B*5701","current_name":"B*57:01:01:01","allele_2field":"B*57:01","flags":["deprecated_name"],
   "associations":[{"source":"cpic","drug":"abacavir","evidence_level":"CPIC A","pgx_testing":"Testing Required","allele_status":"positive",
     "recommendation":"Abacavir is not recommended", "guideline_url":"https://www.clinpgx.org/guideline/PA166251444", "…":"…"}]}, "…"],
 "summary":{"names":2,"unresolvable":0,"with_associations":2,"actionable":["…"],"drugs_actionable":["abacavir","carbamazepine"]},
 "license":"CC-BY-SA-4.0","attribution":"…"}`)}

<h3><span class="pill">POST</span><code>/v1/pgx/pair</code> — which genome carries each actionable association, donor and recipient</h3>
<p>Pharmacogenomics. <code>{"recipient": {"typing": {...}} | {"alleles": [...]}, "donor": {...}}</code>. Screens both sides exactly as <code>/v1/pgx/screen</code> does, then lists every actionable association with <code>in_recipient</code>, <code>in_donor</code>, <code>discordant</code> (present in exactly one) and <code>whose_hla</code> (<code>both</code> / <code>recipient_only</code> / <code>donor_only</code>). After an allogeneic transplant the recipient's blood carries the donor's genome, and which genome should drive an HLA-mediated drug alert is an open question (NCT06856226): this endpoint reports both and decides nothing. Billable like <code>/v1/match</code>; units metered = names on both sides. <b>Decision support only; not a medical device.</b></p>
${curl(`curl -s https://api.hlaverify.com/v1/pgx/pair -H 'content-type: application/json' -d '{
  "recipient": {"alleles": ["B*57:01", "A*02:01"]}, "donor": {"alleles": ["B*44:02", "A*02:01"]}}'`)}

<h3><span class="pill">POST</span><code>/v1/checkout</code> — start a Stripe Checkout Session for a paid tier</h3>
<p>Not in use while keys are free: nothing on <a href="/pricing">/pricing</a> calls it. <code>{"tier": "starter"|"lab"|"scale"}</code> (or a specific active <code>price</code> id, as a cross-check on <code>tier</code>). Returns a hosted Stripe Checkout url. On a completed checkout, Stripe's webhook creates the key — see <a href="#self-serve-keys">Self-serve keys</a> above for whether that is switched on for real purchases right now. Free and not billable against the daily quota, but rate limited like every other <code>/v1/</code> route. 503 when self-serve checkout is not configured on this deployment or the tier has no live price.</p>
${curl(`curl -s https://api.hlaverify.com/v1/checkout -H 'content-type: application/json' -d '{"tier": "starter"}'`)}

<h3><span class="pill">POST</span><code>/v1/beta-signup</code> — join the beta list</h3>
<p><code>{"email": "you@lab.example", "org": "…", "use_case": "…", "source": "…"}</code> — only <code>email</code> is required; <code>org</code> (≤120 chars), <code>use_case</code> (≤500) and <code>source</code> (≤120, a free-text hint such as <code>site</code>, <code>mcp</code> or <code>docs</code>) are optional. Returns <code>{"ok":true,"status":"recorded"|"already_recorded","message":"…","release":"${esc(m.release)}"}</code>; signing the same address twice is not an error and does not create a second record. Rejections are the usual <code>{"detail": "…"}</code>: 422 for an address that doesn't look like one or a field over its cap. We store the address, the optional fields, a timestamp and the <code>CF-IPCountry</code> of the request — no IP address, nothing else, and the record is not an API key. Need a higher limit today? <a href="${REQUEST_URL}">Get a free key</a> instead (below): it is issued instantly.</p>
${curl(`curl -s https://api.hlaverify.com/v1/beta-signup -H 'content-type: application/json' \\
  -d '{"email": "you@lab.example", "org": "Example HLA Lab", "use_case": "LIMS ingest QC", "source": "docs"}'`)}

<h3 id="keys"><span class="pill">POST</span><code>/v1/research-access</code> — get a free key, instantly</h3>
<p>Also at <code>POST /v1/keys</code>. <code>{"email": "you@lab.example"}</code> is all it needs; <code>institution</code> (≤200 chars), <code>use_case</code> (≤1,000), <code>expected_volume</code> (≤120) and <code>source</code> (≤120) are optional. The answer carries the key, once: <code>{"ok":true,"status":"issued","key":"hlv_…","key_ref":"hlv_AbCd","tier":"free_key","limits":{"calls_per_day":${TIER_LIMITS.free_key.calls},"typings_per_call":${TIER_LIMITS.free_key.typings},"burst":"…"},"usage":{…},"message":"…","release":"${esc(m.release)}"}</code>. Copy it then: it is not stored anywhere you can read it back, and it is never shown again.</p>
<p><b>The rules, plainly.</b> One free key per email address: asking again answers <code>"status":"already_issued"</code> with the key's first eight characters and the date, never the key itself. Lost it? Email <a href="mailto:hello@hlaverify.com">hello@hlaverify.com</a> from that address and we replace it (there is no self-serve re-issue, because nothing here proves who owns an inbox, and re-issue would let anyone switch off someone else's key). Disposable-inbox addresses are refused with <code>422</code>. At most 3 new keys a day from one connection (<code>429</code> after that); the connection is counted under a salted daily digest, and no IP address is stored. We store the email address with the key, used for service notices only, plus a timestamp and the <code>CF-IPCountry</code> of the request. Keys can be revoked for abuse; a revoked key answers <code>401</code>.</p>
<p><b>Need more?</b> Verified labs can have the Lab tier (${CALLS("lab")} calls a day, ${TYPINGS("lab")} typings per call): email <a href="mailto:hello@hlaverify.com">hello@hlaverify.com</a>, or send <code>{"tier": "lab", "email": "…", "institution": "…", "use_case": "…"}</code> here. That records an application (<code>"status":"recorded"</code>, or <code>"already_recorded"</code>); we verify the institution and email a Lab key if it is approved. Use a work address; personal addresses are reviewed by hand and take longer.</p>
${curl(`curl -s https://api.hlaverify.com/v1/research-access -H 'content-type: application/json' \\
  -d '{"email": "you@lab.example"}'`)}
<p>Then send the key on every call:</p>
${curl(`curl -s https://api.hlaverify.com/v1/verify -H 'X-API-Key: hlv_…' -H 'content-type: application/json' \\
  -d '{"text": "HLA-A*02:01, B*07:02"}'`)}

<h3 id="report"><span class="pill">POST</span><code>/v1/report</code> — report an answer you believe is wrong</h3>
<p><code>{"kind": "wrong_result", "endpoint": "/v1/verify", "input": "…", "received": "…", "expected": "…", "details": "…", "email": "…", "request_id": "…", "source": "…"}</code>. <code>input</code> (≤2,000 chars: the names or request you sent) and <code>expected</code> (≤1,000: what you expected instead) are required. <code>kind</code> is one of <code>wrong_result</code> (default), <code>docs_mismatch</code>, <code>outdated_release</code>, <code>question</code> or <code>other</code>; <code>endpoint</code> (≤60), <code>received</code> (≤4,000: what the API answered), <code>details</code> (≤2,000), <code>email</code> (to hear back), <code>request_id</code> and <code>source</code> are optional. Returns <code>{"ok":true,"id":"r…","status":"received","status_url":"https://hlaverify.com/support?id=r…","message":"…","release":"…"}</code>. Not billable. The same form is at <a href="https://hlaverify.com/support">hlaverify.com/support</a>.</p>
<p><b>What happens next:</b> every report is rerun against the live API and the IPD-IMGT/HLA reference data, and a person confirms any error before it is published; a confirmed error is fixed and listed with the release that fixed it. <b>Do not include patient identifiers of any kind</b>, names included: send only the HLA names or the request. Obvious identifiers (record-number and date-of-birth labels, Social Security numbers, US-format dates) are refused with <code>422</code> and nothing is stored; a name cannot be detected, so leave names out. At most 20 reports a day from one connection (<code>429</code> after that).</p>
${curl(`curl -s https://api.hlaverify.com/v1/report -H 'content-type: application/json' \\
  -d '{"kind": "wrong_result", "endpoint": "/v1/verify", "input": "B*07:02", "expected": "a valid allele, not flagged", "email": "you@lab.example"}'`)}

<h3><span class="pill">GET</span><code>/v1/report/{id}</code> — follow a report</h3>
<p>Returns <code>{"id","kind","status","created","updated","note","fixed_in","release_at_report"}</code>, where <code>status</code> is <code>received</code>, <code>investigating</code>, <code>confirmed</code>, <code>fixed</code>, <code>expected_behavior</code>, <code>duplicate</code> or <code>needs_info</code>, <code>note</code> is the public explanation and <code>fixed_in</code> the release that fixed it. Never the input or the email address. Unknown ids are <code>404</code>. Not billable.</p>
${curl(`curl -s https://api.hlaverify.com/v1/report/r0123456789abcdef`)}

<h3 id="usage"><span class="pill">GET</span><code>/v1/usage</code> - your own call volume</h3>
<p>Any keyed caller, any tier, can read back its own usage: calls and units today, over the last 7 days and over the last 30 days, each broken down by endpoint and by response status, plus the tier's published daily quota (<code>keys.js TIER_LIMITS</code>) so a dashboard can show "calls used vs allowed" without separately parsing the <code>x-hla-verify-daily-*</code> headers on every call. Scoped strictly to the presented key's own label; there is no cross-key view here (that is the operator dashboard below, a different secret). Anonymous callers get <code>401</code>: anonymous traffic is counted per IP-day for quota purposes (quota.js), not per caller, so there is no label to report on. Answers are cached for 60 seconds per key, so a dashboard refresh cannot turn into Analytics Engine SQL API traffic. Not billable against the daily quota. <code>503</code> if this deployment has no Analytics Engine read access configured.</p>
${curl(`curl -s https://api.hlaverify.com/v1/usage -H 'X-API-Key: YOUR_KEY'`)}
${curl(`{"release":"${m.release}","tier":"lab","daily_quota":10000,"max_typings":5000,
 "usage":{"today":{"calls":412,"units":890,"by_endpoint":{"verify":300,"normalize":112},"by_status":{"200":405,"429":7}},
          "7d":{"calls":2801,"units":6110,"by_endpoint":{"…":"…"},"by_status":{"…":"…"}},
          "30d":{"calls":11402,"units":24980,"by_endpoint":{"…":"…"},"by_status":{"…":"…"}}}}`)}

<h3><span class="pill">GET</span><code>/admin/usage</code> - operator dashboard</h3>
<p>Deployment-wide usage, protected by a separate <code>ADMIN_TOKEN</code> secret (<code>Authorization: Bearer …</code>); not a customer API key, and never accepted as one. Totals for 24h/7d/30d (calls, unique key labels, anonymous calls), a 30-day daily series, breakdowns by endpoint, by tier and by status class (2xx/4xx/5xx), the top 20 key labels by calls, p50/p95 latency and the overall error rate. Also an <b>unmet requests</b> report: for each of a fixed list of request shapes the service cannot fully serve (an NMDP MAC code, a serologic antigen in an allele slot, a slash-list ambiguity string, a name that would resolve after trivial cleanup, a locus outside IPD-IMGT/HLA, a match framework or MCP tool that does not exist, a batch over the cap, a spent quota, …) how many requests and how many distinct callers hit it over 30 days, which endpoints it arrived through, and a score that ranks the gaps by how many callers — and how many paying, repeat callers — are asking. Every call writes one small integer per shape next to the usual counts; the strings that produced them are never written, and a categorical value (a gene symbol, a framework spec, a tool name) is recorded only from a closed or gene-symbol-shaped set. JSON by default; add <code>Accept: text/html</code> or <code>?format=html</code> for a small self-contained dashboard page with inline SVG bar charts; no external assets, matching this page's styling. <code>401</code> without a valid admin token, <code>503</code> if this deployment has no admin token or no Analytics Engine read access configured.</p>

<h3><span class="pill">GET</span><code>/healthz</code></h3>
<p><code>{"ok":true,"release":"${esc(m.release)}","alleles":${m.alleles},"exported_at":"${esc(m.exported_at)}","uptime_s":…}</code> — <code>exported_at</code> identifies the build (the tables are regenerated on every deploy).</p>

<h2>MCP for agents</h2>
<p>A remote MCP server lives at <code>POST /mcp</code> (Streamable HTTP transport, JSON-RPC 2.0, stateless — one JSON response per call, no session to manage). It exposes the same deterministic lookups as the REST API as tools: <code>verify_text</code>, <code>normalize_allele</code>, <code>allele_info</code>, <code>match_score</code>, <code>check_typing</code>, <code>donor_compat</code>, <code>validate_gl_string</code>, <code>crosscheck_results</code>, <code>pgx_lookup</code>, <code>pgx_pair</code>, the release history tools <code>translate_names</code>, <code>release_diff</code> and <code>allele_history</code>, the reduction tool <code>reduce_typing</code>, <code>about</code>, plus the two tools that write: <code>beta_signup</code> (it joins the beta list) and <code>research_access</code> (it files a research access application), each doing exactly what its endpoint above does. Results are byte-identical to the matching <code>/v1/…</code> response because both run the same code underneath. These are verdict tools, not a name lookup: a name that never existed is refused (an <code>isError:true</code> result from <code>allele_info</code> and <code>allele_history</code>, the 404 of REST; <code>hallucinated</code> in <code>verify_text</code>; <code>UNRESOLVABLE</code> from <code>normalize_allele</code>), never answered with a near match, and a deleted name comes back as deleted with its successor when the release records one. <code>donor_compat</code>, <code>pgx_lookup</code> and <code>pgx_pair</code> are decision support only; not a medical device. The same input rule applies as on REST: send allele names, typing strings, GL strings and HLA report text, never patient identifiers. Anonymous access shares the free tier's ${CALLS("free")} calls a day and 60 req/min; an API key on <code>/mcp</code> gets the same tier, daily quota and batch cap as on REST. A tool call over quota comes back on HTTP 200 as an ordinary tool result with <code>isError:true</code> and a message naming the reset time, with <code>x-hla-verify-daily-remaining: 0</code> and <code>Retry-After</code> on the response: MCP clients treat a non-2xx POST as a transport failure and never read the frame, so the refusal is sent the one way an agent actually sees it. REST keeps its 429.</p>
<p>Protocol versions: <code>2026-07-28</code> (stateless — call <code>server/discover</code> for versions, capabilities and instructions; send the <code>MCP-Protocol-Version</code>, <code>Mcp-Method</code> and, for <code>tools/call</code>, <code>Mcp-Name</code> headers) and, through the <code>initialize</code> handshake, <code>2025-11-25</code>, <code>2025-06-18</code>, <code>2025-03-26</code> and <code>2024-11-05</code>. Clients that support both, such as the Cloudflare Agents SDK, pick the newest automatically.</p>
<p>Discovery before connecting: an MCP Server Card (SEP-2127) at <a href="/mcp/server-card"><code>GET /mcp/server-card</code></a> (also <code>/.well-known/mcp/server-card.json</code>) gives name, version, endpoint, headers and protocol versions without a handshake. For domain-level crawlers, <a href="/.well-known/ard.json"><code>/.well-known/ard.json</code></a> lists it per the Agentic Resource Discovery spec (identifier, capabilities and representative queries), and <a href="/.well-known/ai-catalog.json"><code>/.well-known/ai-catalog.json</code></a> does the same for its predecessor. Tools are not in the card — call <code>tools/list</code>. The repository's <code>server.json</code> describes the same server (<code>com.hlaverify/hla-verify</code>) for the official MCP Registry.</p>
<h3>Claude Desktop / claude.ai connectors</h3>
${curl(`{"mcpServers": {"hla-verify": {"url": "https://api.hlaverify.com/mcp"}}}`)}
<h3>Claude Desktop / claude.ai, with a key</h3>
${curl(`{"mcpServers": {"hla-verify": {"url": "https://api.hlaverify.com/mcp",
  "headers": {"Authorization": "Bearer YOUR_KEY"}}}}`)}
<h3>Cursor (<code>.cursor/mcp.json</code>)</h3>
${curl(`{"mcpServers": {"hla-verify": {"url": "https://api.hlaverify.com/mcp"}}}`)}
<p class="mut">Prefer a local process instead? <code>python -m sci_envs.mcp_server</code> serves the same tools over stdio except <code>allele_info</code> — see <a href="https://hlaverify.com/llms.txt">llms.txt</a>.</p>

<h2>Integrating into a pipeline</h2>
<table>
<tr><th>Where</th><th>Call</th><th>Gate on</th></tr>
<tr><td>Typing report ingest (LIMS, HistoTrac/TIMS exports, PDF-to-text)</td><td><code>/v1/normalize</code> per reported allele</td><td><code>nonexistent_allele</code> → reject; <code>deprecated_name</code> → rewrite to <code>current_name</code> and log</td></tr>
<tr><td>Any LLM or agent output that mentions HLA</td><td><code>/v1/verify</code> on the text</td><td><code>clean == false</code> → block or annotate before display</td></tr>
<tr><td>Search / match reports</td><td><code>/v1/match</code> per pair</td><td>Compare with the lab's count; any <code>potential</code> or <code>null_allele*</code> flag routes to human review</td></tr>
<tr><td>Registry / data-warehouse QC</td><td><code>/v1/normalize</code> in batches up to your tier's cap (<code>x-hla-verify-max-typings</code>)</td><td>Diff <code>reported</code> vs <code>current_name</code> per release</td></tr>
</table>
<p>Python (no HTTP): <code>pip install "verifiable-science-envs @ git+https://github.com/jasonbrelsford/verifiable-science-envs"</code>, then <code>from sci_envs.families.nomenclature.normalize import normalize</code> and <code>from sci_envs.families.matching.rules import score</code> — the same engine that computed these tables. Agents: MCP server <code>python -m sci_envs.mcp_server</code> with tools <code>verify_text</code>, <code>normalize_allele</code>, <code>match_score</code>, <code>check_typing</code>, <code>donor_compat</code>, <code>validate_gl_string</code>, <code>about</code>; see <a href="https://hlaverify.com/llms.txt">llms.txt</a>.</p>

<h2>Self-host</h2>
<p>The same verification service as a container, no API key or network dependency on <code>hlaverify.com</code>: <code>docker run -p 8000:8000 ghcr.io/jasonbrelsford/hla-verify:latest</code> (once a tagged release publishes one), or build it yourself from the repository (<code>docker build -t hla-verify -f sci_envs/service/Dockerfile .</code>), or run the Python service directly (<code>pip install -e ".[service]" \&\& uvicorn sci_envs.service.app:app</code>). Details and the current image tags: <a href="https://github.com/jasonbrelsford/verifiable-science-envs#self-host">README</a>.</p>

<h2 id="release-pinning">Release pinning</h2>
<p>This deployment is pinned to <b>${esc(m.release)}</b> for every caller — one release for the whole deployment, not a value that varies by key. ${pinNote(m) ? `${esc(pinNote(m))} ` : ""}The tables were exported ${esc(m.exported_at)} from the release's own files (Allelelist, Deleted_alleles, Allelelist_history, hla_nom_g/p, rel_dna_ser). IPD-IMGT/HLA publishes quarterly; when this deployment's pin moves to a new release, that move is a deliberate, recorded step (see <a href="https://github.com/jasonbrelsford/verifiable-science-envs/blob/main/docs/RELEASE_BUMP.md">the release runbook</a>), not a silent change. Keyed customers are told by email before the deployment-wide pin moves, with a diff of changed verdicts — a manual step in that runbook, not an automated feature. <b>Per-key pinning — holding an individual key on an older release — is on the roadmap and not built today.</b></p>

<h2>Errors</h2>
<p>Errors are JSON <code>{"detail": "…"}</code>: 400 malformed JSON, 401 missing/invalid/revoked key, 404 unknown name or route, 415 wrong content type, 422 invalid input, 429 rate limited or daily quota exhausted (tier-specific, with <code>Retry-After</code>), 500 (nothing stored). MCP <code>tools/call</code> validation failures are not HTTP or JSON-RPC errors — they come back as a normal tool result with <code>isError:true</code> and an explanatory text block, per the MCP spec.</p>

<h2>Terms</h2>
<p class="mut">HLA-Verify validates HLA nomenclature and match arithmetic against a pinned reference release. It is a research-and-evaluation tool and not a medical device; it is not clinical decision support, and output supports and does not replace clinical judgement. Send allele names and HLA report text only: the service is not designed to receive protected health information, does not need patient identifiers, and de-identifying input before sending is the caller's responsibility. Service code: PolyForm Noncommercial 1.0.0 — commercial use requires a licence from Brelsford Software LLC (<a href="mailto:hello@hlaverify.com">hello@hlaverify.com</a>). Reference data: IPD-IMGT/HLA (Barker DJ et al., Nucleic Acids Research 2025), CC-BY-ND, fetched from the official source and never redistributed in bulk. Requests are processed in memory and discarded; metering records counts per key, never content.</p>
</div></body></html>`;
}

// /pricing — plain HTML, same styling as DOCS_HTML.
//
// FREE FOR ANYONE (2026-11-01): nothing is for sale. The page shows what a
// caller gets with no key, with the free key (issued instantly at
// hlaverify.com/research), with the Lab tier (verified labs, by request) and
// with Enterprise. It renders the same whatever Stripe's
// state: there are no buy buttons and no checkout script even when a live
// STRIPE_SECRET_KEY and tier-tagged prices exist. The Stripe machinery
// (pricing.js getPricing/createCheckoutSession, stripe.js, POST /v1/checkout)
// is left intact; `pricing` is still accepted so the call sites do not change.
// The limit numbers come from TIER_LIMITS, the table that enforces them.
// eslint-disable-next-line no-unused-vars
export function PRICING_HTML(m, pricing = { source: "table", prices: {}, live: false }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>HLA-Verify — pricing</title>
<meta name="description" content="HLA-Verify is free: ${CALLS("free")} calls a day per IP with no key, or a free API key, issued instantly, with ${CALLS("free_key")} calls a day. Verified labs can have ${CALLS("lab")} a day by request.">
<style>
:root{--green:#2F5D3A;--ink:#1E3A28;--paper:#FAFAF4;--mut:#5A6B5D;--line:#E4E0D4}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--paper);color:var(--ink);line-height:1.6}
.wrap{max-width:860px;margin:0 auto;padding:28px 22px 60px}
h1{font-family:Georgia,serif;font-size:2rem;margin:.2em 0}
table{border-collapse:collapse;width:100%;font-size:.93rem;margin-top:1.2em}td,th{border-bottom:1px solid var(--line);padding:10px 8px;text-align:left;vertical-align:top}
a{color:var(--green)}.mut{color:var(--mut)}nav a{margin-right:14px}
.btn{display:inline-block;background:var(--green);color:#fff;border:0;border-radius:8px;padding:8px 16px;text-decoration:none;font:inherit;font-weight:600;cursor:pointer}
.btn.mut{background:#EEECE4;color:var(--mut)}
.beta{background:#DCEFDC;border-radius:10px;padding:12px 16px;margin-top:1.2em}
</style></head><body><div class="wrap">
<nav><a href="/docs">API reference</a><a href="https://hlaverify.com">hlaverify.com</a></nav>
<h1>Pricing</h1>
<p class="beta"><b>Free API key, instantly: ${CALLS("free_key")} calls a day.</b> There is nothing to buy. Anyone can get a free key at <a href="${REQUEST_URL}">hlaverify.com/research</a>; it is shown on the page as soon as you ask. Verified labs that need more can have the Lab tier by request. Verdicts are production-quality and pinned to IPD-IMGT/HLA ${esc(m.release)}.</p>
<p><a class="btn" href="${REQUEST_URL}">Get a free key</a></p>
<table>
<tr><th>Access</th><th>Cost</th><th>Calls/day</th><th>Typings per <code>/v1/normalize</code> call</th><th>Burst</th><th></th></tr>
<tr><td><b>No key</b></td><td>free</td><td>${CALLS("free")} per IP</td><td>${TYPINGS("free")}</td><td>60/min</td><td>just call the API</td></tr>
<tr><td><b>Free key</b></td><td>free, instant</td><td>${CALLS("free_key")}</td><td>${TYPINGS("free_key")}</td><td>60/min</td><td><a class="btn" href="${REQUEST_URL}">Get a key</a></td></tr>
<tr><td><b>Verified lab</b></td><td>free, by request</td><td>${CALLS("lab")}</td><td>${TYPINGS("lab")}</td><td>600/min</td><td><a class="btn mut" href="mailto:hello@hlaverify.com?subject=HLA-Verify%20Lab%20tier">Request</a></td></tr>
<tr><td><b>Enterprise</b></td><td>by agreement</td><td>uncapped</td><td>${TYPINGS("enterprise")}</td><td>uncapped</td><td><a class="btn mut" href="mailto:hello@hlaverify.com?subject=HLA-Verify%20Enterprise">Contact us</a></td></tr>
</table>
<p class="mut">Get a key with the form at <a href="${REQUEST_URL}">hlaverify.com/research</a> or <code>POST /v1/research-access</code> (an agent can use the <code>research_access</code> MCP tool on its user's behalf). No card and no contract. For the Lab tier, email <a href="mailto:hello@hlaverify.com">hello@hlaverify.com</a> or apply on the same endpoint with <code>"tier": "lab"</code>. Keys issued earlier keep the limits they were issued with: <code>starter</code> ${CALLS("starter")} calls/day and ${TYPINGS("starter")} typings per call, <code>scale</code> ${CALLS("scale")} and ${TYPINGS("scale")}, <code>academic</code> the same as Lab; <code>Lab</code> was called <code>pro</code> before 2026-09 and existing <code>pro</code> keys keep Lab's limits.</p>
<p class="mut">Calls are counted per <b>UTC day</b> and reset at 00:00 UTC; every billable response tells you where you stand in <code>x-hla-verify-daily-limit</code>, <code>-daily-remaining</code> and <code>-daily-reset</code>. The endpoints are batched, so the second number matters as much as the first: one <code>/v1/normalize</code> call carries up to your key's cap of typings. <code>/healthz</code>, <code>/docs</code>, <code>/pricing</code>, <code>/v1/beta-signup</code> and <code>/v1/research-access</code> are free and never counted, and <code>/v1/verify</code> accepts 200,000 characters of text with or without a key.</p>
<p class="mut" style="margin-top:2em">Questions: <a href="mailto:hello@hlaverify.com">hello@hlaverify.com</a>. Full endpoint reference: <a href="/docs">/docs</a>.</p>
</div></body></html>`;
}

// GET /checkout/success?session_id=... — shown right after Stripe redirects
// back. `result` is resolveCheckoutSuccess()'s return value from stripe.js:
// {status:"ok",key,tier,label} | {status:"pending"} | {status:"not_found"} | {status:"no_secret"}.
export function CHECKOUT_SUCCESS_HTML(m, result = {}) {
  const body = (() => {
    if (result.status === "ok") {
      // A research code takes the total to $0, so nothing was paid and saying so
      // would be wrong. The key is the same key either way.
      return `<p class="pill">${result.free ? "Subscription active" : "Payment received"}</p>
<h2>Your HLA-Verify API key</h2>
<pre><code>${esc(result.key)}</code></pre>
<p>Tier: <b>${esc(result.tier || "starter")}</b>.${result.free ? " Nothing was charged." : ""} This key is shown <b>once</b> — copy it now. It is also saved to your Stripe customer record (visible in your receipt email and the Stripe customer portal) if you ever need to look it up again.</p>
<h3>Use it</h3>
<pre><code>curl -s https://api.hlaverify.com/v1/allele/A*01:01 -H 'X-API-Key: ${esc(result.key)}'</code></pre>
<pre><code>{"mcpServers": {"hla-verify": {"url": "https://api.hlaverify.com/mcp",
  "headers": {"Authorization": "Bearer ${esc(result.key)}"}}}}</code></pre>
<p class="mut">Full reference: <a href="/docs">/docs</a>. Cancel anytime from the customer portal link in your receipt — that revokes this key.</p>`;
    }
    if (result.status === "pending") {
      return `<p class="pill">Payment received</p><h2>Issuing your key…</h2>
<p>Your payment went through, but the key isn't in our store quite yet (webhook lag, usually a few seconds). <a href="javascript:location.reload()">Refresh in a few seconds</a>. If this page still doesn't show a key after a minute or two, email <a href="mailto:hello@hlaverify.com">hello@hlaverify.com</a> with your receipt.</p>`;
    }
    if (result.status === "no_secret") {
      return `<h2>Checkout received</h2><p>Payment confirmation isn't wired up on this deployment yet. Your key will still be issued by the webhook — check your email receipt from Stripe, or email <a href="mailto:hello@hlaverify.com">hello@hlaverify.com</a>.</p>`;
    }
    return `<h2>We couldn't confirm this checkout</h2><p>Either the session id is missing/invalid, or payment hasn't completed yet. If you just paid, check your email receipt, or email <a href="mailto:hello@hlaverify.com">hello@hlaverify.com</a>.</p>`;
  })();
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>HLA-Verify — checkout</title>
<meta name="robots" content="noindex">
<style>
:root{--green:#2F5D3A;--ink:#1E3A28;--paper:#FAFAF4;--mut:#5A6B5D;--line:#E4E0D4}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--paper);color:var(--ink);line-height:1.6}
.wrap{max-width:680px;margin:0 auto;padding:28px 22px 60px}
h2{font-family:Georgia,serif;color:var(--green)}
pre{background:#fff;border:1px solid var(--line);border-radius:10px;padding:14px 16px;overflow-x:auto;font-size:13px;line-height:1.5}pre code{background:none;padding:0}
.pill{display:inline-block;background:#DCEFDC;color:var(--green);border-radius:999px;padding:2px 10px;font-size:.8rem;font-weight:600}
a{color:var(--green)}.mut{color:var(--mut)}
</style></head><body><div class="wrap">
${body}
</div></body></html>`;
}

// POST /v1/research-access (and its alias /v1/keys): the instant free key, or a
// Lab-tier application with "tier": "lab". handlers.js doResearchAccess.
const ERR = { "application/json": { schema: { $ref: "#/components/schemas/Error" } } };
const RESEARCH_ACCESS_OP = {
  summary: "Get a free API key, instantly (or apply for the Lab tier)",
  description: `Issues a free API key (tier free_key: ${CALLS("free_key")} calls/day, ${TYPINGS("free_key")} typings per call, 60 requests/minute) at once, ` +
    "in the response. The key is shown once and never again. One key per email address: asking again returns already_issued with the key's first " +
    "8 characters (key_ref), never the key; a lost key is replaced by emailing hello@hlaverify.com. Disposable-inbox addresses are refused (422). " +
    "At most 3 new keys per connection per UTC day (429); the connection is counted under a salted daily digest and no IP address is stored. " +
    "The email address is stored with the key and used for service notices only. Keys can be revoked for abuse. " +
    `With "tier": "lab" plus institution and use_case, it instead records an application for the Lab tier (${CALLS("lab")} calls/day, ` +
    `${TYPINGS("lab")} typings per call) for verified labs: status recorded or already_recorded; the institution is verified and an approved Lab key is ` +
    "emailed. Not billable against the daily quota, but rate limited like every other /v1/ route (60 requests/minute per IP without a key).",
  requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["email"],
    properties: { email: { type: "string", maxLength: 254, example: "you@lab.example", description: "Stored with the key; used for service notices only." },
      tier: { type: "string", enum: ["lab"], description: "Omit for a free key now. \"lab\" applies for the Lab tier instead (institution and use_case then required)." },
      institution: { type: "string", maxLength: 200, example: "Example University", description: "Optional for a free key; required with tier lab." },
      use_case: { type: "string", maxLength: 1000, description: "Optional for a free key; required with tier lab. No patient details." },
      expected_volume: { type: "string", maxLength: 120, example: "about 20,000 typings a month" },
      source: { type: "string", maxLength: 120, description: "Free-text hint: site, mcp, docs." } } } } } },
  responses: { 200: { description: "issued (with the key), already_issued, recorded or already_recorded", content: { "application/json": { schema: { type: "object",
    required: ["ok", "status", "message", "release"],
    properties: { ok: { type: "boolean" }, status: { type: "string", enum: ["issued", "already_issued", "recorded", "already_recorded"] },
      key: { type: "string", description: "Only when status is issued. Shown once." }, key_ref: { type: ["string", "null"] },
      issued: { type: ["string", "null"] }, tier: { type: "string" },
      limits: { type: "object" }, usage: { type: "object" },
      message: { type: "string" }, release: { type: "string" } } } } } },
    403: { description: "access for this address was withdrawn", content: ERR },
    422: { description: "invalid or disposable email, a missing required field, or an oversized field", content: ERR },
    429: { description: "rate limited (60 req/min per IP) or 3 new keys from this connection today", content: ERR },
    503: { description: "the key store is not available on this deployment", content: ERR } },
};

// `pricing` is pricing.js getPricing()'s return value; as on /docs, the
// self-serve sentence is written only when self-serve actually works.
export function openapi(m, pricing = { source: "table", prices: {}, live: false }) {
  const attribution = { type: "string" };
  // Free for anyone, whatever Stripe's state: nothing points a reader at buying.
  const buying = "Free for anyone: anonymous access stays open, and anyone can get a free API key instantly " +
    `(${CALLS("free_key")} calls/day, ${TYPINGS("free_key")} typings per call) at ${REQUEST_URL} or with POST /v1/research-access. Verified labs that need ` +
    `more can have the Lab tier (${CALLS("lab")} calls/day) by request. Nothing is for sale. Enterprise and self-hosting: hello@hlaverify.com.`;
  return {
    openapi: "3.1.0",
    info: { title: "HLA-Verify", version: "1.0.0",
      description: `Deterministic validation of HLA nomenclature and donor-recipient match arithmetic against IPD-IMGT/HLA ${m.release}. No LLM; nothing stored. ` +
        "What to send: allele names, typing strings, GL strings and report text about HLA typing. What never to send: patient identifiers of any kind " +
        "(names, medical record numbers, dates of birth, accession or case identifiers, other patient details). The service neither needs nor wants them, " +
        "request bodies are processed in memory and never stored, and de-identifying before sending is the caller's responsibility. " +
        "This is a nomenclature and reference-release checker: not a diagnostic aid, not clinical decision support, and it does not recommend a donor. " +
        `Limits are a daily call quota plus a per-call batch cap, both per tier: free ${CALLS("free")} calls/day per IP and ${TYPINGS("free")} typings per /v1/normalize call, ` +
        `free_key ${CALLS("free_key")}/${TYPINGS("free_key")} (the instant self-serve key), starter ${CALLS("starter")}/${TYPINGS("starter")}, lab ${CALLS("lab")}/${TYPINGS("lab")}, scale ${CALLS("scale")}/${TYPINGS("scale")}, enterprise uncapped/${TYPINGS("enterprise")}, ` +
        `academic ${CALLS("academic")}/${TYPINGS("academic")} (hand-issued to accredited institutions, never sold); ` +
        "'pro' is the legacy name for 'lab'. Quotas reset at UTC midnight and every billable response carries x-hla-verify-daily-limit, -daily-remaining, -daily-reset and -max-typings. " +
        "/healthz, /docs, /openapi.json, /pricing, /v1/checkout, /v1/beta-signup, /v1/research-access, /v1/keys, /v1/report and /v1/usage are not billable. " +
        "Per-key usage reporting: GET /v1/usage returns the caller's own calls and units for today/7d/30d, by endpoint and by status, plus the tier's daily quota; cached 60s per key; 401 without a key. " + buying,
      contact: { email: "hello@hlaverify.com", url: "https://hlaverify.com" } },
    servers: [{ url: "https://api.hlaverify.com" }, { url: "https://hlaverify.com" }],
    components: {
      securitySchemes: { ApiKey: { type: "apiKey", in: "header", name: "X-API-Key" } },
      schemas: {
        Error: { type: "object", properties: { detail: { type: "string" } } },
        Typing: { type: "object",
          description: "locus -> up to 4 reported allele names. Allele strings only: never patient names, medical record numbers, dates of birth, or accession or case identifiers.",
          additionalProperties: { type: "array", items: { type: "string" }, maxItems: 4 },
          example: { A: ["A*02:01", "A*24:02"], B: ["B*07:02", "B*44:02"], C: ["C*07:02", "C*05:01"], DRB1: ["DRB1*15:01", "DRB1*04:01"] } },
        PgxInput: { type: "object",
          description: "One side of a pgx lookup: exactly one of typing (a Typing object) or alleles (a flat list of reported names). Allele strings only, never patient identifiers.",
          properties: { typing: { $ref: "#/components/schemas/Typing" },
            alleles: { type: "array", maxItems: 96, items: { type: "string", maxLength: 64 } } },
          example: { alleles: ["B*57:01", "A*31:01"] } },
      },
    },
    security: [{}, { ApiKey: [] }],
    paths: {
      "/healthz": { get: { summary: "Liveness and pinned release", responses: { 200: { description: "ok" } } } },
      "/v1/verify": { post: { summary: "Classify every allele-shaped token in HLA report text or model output",
        description: "Nomenclature checking against the pinned release, not interpretation of a case. Send HLA typing report text or model output about HLA typing " +
          "with patient identifiers removed first: no names, medical record numbers, dates of birth, accession or case identifiers, or other patient details. " +
          "The service neither needs nor wants them and does not store request bodies; de-identifying is the caller's responsibility.",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["text"],
          properties: { text: { type: "string", maxLength: 200000,
            description: "HLA typing report text, or model output about HLA typing, to scan for allele names. Allele names and HLA content only, never patient identifiers." } } } } } },
        responses: { 200: { description: "verdicts", content: { "application/json": { schema: { type: "object", properties: {
          release: { type: "string" }, clean: { type: "boolean" },
          counts: { type: "object", additionalProperties: { type: "integer" } },
          tokens: { type: "array", items: { type: "object", properties: { token: { type: "string" },
            status: { type: "string", enum: ["valid", "group", "deleted", "fabricated_group", "hallucinated", "mac_code", "out_of_scope"] },
            note: { type: "string" }, successor: { type: "string" }, current_2field: { type: "string" },
            g_group: { type: "string" }, flags: { type: "array", items: { type: "string" } },
            resolution: { type: "object", description: "valid tokens with fewer than four fields: {fields, level, distinguishes} — what this resolution does and does not distinguish." } } } },
          attribution } } } } }, 422: { description: "invalid input", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } } },
      "/v1/normalize": { post: { summary: "Normalize reported typings to the current release",
        description: `maxItems is the ceiling. The cap that applies to a request is the caller's tier's (` +
          Object.entries(TIER_LIMITS).map(([t, l]) => `${t} ${n(l.typings)}`).join(", ") +
          "), reported on every response as x-hla-verify-max-typings; a batch over it is a 422 naming the cap and the tier that lifts it.",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["typings"],
          properties: { typings: { type: "array", items: { type: "string" }, maxItems: MAX_TYPINGS } } } } } },
        responses: { 200: { description: "rows", content: { "application/json": { schema: { type: "object", properties: {
          release: { type: "string" }, rows: { type: "array", items: { type: "object", properties: {
            reported: { type: "string" }, current_name: { type: "string" }, allele_2field: { type: "string" },
            g_group: { type: "string" }, flags: { type: "array", items: { type: "string" } } } } }, attribution } } } } } } } },
      "/v1/allele/{name}/history": { get: { summary: "Every name the allele behind this name has had, release by release since 1.05.0",
        description: "The HLA ID(s) behind a name as written in any IPD-IMGT/HLA release, the current name, the first and last release that " +
          "used this name, the full timeline of names (oldest first), and the deletion note if the name was retired; as_of adds the name in that " +
          "release. From Allelelist_history.txt and Deleted_alleles.txt. Billable like /v1/allele.",
        parameters: [{ name: "name", in: "path", required: true, schema: { type: "string", example: "A*0101" } },
          { name: "as_of", in: "query", required: false, schema: { type: "string", example: "3.40.0", description: "An IPD-IMGT/HLA release this history covers (GET /v1/releases)." } }],
        responses: { 200: { description: "the allele(s) and their timelines" }, 404: { description: "not a name in any release", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          422: { description: "as_of is not a release in the history", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } } },
      "/v1/translate": { post: { summary: "Translate allele names from one IPD-IMGT/HLA release to another",
        description: "Each name, as written in release `from` (or any release when omitted), is mapped through its HLA ID to its name in `to` " +
          "(default: the current release). Statuses: unchanged, renamed, deleted (reason, successor and the successor's name in `to`), " +
          "not_yet_named, not_in_from_release, ambiguous (each allele listed), unknown. Batch size per tier as /v1/normalize; one billable call.",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["names"],
          properties: { names: { type: "array", items: { type: "string" }, example: ["A*24:02:03", "C*12:139", "A*0101"] },
            from: { type: "string", example: "3.40.0", description: "An IPD-IMGT/HLA release this history covers (GET /v1/releases)." }, to: { type: "string", example: "3.40.0", description: "An IPD-IMGT/HLA release this history covers (GET /v1/releases)." } } } } } },
        responses: { 200: { description: "one row per name, plus counts by status" },
          422: { description: "names missing or over the tier's batch size, or a release not in the history", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } } },
      "/v1/releases/diff": { get: { summary: "Allele names added, removed and renamed between two IPD-IMGT/HLA releases",
        description: "Complete counts, and lists cut at `limit` (default 500, max 5000) with `truncated` set when cut. Removed names carry the " +
          "deletion reason and successor. Optional locus filter; either direction works. One billable call.",
        parameters: [{ name: "from", in: "query", required: true, schema: { type: "string", example: "3.40.0", description: "An IPD-IMGT/HLA release this history covers (GET /v1/releases)." } },
          { name: "to", in: "query", required: true, schema: { type: "string", example: "3.40.0", description: "An IPD-IMGT/HLA release this history covers (GET /v1/releases)." } },
          { name: "locus", in: "query", required: false, schema: { type: "string", example: "A" } },
          { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 5000, default: 500 } }],
        responses: { 200: { description: "counts and the added, removed and renamed names" },
          422: { description: "a missing or unknown release, an unknown locus, or a bad limit", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } } },
      "/v1/reduce": { post: { summary: "Reduce a typing to G, P, lg, lgx, W, exon, U2 or serology (ARD reduction)",
        description: "One typing (an allele, XX code, serological name or GL String) or up to 100, at one level or, with level left out, " +
          "every level. GL delimiters stay in place; '+' is ordered and '/' lists are de-duplicated. Old-style, Cw and HLA- names are " +
          "flagged; unknown names come back in 'unresolved' with result null. Built from the release's G and P group files and " +
          "DNA-to-serology tables; agrees with py-ard 2.4.6 except that a G or P group name reduces to itself. One billable call. " +
          "GET /v1/reduce?typing=...&level=... does the same for one typing.",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object",
          properties: { typing: { type: "string", example: "A*01:01:01:01+A*24:02:01:01" },
            typings: { type: "array", maxItems: 100, items: { type: "string" } },
            level: { type: "string", enum: ["G", "P", "lg", "lgx", "W", "exon", "U2", "S"], example: "lgx" } } } } } },
        responses: { 200: { description: "typing, level and result (or results for every level), flags, names and unresolved" },
          422: { description: "no typing, both typing and typings, too many typings, or an unknown level", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } },
        get: { summary: "Reduce one typing (same as POST)",
          parameters: [{ name: "typing", in: "query", required: true, schema: { type: "string", example: "A*01:01:01:01" } },
            { name: "level", in: "query", required: false, schema: { type: "string", enum: ["G", "P", "lg", "lgx", "W", "exon", "U2", "S"] } }],
          responses: { 200: { description: "as POST" }, 422: { description: "as POST", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } } },
      "/v1/releases": { get: { summary: "The IPD-IMGT/HLA releases the history covers, oldest first",
        description: "Every release from 1.05.0 to the current one, and the loci in the history, plus a pin object (release, tag, and a note when the pinned tag is a pre-release ahead of the latest official release). Free; not counted against the daily quota.",
        responses: { 200: { description: "releases, latest, count, loci and pin" } } } },
      "/v1/allele/{name}": { get: { summary: "Facts for one allele, prefix, group, deleted name, or reported shorthand",
        description: "Accepts what /v1/normalize accepts: current names at 1-4 fields, legacy spellings (A*0101, Cw*0702, Cw*07:02), " +
          "deleted names, G/P group names, the XX code (A*02:XX), two-field A*02:01g and an optional HLA- prefix. A shorthand " +
          "answers with the facts of the name it stands for plus 'resolves_to' and a flag (deprecated_name, xx_code, lg_notation); " +
          "an NMDP multiple allele code (A*02:AB) returns status mac_code, recognised but not expanded. " +
          "'serology' values are WMDA serological equivalents as published in rel_dna_ser.txt: an antigen number, '?' for an " +
          "undetermined equivalent, or '∅' for none (null); the lab routes report these as 'uncertain' and 'null'. " +
          "valid_prefix results also carry 'resolution' ({fields, level, distinguishes}): what a name with fewer than " +
          "four fields does and does not distinguish, so a lab that typed to that resolution on purpose knows the " +
          "member count is not telling it the typing is ambiguous. " +
          "Class I (A/B/C) names carry a trailing 'ligands' object (leader_21, bw, c_group, kir_ligand; see /v1/typing/check).",
        parameters: [{ name: "name", in: "path", required: true, schema: { type: "string" }, example: "A*24:09N" }],
        responses: { 200: { description: "assigned | valid_prefix | group | deleted | mac_code (+ resolves_to and flags for a shorthand)" },
          404: { description: "not in this release" } } } },
      "/v1/match": { post: { summary: "Donor-recipient match verdict (rules R1-R6)",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["recipient", "donor"],
          properties: { framework: { type: "string", enum: ["6/6", "8/8", "10/10", "12/12", "antigen"], default: "8/8" },
            recipient: { $ref: "#/components/schemas/Typing" }, donor: { $ref: "#/components/schemas/Typing" } } } } } },
        responses: { 200: { description: "verdict", content: { "application/json": { schema: { type: "object", properties: {
          release: { type: "string" }, framework: { type: "string" }, count: { type: "string", example: "7/8" },
          verdicts: { type: "object", additionalProperties: { type: "string", enum: ["match", "mismatch", "potential"] } },
          hvg_mismatches: { type: "integer" }, gvh_mismatches: { type: "integer" },
          flags: { type: "array", items: { type: "string" } }, attribution } } } } } } } },
      "/v1/typing/check": { post: { summary: "QC-check one HLA typing (all loci): resolution, renames, locus mismatches, null alleles, B-leader/KIR-ligand profile, DRB3/4/5",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["typing"],
          properties: { typing: { $ref: "#/components/schemas/Typing" } } } } } },
        responses: { 200: { description: "release, valid, loci, issues, counts, profile, drb345, attribution" },
          422: { description: "invalid input", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } } },
      "/v1/compat": { post: { summary: "Donor/recipient immunogenetic compatibility: HLA-B leader (Petersdorf 2020) and KIR ligand (C1/C2/Bw4). Decision support only; not a medical device.",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["recipient", "donor"],
          properties: { recipient: { $ref: "#/components/schemas/Typing" }, donor: { $ref: "#/components/schemas/Typing" } } } } } },
        responses: { 200: { description: "release, b_leader, kir_ligands, recipient_valid, donor_valid, issues, attribution" },
          422: { description: "invalid input", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } } },
      "/v1/glstring": { post: { summary: "Validate and normalize a GL String (^ | + ~ / grammar)",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["gl"],
          properties: { gl: { type: "string", maxLength: 100000 } } } } } },
        responses: { 200: { description: "release, valid, normalized_gl, changed, loci, alleles, issues, counts, attribution" },
          422: { description: "invalid input", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } } },
      "/v1/crosscheck": { post: { summary: "Check another tool's results (two-field names, G groups, HATS antigens, DQ heterodimers) against the release",
        description: "One verdict per item: pass, fail, or unresolvable (no expected value for the input in this release). Same batch cap as /v1/normalize; units metered = items.",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["items"],
          properties: { items: { type: "array", maxItems: 5000, items: { type: "object", required: ["kind", "input", "claim"],
            properties: { kind: { type: "string", enum: ["two_field", "g_group", "hats", "dq_heterodimer"] },
              input: { type: "string", maxLength: 256 }, claim: { type: "string", maxLength: 64 } } } } } } } } },
        responses: { 200: { description: "release, items[] (kind, input, claim, verdict, expected), counts, all_pass, attribution" },
          422: { description: "invalid input", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } } },
      "/v1/pgx/table": { get: { summary: "The hla-pgx-open HLA pharmacogenomics table (CPIC + PharmGKB), JSON or CSV. Open data, no key, not billable.",
        description: "CC BY-SA 4.0 (hla-pgx-open). Every pgx response carries pgx_snapshot (UTC date and git commit of the table), the scope sentence and the attribution block. " + PGX_SCOPE,
        parameters: [{ name: "format", in: "query", required: false, schema: { type: "string", enum: ["json", "csv"] } }],
        responses: { 200: { description: "release, pgx_snapshot, scope, license, attribution, row_count, columns, rows (or text/csv)" },
          503: { description: "table not available on this deployment" } } } },
      "/v1/pgx/screen": { post: { summary: "Which drugs an HLA typing carries a published pharmacogenomic association for (names normalized first)",
        description: "Exactly one of typing or alleles. Each name is normalized as /v1/normalize does, then joined to the table on its two-field form; summary.actionable is the CPIC level-A, allele-positive subset. Billable like /v1/normalize. " + PGX_SCOPE,
        requestBody: { required: true, content: { "application/json": { schema: { type: "object",
          properties: { typing: { $ref: "#/components/schemas/Typing" },
            alleles: { type: "array", maxItems: 96, items: { type: "string", maxLength: 64 } } } } } } },
        responses: { 200: { description: "release, pgx_snapshot, scope, alleles[] (reported, current_name, allele_2field, flags, associations[]), summary, license, attribution" },
          422: { description: "invalid input", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          503: { description: "table not available on this deployment" } } } },
      "/v1/pgx/pair": { post: { summary: "Donor and recipient: which genome carries each actionable HLA-drug association",
        description: "Screens both sides as /v1/pgx/screen does and marks every actionable association in_recipient, in_donor, discordant and whose_hla. Billable like /v1/match. " + PGX_SCOPE,
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["recipient", "donor"],
          properties: { recipient: { $ref: "#/components/schemas/PgxInput" }, donor: { $ref: "#/components/schemas/PgxInput" } } } } } },
        responses: { 200: { description: "release, pgx_snapshot, scope, recipient, donor, actionable[], summary, license, attribution" },
          422: { description: "invalid input", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          503: { description: "table not available on this deployment" } } } },
      "/pricing": { get: { summary: "Access and limits (HTML)",
        description: "HLA-Verify is free: the page lists the no-key limit, the free key (issued instantly), the Lab tier for verified labs and Enterprise. " +
          "Not billable.",
        responses: { 200: { description: "text/html" } } } },
      "/v1/checkout": { post: { summary: "Start a Stripe Checkout Session for a paid tier",
        description: "Not in use while keys are free; a free key is issued instantly at " + REQUEST_URL + ". " +
          "Creates a subscription-mode Stripe Checkout Session for the named tier at its current Stripe price and returns the hosted url to send " +
          "the buyer to. metadata.tier is set on the session from the price's own tier metadata, which is what the webhook reads to issue the key. " +
          "Promotion codes are accepted on Stripe's page; pass promotion_code to pre-apply one. Not billable against the daily quota, but rate limited " +
          "like every other /v1/ route (60 requests/minute per IP without a key). 503 when self-serve checkout is not configured on the deployment or the " +
          "tier has no live price — email hello@hlaverify.com in that case.",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object",
          properties: { tier: { type: "string", enum: SELLABLE_TIERS, description: "Which plan to buy." },
            price: { type: "string", description: "A specific active Stripe price id, instead of (or as a cross-check on) tier." },
            promotion_code: { type: "string", maxLength: 64, description: "A customer-facing promotion code to pre-apply, for example a launch discount." } } } } } },
        responses: { 200: { description: "checkout session created", content: { "application/json": { schema: { type: "object",
          required: ["url", "tier"],
          properties: { url: { type: "string", description: "Hosted Stripe Checkout url; send the buyer here." },
            session_id: { type: "string" }, tier: { type: "string" }, price: { type: "string" },
            amount: { type: "integer", description: "Unit amount in the currency's minor unit, as Stripe holds it." },
            currency: { type: "string" }, interval: { type: "string" },
            promotion_code_applied: { type: "boolean" } } } } } },
          422: { description: "unknown or missing tier, or a price that is not an active plan", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          429: { description: "rate limited (60 req/min per IP; /v1/checkout does not consume daily quota)", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          502: { description: "Stripe rejected the session or was unreachable", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          503: { description: "self-serve checkout is not configured, or that tier is not on sale", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } } },
      "/v1/beta-signup": { post: { summary: "Join the beta notification list",
        description: "Records one address per beta list entry; re-submitting the same address returns already_recorded rather than failing. Stores the address, the optional fields, a timestamp and CF-IPCountry — no IP address. The record is not an API key and cannot be used as one.",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["email"],
          properties: { email: { type: "string", maxLength: 254, example: "you@lab.example" },
            org: { type: "string", maxLength: 120 }, use_case: { type: "string", maxLength: 500 },
            source: { type: "string", maxLength: 120, description: "Free-text hint: site, mcp, docs." } } } } } },
        responses: { 200: { description: "recorded or already_recorded", content: { "application/json": { schema: { type: "object",
          required: ["ok", "status", "message", "release"],
          properties: { ok: { type: "boolean" }, status: { type: "string", enum: ["recorded", "already_recorded"] },
            message: { type: "string" }, release: { type: "string" } } } } } },
          422: { description: "invalid email or an oversized field", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          429: { description: "rate limited (60 req/min per IP; /v1/beta-signup does not consume daily quota)", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } } },
      "/v1/research-access": { post: RESEARCH_ACCESS_OP },
      "/v1/keys": { post: { ...RESEARCH_ACCESS_OP, summary: "Alias of POST /v1/research-access: get a free API key, instantly" } },
      "/v1/report": { post: { summary: "Report an answer you believe is wrong (support portal intake)",
        description: "Files one support report: a verdict, normalization or lookup that looks wrong, a docs page that disagrees with the API, " +
          "an outdated release, or a question. Every report is rerun against the live API and the IPD-IMGT/HLA reference data, and a person " +
          "confirms any error before it is published; a confirmed error is fixed and listed with the release that fixed it. Returns an id to " +
          "follow it with GET /v1/report/{id} or at https://hlaverify.com/support?id=... . Do not include patient identifiers of any kind, names " +
          "included: obvious ones (record-number and DOB labels, SSNs, US-format dates) are refused with 422 and nothing is stored, and a name " +
          "cannot be detected. Stores what you send plus a timestamp, CF-IPCountry and the live release, and no IP address, in a store separate " +
          "from API keys. At most 20 reports a day per IP. Not billable against the daily quota, " +
          "but rate limited like every other /v1/ route (60 requests/minute per IP without a key).",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["input", "expected"],
          properties: { kind: { type: "string", enum: ["wrong_result", "docs_mismatch", "outdated_release", "question", "other"], default: "wrong_result" },
            endpoint: { type: "string", maxLength: 60, example: "/v1/verify" },
            input: { type: "string", maxLength: 2000, example: "B*07:02", description: "The HLA names or request you sent. No patient identifiers." },
            received: { type: "string", maxLength: 4000, description: "What the API answered." },
            expected: { type: "string", maxLength: 1000, example: "a valid allele, not flagged", description: "What you expected instead." },
            details: { type: "string", maxLength: 2000 },
            email: { type: "string", maxLength: 254, example: "you@lab.example", description: "Optional; where we reply." },
            request_id: { type: "string", maxLength: 100 },
            source: { type: "string", maxLength: 120, description: "Free-text hint: site, mcp, docs." } } } } } },
        responses: { 200: { description: "recorded", content: { "application/json": { schema: { type: "object",
          required: ["ok", "id", "status", "status_url", "message", "release"],
          properties: { ok: { type: "boolean" }, id: { type: "string", pattern: "^r[0-9a-f]{16}$" }, status: { type: "string", enum: ["received"] },
            status_url: { type: "string" }, message: { type: "string" }, release: { type: "string" } } } } } },
          422: { description: "a missing or empty required field, an unknown kind, an oversized field, an invalid email, or something shaped like a patient identifier", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          429: { description: "rate limited: 60 req/min per IP, or more than 20 reports today from this IP (/v1/report does not consume daily quota)", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          503: { description: "the report store is not available on this deployment", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } } },
      "/v1/report/{id}": { get: { summary: "Follow a support report: its public status only",
        description: "Status, public note and the release that fixed it. Never the input or the email address. Not billable.",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string", pattern: "^r[0-9a-f]{16}$" } }],
        responses: { 200: { description: "the report's public status", content: { "application/json": { schema: { type: "object",
          required: ["id", "kind", "status", "created", "updated"],
          properties: { id: { type: "string" }, kind: { type: "string" },
            status: { type: "string", enum: ["received", "investigating", "confirmed", "fixed", "expected_behavior", "duplicate", "needs_info"] },
            created: { type: "string" }, updated: { type: "string" }, note: { type: ["string", "null"] },
            fixed_in: { type: ["string", "null"] }, release_at_report: { type: ["string", "null"] } } } } } },
          404: { description: "no report with that id", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } } },
      "/v1/usage": { get: { summary: "The caller's own usage: calls/units today, 7d and 30d, by endpoint and status, plus the tier's daily quota",
        description: "Scoped strictly to the presented key's own label (index1 in the Analytics Engine dataset); no cross-key view. Requires an API key: " +
          "anonymous callers are counted per IP-day for quota purposes, not per caller, so there is nothing to report back to them. Answers are cached " +
          "60 seconds per key so a dashboard refresh cannot turn into Analytics Engine SQL API traffic. Not billable against the daily quota.",
        security: [{ ApiKey: [] }],
        responses: { 200: { description: "usage", content: { "application/json": { schema: { type: "object", properties: {
          release: { type: "string" }, tier: { type: "string" },
          daily_quota: { oneOf: [{ type: "integer" }, { type: "string", enum: ["unlimited"] }] }, max_typings: { type: "integer" },
          usage: { type: "object", properties: { today: { type: "object" }, "7d": { type: "object" }, "30d": { type: "object" } } } } } } } },
          401: { description: "missing or invalid X-API-Key", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          503: { description: "usage reporting not configured on this deployment", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } } },
      "/admin/usage": { get: { summary: "Operator dashboard: deployment-wide usage, protected by a separate ADMIN_TOKEN secret",
        description: "Authorization: Bearer <ADMIN_TOKEN>, a secret distinct from every customer API key, never accepted as one. Totals for 24h/7d/30d " +
          "(calls, unique key labels, anonymous calls), a 30-day daily series, breakdowns by endpoint, tier and status class, the top 20 key labels by " +
          "calls, p50/p95 latency and the overall error rate, and an unmet-requests report: per request shape the service cannot fully serve, " +
          "requests, distinct callers (keyed, paid, repeat), endpoints and a ranking score over 30 days — counts of shapes, never the strings. " +
          "JSON by default; Accept: text/html or ?format=html returns a small self-contained HTML dashboard with inline SVG bar charts, no external assets.",
        parameters: [{ name: "format", in: "query", required: false, schema: { type: "string", enum: ["html"] } }],
        responses: { 200: { description: "usage (JSON or, with Accept: text/html or ?format=html, an HTML dashboard)" },
          401: { description: "missing or invalid admin token", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          503: { description: "admin dashboard or usage reporting not configured on this deployment", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } } },
      "/mcp": { post: { summary: "Remote MCP endpoint (Streamable HTTP transport, JSON-RPC 2.0, stateless)",
        description: "Tools: verify_text, normalize_allele, allele_info, match_score, check_typing, donor_compat, validate_gl_string, crosscheck_results, pgx_lookup, pgx_pair, translate_names, release_diff, allele_history, reduce_typing, beta_signup, research_access, about. " +
          "Every tool call but about, beta_signup and research_access consumes one call of the caller's daily quota, the same one /v1/* spends. donor_compat, pgx_lookup and pgx_pair are decision support only; not a medical device. beta_signup and research_access are the only tools that write. Same input rule as REST: send allele names, typing strings, GL strings and HLA report text, never patient identifiers. See the MCP for agents section above.",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object",
          required: ["jsonrpc", "method"],
          properties: { jsonrpc: { type: "string", enum: ["2.0"] }, id: {}, method: { type: "string" }, params: { type: "object" } } } } } },
        responses: { 200: { description: "JSON-RPC 2.0 response or error" }, 202: { description: "notification acknowledged (no body)" },
          405: { description: "GET not supported" },
          429: { description: "rate limited (per-minute burst). A spent DAILY quota is not a 429 here: it is a 200 JSON-RPC result whose tool result has isError:true and names the UTC-midnight reset, with x-hla-verify-daily-remaining: 0 and Retry-After on the response." } } } },
    },
  };
}
