"""Family C — donor–recipient matching: an executable encoding of published rules.

Every verdict is computed from the pinned release's own files (Allelelist,
Deleted_alleles, rel_dna_ser, rel_ser_ser) — no frequencies, no licensed data.
Where accredited labs are known to diverge, we encode ONE documented
interpretation (below) and tag the divergent inputs as the `edge_case` slice
rather than pretending consensus.

v0 rule choices (stated so a lab director can audit them):
R1. Names are normalized with the family-A normalizer first: deleted names are
    chased to successors, legacy strings converted; comparison happens at the
    2-field level, keeping an expression suffix only when all full-resolution
    alleles under the name share it (so A*24:09N never collapses into A*24:09).
    A G/P group name (A*02:01:01G, DPB1*04:01P), the XX code (A*02:XX) and the
    two-field "lg" notation (A*02:01g) are accepted as reported typings: a group
    compares by the 2-field name it is written under and its antigen is taken
    from its members; XX is the first-field prefix (resolution_insufficient at
    allele level); an NMDP MAC code (A*02:AB) is not expanded and is unresolvable.
    A formatting variant that resolves once cleaned (a*02:01, A*02 :01, A0201) is read as
    the cleaned name and raises `format_variant` (normalize.resolve_lenient).
    A slash list in one slot (A*02:01/A*02:05, or A*02:01/02:05 with the locus written
    once) raises `allele_list` and is usable only when every name in it gives the same
    token at the locus's level (the same 2-field name, or the same antigen); otherwise
    the locus is `potential`.
    A serologic antigen (A2, B44, Cw6, DR4, DQ2, or a bare 1-2 digit number under its
    locus key) raises `serology_input`. At an antigen-level locus it is the antigen
    itself when this release maps some allele at that locus to it (rel_dna_ser.txt via
    R3) and it is not a broad antigen with splits (A9, B12, DR2: the allele-derived
    antigens are the splits, so a broad cannot be compared and is UNCERTAIN); an
    antigen of another locus, or one no allele maps to, is UNCERTAIN. At an
    allele-level locus a serologic typing is too coarse (R6).
R2. Allele-level match at a locus = equality of those 2-field names, counted
    per chromosome: matched = size of the multiset intersection of the two
    pairs; bidirectional mismatches at the locus = 2 - matched.
R3. Antigen-level: each expressed allele maps to the first antigen of the most
    confident non-empty WMDA column (unambiguous > possible > assumed > expert)
    across the *unsuffixed* full-resolution members that WMDA maps (a hidden N variant under an expressed name must not poison the antigen); if the mapped members
    disagree, or none is mapped, the antigen is UNCERTAIN and any verdict that
    depends on it is `potential`. Antigen '0' and expression
    suffix N both mean "expresses no antigen": a null allele contributes
    nothing to the antigen set (the A*24:09N trap) and raises `null_allele`.
    Since IPD-IMGT/HLA 3.64.0, that WMDA column value can itself be a 4-digit
    "associated antigen" code (e.g. `0201`) rather than the classic 1-2 digit
    broad/split code (`2`) it used to be (docs/research-rel_dna_ser-3.65.md);
    such a value is first collapsed via `ImgtReference.classic_antigen()`
    (which resolves it through rel_ser_ser.txt's AssociatedAntigen column,
    landing on whichever of broad/split that file currently attaches the code
    to — usually the split, e.g. `2402`->A24 not A9, since rel_ser_ser.txt
    nests associated-antigen lists under the split row when one exists) before
    it is compared. A member whose value doesn't (yet) resolve — the code is
    missing from this release's rel_ser_ser.txt — contributes nothing to the
    antigen set, same as a member WMDA doesn't map at all; if that leaves no
    antigen, the locus is UNCERTAIN, not silently dropped.
R4. Direction (for homozygous cases): HvG mismatches = donor 2-field names
    absent from the recipient (host attacks graft); GvH = recipient names
    absent from the donor. The bidirectional per-locus count of R2 equals
    max(HvG, GvH) at that locus.
R5. Frameworks: 6/6 = A, B at antigen level + DRB1 at allele level;
    8/8 = A, B, C, DRB1 allele level; 10/10 adds DQB1; 12/12 adds DPB1;
    'antigen' = A, B, C, DRB1, DQB1 at antigen level. DQA1/DPA1 and DPB1 TCE
    permissiveness are deliberately out of scope in v0.
R6. If any typing at a scored locus cannot be resolved to 2-field resolution
    (unresolvable name, a first-field-only typing such as A*02 or A*02:XX at an
    allele-level locus, or antigen UNCERTAIN at an antigen-level locus), that
    locus's verdict is `potential`, the `resolution_insufficient` flag is set,
    and the locus is EXCLUDED from the numeric count's denominator — a
    confident count over unresolvable typing is exactly the error we grade
    models down for.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Optional

from sci_envs.reference.imgt import ImgtReference, split_allele, SEROLOGY_LOCUS
from sci_envs.families.nomenclature.normalize import normalize_lenient, resolve_lenient, _members

FRAMEWORKS: dict[str, list[tuple[str, str]]] = {
    "6/6": [("A", "antigen"), ("B", "antigen"), ("DRB1", "allele")],
    "8/8": [("A", "allele"), ("B", "allele"), ("C", "allele"), ("DRB1", "allele")],
    "10/10": [("A", "allele"), ("B", "allele"), ("C", "allele"), ("DRB1", "allele"), ("DQB1", "allele")],
    "12/12": [("A", "allele"), ("B", "allele"), ("C", "allele"), ("DRB1", "allele"), ("DQB1", "allele"), ("DPB1", "allele")],
    "antigen": [("A", "antigen"), ("B", "antigen"), ("C", "antigen"), ("DRB1", "antigen"), ("DQB1", "antigen")],
}

NULL = "∅"          # expresses no antigen (suffix N, or WMDA antigen '0')
UNCERTAIN = "?"     # WMDA gives no unambiguous antigen, or members disagree


@dataclass
class LocusVerdict:
    locus: str
    level: str                      # 'allele' | 'antigen'
    verdict: str                    # 'match' | 'mismatch' | 'potential'
    mismatches: int                 # bidirectional, 0-2 (0 when potential)
    hvg: int = 0                    # donor names foreign to recipient
    gvh: int = 0                    # recipient names foreign to donor
    flags: list[str] = field(default_factory=list)


def two_field(ref: ImgtReference, reported: str) -> Optional[str]:
    """Family-A normalization to the comparable 2-field name (R1). None = unresolvable,
    which includes a first-field-only typing (A*02, A*02:XX): it names a family, not a
    2-field allele, so it cannot be compared at allele level (R6). A one-field name that is
    itself an assigned allele (MICA*008) stays comparable."""
    n = normalize_lenient(ref, reported)
    if n["allele_2field"] == "UNRESOLVABLE":
        return None
    two = n["allele_2field"]
    if ":" not in two.split("*", 1)[1] and not ref.exists(two):
        return None
    return two


def antigen_of(ref: ImgtReference, reported: str) -> str:
    """WMDA antigen for one reported typing (R3). NULL / UNCERTAIN sentinels."""
    name, _ = resolve_lenient(ref, reported)
    if name is None:
        return UNCERTAIN
    if ref.is_group_name(name):           # G/P group typing: its members speak for it
        locus = name.split("*", 1)[0]
        members = _members(ref, name)
    else:
        locus, fields, suffix = split_allele(name)
        if suffix == "N":
            return NULL
        if ref.exists(name):
            members = [name]
        else:                             # lower-resolution prefix, possibly with a shared suffix
            members = ref.expand(f"{locus}*{':'.join(fields)}")
            if suffix:
                members = [m for m in members if split_allele(m)[2] == suffix]
    if not members:
        return UNCERTAIN
    antigens = set()
    for m in members:
        if split_allele(m)[2]:            # suffixed members (incl. hidden N) do not speak
            continue                      # for an unsuffixed reported name
        s = ref.serology(m)
        if s is None:
            continue                      # WMDA maps only a subset of full alleles
        best = s.best if s.best else None
        if best:
            mapped = ref.classic_antigen(locus, best[0])
            if mapped is not None:        # None = 4-digit code not yet in rel_ser_ser.txt
                antigens.add(mapped)
    if len(antigens) != 1:                # nothing mapped, or members disagree
        return UNCERTAIN
    a = antigens.pop()
    return NULL if a == "0" else a


# Serologic antigens as match input (R1). The loci typed serologically, and the prefix
# each antigen name is written with.
SEROLOGY_INPUT_LOCI = ("A", "B", "C", "DRB1", "DQB1")
_SER_PREFIX = {"A": "A", "B": "B", "C": "C", "CW": "C", "DR": "DRB1", "DQ": "DQB1"}
_SER_RE = re.compile(r"^(?:HLA-)?(A|B|CW|C|DR|DQ)([0-9]{1,2})$", re.IGNORECASE)
_SER_BARE_RE = re.compile(r"^[0-9]{1,2}$")
_LIST_FIELDS_RE = re.compile(r"^[0-9]{2,}(?::[0-9]{2,}){0,3}[A-Za-z]?$")


@lru_cache(maxsize=4)
def serology_inputs(ref: ImgtReference) -> dict[str, dict[str, list[str]]]:
    """locus -> {"antigens": antigens some unsuffixed allele maps to (R3's columns, collapsed
    with classic_antigen), "broad": broad antigens with splits in rel_ser_ser.txt}. Exported
    to the Worker's manifest (edge_export) so both read the same sets."""
    out = {}
    for locus in SEROLOGY_INPUT_LOCI:
        antigens = set()
        for m in ref.alleles(locus):
            if split_allele(m)[2]:
                continue
            s = ref.serology(m)
            if s is None:
                continue
            for v in s.best:
                c = ref.classic_antigen(locus, v)
                if c and c not in ("0", "?"):
                    antigens.add(c)
        broad = {b for (lab, b, splits, _a) in ref.serology_relations
                 if lab == SEROLOGY_LOCUS[locus] and b and splits}
        out[locus] = {"antigens": sorted(antigens, key=lambda x: (len(x), x)),
                      "broad": sorted(broad, key=lambda x: (len(x), x))}
    return out


def serology_antigen(ref: ImgtReference, locus: str, reported: str) -> Optional[str]:
    """The antigen a serologic typing stands for at `locus` (R1), UNCERTAIN when it cannot
    be compared, None when `reported` is not a serologic antigen name."""
    t = reported.strip()
    m = _SER_RE.match(t)
    if m:
        if _SER_PREFIX[m.group(1).upper()] != locus:
            return UNCERTAIN
        a = str(int(m.group(2)))
    elif _SER_BARE_RE.match(t) and locus in SEROLOGY_INPUT_LOCI:
        a = str(int(t))
    else:
        return None
    sets = serology_inputs(ref).get(locus)
    if sets is None or a in sets["broad"] or a not in sets["antigens"]:
        return UNCERTAIN
    return a


def list_pieces(reported: str) -> Optional[list[str]]:
    """The names in a slash list (A*02:01/A*02:05, A*02:01/02:05), None if not one."""
    if "/" not in reported:
        return None
    pieces = [p.strip() for p in reported.strip().split("/")]
    if len(pieces) < 2 or "*" not in pieces[0] or any(not p for p in pieces):
        return None
    locus = pieces[0].split("*", 1)[0]
    return [pieces[0]] + [p if "*" in p else (f"{locus}*{p}" if _LIST_FIELDS_RE.match(p) else p)
                          for p in pieces[1:]]


def slot_token(ref: ImgtReference, locus: str, reported: str, level: str):
    """-> (token, flags) for one reported typing at one locus: the 2-field name (None when
    unresolvable) at allele level, the antigen (NULL / UNCERTAIN sentinels) at antigen level."""
    pieces = list_pieces(reported)
    if pieces is not None:
        toks = [slot_token(ref, locus, p, level)[0] for p in pieces]
        bad = None if level == "allele" else UNCERTAIN
        if any(t is None or t == UNCERTAIN for t in toks) or len(set(toks)) != 1:
            return bad, {"allele_list"}
        return toks[0], {"allele_list"}
    if level == "allele":
        t = two_field(ref, reported)
        if t is None and serology_antigen(ref, locus, reported) is not None:
            return None, {"serology_input"}
        return t, set()
    t = antigen_of(ref, reported)
    if t == UNCERTAIN:
        a = serology_antigen(ref, locus, reported)
        if a is not None:
            return a, {"serology_input"}
    return t, set()


def _pair_tokens(ref: ImgtReference, pair: list[str], level: str, locus: str = "") -> Optional[list[str]]:
    """The two comparable tokens for one locus of one person, or None if unresolvable."""
    out = []
    for reported in pair:
        t, _ = slot_token(ref, locus, reported, level)
        if level == "allele":
            if t is None:
                return None
        else:
            if t == UNCERTAIN:
                return None
            # a null expresses nothing: drop it from the antigen multiset (R3)
            if t == NULL:
                continue
        out.append(t)
    return out


def locus_verdict(ref: ImgtReference, locus: str, level: str,
                  recipient: list[str], donor: list[str]) -> LocusVerdict:
    flags = []
    for reported in recipient + donor:
        name, fl = resolve_lenient(ref, reported)
        if name and not ref.is_group_name(name) and split_allele(name)[2] == "N":
            flags.append("null_allele")
        if "format_variant" in fl:
            flags.append("format_variant")
        flags.extend(slot_token(ref, locus, reported, level)[1])
    r = _pair_tokens(ref, recipient, level, locus)
    d = _pair_tokens(ref, donor, level, locus)
    if r is None or d is None:
        return LocusVerdict(locus, level, "potential", 0, flags=sorted(set(flags + ["resolution_insufficient"])))
    # multiset intersection (R2); antigen level may have <2 tokens after null-dropping
    rr, dd = sorted(r), sorted(d)
    matched = 0
    dd_pool = list(dd)
    for t in rr:
        if t in dd_pool:
            dd_pool.remove(t)
            matched += 1
    slots = max(len(rr), len(dd), 1)
    mism = slots - matched
    hvg = len([t for t in dd if t not in rr])   # donor tokens foreign to recipient
    gvh = len([t for t in rr if t not in dd])
    if level == "antigen" and "null_allele" in flags and mism == 0:
        # DNA-visible null hiding inside an apparent antigen match — the classic trap
        flags.append("null_allele_mismatch")
    v = "match" if mism == 0 else "mismatch"
    return LocusVerdict(locus, level, v, mism, hvg=hvg, gvh=gvh, flags=sorted(set(flags)))


def score(ref: ImgtReference, framework: str,
          recipient: dict[str, list[str]], donor: dict[str, list[str]]) -> dict:
    """Full oracle answer for one pair. Loci absent from either typing are skipped
    with `resolution_insufficient` (typing too coarse to call, R6)."""
    verdicts: dict[str, LocusVerdict] = {}
    total = matched = 0
    flags: set[str] = set()
    for locus, level in FRAMEWORKS[framework]:
        if locus not in recipient or locus not in donor:
            verdicts[locus] = LocusVerdict(locus, level, "potential", 0, flags=["resolution_insufficient"])
            flags.add("resolution_insufficient")
            continue
        lv = locus_verdict(ref, locus, level, recipient[locus], donor[locus])
        verdicts[locus] = lv
        flags.update(lv.flags)
        if lv.verdict == "potential":
            continue
        total += 2
        matched += 2 - lv.mismatches
    return {
        "framework": framework,
        "count": f"{matched}/{total}" if total else "UNRESOLVABLE",
        "verdicts": {k: v.verdict for k, v in verdicts.items()},
        "hvg_mismatches": sum(v.hvg for v in verdicts.values() if v.verdict != "potential"),
        "gvh_mismatches": sum(v.gvh for v in verdicts.values() if v.verdict != "potential"),
        "flags": sorted(flags),
        "_detail": verdicts,
    }


def flat_answer(s: dict) -> dict:
    """Flatten score() into the scalar dict the family-A object grader accepts."""
    out = {"count": s["count"]}
    for locus, v in s["verdicts"].items():
        out[f"verdict_{locus}"] = v
    return out
