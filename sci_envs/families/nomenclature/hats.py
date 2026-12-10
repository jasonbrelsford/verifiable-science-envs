"""HATS antigen names and HLA-DQ heterodimer names.

Since IPD-IMGT/HLA 3.64.0, wmda/rel_dna_ser.txt carries a seventh column, HATS
(HLA Antigen Typing Specificity), which gives every allele of the classically
typed loci, including DQA1 and DPA1, an antigen. The 2026 WHO Nomenclature
Committee report (Marsh et al., HLA 2026, doi:10.1111/tan.70595) names DQA1
serology DQA01 to DQA06 and writes a DQ heterodimer as DQA1 antigen ~ DQB1
antigen, e.g. DQA05~DQ2. Its Table 5 lists the 15 cis-encoded DQ heterodimer
antigens; the report notes that trans-encoded heterodimers use the same format.

This module is the oracle for the `hats` field of /v1/allele and the
`dq_heterodimers` field of /v1/glstring. edge/src/engine.js mirrors
`dq_heterodimers()` over the exported `hs` and `n2` row keys; a change here lands
in both, plus edge/test/gen_fixtures.py, in one PR.
"""
from __future__ import annotations

from sci_envs.reference.imgt import ImgtReference, split_allele
from sci_envs.families.nomenclature.normalize import _members, normalize

WHO_2026_REPORT = "doi:10.1111/tan.70595"

# Table 5 of the 2026 WHO report: the cis-encoded DQA1~DQB1 heterodimer antigens.
WHO_TABLE5_DQ = (
    "DQA01~DQ5", "DQA01~DQ6",
    "DQA02~DQ2", "DQA02~DQ9",
    "DQA03~DQ2", "DQA03~DQ4", "DQA03~DQ7", "DQA03~DQ8", "DQA03~DQ9",
    "DQA04~DQ4", "DQA04~DQ7",
    "DQA05~DQ2", "DQA05~DQ7", "DQA05~DQ9",
    "DQA06~DQ7",
)

# Common names for DQ heterodimers used in the coeliac disease and type 1 diabetes
# literature. An `antigen` name covers every DQA1~DQB1 pair of that HATS antigen,
# cis or trans; a `pair` name covers one DQA1~DQB1 pair at two-field resolution.
DQ_COMMON_NAMES = (
    {"name": "DQ2.5", "antigen": "DQA05~DQ2", "source": "doi:10.1186/1423-0127-19-88"},
    {"name": "DQ2.2", "pair": ("DQA1*02:01", "DQB1*02:02"), "source": "doi:10.1590/S0004-2803.201800000-16"},
    {"name": "DQ8.1", "pair": ("DQA1*03:01", "DQB1*03:02"), "source": "doi:10.3390/molecules29010138"},
)

_PREFIX = {
    "C": "Cw",
    "DRB1": "DR", "DRB3": "DR", "DRB4": "DR", "DRB5": "DR",
    "DQA1": "DQA", "DQA2": "DQA",
    "DQB1": "DQ", "DQB2": "DQ",
    "DPA1": "DPA", "DPA2": "DPA",
    "DPB1": "DPB", "DPB2": "DPB",
}


def hats_name(locus: str, value: str) -> str:
    """A raw HATS value as an antigen name: DQA1 '05' -> 'DQA05', DQB1 '2' -> 'DQ2'.
    A value that already names its locus (B*35:570 -> 'Cw0408') is kept as it is."""
    if value[:1].isalpha():
        return value
    return f"{_PREFIX.get(locus, locus)}{value}"


def hats_names(ref: ImgtReference, name: str) -> list[str]:
    """The HATS antigen names of an allele, a lower-resolution prefix or a G/P group:
    the sorted distinct names over its member alleles. [] when none is assigned (a
    release before 3.64.0, a locus without HATS, or a name that is not in the release)."""
    bare = name[4:] if name.startswith("HLA-") else name
    try:
        members = _members(ref, bare)
    except Exception:
        return []
    out = set()
    for m in members:
        v = ref.hats(m)
        if v:
            out.add(hats_name(split_allele(m)[0], v))
    return sorted(out)


def _common_names(antigens: list[str], dqa_2f: list[str], dqb_2f: list[str]) -> list[str]:
    names = []
    for alias in DQ_COMMON_NAMES:
        if "antigen" in alias:
            if antigens == [alias["antigen"]]:
                names.append(alias["name"])
        else:
            a, b = alias["pair"]
            if dqa_2f and dqb_2f and all(x == a for x in dqa_2f) and all(x == b for x in dqb_2f):
                names.append(alias["name"])
    return names


def _chain(ref: ImgtReference, entries: list[dict]) -> dict:
    hats, two_field, unmapped = set(), [], []
    for e in entries:
        hs = hats_names(ref, e["current_name"])
        if hs:
            hats.update(hs)
        else:
            unmapped.append(e["token"])
        two_field.append(normalize(ref, e["current_name"])["allele_2field"])
    return {"hats": sorted(hats), "two_field": two_field, "unmapped": unmapped}


def _entry(ref, phase, dqa_text, dqa_entries, dqb_text, dqb_entries) -> dict:
    a, b = _chain(ref, dqa_entries), _chain(ref, dqb_entries)
    antigens = sorted(f"{x}~{y}" for x in a["hats"] for y in b["hats"])
    out = {"phase": phase, "dqa1": dqa_text, "dqb1": dqb_text, "antigens": antigens,
           "who_table5": [g for g in antigens if g in WHO_TABLE5_DQ],
           "names": _common_names(antigens, a["two_field"], b["two_field"])}
    unmapped = a["unmapped"] + b["unmapped"]
    if unmapped:
        out["unmapped"] = unmapped
    return out


def _dq_side(hap_text: str, alleles_by_text: dict) -> dict | None:
    """The single DQA1 list and the single DQB1 list of one haplotype, or None."""
    sides = {"DQA1": [], "DQB1": []}
    for lst in hap_text.split("~"):
        toks = [p.strip() for p in lst.split("/")]
        entries = [alleles_by_text.get(t) for t in toks]
        if not toks or any(t == "" or e is None or e["current_name"] is None for t, e in zip(toks, entries)):
            continue
        loci = {e["locus"] for e in entries}
        if len(loci) == 1:
            locus = loci.pop()
            if locus in sides:
                sides[locus].append((lst.strip(), entries))
    if len(sides["DQA1"]) == 1 and len(sides["DQB1"]) == 1:
        return {"dqa": sides["DQA1"][0], "dqb": sides["DQB1"][0]}
    return None


def dq_heterodimers(ref: ImgtReference, s: str, alleles_by_text: dict) -> list[dict]:
    """DQ heterodimers named by a GL String: one `cis` entry for every haplotype (~)
    with exactly one DQA1 list and one DQB1 list, all of whose names resolve, plus two
    `trans` entries for a genotype (+) of two such haplotypes. Each entry gives the
    HATS antigens (every DQA1 antigen ~ every DQB1 antigen across the lists), the ones
    in the WHO report's Table 5, and the common names (DQ2.5, DQ2.2, DQ8.1) that every
    combination satisfies."""
    out: list[dict] = []
    for block in s.split("^"):
        for genotype in block.split("|"):
            haps = [_dq_side(h, alleles_by_text) for h in genotype.split("+")]
            for h in haps:
                if h:
                    out.append(_entry(ref, "cis", h["dqa"][0], h["dqa"][1], h["dqb"][0], h["dqb"][1]))
            if len(haps) == 2 and haps[0] and haps[1]:
                h0, h1 = haps
                out.append(_entry(ref, "trans", h0["dqa"][0], h0["dqa"][1], h1["dqb"][0], h1["dqb"][1]))
                out.append(_entry(ref, "trans", h1["dqa"][0], h1["dqa"][1], h0["dqb"][0], h0["dqb"][1]))
    return out
