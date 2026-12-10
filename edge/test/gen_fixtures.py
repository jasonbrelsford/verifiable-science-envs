"""Generate golden fixtures for the edge Worker from the Python oracle.

Every expected value is produced by the FastAPI service (verify / normalize /
allele, via TestClient) or by rules.score() (match) — the same code that grades
HLA-Bench.  The Node test in golden.test.mjs must reproduce every byte.

Run from the repository root:  python edge/test/gen_fixtures.py
"""
from __future__ import annotations

import json
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient  # noqa: E402

from sci_envs.reference.imgt import ImgtReference, split_allele  # noqa: E402
from sci_envs.families.matching.rules import FRAMEWORKS, antigen_of, score  # noqa: E402
from sci_envs.service.app import app  # noqa: E402
from sci_envs.families.nomenclature.reduce import LEVELS, export_keys, reduce_typing, reducer_for  # noqa: E402

rng = random.Random(20260910)
client = TestClient(app)
r = ImgtReference.load("v3.66.0-alpha")
alleles = r.alleles()
by_locus: dict[str, list[str]] = {}
for a in alleles:
    by_locus.setdefault(split_allele(a)[0], []).append(a)


def prefixes(a: str, n: int) -> str:
    loc, f, _ = split_allele(a)
    return f"{loc}*{':'.join(f[:n])}"


def legacy_of(a: str) -> str:
    loc, f, suf = split_allele(a)
    loc = "Cw" if loc == "C" and rng.random() < 0.5 else loc
    return f"{loc}*{''.join(f[:2])}{suf}"


def fabricated(a: str) -> str:
    loc, f, suf = split_allele(a)
    f = list(f)
    k = rng.randrange(len(f))
    f[k] = f"{int(f[k]) + rng.choice([1, 7, 400]):0{len(f[k])}d}"
    if rng.random() < 0.3:
        f.append(f"{rng.randrange(10, 99)}")
    return f"{loc}*{':'.join(f[:4])}{suf}"


def pool() -> list[str]:
    p: list[str] = []
    p += rng.sample(alleles, 500)
    p += [prefixes(a, 1) for a in rng.sample(alleles, 80)]
    p += [prefixes(a, 2) for a in rng.sample(alleles, 300)]
    p += [prefixes(a, 3) for a in rng.sample(alleles, 200)]
    nulls = [a for a in alleles if a.endswith("N")]
    p += rng.sample(nulls, 120)
    p += [prefixes(a, 2) + "N" for a in rng.sample(nulls, 60)]
    p += [a for a in alleles if split_allele(a)[2] in "LSQ" and split_allele(a)[2]][:60]
    p += list(r.deleted.keys())
    hist_only = [n for n in r._name_index if not r.exists(n)]
    p += rng.sample(hist_only, 400)
    p += rng.sample(r.g_groups(), 60) + rng.sample(r.p_groups(), 60)
    p += [g[:-1] + "P" for g in rng.sample(r.g_groups(), 30)]      # often fabricated groups
    p += [prefixes(a, 2) + "G" for a in rng.sample(alleles, 40)]   # fabricated groups
    p += [fabricated(a) for a in rng.sample(alleles, 250)]
    p += [legacy_of(a) for a in rng.sample(alleles, 250)]
    p += ["HLA-" + a for a in rng.sample(alleles, 60)]
    p += ["HLA-" + prefixes(a, 2) for a in rng.sample(alleles, 30)]
    p += [f"DPB1*{n:04d}" for n in rng.sample(range(1000, 1100), 15)]
    # reported-typing shorthands: XX codes, two-field lg notation, NMDP MAC codes, HLA- on 4 fields
    p += [prefixes(a, 1) + ":XX" for a in rng.sample(alleles, 40)]
    p += [prefixes(a, 2) + "g" for a in rng.sample(alleles, 60)]
    p += [prefixes(a, 2) + "g" for a in rng.sample(nulls, 10)]                 # A*24:09g over a null
    p += [f"{prefixes(a, 1)}:{''.join(rng.choice('ABCDEFGHJKMNPRSTUVWXYZ') for _ in range(rng.choice([2, 3, 4, 5])))}"
          for a in rng.sample(alleles, 40)]                                      # MAC-shaped
    p += ["HLA-" + a for a in rng.sample([x for x in alleles if len(split_allele(x)[1]) == 4], 40)]
    p += ["HLA-" + g for g in rng.sample(r.g_groups(), 10)] + ["HLA-" + prefixes(a, 1) + ":XX" for a in rng.sample(alleles, 5)]
    p += ["HLA-" + prefixes(a, 2) + "g" for a in rng.sample(alleles, 5)]
    p += ["A*99:XX", "A*99:01g", "A*02:AB", "DRB1*04:BNDC", "B*15:ABCDE", "DQB1*06:XX", "A*02:XXX", "A*02:A",
          "A2", "B44", "DR4", "Cw7", "HLA-A2", "A*2", "A*02:001", "HLA A*02:01", "DQB1*06:02g", "DPB1*04:01P",
          "A*02:01:01G", "HLA-A*02:01:01:01", "HLA-DRB1*15:01:01G", "A*24:09g", "C*04:09g"]
    p += ["notanallele", "A*1", "A*01:0", "a*01:01", "A*01:01:", "A*01:01:01:01:01", "B*99:99", "DQB1*99:99",
          "DQB1*05:03:26:99", "DQB1*05:03:01G", "A*01:34N", "A*0101", "DRB1*1406", "B*9999", "A*24:09N",
          "A*02:01", " A*02:01 ", "A*02:01\t", "HLA-DRB1*14:06", "C*07", "Cw*0702", "Cw*07", "MICA*091",
          "MICA*008:01", "DRB1*04:07:01", "KIR2DL1*001", "TAP1*01:01", "A*02:01:01:01N", "B*44:02:01:02S",
          "A*01:01:38L", "A*01:01:01:02N", "A*23:19Q"]
    # KIR names (IPD-KIR, out of scope) and tokens glued to a preceding word
    p += ["KIR3DL1*001", "KIR2DL1*0010101", "2DL5A*001", "KIR3DP1*003:01", "KIR2DS4*00101", "kir2dl1*001",
          "KIR2DL1", "xA*02:01", "1B*07:02", "KIR2DL1*AB", "HLA-KIR2DL1*001"]
    # legacy spellings accepted as reported typing (#88, #89): common colon-less names, the Cw
    # locus label on colon-style names, legacy names whose colon form was itself deleted,
    # names listed in Deleted_alleles.txt under their old spelling, and fabricated legacy names
    p += ["A*0201", "B*0702", "A*2402", "DRB1*1501", "DRB1*0401", "DQB1*0301", "HLA-A*0201", "HLA-DRB1*1501",
          "Cw*0702", "HLA-Cw*0702", "Cw*07:02", "HLA-Cw*07:02", "Cw*07:02:01:01", "Cw*07:XX", "Cw*07:AB", "Cw*07:02g",
          "Cw*9999", "Cw*99:99", "A*9999", "B*4402", "DPB1*0401", "A*020101", "A*01010101",
          "B*1308Q", "DRB1*1513", "Cw*0409N", "Cw*04:09N", "A*020108", "A*0105N", "A*2401", "A*0223",
          "A*01011", "A*02011", "DPB1*1000", "Cw*0102", "Cw*01:02", "cw*07:02", "CW*07:02", "Cw*07"]
    rng.shuffle(p)
    return p


def verify_texts(p: list[str]) -> list[str]:
    seps = [" ", ", ", "; ", " and ", "\n", " / ", " (", ") ", ". ", ": ", "—", "→"]
    prose = ["Patient typing:", "Donor is", "The assistant suggested", "Report lists", "Consider", "vs", "not"]
    texts = []
    for _ in range(220):
        k = rng.randrange(1, 14)
        parts = []
        for _ in range(k):
            if rng.random() < 0.15:
                parts.append(rng.choice(prose))
            parts.append(rng.choice(p))
        s = ""
        for x in parts:
            s += x + rng.choice(seps)
        if rng.random() < 0.2:
            s = s.rstrip() + rng.choice([".", ")", "!", "é", "_x", "1", ":"])
        texts.append(s)
    texts += [
        "Patient: A*02:AB, A*24:XX; B*44:02/B*44:27; C*07:01g; DRB1*04:BNDC; DQB1*03:01P; HLA-E*01:01; A*99:01g",
        "Registry record A*02:AB+A*03:01 and DRB1*04:BNDC — HLA-A*02:XX / HLA-A*02:01g / HLA-A*02:AB",
        "A*02:01:01G and A*24:02:01G with DPB1*04:01P; A*02:01G is not a group, nor is A*02:01:01:01G",
        "MAC-shaped but odd: A*02:A, A*02:ABCDEF, A*02:ab, A*02:XXX, a*02:AB",
        "A*0101 and B*15:504:01 are fine; DQB1*05:03:26:99 and DQB1*99:99 are not; DQB1*05:03:01G is a group.",
        "old name A*01:34N in a report", "HLA-A*01:01 with DRB1*14:06",
        "Patient typing: A*0101, B*15:504:01, DRB1*14:06. Assistant suggested DQB1*05:03:26:99 (DQB1*05:03:01G).",
        "", "no alleles here", "HLA-A*02:01 and A*02:01 both appear", "A*02:01:01:01N A*02:01N", "(A*24:02) [B*07:02]",
        # mixed HLA + KIR reports (issue #71): KIR names are out_of_scope, never fabricated HLA names
        "HLA-DRB1*04:01, KIR3DL1*001",
        "Patient typing A*02:01, B*07:02, C*07:02; KIR2DL1*0010101 KIR2DL5A*001 2DS4*00101 KIR3DP1*003:01; KIR2DL1 present",
        "DQB1*99:99 with KIR2DL1*001 and DL1*001 alone, xA*02:01 1B*07:02, HLA-A*02:01-A*03:01, KIR2DL1*AB",
        # legacy spellings (#88, #89): a 1990s-format report is clean, a fabricated Cw*9999 is not
        "A*0201", "Cw*0702", "HLA-Cw*0702", "Cw*07:02", "Cw*9999",
        "Patient typing: A*0201, A*2402; B*0702, B*4402; Cw*0702, Cw*0401; DRB1*1501, DRB1*0401; DQB1*0602, DQB1*0301",
        "HLA-A*0201, HLA-Cw*0702, HLA-DRB1*1501 and A*0101 with A*01010101 and A*020101",
        "Cw*07:02 Cw*07:02:01:01 Cw*07:XX Cw*07:AB Cw*07:02g Cw6 Cw*99:99 Cw*9999 A*9999 cw*07:02 CW*07:02",
        "B*1308Q Cw*0409N Cw*04:09N A*020108 A*0105N A*2401 A*0223 A*01011 A*02011 DPB1*1000 DRB1*1513",
        "Donor is A*0201, B*0702, Cw*0702, DRB1*1501 (A*02:01, B*07:02, C*07:02, DRB1*15:01)",
    ]
    return texts


def typing_pool(locus: str) -> list[str]:
    al = by_locus.get(locus, [])
    if not al:
        return []
    out = []
    a = rng.choice(al)
    out.append(a)
    out.append(prefixes(rng.choice(al), 2))
    out.append(prefixes(rng.choice(al), 3) if len(split_allele(rng.choice(al))[1]) >= 3 else prefixes(rng.choice(al), 2))
    out.append(legacy_of(rng.choice(al)))
    if locus == "C":                                   # the Cw locus label on a colon-style name (#89)
        out.append("Cw" + rng.choice(al)[1:])
        out.append("Cw" + prefixes(rng.choice(al), 2)[1:])
    nulls = [x for x in al if x.endswith("N")]
    if nulls:
        out.append(rng.choice(nulls))
        out.append(prefixes(rng.choice(nulls), 2))  # expressed-looking 2-field over a null
    dels = [d for d in r.deleted if d.startswith(locus + "*")]
    if dels:
        out.append(rng.choice(dels))
    hist = [n for n in r._name_index if n.startswith(locus + "*") and not r.exists(n)]
    if hist:
        out.append(rng.choice(hist[:400]))
    out.append(fabricated(rng.choice(al)))
    out.append(prefixes(rng.choice(al), 1))
    # shorthands labs and registries actually report
    groups = [g for g in r.g_groups(locus)] + [g for g in r.p_groups(locus)]
    if groups:
        out.append(rng.choice(groups))
        out.append(rng.choice(groups))
    out.append(prefixes(rng.choice(al), 1) + ":XX")
    out.append(prefixes(rng.choice(al), 2) + "g")
    out.append(f"{prefixes(rng.choice(al), 1)}:{''.join(rng.choice('ABCDEFGHJKMNPRSTUVWXYZ') for _ in range(rng.choice([2, 3, 4])))}")
    out.append("HLA-" + rng.choice(al))
    return out


def gen_matches() -> list[dict]:
    cases = []
    for f in sorted((ROOT / "runs/hla-bench-c/dev").glob("*.json")):
        t = json.loads(f.read_text(encoding="utf-8"))
        i = t["input"]
        cases.append({"framework": i["framework"], "recipient": i["recipient"], "donor": i["donor"]})
    for _ in range(320):
        fw = rng.choice(list(FRAMEWORKS))
        loci = [l for l, _ in FRAMEWORKS[fw]]
        rec, don = {}, {}
        base = {l: typing_pool(l) for l in loci}
        for l in loci:
            if rng.random() < 0.06:
                continue  # locus missing from one side
            pl = base[l]
            rec[l] = [rng.choice(pl), rng.choice(pl)]
            don[l] = [rng.choice(pl) if rng.random() < 0.6 else x for x in rec[l]]
            if rng.random() < 0.1:
                don[l] = don[l][:1]  # homozygous / single entry
            if rng.random() < 0.05:
                rec[l] = []
        if rng.random() < 0.1:
            rec["DQA1"] = ["DQA1*01:01", "DQA1*05:01"]
        cases.append({"framework": fw, "recipient": rec, "donor": don})
    out = []
    for c in cases:
        s = score(r, c["framework"], c["recipient"], c["donor"])
        out.append({"input": c, "expected": {
            "release": r.release, "framework": c["framework"], "count": s["count"],
            "verdicts": s["verdicts"], "hvg_mismatches": s["hvg_mismatches"],
            "gvh_mismatches": s["gvh_mismatches"], "flags": s["flags"]}})
    return out


# ------------------------------------------------------------ typing_check / compat

LOCI_MAIN = ["A", "B", "C", "DRB1"]
LOCI_EXTRA = ["DRB3", "DRB4", "DRB5", "DQA1", "DQB1", "DPA1", "DPB1"]


def random_typing() -> dict:
    typing: dict[str, list[str]] = {}
    for l in LOCI_MAIN:
        if rng.random() < 0.92:
            pl = typing_pool(l)
            if pl:
                n = rng.choice([1, 2, 2, 2, 3, 4])
                typing[l] = [rng.choice(pl) for _ in range(n)]
    for l in LOCI_EXTRA:
        if rng.random() < 0.3:
            pl = typing_pool(l)
            if pl:
                n = rng.choice([1, 1, 2])
                typing[l] = [rng.choice(pl) for _ in range(n)]
    if not typing:
        typing["A"] = [rng.choice(by_locus["A"])]

    # locus-mismatch: append a wrong-locus allele under an existing key
    if rng.random() < 0.15:
        keys = [k for k in typing if len(typing[k]) < 4]
        if keys:
            k = rng.choice(keys)
            others = [l for l in by_locus if l != k and by_locus[l]]
            if others:
                typing[k].append(rng.choice(by_locus[rng.choice(others)]))

    # legacy "Cw" key form
    if "C" in typing and rng.random() < 0.15:
        typing["Cw"] = typing.pop("C")
    # HLA- prefixed key
    if typing and rng.random() < 0.1:
        k = rng.choice(list(typing.keys()))
        typing["HLA-" + k] = typing.pop(k)
    return typing


def gen_typing_checks() -> list[dict]:
    out = []
    for _ in range(330):
        t = random_typing()
        resp = client.post("/v1/typing/check", json={"typing": t})
        out.append({"input": t, "status": resp.status_code, "expected": resp.json()})
    return out


def gen_compat_cases() -> list[dict]:
    out = []
    for _ in range(160):
        rec = random_typing()
        don = random_typing()
        resp = client.post("/v1/compat", json={"recipient": rec, "donor": don})
        out.append({"input": {"recipient": rec, "donor": don}, "status": resp.status_code, "expected": resp.json()})
    return out


# ------------------------------------------------------------------- glstring

def gl_tok(loc: str | None = None) -> str:
    a = rng.choice(by_locus[loc] if loc else alleles)
    if rng.random() < 0.12:
        a = legacy_of(a)
    if rng.random() < 0.1:
        a = "HLA-" + a
    return a


def gl_list(loc: str | None = None, n: int = 1) -> str:
    toks = [gl_tok(loc) for _ in range(n)]
    if rng.random() < 0.08:
        toks.insert(rng.randrange(len(toks) + 1), "")
    return "/".join(toks)


def gl_haplotype(loc: str | None = None, n_lists: int = 1) -> str:
    return "~".join(gl_list(loc, rng.choice([1, 1, 2])) for _ in range(n_lists))


def gl_genotype(loc: str | None = None, n_haps: int = 1) -> str:
    return "+".join(gl_haplotype(loc, rng.choice([1, 1, 2])) for _ in range(n_haps))


def gl_block(loc: str | None = None, n_genos: int = 1) -> str:
    return "|".join(gl_genotype(loc, rng.choice([1, 1, 2])) for _ in range(n_genos))


def gen_gl_strings() -> list[str]:
    out: list[str] = []
    # well-formed strings across every operator, single-locus per block
    for _ in range(110):
        loc = rng.choice(list(by_locus))
        out.append("^".join(gl_block(loc, rng.choice([1, 1, 2])) for _ in range(rng.choice([1, 1, 2]))))
    # mixed-locus "/" list (mixed_locus_allele_list)
    for _ in range(30):
        out.append(f"{gl_tok('A')}/{gl_tok('B')}")
    # haplotype repeats a locus (haplotype_repeats_locus)
    for _ in range(20):
        out.append(f"{gl_tok('A')}~{gl_tok('B')}~{gl_tok('A')}")
    # more than two haplotypes (more_than_two_haplotypes)
    for _ in range(15):
        out.append("+".join(gl_tok("A") for _ in range(rng.choice([3, 4, 5]))))
    # genotype pairs different loci (genotype_loci_differ)
    for _ in range(15):
        out.append(f"{gl_tok('A')}+{gl_tok('B')}")
    # genotype list loci differ across | (genotype_list_loci_differ)
    for _ in range(15):
        out.append(f"{gl_tok('A')}+{gl_tok('A')}|{gl_tok('B')}+{gl_tok('B')}")
    # locus repeated across ^ blocks (locus_repeated_across_blocks)
    for _ in range(15):
        out.append(f"{gl_tok('A')}^{gl_tok('A')}")
    # empty elements
    for _ in range(15):
        a = gl_tok("A")
        out.append(rng.choice([f"{a}/", f"/{a}", f"{a}//{a}", f"{a}/ /{a}"]))
    # internal whitespace in a token
    for _ in range(15):
        a = gl_tok("A")
        pos = rng.randrange(2, max(3, len(a) - 1))
        out.append(a[:pos] + " " + a[pos:])
    # legacy names (bare)
    for _ in range(15):
        out.append(legacy_of(rng.choice(alleles)))
    # HLA- prefixed
    for _ in range(10):
        out.append("HLA-" + rng.choice(alleles))
    # group names (real G/P groups)
    groups = r.g_groups() + r.p_groups()
    for _ in range(10):
        out.append(rng.choice(groups))
    # deleted names
    if r.deleted:
        for _ in range(10):
            out.append(rng.choice(list(r.deleted.keys())))
    # fabricated (unresolvable) names
    for _ in range(10):
        out.append(fabricated(rng.choice(alleles)))
    out += [
        "", "   ", "A*01:01", "notanallele", " A*02:01 ", "A*01:01/A*02:01",
        "HLA-A*01:01+HLA-A*02:01", "A*01:01~B*07:02", "A*01:01|B*07:02^C*01:02",
        "A*01:01/A*02:01+A*03:01~B*07:02", "A*01:01^A*01:01",
    ]
    rng.shuffle(out)
    return out


def gen_glstring_cases() -> list[dict]:
    out = []
    for gl in gen_gl_strings():
        resp = client.post("/v1/glstring", json={"gl": gl})
        out.append({"input": gl, "status": resp.status_code, "expected": resp.json()})
    return out


# ------------------------------------------------- HATS / DQ heterodimers / crosscheck
# Fixed lists and their own Random, so every fixture above stays as it was.
HATS_NAMES = ["DQA1*05:01", "DQA1*05", "DQA1*01:02:01:01", "DQB1*02:01", "DQB1*03:01:01G", "DQB1*06:02:01",
              "DQA1*0501", "DQA1*05:XX", "DQA1*05:01g", "DPA1*01:03", "DPB1*04:01", "DPB1*04:01:01G",
              "DRB1*03:01", "DRB1*03:01:01G", "DRB1*04", "C*07:02", "Cw*07:02", "B*35:570", "A*02:01:01:01",
              "DQA1*99:99", "DQA2*01:01", "DQB2*01:01"]

DQ_GL = [
    "DQA1*05:01~DQB1*02:01",
    "HLA-DQA1*05:01~HLA-DQB1*02:01+HLA-DQA1*02:01~HLA-DQB1*02:02",
    "DQA1*03:01~DQB1*03:02+DQA1*05:05~DQB1*03:01",
    "DQA1*02:01~DQB1*02:02",
    "DQA1*03:01/DQA1*03:03~DQB1*03:02",
    "DQA1*05:01/DQA1*05:05~DQB1*02:01/DQB1*03:01",
    "DRB1*03:01~DQA1*05:01~DQB1*02:01+DRB1*04:01~DQA1*03:01~DQB1*03:02",
    "A*01:01~B*08:01~DRB1*03:01~DQA1*05:01~DQB1*02:01",
    "DQA1*0501~DQB1*0201",
    "DQA1*05:01:01G~DQB1*02:01:01G",
    "DQA1*05~DQB1*02",
    "DQA1*99:99~DQB1*02:01",
    "DQA1*05:AB~DQB1*02:01",
    "DQA1*05:01~DQB1*02:01|DQA1*01:02~DQB1*06:02",
    "DQA1*05:01~DQB1*02:01+DQA1*01:02~DQB1*06:02+DQA1*02:01~DQB1*02:02",
    "DQA1*05:01^DQB1*02:01",
    "DQA1*05:01~DQA1*01:02~DQB1*02:01",
    "DQA1*05:01/DQB1*02:01~DQB1*02:01",
    "DQA1*05:01~DQB1*02:01^DRB1*03:01+DRB1*15:01",
    "DQA1*05:01~DQB1*02:01+DQB1*06:02",
    "DQA1*01:01~DQB1*05:01+DQA1*06:01~DQB1*03:01",
    "DQA1*05:01~/DQB1*02:01",
]


def gen_crosscheck_cases(p: list[str]) -> list[dict]:
    from sci_envs.families.nomenclature.normalize import normalize, resolve_name
    from sci_envs.families.nomenclature.hats import hats_names
    from sci_envs.service import lab
    cr = random.Random(20261210)
    batches = []
    items = []
    for name in cr.sample(p, 400) + HATS_NAMES:
        n = normalize(r, name)
        kind = cr.choice(["two_field", "g_group", "hats"])
        if kind == "hats":
            rn, _ = resolve_name(r, name)
            hs = hats_names(r, rn) if rn else []
            claim = cr.choice(hs) if hs and cr.random() < 0.7 else cr.choice(["DQ2", "DR3", "A2", "Cw7", "DQA05"])
        else:
            v = n["allele_2field" if kind == "two_field" else "g_group"]
            claim = v if v != "UNRESOLVABLE" and cr.random() < 0.7 else cr.choice(["A*02:01", "B*07:02:01G", "A*01:01"])
            if cr.random() < 0.1:
                claim = "HLA-" + claim
        items.append({"kind": kind, "input": name, "claim": claim})
    for gl in DQ_GL:
        dq = lab.gl_string(r, gl).get("dq_heterodimers", [])
        names = sorted({x for e in dq for x in e["antigens"] + e["names"]})
        for claim in (names[:2] or []) + [cr.choice(["DQ2.5", "DQ2.2", "DQ8.1", "DQA05~DQ2", "DQA03~DQ8", "DQ2"])]:
            items.append({"kind": "dq_heterodimer", "input": gl, "claim": claim})
    for i in range(0, len(items), 100):
        batches.append(items[i:i + 100])
    batches += [
        [], "not a list", [1], [{"kind": "serology", "input": "A*02:01", "claim": "A2"}],
        [{"kind": "two_field", "input": "", "claim": "A*02:01"}], [{"kind": "two_field", "input": "A*02:01", "claim": " "}],
        [{"kind": "hats", "input": "A*02:01", "claim": "x" * 65}], [{"kind": "hats", "input": "A" * 257, "claim": "A2"}],
        [{"kind": "two_field", "input": " A*02:01:01:01 ", "claim": " A*02:01 "}],
        [{"kind": "g_group", "input": x, "claim": c} for x in ("DQA1*02:01:12", "HLA-DRB1*07:15", "DQB1*03:489")
         for c in (x.replace("HLA-", ""), "NONE", "HLA-" + x.replace("HLA-", ""), "DQB1*03:01:01G")],
    ]
    out = []
    for b in batches:
        resp = client.post("/v1/crosscheck", json={"items": b})
        out.append({"input": b, "status": resp.status_code, "expected": resp.json()})
    return out


# ARD reduction (/v1/reduce): sampled names at a random level, plus every reported
# shape the request accepts at every level. Its own rng, so no other fixture moves.
REDUCE_SHAPES = [
    "HLA-A*02:01", "A*0201", "Cw*0702", "Cw*07:02", "A*02:01:01G", "A*02:01P", "A*02:01g", "B*57:XX", "A11", "Cw7",
    "DR4", "DQ7", "A*02:AB", "HFE*002", "MICA*005", "A*02:01+A*03:01", "A*02:01/A*02:02",
    "A*02:01~B*07:02+A*01:01~B*08:01", "A*02:01^B*07:02", "A*02:01|A*03:01", "A*01:01:01:01N", "A*02:01:01:01Q",
    "A*99:99", "A*24:02:01:02L", "C*07:02", "E*01:06:06", "C*07:18:09", "A*11:403:01G", "DRB1*04:01+DRB1*15:01",
    "DPB1*04:01:01:01", "A*02:01:01:01:01", "a*02:01", "A*02:01/A*99:99", "B*08:01:01:01~A*01:01:01:01",
]


def gen_reduce_cases() -> list[dict]:
    rr = random.Random(20261210)
    red = reducer_for(r)
    cases = [(k, rr.choice(LEVELS + (None,))) for k in rr.sample(export_keys(red), 400)]
    cases += [(t, lv) for t in REDUCE_SHAPES for lv in LEVELS + (None,)]
    return [{"input": t, "level": lv, "expected": reduce_typing(r, red, t, lv)} for t, lv in cases]


# formatting variants on typing inputs (normalize.format_candidates): fixed cases, drawn with
# their own rng after every other section so the earlier fixtures stay exactly as they were
FORMAT_VARIANTS = ["a*02:01", "A*02 :01", "DRB1 04:01", "A0201", "cw*07:02", "CW*07:02", "a*02:01:01g",
                   "a*02:01g", "dpb1*04:01p", "a*24:09n", "hla-b*07:02", "b * 08:01", "DRB10401", "Cw0702",
                   "a*02:ab", "x*99:99", "a*99:99", "A*02:01", "Cw*07:02", " drb1*15:01 ", "dqb1*06:02",
                   "B4402N", "c*07:01:01:01", "a*02:xx"]


def gen_format_cases() -> dict:
    frng = random.Random(20261211)
    out = {"normalize": [], "match": [], "typing_check": [], "compat": []}
    resp = client.post("/v1/normalize", json={"typings": FORMAT_VARIANTS})
    out["normalize"].append({"input": FORMAT_VARIANTS, "status": resp.status_code, "expected": resp.json()})
    def vary(a: str) -> str:
        k = frng.choice(["lower", "space", "star", "plain"])
        if k == "lower":
            return a.lower()
        if k == "space":
            return a.replace("*", " * ", 1)
        if k == "star":
            return a.replace("*", " ", 1)
        return a
    for _ in range(40):
        fw = frng.choice(list(FRAMEWORKS))
        rec, don = {}, {}
        for l, _lvl in FRAMEWORKS[fw]:
            al = [x for x in by_locus.get(l, []) if not x.endswith("N")]
            pair = [prefixes(frng.choice(al), 2), prefixes(frng.choice(al), 2)]
            rec[l] = [vary(x) for x in pair]
            don[l] = [vary(x) if frng.random() < 0.7 else prefixes(frng.choice(al), 2) for x in pair]
        s = score(r, fw, rec, don)
        out["match"].append({"input": {"framework": fw, "recipient": rec, "donor": don}, "expected": {
            "release": r.release, "framework": fw, "count": s["count"], "verdicts": s["verdicts"],
            "hvg_mismatches": s["hvg_mismatches"], "gvh_mismatches": s["gvh_mismatches"], "flags": s["flags"]}})
    for _ in range(12):
        t = {l: [vary(prefixes(frng.choice(by_locus[l]), 2)) for _ in range(2)] for l in LOCI_MAIN}
        t["A"].append(frng.choice(FORMAT_VARIANTS))
        resp = client.post("/v1/typing/check", json={"typing": t})
        out["typing_check"].append({"input": t, "status": resp.status_code, "expected": resp.json()})
    for _ in range(8):
        rec = {l: [vary(prefixes(frng.choice(by_locus[l]), 2)) for _ in range(2)] for l in LOCI_MAIN}
        don = {l: [vary(x) for x in v] for l, v in rec.items()}
        resp = client.post("/v1/compat", json={"recipient": rec, "donor": don})
        out["compat"].append({"input": {"recipient": rec, "donor": don}, "status": resp.status_code, "expected": resp.json()})
    return out


SEROLOGY_PREFIX = {"A": "A", "B": "B", "C": "Cw", "DRB1": "DR", "DQB1": "DQ"}
SEROLOGY_FIXED = [
    ("6/6", {"A": ["A2", "A24"], "B": ["B44", "B7"], "DRB1": ["DR15", "DR4"]},
            {"A": ["A*02:01", "A*24:02"], "B": ["B*44:02", "B*07:02"], "DRB1": ["DRB1*15:01", "DRB1*04:01"]}),
    ("6/6", {"A": ["A9", "a2"], "B": ["HLA-B44", "Bw4"], "DRB1": ["DR2", "DR52"]},
            {"A": ["A*24:02", "A*02:01"], "B": ["B*44:02", "B*07:02"], "DRB1": ["DRB1*15:01", "DRB1*04:01"]}),
    ("6/6", {"A": ["2", "24"], "B": ["44", "07"], "DRB1": ["DR4", "DR99"]},
            {"A": ["A*02:01/A*02:05", "A*24:02/03"], "B": ["B*44:02/B*44:03", "B*07:02"], "DRB1": ["DRB1*04:01/04:07", "A2"]}),
    ("8/8", {"A": ["A2", "A*02:01/A*02:01:01"], "B": ["B*44:02/44:02:01", "B*07:02/B*08:01"],
             "C": ["Cw6", "C*07:02"], "DRB1": ["DRB1*15:01", "DRB1*04:01/A*02:01"]},
            {"A": ["A*02:01", "A*02:01"], "B": ["B*44:02", "B*07:02"], "C": ["C*06:02", "C*07:02"],
             "DRB1": ["DRB1*15:01", "DRB1*04:01"]}),
    ("10/10", {"A": ["A1", "A3"], "B": ["B8", "B7"], "C": ["C7", "cw7"], "DRB1": ["DR17", "DR15"], "DQB1": ["DQ2", "DQ6"]},
              {"A": ["A*01:01", "A*03:01"], "B": ["B*08:01", "B*07:02"], "C": ["C*07:01", "C*07:02"],
               "DRB1": ["DRB1*03:01", "DRB1*15:01"], "DQB1": ["DQB1*02:01", "DQB1*06:02"]}),
]


def gen_serology_cases() -> dict:
    srng = random.Random(20261212)
    out = {"match": []}
    def add(fw, rec, don):
        s = score(r, fw, rec, don)
        out["match"].append({"input": {"framework": fw, "recipient": rec, "donor": don}, "expected": {
            "release": r.release, "framework": fw, "count": s["count"], "verdicts": s["verdicts"],
            "hvg_mismatches": s["hvg_mismatches"], "gvh_mismatches": s["gvh_mismatches"], "flags": s["flags"]}})
    for fw, rec, don in SEROLOGY_FIXED:
        add(fw, rec, don)
    def as_input(l: str, a: str) -> str:
        """A 2-field allele as a lab might write it: itself, its antigen, or a slash list."""
        k = srng.choice(["sero", "bare", "list_same", "list_diff", "plain"])
        if k in ("sero", "bare"):
            ag = antigen_of(r, a)
            if ag.isdigit() and l in SEROLOGY_PREFIX:
                return ag if k == "bare" else SEROLOGY_PREFIX[l] + ag
            return a
        if k == "list_same":
            return f"{a}/{a.split('*', 1)[1]}:01" if srng.random() < 0.5 else f"{a}/{a}"
        if k == "list_diff":
            other = prefixes(srng.choice(by_locus[l]), 2)
            return f"{a}/{other}" if srng.random() < 0.5 else f"{a}/{other.split('*', 1)[1]}"
        return a
    for _ in range(40):
        fw = srng.choice(list(FRAMEWORKS))
        rec, don = {}, {}
        for l, _lvl in FRAMEWORKS[fw]:
            al = [x for x in by_locus.get(l, []) if not x.endswith("N")]
            pair = [prefixes(srng.choice(al), 2), prefixes(srng.choice(al), 2)]
            rec[l] = [as_input(l, x) for x in pair]
            don[l] = [as_input(l, x) if srng.random() < 0.7 else prefixes(srng.choice(al), 2) for x in pair]
        add(fw, rec, don)
    return out


def main():
    p = pool()
    fx = {"release": r.release, "verify": [], "normalize": [], "allele": [], "match": [],
          "typing_check": [], "compat": [], "glstring": [], "crosscheck": [], "reduce": []}
    for text in verify_texts(p):
        resp = client.post("/v1/verify", json={"text": text})
        fx["verify"].append({"input": text, "status": resp.status_code, "expected": resp.json()})
    for i in range(0, len(p), 100):
        batch = p[i:i + 100]
        resp = client.post("/v1/normalize", json={"typings": batch})
        fx["normalize"].append({"input": batch, "status": resp.status_code, "expected": resp.json()})
    # pre-2010 rollover names (A*9201 -> A*02:101, not A*92:01): the 2010 mapping from the release
    # history, next to ordinary legacy names, modern names and a fabricated one. A fixed batch,
    # drawn without the rng so every other fixture stays as it was.
    rollovers = ["A*9201", "B*9501", "DPB1*0102", "HLA-A*9201", "B*9511N", "A*9202", "DPB1*0203",
                 "A*0101", "Cw*0702", "A*02:101", "B*15:101", "DPB1*100:01", "A*02:01:01:01", "A*9999", "A*92:01"]
    resp = client.post("/v1/normalize", json={"typings": rollovers})
    fx["normalize"].append({"input": rollovers, "status": resp.status_code, "expected": resp.json()})
    # reported shorthands on /v1/allele (#72): legacy, lg, XX, MAC, HLA- forms, and misses
    shorthands = ["A*0101", "Cw*0702", "A*02:01g", "A*02:XX", "A*02:AB", "HLA-A*02:XX", "HLA-A*0101", "HLA-A*02:01g",
                  "A*0134N", "A*24:09g", "DRB1*1406", "DRB1*04:BNDC", "B*15:ABCDE", "A*99:XX", "A*99:01g", "B*9999",
                  "A*02001", "DQB1*06:02g", "C*04:09g", "DQB1*06:XX", "Cw*07", "A*02:XXX", "A*02:A", "a*01:01",
                  # the Cw locus label on colon-style names (#89), and legacy names whose colon form was deleted (#88)
                  "Cw*07:02", "HLA-Cw*07:02", "Cw*07:02:01:01", "Cw*07:XX", "Cw*07:AB", "Cw*07:02g", "Cw*99:99",
                  "Cw*04:09N", "B*1308Q", "DRB1*1513", "A*0201", "A*2401", "A*01011", "cw*07:02"]
    for name in rng.sample(p, 700) + shorthands:
        resp = client.get("/v1/allele/" + name)
        fx["allele"].append({"input": name, "status": resp.status_code, "expected": resp.json()})
    fx["match"] = gen_matches()
    fx["typing_check"] = gen_typing_checks()
    fx["compat"] = gen_compat_cases()
    fx["glstring"] = gen_glstring_cases()
    for name in HATS_NAMES:
        resp = client.get("/v1/allele/" + name)
        fx["allele"].append({"input": name, "status": resp.status_code, "expected": resp.json()})
    for gl in DQ_GL:
        resp = client.post("/v1/glstring", json={"gl": gl})
        fx["glstring"].append({"input": gl, "status": resp.status_code, "expected": resp.json()})
    fx["crosscheck"] = gen_crosscheck_cases(p)
    fx["reduce"] = gen_reduce_cases()
    for k, v in gen_format_cases().items():
        fx[k].extend(v)
    for k, v in gen_serology_cases().items():
        fx[k].extend(v)
    out = Path(__file__).with_name("fixtures.json")
    out.write_text(json.dumps(fx, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print({k: len(v) for k, v in fx.items() if isinstance(v, list)}, "->", out, round(out.stat().st_size / 1e6, 2), "MB")


if __name__ == "__main__":
    main()
