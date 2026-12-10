"""HLA-Verify — the HLA-Bench graders as a verification API.

Licence: PolyForm Noncommercial 1.0.0 (sci_envs/service/LICENSE) — unlike the
rest of this repository (Apache-2.0). Commercial use requires a licence:
Brelsford Software LLC (hello@hlaverify.com).

Deterministic, no LLM anywhere: every answer is computed from a pinned
IPD-IMGT/HLA release (fetched at runtime, never redistributed; CC-BY-ND
attribution in every response). Stores nothing; logs counts, not content.

Run:  uvicorn sci_envs.service.app:app --host 0.0.0.0 --port 8000
Env:  HLA_VERIFY_TAG        release tag to pin (default v3.66.0-alpha)
      HLA_VERIFY_API_KEYS   comma-separated keys; unset = open (demo mode)
"""
from __future__ import annotations

import os
import time

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field

from sci_envs.reference.imgt import (ImgtReference, ImgtError, split_allele, strip_prefix, is_legacy_name,
                                     cw_to_c, MAC_RE, XX_RE, LG_RE)
from sci_envs.families.nomenclature.normalize import (normalize, resolve_name, legacy_to_colon,
                                                     normalize_lenient, resolve_lenient)
from sci_envs.families.matching.rules import FRAMEWORKS, score
from sci_envs.service import lab
from sci_envs.service import crosscheck
from sci_envs.families.nomenclature.hats import hats_names

TAG = os.environ.get("HLA_VERIFY_TAG", "v3.66.0-alpha")
ATTRIBUTION = ("Computed from IPD-IMGT/HLA (Barker DJ et al., Nucleic Acids Res 2025), "
               "fetched at runtime from the ANHIG/IMGTHLA mirror under CC-BY-ND.")

app = FastAPI(title="HLA-Verify", version="0.1.0",
              description="Deterministic validation of HLA nomenclature and match arithmetic against a pinned "
                          "IPD-IMGT/HLA release. Send allele names, typing strings, GL strings and report text "
                          "about HLA typing; never patient identifiers.")
_ref: ImgtReference | None = None
_stats = {"started": time.time(), "requests": 0, "tokens_checked": 0}


def ref() -> ImgtReference:
    global _ref
    if _ref is None:
        _ref = ImgtReference.load(TAG)
    return _ref


def pf():
    return lab.get_protein_facts(ref())


def _auth(request: Request) -> None:
    keys = os.environ.get("HLA_VERIFY_API_KEYS", "")
    if not keys:
        return  # demo mode
    if request.headers.get("x-api-key", "") not in {k.strip() for k in keys.split(",") if k.strip()}:
        raise HTTPException(401, "missing or invalid X-API-Key")


class VerifyIn(BaseModel):
    text: str = Field(..., max_length=200_000,
                      description="HLA typing report text or model output about HLA, with patient "
                                  "identifiers removed first. Allele names and HLA content only.")


class NormalizeIn(BaseModel):
    typings: list[str] = Field(..., max_length=5_000,
                               description="Reported typing strings, any era. Allele strings only, "
                                           "never patient identifiers.")


class MatchIn(BaseModel):
    framework: str = Field("8/8", description="6/6, 8/8, 10/10, 12/12, or antigen")
    recipient: dict[str, list[str]] = Field(..., description='{"A": ["A*02:01", "A*24:02"], ...} any nomenclature era')
    donor: dict[str, list[str]]


STATUS_HELP = {
    "valid": "assigned in this release (or a valid lower-resolution prefix)",
    "group": "a G/P group name in this release",
    "deleted": "was assigned once, no longer current — see successor",
    "fabricated_group": "shaped like a G/P group but no such group exists",
    "hallucinated": "no such name in any release back to 1.05.0 — fabricated",
    "mac_code": "an NMDP multiple allele code (reporting shorthand for an allele list) — not expanded or checked here",
    "out_of_scope": "a KIR allele name (IPD-KIR) — a gene family outside IPD-IMGT/HLA, not checked here",
}

# Standard field-count meanings (issue #102): what each resolution level does and does not
# distinguish. 4-field (full_sequence) is deliberately left out — optional, and nothing below
# asks for it, since only names with fewer than four fields carry the ambiguity this field
# exists to explain.
_RESOLUTION_LEVELS = {
    1: ("allele_group", "the allele group (first field) only; not protein, coding or non-coding differences"),
    2: ("protein", "protein sequence differences; not synonymous coding or non-coding differences"),
    3: ("coding_sequence", "synonymous coding differences; not intron/UTR differences"),
}


def _resolution_of(fields: int) -> dict | None:
    r = _RESOLUTION_LEVELS.get(fields)
    return {"fields": fields, "level": r[0], "distinguishes": r[1]} if r else None


def _fields_of(raw: str) -> int | None:
    """normalize.name_parts() field count, reported-shorthand-aware (legacy spellings, the
    old Cw label, two-field lg notation), so a caller gets the same number regardless of
    which era they typed in. None for anything that isn't a plain allele name (XX/MAC
    codes, G/P groups) — those are not what this field is for."""
    t = strip_prefix(raw).strip()
    if LG_RE.match(t):
        return 2
    c = cw_to_c(t) or (legacy_to_colon(t) if is_legacy_name(t) else t)
    if not c:
        return None
    try:
        _, fields, _ = split_allele(c)
    except ImgtError:
        return None
    return len(fields)


@app.get("/healthz")
def healthz():
    r = ref()
    return {"ok": True, "release": r.release, "alleles": len(r.manifest), "uptime_s": int(time.time() - _stats["started"])}


@app.post("/v1/verify")
def verify(body: VerifyIn, _: None = Depends(_auth)):
    r = ref()
    _stats["requests"] += 1
    buckets = r.classify_tokens(body.text)
    tokens = []
    for status, toks in buckets.items():
        for t in toks:
            row = {"token": t, "status": status, "note": STATUS_HELP[status]}
            if status == "deleted":
                # A legacy spelling (A*0223, Cw*04:09N) may be known only by its current form.
                current = cw_to_c(t) or (legacy_to_colon(t) if is_legacy_name(t) else None)
                succ = r.renamed_to(t) or (r.renamed_to(current) if current else None)
                if succ:
                    row["successor"] = succ
            if status in ("valid", "deleted"):
                # lg notation at any field count (A*02:01g, MICA*238g) is classified by the name it
                # abbreviates, so the facts and the flag come from that name, as the Worker reads it.
                n = normalize(r, t[:-1]) if t.endswith("g") else normalize(r, t)
                if t.endswith("g") and n["allele_2field"] != "UNRESOLVABLE":
                    n["flags"] = ";".join(sorted(set(filter(None, n["flags"].split(";"))) | {"lg_notation"}))
                if n["allele_2field"] != "UNRESOLVABLE":
                    row["current_2field"], row["g_group"] = n["allele_2field"], n["g_group"]
                    if n["flags"]:
                        row["flags"] = n["flags"].split(";")
            if status == "valid":
                fields = _fields_of(t)
                if fields is not None and fields < 4:
                    row["resolution"] = _resolution_of(fields)
            tokens.append(row)
    tokens.sort(key=lambda x: x["token"])
    _stats["tokens_checked"] += len(tokens)
    counts = {k: len(v) for k, v in buckets.items()}
    return {"release": r.release, "tokens": tokens, "counts": counts,
            "clean": counts["hallucinated"] == 0 and counts["fabricated_group"] == 0 and counts["deleted"] == 0,
            "attribution": ATTRIBUTION}


@app.post("/v1/normalize")
def normalize_batch(body: NormalizeIn, _: None = Depends(_auth)):
    r = ref()
    _stats["requests"] += 1
    rows = []
    for s in body.typings:
        name, flags = resolve_lenient(r, s)
        n = normalize_lenient(r, s)
        rows.append({"reported": s, "current_name": name or "UNRESOLVABLE",
                     "allele_2field": n["allele_2field"], "g_group": n["g_group"],
                     "flags": n["flags"].split(";") if n["flags"] else []})
    return {"release": r.release, "rows": rows, "attribution": ATTRIBUTION}


@app.post("/v1/match")
def match(body: MatchIn, _: None = Depends(_auth)):
    """Donor-recipient match verdict under the published rules R1-R6 (sci_envs/families/matching/rules.py)."""
    r = ref()
    _stats["requests"] += 1
    if body.framework not in FRAMEWORKS:
        raise HTTPException(422, f"framework must be one of {sorted(FRAMEWORKS)}")
    for side in (body.recipient, body.donor):
        if len(side) > 24 or any(len(v) > 4 or any(len(x) > 64 for x in v) for v in side.values()):
            raise HTTPException(422, "at most 24 loci and 4 reported alleles per locus")
    s = score(r, body.framework, body.recipient, body.donor)
    return {"release": r.release, "framework": body.framework, "count": s["count"], "verdicts": s["verdicts"],
            "hvg_mismatches": s["hvg_mismatches"], "gvh_mismatches": s["gvh_mismatches"], "flags": s["flags"],
            "attribution": ATTRIBUTION}


def _reported_form(bare: str):
    """The reported-typing shorthands /v1/normalize accepts, for /v1/allele: -> (flags, name_it_stands_for).
    Mirrors normalize.resolve_name(): Cw -> MAC -> XX -> lg -> legacy. ([], None) for a plain name;
    (['mac_code'], None) for an NMDP multiple allele code, which is recognised but never expanded.
    The legacy ``Cw`` locus label (Cw*07:02, Cw*07:XX) adds ``deprecated_name`` to whatever the
    ``C`` name is."""
    c = cw_to_c(bare)
    if c is not None:
        flags, stands_for = _reported_form(c)
        if flags == ["mac_code"]:
            return flags, None
        return ["deprecated_name"] + flags, stands_for or c
    if MAC_RE.match(bare) and not XX_RE.match(bare):
        return ["mac_code"], None
    m = XX_RE.match(bare)
    if m:
        return ["xx_code"], f"{m.group(1)}*{m.group(2)}"
    m = LG_RE.match(bare)
    if m:
        return ["lg_notation"], f"{m.group(1)}*{m.group(2)}:{m.group(3)}"
    if is_legacy_name(bare):
        return ["deprecated_name"], legacy_to_colon(bare)
    return [], None


@app.get("/v1/allele/{name:path}")
def allele(name: str, _: None = Depends(_auth)):
    r = ref()
    _stats["requests"] += 1
    name = name.strip()
    bare = strip_prefix(name)   # looked up without the optional 'HLA-'; echoed back as given
    # Reported-typing shorthands resolve to the name they stand for, and the answer carries the
    # flag and `resolves_to` so nothing is converted silently (same vocabulary as /v1/normalize).
    forms, stands_for = _reported_form(bare)
    if forms == ["mac_code"]:
        return {"release": r.release, "name": name, "status": "mac_code", "note": STATUS_HELP["mac_code"],
                "flags": ["mac_code"], "attribution": ATTRIBUTION}
    if forms:
        if stands_for is None:
            raise HTTPException(404, f"{name!r} is not assigned in release {r.release}")
        try:
            out = _allele_facts(r, stands_for, stands_for)
        except HTTPException:
            raise HTTPException(404, f"{name!r} stands for {stands_for!r}, which is not assigned in release {r.release}")
        out["name"] = name
        out["resolves_to"] = stands_for
        out["flags"] = forms
        return out
    return _allele_facts(r, bare, name)


def _allele_facts(r: ImgtReference, bare: str, name: str) -> dict:
    if r.is_deleted(bare):
        succ = r.renamed_to(bare)
        return {"release": r.release, "name": name, "status": "deleted", "successor": succ, "attribution": ATTRIBUTION}
    if r.is_group_name(bare):
        members = r.g_members(bare) or r.p_members(bare)
        out = {"release": r.release, "name": name, "status": "group",
               "group_type": "G" if bare.endswith("G") else "P",
               "members_count": len(members), "members_sample": members[:10], "attribution": ATTRIBUTION}
        hs = hats_names(r, bare)
        if hs:
            out["hats"] = hs
        ligs = lab.ligands(r, pf(), bare)
        if ligs is not None:
            out["ligands"] = ligs
        return out
    try:
        exists = r.exists(bare)
        prefix = (not exists) and r._valid_prefix(bare)
    except ImgtError:
        raise HTTPException(404, f"{name!r} is not a parseable HLA allele name")
    if not exists and not prefix:
        raise HTTPException(404, f"{name!r} is not assigned in release {r.release}")
    out = {"release": r.release, "name": name, "status": "assigned" if exists else "valid_prefix",
           "attribution": ATTRIBUTION}
    if exists:
        out.update({"g_group": r.g_group(bare) or None, "p_group": r.p_group(bare) or None,
                    "first_release": r.first_release(bare), "confirmed": r.confirmed(bare)})
        sero = r.serology(bare)
        if sero is not None:
            import dataclasses
            d = dataclasses.asdict(sero)
            out["serology"] = {k: list(v) for k, v in d.items() if k != "allele" and v}
        if split_allele(bare)[2] == "N":
            out["null_allele"] = True
    else:
        locus, fields, suffix = split_allele(bare)
        members = r.expand(f"{locus}*{':'.join(fields)}")
        if suffix:  # a prefix carrying a suffix names only the members that share it
            members = [m for m in members if split_allele(m)[2] == suffix]
        out["members_count"] = len(members)
        out["members_sample"] = members[:10]
        fields = _fields_of(bare)
        if fields is not None:
            resolution = _resolution_of(fields)
            if resolution is not None:
                out["resolution"] = resolution
    hs = hats_names(r, bare)
    if hs:
        out["hats"] = hs
    ligs = lab.ligands(r, pf(), bare)
    if ligs is not None:
        out["ligands"] = ligs
    return out


@app.post("/v1/typing/check")
async def typing_check(request: Request, _: None = Depends(_auth)):
    """QC-check one typing (all loci): resolution, renames, locus mismatches, null
    alleles, too-many/single/homozygous, KIR-ligand/B-leader profile, DRB3/4/5."""
    r = ref()
    _stats["requests"] += 1
    body = await request.json()
    typing = body.get("typing") if isinstance(body, dict) else None
    err = lab.validate_typing(typing, "typing")
    if err:
        raise HTTPException(422, err)
    out = lab.check_typing(r, pf(), typing)
    _stats["tokens_checked"] += sum(len(v) for v in typing.values())
    return out


@app.post("/v1/compat")
async def compat(request: Request, _: None = Depends(_auth)):
    """Donor/recipient immunogenetic compatibility: HLA-B leader (Petersdorf 2020)
    and KIR ligand (C1/C2/Bw4) comparison. Decision support only; not a medical device."""
    r = ref()
    _stats["requests"] += 1
    body = await request.json()
    recipient = body.get("recipient") if isinstance(body, dict) else None
    donor = body.get("donor") if isinstance(body, dict) else None
    err = lab.validate_typing(recipient, "recipient") or lab.validate_typing(donor, "donor")
    if err:
        raise HTTPException(422, err)
    out = lab.compat(r, pf(), recipient, donor)
    _stats["tokens_checked"] += sum(len(v) for v in recipient.values()) + sum(len(v) for v in donor.values())
    return out


@app.post("/v1/glstring")
async def glstring(request: Request, _: None = Depends(_auth)):
    """Validate and normalize a GL String (^ | + ~ / grammar)."""
    r = ref()
    _stats["requests"] += 1
    body = await request.json()
    gl = body.get("gl") if isinstance(body, dict) else None
    try:
        out = lab.gl_string(r, gl)
    except ValueError as e:
        raise HTTPException(422, str(e))
    _stats["tokens_checked"] += lab.count_gl_tokens(gl.strip())
    return out


@app.post("/v1/crosscheck")
async def crosscheck_route(request: Request, _: None = Depends(_auth)):
    """Check another tool's results (two-field names, G groups, HATS antigens, DQ heterodimers)."""
    r = ref()
    _stats["requests"] += 1
    body = await request.json()
    items = body.get("items") if isinstance(body, dict) else None
    err = crosscheck.validate(items)
    if err:
        raise HTTPException(422, err)
    _stats["tokens_checked"] += len(items)
    return crosscheck.crosscheck(r, items, ATTRIBUTION)


@app.get("/", response_class=HTMLResponse)
def home():
    return DEMO_HTML.replace("__RELEASE__", ref().release)


DEMO_HTML = """<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>HLA-Verify</title><style>
body{font-family:system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;background:#fafaf7;color:#1a1a18}
textarea{width:100%;min-height:110px;font:13px/1.5 ui-monospace,monospace;padding:.6rem;border:1px solid #c9c5ba;border-radius:8px;box-sizing:border-box}
button{background:#2f5d3a;color:#fff;border:0;border-radius:8px;padding:.55rem 1.2rem;font-size:14px;cursor:pointer;margin-top:.5rem}
.tok{display:inline-block;margin:.15rem;padding:.2rem .55rem;border-radius:6px;font:12px ui-monospace,monospace}
.valid{background:#dcefdc}.group{background:#dbe7f6}.deleted{background:#fdeece}.hallucinated,.fabricated_group{background:#f8d7d7}.mac_code{background:#ece6f7}.out_of_scope{background:#e6e6e6}
small{color:#6b6a64}#out{margin-top:1rem}h1{font-size:1.4rem}code{background:#eeece6;padding:.1rem .3rem;border-radius:4px}</style></head><body>
<h1>HLA-Verify</h1>
<p>Paste anything — a typing report, an AI answer, a note. Every allele-shaped token is checked
<b>deterministically</b> against IPD-IMGT/HLA <b>__RELEASE__</b>. No LLM. Fabricated names glow red.</p>
<textarea id="t">Patient typing: A*0101, B*15:504:01, DRB1*14:06. Assistant suggested DQB1*05:03:26:99 (DQB1*05:03:01G).</textarea><br>
<button onclick="go()">Verify</button>
<div id="out"></div>
<p><small>API: <code>POST /v1/verify {"text": …}</code> · <code>POST /v1/normalize {"typings": […]}</code> ·
<code>GET /v1/allele/A*01:01</code> · docs at <a href="/docs">/docs</a>. Nothing you paste is stored.</small></p>
<script>
async function go(){
  const r = await fetch('/v1/verify',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({text:document.getElementById('t').value})});
  const d = await r.json(); const o = document.getElementById('out'); o.innerHTML='';
  const v = document.createElement('p');
  v.innerHTML = (d.clean ? '✅ <b>Clean</b> — every name is real and current.'
    : '⚠️ <b>Problems found</b> — ' + (d.counts.hallucinated+d.counts.fabricated_group) + ' fabricated, ' + d.counts.deleted + ' outdated.')
    + (d.counts.mac_code ? ' ' + d.counts.mac_code + ' NMDP code(s) not checked.' : '')
    + (d.counts.out_of_scope ? ' ' + d.counts.out_of_scope + ' KIR name(s) out of scope.' : '');
  o.appendChild(v);
  for (const t of d.tokens){
    const s = document.createElement('span'); s.className = 'tok ' + t.status;
    s.title = t.note + (t.successor ? ' → ' + t.successor : '') + (t.g_group ? ' · G: ' + t.g_group : '');
    s.textContent = t.token + (t.status==='deleted' && t.successor ? ' → ' + t.successor : '') +
      (t.status==='hallucinated' ? ' ✗' : t.status==='fabricated_group' ? ' ✗' : '');
    o.appendChild(s);
  }
  const a = document.createElement('p'); a.innerHTML='<small>'+d.attribution+' Release '+d.release+'.</small>'; o.appendChild(a);
}
</script></body></html>"""
