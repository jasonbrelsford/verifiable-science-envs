"""/v1/crosscheck: check another tool's HLA results against IPD-IMGT/HLA.

A caller sends what their own tool (a reduction library, a LIMS, a matching
program, a spreadsheet) produced, one item per result, and gets a verdict for each:

    {"items": [{"kind": "two_field", "input": "A*02:01:01:01", "claim": "A*02:01"}, ...]}

Kinds:
  two_field       claim is the current two-field name of `input` (normalize allele_2field)
  g_group         claim is the G group of `input` (normalize g_group); for an allele in no
                  G group, NONE or the allele's own current name (as reduction tools write it)
  hats            claim is one of the HATS antigen names of `input` (e.g. DQA05, DQ2, DR17)
  dq_heterodimer  `input` is a GL String naming a DQA1~DQB1 haplotype (or a genotype of
                  two); claim is one of its DQ heterodimer antigens (DQA05~DQ2) or common
                  names (DQ2.5)

Verdicts: pass, fail, or unresolvable (this release cannot compute the expected value
for `input`, so the claim is not judged). edge/src/engine.js crosscheck() mirrors this
module; a change here lands in both, plus edge/test/gen_fixtures.py, in one PR.
"""
from __future__ import annotations

from sci_envs.reference.imgt import ImgtReference, strip_prefix
from sci_envs.families.nomenclature.normalize import normalize, resolve_name
from sci_envs.families.nomenclature.hats import hats_names

KINDS = ("two_field", "g_group", "hats", "dq_heterodimer")
MAX_ITEMS = 5_000
MAX_INPUT = 256
MAX_CLAIM = 64


def validate(items) -> str | None:
    """None when `items` is a well-formed crosscheck request, else the 422 detail."""
    if not isinstance(items, list):
        return "items must be a list of {kind, input, claim} objects"
    if len(items) > MAX_ITEMS:
        return f"at most {MAX_ITEMS} items"
    for i, it in enumerate(items):
        if not isinstance(it, dict):
            return f"items[{i}] must be an object with kind, input and claim"
        if it.get("kind") not in KINDS:
            return f"items[{i}].kind must be one of {', '.join(KINDS)}"
        inp, claim = it.get("input"), it.get("claim")
        if not isinstance(inp, str) or not inp.strip() or len(inp) > MAX_INPUT:
            return f"items[{i}].input must be a non-empty string of at most {MAX_INPUT} characters"
        if not isinstance(claim, str) or not claim.strip() or len(claim) > MAX_CLAIM:
            return f"items[{i}].claim must be a non-empty string of at most {MAX_CLAIM} characters"
    return None


def _expected(ref: ImgtReference, kind: str, inp: str):
    """The value(s) this release gives for `inp`, or None when it cannot compute one."""
    if kind in ("two_field", "g_group"):
        n = normalize(ref, inp)
        v = n["allele_2field"] if kind == "two_field" else n["g_group"]
        return None if v == "UNRESOLVABLE" else v
    if kind == "hats":
        name, _ = resolve_name(ref, inp)
        hs = hats_names(ref, name) if name else []
        return hs or None
    from sci_envs.service.lab import gl_string     # dq_heterodimer
    entries = gl_string(ref, inp).get("dq_heterodimers", [])
    out = sorted({x for e in entries for x in e["antigens"] + e["names"]})
    return out or None


def crosscheck(ref: ImgtReference, items: list[dict], attribution: str) -> dict:
    rows, counts = [], {"pass": 0, "fail": 0, "unresolvable": 0}
    for it in items:
        kind, inp, claim = it["kind"], it["input"].strip(), it["claim"].strip()
        exp = _expected(ref, kind, inp)
        if exp is None:
            verdict = "unresolvable"
        elif kind == "g_group" and exp == "NONE":
            # an allele in no G group: NONE, or the allele itself as reduction tools write it
            name, _ = resolve_name(ref, inp)
            verdict = "pass" if strip_prefix(claim) in ("NONE", name) else "fail"
        elif kind in ("two_field", "g_group"):
            verdict = "pass" if strip_prefix(claim) == exp else "fail"
        else:
            verdict = "pass" if strip_prefix(claim) in exp else "fail"
        counts[verdict] += 1
        rows.append({"kind": kind, "input": inp, "claim": claim, "verdict": verdict, "expected": exp})
    return {"release": ref.release, "items": rows, "counts": counts,
            "all_pass": bool(rows) and counts["pass"] == len(rows), "attribution": attribution}
