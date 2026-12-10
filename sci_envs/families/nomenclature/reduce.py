"""Antigen-recognition-domain (ARD) reduction of HLA typings, computed from the
pinned IPD-IMGT/HLA release files alone (wmda/hla_nom_g.txt, wmda/hla_nom_p.txt,
Allelelist.txt, wmda/rel_dna_ser.txt, wmda/rel_ser_ser.txt).

The levels and their meaning follow the conventions the HLA community uses for
reduction (WMDA G and P groups; the lg/lgx/W/exon/U2/S levels popularised by
py-ard), so a result from here can be compared with another tool's line by line:

  G     the G group (identical nucleotide sequence over the antigen-recognition
        exons: 2+3 for class I, 2 for class II); a two-field name whose alleles
        span several G groups gives all of them as an allele list.
  P     the P group (identical protein over the same exons).
  lgx   the two-field name of the G group ("A*01:01").
  lg    lgx with a trailing ``g`` ("A*01:01g").
  W     the full WHO allele names a name stands for (an expansion, not a reduction).
  exon  three fields (the protein-coding sequence), keeping a null/low expression
        suffix when the three-field name is itself a recognised short null.
  U2    two fields when that two-field name is itself unambiguous in the release,
        otherwise lgx.
  S     the serologic antigen(s) the allele maps to in rel_dna_ser.txt, with a broad
        antigen also standing for its splits (A9 covers A23 and A24).

Input forms: a single allele name, a lower-resolution prefix, a G or P group name,
a short null (``A*01:04N``), and GL Strings built with ``/ ~ + | ^``. Results of an
allele list are deduplicated and sorted in nomenclature order; ``~`` keeps its order.

Deterministic, network-free, no third-party code: every answer is a function of the
release files. ``edge_export`` precomputes ``reduce_name()`` for every exported name so
the edge Worker only composes GL Strings (edge/src/reduce.js mirrors ``reduce_gl``).
"""
from __future__ import annotations

import functools
import re
from dataclasses import dataclass, field
from typing import Optional

from sci_envs.reference.imgt import ImgtReference

LEVELS = ("G", "P", "lg", "lgx", "W", "exon", "U2", "S")
EXPR = ("N", "Q", "L", "S")
# Loci with G/P groups in hla_nom_g.txt. A name at any other locus is returned as given.
GP_LOCI = ("A", "B", "C", "DMA", "DMB", "DOA", "DOB", "DPA1", "DPB1", "DQA1", "DQB1",
           "DRA", "DRB1", "DRB3", "DRB4", "DRB5", "E", "F", "G")
GL_DELIMS = ("^", "|", "+", "~", "/")
# Broad serologic antigens whose splits are themselves first-field allele families, so an
# XX code at the broad (A*09:XX) stands for the splits' families (A*23 and A*24). This is
# the conventional list (the split number equals the DNA family only for these); DR17 and
# other splits with no family of their own number are not here.
BROAD_FAMILIES = {
    "A*09": ["A*23", "A*24"], "A*10": ["A*25", "A*26", "A*34", "A*66"],
    "A*19": ["A*29", "A*30", "A*31", "A*32", "A*33", "A*74"], "A*28": ["A*68", "A*69"],
    "B*05": ["B*51", "B*52"], "B*12": ["B*44", "B*45"], "B*16": ["B*38", "B*39"],
    "B*17": ["B*57", "B*58"], "B*21": ["B*49", "B*50"], "B*22": ["B*54", "B*55", "B*56"],
    "C*10": ["C*03", "C*04"], "DQB1*01": ["DQB1*05", "DQB1*06"],
    "DRB1*02": ["DRB1*15", "DRB1*16"], "DRB1*06": ["DRB1*13", "DRB1*14"],
}
_NUM = re.compile(r"(\d+)")


class ReduceError(ValueError):
    """The input cannot be reduced: not a name in this release, or malformed."""


def _strip_gp(a: str) -> str:
    return a[:-1] if a and a[-1] in "PG" else a


def nfield(a: str, n: int, keep_expr: bool = False) -> str:
    fields = a.split(":")
    if keep_expr and a[-1] in EXPR and len(fields) > n:
        return ":".join(fields[:n]) + a[-1]
    return ":".join(fields[:n])


def two(a: str) -> str:
    return nfield(_strip_gp(a), 2)


def three(a: str) -> str:
    return nfield(_strip_gp(a), 3)


def sort_key(a: str):
    """Nomenclature order: locus, then each field numerically; expression and group
    suffixes do not affect order (ties keep plain string order, so output is stable)."""
    if a.endswith("ARS"):
        base = a[:-3]
    else:
        base = re.sub(r"[PNQLSGg]$", "", a)
        if a.endswith("g"):
            base = re.sub(r"[NQLS]$", "", base)   # 'A*02:1016Ng' sorts as A*02:1016
    if "*" in base and ":" in base:
        locus, rest = base.split("*", 1)
        nums = tuple(int(x) if x.isdigit() else 0 for x in rest.split(":"))
        return (0, locus, nums, a)
    m = re.match(r"^([A-Za-z]+)(\d+)$", base)
    if m:
        return (1, m.group(1), (int(m.group(2)),), a)
    return (2, base, (), a)


def sort_names(names) -> list[str]:
    return sorted(set(n for n in names if n), key=sort_key)


def sero_name(locus: str, number: str) -> str:
    """'A*' + '1' -> 'A1'; 'C' -> 'Cw1'; 'DRB1' -> 'DR1'; 'DQB1' -> 'DQ1' (locus[:2])."""
    loc = locus.rstrip("*")
    s = loc[:2]
    if s == "C":
        s = "Cw"
    return s + number


@dataclass
class _Tables:
    alleles: set
    who_sorted: list
    valid: set
    g_group: dict = field(default_factory=dict)
    dup_g: dict = field(default_factory=dict)
    p_group: dict = field(default_factory=dict)
    lgx_group: dict = field(default_factory=dict)
    exon_group: dict = field(default_factory=dict)
    p_not_g: dict = field(default_factory=dict)
    who_group: dict = field(default_factory=dict)
    shortnulls: dict = field(default_factory=dict)
    xx_codes: dict = field(default_factory=dict)       # 'A*02' -> two-field names under it
    g_values: set = field(default_factory=set)
    p_values: set = field(default_factory=set)
    sero_alleles: dict = field(default_factory=dict)   # serology -> set of alleles
    sero_lgx: dict = field(default_factory=dict)       # serology -> set of lgx names
    allele_sero: dict = field(default_factory=dict)    # allele -> set of serology
    lgx_sero: dict = field(default_factory=dict)       # lgx -> set of serology


def _read_groups(r: ImgtReference, rel_path: str) -> list[tuple[str, list[str], str]]:
    out = []
    for ln in r._read(rel_path):
        if not ln:
            continue
        parts = ln.split(";")
        if len(parts) < 3 or not parts[1] or not parts[2]:
            continue
        locus, mem, grp = parts[0], parts[1], parts[2]
        out.append((locus, [locus + m for m in mem.split("/") if m], locus + grp))
    return out


def _g_name(first_member: str) -> str:
    a = first_member
    if a[-1] in "PG" + "".join(EXPR):
        a = a[:-1]
    f = a.split(":")
    return (a + ":01G") if len(f) == 2 else ":".join(f[:3]) + "G"


def build_tables(r: ImgtReference) -> _Tables:
    alleles = r.alleles()
    t = _Tables(alleles=set(alleles), who_sorted=alleles, valid=set())

    # ---- G groups: every member, its 2- and 3-field names -> G; lgx = 2 fields of G
    g_rows = _read_groups(r, "wmda/hla_nom_g.txt")
    g_by_2d: dict[str, set] = {}
    lgx_by_2d: dict[str, set] = {}
    g2d_all: set = set()
    for _locus, members, _grp in g_rows:
        g = _g_name(members[0])
        lgx = two(g)
        for a in members:
            d2, d3 = two(a), three(a)
            g2d_all.add(d2)
            g_by_2d.setdefault(d2, set()).add(g)
            lgx_by_2d.setdefault(d2, set()).add(lgx)
            for k in (d2, d3, a):
                t.g_group[k] = g
                t.lgx_group[k] = lgx
            t.exon_group[a] = d3
    t.g_values = set(t.g_group.values())
    for d2, gs in g_by_2d.items():
        if len(gs) > 1:
            t.dup_g[d2] = "/".join(sort_names(gs))
    for d2, lg in lgx_by_2d.items():
        if len(lg) > 1:
            t.lgx_group[d2] = sort_names(lg)[0]   # lowest-numbered, as py-ard issue #333

    # ---- P groups
    p_rows = _read_groups(r, "wmda/hla_nom_p.txt")
    p2d_all: set = set()
    for _locus, members, p in p_rows:
        for a in members:
            p2d_all.add(two(a))
            for k in (two(a), three(a), a):
                t.p_group[k] = p
    t.p_values = set(t.p_group.values())
    p_not_in_g = p2d_all - g2d_all
    for _locus, members, p in p_rows:
        for a in members:
            if two(a) in p_not_in_g:
                t.p_not_g[a] = two(p)

    # ---- valid names: alleles, their 2- and 3-field names, and 2-field + shared expression
    exp_by_2d: dict[str, set] = {}
    for a in alleles:
        t.valid.add(two(a))
        t.valid.add(three(a))
        if a[-1] in EXPR and len(a.split(":")) > 2:
            exp_by_2d.setdefault(two(a), set()).add(a[-1])
    t.valid |= t.alleles
    for d2, chars in exp_by_2d.items():
        if len(chars) == 1:
            t.valid.add(d2 + next(iter(chars)))

    # ---- WHO expansion: 1/2/3-field names and G/P keys -> full allele names
    wg: dict[str, list] = {}
    for a in alleles:
        for k in (nfield(a, 1), two(a), three(a)):
            wg.setdefault(k, []).append(a)
    for k, g in t.g_group.items():
        wg.setdefault(g, []).append(k)
    for k, p in t.p_group.items():
        wg.setdefault(p, []).append(k)
    t.who_group = {k: sort_names(v) for k, v in wg.items()}

    # ---- XX codes: a first-field family stands for every two-field name under it
    xx: dict[str, list] = {}
    for a in alleles:
        xx.setdefault(nfield(a, 1), []).append(two(a))
    for broad, fams in BROAD_FAMILIES.items():
        for f in fams:
            if f in xx:
                xx.setdefault(broad, []).extend(xx[f])
    t.xx_codes = {k: sort_names(v) for k, v in xx.items()}

    # ---- short nulls: a WHO key plus an expression character its members carry
    for k, members in t.who_group.items():
        if k[-1] in EXPR or k[-1] in "GP" or ":" not in k:
            continue
        by_char: dict[str, list] = {}
        for a in members:
            if a[-1] in EXPR:
                by_char.setdefault(k + a[-1], []).append(a)
        for sn, v in by_char.items():
            t.shortnulls[sn] = sort_names(v)

    return t


class Reducer:
    """reduce_gl(text, level) -> reduced GL String. Raises ReduceError on a name the
    release does not know. Build once per release; every call is pure."""

    def __init__(self, r: ImgtReference):
        self.r = r
        self.t = build_tables(r)
        self.loci = frozenset(a.split("*", 1)[0] for a in self.t.alleles)
        self._build_serology()
        self.reduce_gl = functools.lru_cache(maxsize=200_000)(self._reduce_gl)

    # ------------------------------------------------------------------ serology
    def _build_serology(self) -> None:
        t = self.t
        pairs: list[tuple[str, str]] = []
        for ln in self.r._read("wmda/rel_dna_ser.txt"):
            if not ln:
                continue
            p = ln.split(";")
            if len(p) < 5:
                continue
            locus, allele = p[0], p[0] + p[1]
            usa, psa, asa = p[2], p[3], p[4]
            if usa and usa not in ("0", "?"):
                pairs.append((sero_name(locus, usa), allele))
            for col in (psa, asa):
                for v in col.split("/"):
                    if v and v not in ("0", "?"):
                        pairs.append((sero_name(locus, v), allele))
        for s, a in pairs:
            t.sero_alleles.setdefault(s, set()).add(a)
            t.sero_lgx.setdefault(s, set()).add(self._lgx_one(a))
        broad_splits: dict[str, list[str]] = {}
        for ln in self.r._read("wmda/rel_ser_ser.txt"):
            if not ln:
                continue
            p = (ln.split(";") + ["", "", "", ""])[:4]
            if p[2]:
                broad_splits[p[0] + p[1]] = [p[0] + s for s in p[2].split("/") if s]
        self.broad_splits = broad_splits
        for broad, splits in broad_splits.items():
            for sp in splits:
                if sp in t.sero_alleles:
                    t.sero_alleles[broad] = t.sero_alleles.get(broad, set()) | t.sero_alleles[sp]
                    t.sero_lgx[broad] = t.sero_lgx.get(broad, set()) | t.sero_lgx[sp]
        for s, al in t.sero_alleles.items():
            for a in al:
                t.allele_sero.setdefault(a, set()).add(s)
        for s, lg in t.sero_lgx.items():
            for a in lg:
                t.lgx_sero.setdefault(a, set()).add(s)

    def _lgx_one(self, a: str) -> str:
        """lgx of one plain allele name (used to index serology); ping applied."""
        try:
            return self._reduce_one(a, "lgx")
        except ReduceError:
            return two(a)

    # ------------------------------------------------------------------ helpers
    def is_valid(self, a: str) -> bool:
        t = self.t
        if a.endswith("G"):
            return a in t.g_values
        if a.endswith("P"):
            return a in t.p_values
        if "*" in a:
            _, f = a.split("*", 1)
            if not all(x.isalnum() for x in f.split(":")):
                return False
        if a in t.valid:
            return True
        return two(a) in t.valid

    def _fix_expression(self, a: str) -> str:
        """A name typed without (or with the wrong) expression suffix resolves to the
        release's spelling when exactly that is what differs."""
        t = self.t
        if a in t.valid:
            return a
        base = a[:-1] if a[-1] in EXPR else a
        for c in EXPR:
            if base + c in t.valid:
                return base + c
        return base if base != a and base in t.valid else a

    def _default(self, a: str) -> str:
        t = self.t
        if a.endswith("P") and a in t.p_values:
            return a
        if a.endswith("G") and a in t.g_values:
            return a
        if self.is_valid(a):
            return a
        raise ReduceError(f"{a} is not an allele, prefix or group in this release")

    # ------------------------------------------------------------------ one level
    def _level(self, a: str, level: str) -> str:
        t = self.t
        if level == "G":
            if a in t.g_group:
                return t.dup_g.get(a) or t.g_group[a]
            return self._default(a)
        if level == "P":
            if a in t.p_group:
                return t.p_group[a]
            return self._default(a)
        if level in ("lgx", "lg"):
            out = t.lgx_group.get(a) or nfield(a, 2)
            return out + "g" if level == "lg" else out
        if level == "U2":
            if len(a.split(":")) == 2:
                return a
            a2 = nfield(a, 2, keep_expr=True)
            if a2 in t.valid:
                return a2
            return self._reduce_one(a, "lgx")
        if level == "W":
            if a in t.alleles:
                return a
            if a in t.who_group:
                return self.reduce_gl("/".join(t.who_group[a]), "W")
            return a
        if level == "exon":
            if a in t.exon_group:
                e = t.exon_group[a]
                if a[-1] in EXPR and (e + a[-1]) in t.shortnulls:
                    return e + a[-1]
                return e
            w = self.reduce_gl(a, "W")
            if w == a or len(w.split(":")) == 2:
                return a
            return self.reduce_gl(w, "exon")
        if level == "S":
            if len(a.split(":")) == 2:
                a = self._reduce_one(a, "lgx")
                found = set(t.lgx_sero.get(a, ()))
            else:
                found = set(t.allele_sero.get(a, ()))
            return "/".join(sort_names(found))
        raise ReduceError(f"unknown level {level!r}; use one of {', '.join(LEVELS)}")

    def _reduce_one(self, a: str, level: str) -> str:
        """One allele name, after expression fix-up and the 'ping' rule for lg/lgx/U2:
        a P-group allele outside every G group reduces to its P group's two fields, and a
        reduced name that is itself reducible is reduced once more."""
        t = self.t
        a = self._fix_expression(a)
        # A G (P) group name is its own G (P) reduction. py-ard 2.4.6 refuses the few
        # groups named from a two-field null or questionable allele (A*11:403:01G, whose
        # members are A*11:403N and A*11:441); here they answer like every other group.
        if (level == "G" and a in t.g_values) or (level == "P" and a in t.p_values):
            return a
        if a[-1:] in ("P", "G") and level in ("lg", "lgx", "G", "P"):
            a = a[:-1]
        if level not in ("lg", "lgx", "U2"):
            return self._level(a, level)
        if a in t.p_not_g:
            x = t.p_not_g[a]
            return x + "g" if level == "lg" else x
        once = self._level(a, level)
        bare = once[:-1] if once.endswith("g") else once
        if bare == a or "/" in bare or bare in t.p_not_g.values():
            return once
        twice = self._level(bare, level)
        if "/" in twice or self.is_valid(twice):
            return twice
        return once

    # ------------------------------------------------------------------ GL Strings
    def _reduce_gl(self, gl: str, level: str) -> str:
        if level not in LEVELS:
            raise ReduceError(f"unknown level {level!r}; use one of {', '.join(LEVELS)}")
        gl = gl.strip()
        for d in GL_DELIMS:
            if d in gl:
                parts = [self.reduce_gl(p, level) for p in gl.split(d)]
                if d == "~":
                    return "~".join(parts)
                if d == "+":
                    return "+".join(sorted((p for p in parts if p), key=sort_key))
                flat: list[str] = []
                for p in parts:
                    flat.extend(p.split(d))
                return d.join(sort_names(flat))
        if not gl:
            raise ReduceError("empty name")
        prefix = ""
        name = gl
        if name.startswith("HLA-"):
            prefix, name = "HLA-", name[4:]
        out = self._reduce_name(name, level)
        if prefix:
            out = "/".join(prefix + x for x in out.split("/") if x)
        return out

    def is_serology(self, a: str) -> bool:
        return "*" not in a and ":" not in a and a in self.t.sero_alleles

    def is_xx(self, a: str) -> bool:
        return a.endswith(":XX") and a[:-3] in self.t.xx_codes

    def _reduce_name(self, a: str, level: str) -> str:
        if "*" in a:
            locus = a.split("*", 1)[0]
            if locus not in GP_LOCI:
                return a   # no G/P groups at this locus (MICA, HFE, ...): returned as given
        if self.is_serology(a):   # a serologic antigen stands for every allele assigned to it
            return self.reduce_gl("/".join(sort_names(self.t.sero_alleles[a])), level)
        if "*" not in a or ":" not in a:
            raise ReduceError(f"{a} is not a molecular allele name or a serologic antigen")
        fields = a.split("*", 1)[1]
        if any(f == "" for f in fields.split(":")):
            raise ReduceError(f"{a} has an empty field")
        if self.is_xx(a):
            return self.reduce_gl("/".join(self.t.xx_codes[a[:-3]]), level)
        if fields.split(":")[1].isalpha():
            raise ReduceError(f"{a} is an NMDP multiple allele code; this build does not load the MAC table")
        if a in self.t.shortnulls:
            return self.reduce_gl("/".join(self.t.shortnulls[a]), level)
        return self._reduce_one(a, level)


@functools.lru_cache(maxsize=4)
def reducer_for(r: ImgtReference) -> Reducer:
    return Reducer(r)


# --------------------------------------------------------------------- requests
# What the API answers. A typing is a GL String whose leaves are names as people
# report them; each leaf is first brought to a name the release can reduce, with a
# flag for anything changed, and the GL String is then reduced as reduce_gl() does.
# edge/src/reduce.js answers from the rows export_rows() writes and must agree with
# this function leaf for leaf (edge/test/golden.test.mjs, "reduce" fixtures).

MAX_TYPINGS = 100


def export_keys(red: Reducer) -> list[str]:
    """Every name with a precomputed row: alleles, their two- and three-field names,
    G and P groups, short nulls, XX codes and serologic antigens."""
    t = red.t
    keys = set(t.alleles) | {two(a) for a in t.alleles} | {three(a) for a in t.alleles}
    keys |= t.g_values | t.p_values | set(t.shortnulls)
    keys |= {k + ":XX" for k in t.xx_codes}
    keys |= set(t.sero_alleles)
    return sorted(k for k in keys if "*" not in k or k.split("*", 1)[0] in GP_LOCI)


def export_row(red: Reducer, key: str) -> dict:
    """{level: reduced} for every level; a level equal to the key itself is left out;
    '!' marks an error. lg is left out where it is lgx + 'g' per name (the Worker
    derives it), and kept for the few names where the ping rule makes them differ."""
    row = {}
    for lv in LEVELS:
        try:
            v = red.reduce_gl(key, lv)
        except ReduceError:
            v = "!"
        if v != key:
            row[lv] = v
    lgx = row.get("lgx", key)
    derived = "!" if lgx == "!" else lg_of(lgx)
    if row.get("lg", key) == derived:
        row.pop("lg", None)
    elif "lg" not in row:
        row["lg"] = key
    return row


def lg_of(lgx: str) -> str:
    return "/".join(x + "g" for x in lgx.split("/")) if lgx else lgx


@functools.lru_cache(maxsize=4)
def _key_set(red: Reducer) -> frozenset:
    return frozenset(export_keys(red))


def resolve_leaf(r: ImgtReference, red: Reducer, leaf: str) -> tuple[Optional[str], list[str]]:
    """(name to reduce, flags) for one reported name, or (None, flags) when the release
    cannot place it. Order: a name with a row; a name at a locus with no G/P groups
    (returned as given); a deleted, legacy, Cw or lg-notation name resolved to today's
    name; an expression suffix that differs only from the release's spelling."""
    from sci_envs.families.nomenclature.normalize import resolve_name
    keys = _key_set(red)
    s = leaf.strip()
    bare = s[4:] if s.startswith("HLA-") else s
    if bare in keys:
        return bare, []
    if "*" in bare and bare.split("*", 1)[0] not in GP_LOCI and bare.split("*", 1)[0] in red.loci:
        if resolve_name(r, bare)[0] is not None:
            return bare, ["no_groups_at_locus"]
        return None, ["nonexistent_allele"]
    rn, rf = resolve_name(r, bare)
    rf = sorted(rf)
    if rn is not None:
        if rn in keys:
            return rn, rf
        if "xx_code" in rf and rn + ":XX" in keys:
            return rn + ":XX", rf
    if "*" in bare and ":" in bare:
        base = bare[:-1] if bare[-1] in EXPR else bare
        for c in (*EXPR, ""):
            if base + c != bare and base + c in keys:
                return base + c, ["expression_suffix_adjusted"]
    return None, rf or ["nonexistent_allele"]


def _split_leaves(gl: str) -> list[str]:
    return [x for x in re.split(r"[\^|+~/]", gl)]


def reduce_typing(r: ImgtReference, red: Reducer, typing: str, level: Optional[str]) -> dict:
    """One typing at one level (or every level when level is None)."""
    out: dict = {"typing": typing}
    names = []
    unresolved = []
    flags: set = set()
    rewrite: dict[str, str] = {}
    for leaf in _split_leaves(typing):
        nm, fl = resolve_leaf(r, red, leaf)
        lf = leaf.strip()
        if nm is None:
            unresolved.append(lf)
        else:
            pre = "HLA-" if lf.startswith("HLA-") else ""
            rewrite[leaf] = pre + nm
        flags.update(fl)
        if fl or nm is None:
            names.append({"name": lf, "reduced_as": nm, "flags": fl})
    levels = LEVELS if level is None else (level,)
    results = {}
    if not unresolved:
        parts = re.split(r"([\^|+~/])", typing)
        canon = "".join(rewrite.get(p, p) if i % 2 == 0 else p for i, p in enumerate(parts))
        for lv in levels:
            try:
                results[lv] = red.reduce_gl(canon, lv)
            except ReduceError:
                results[lv] = None
                flags.add("not_reducible_at_level")
    if level is None:
        out["results"] = {lv: results.get(lv) for lv in LEVELS}
    else:
        out["level"] = level
        out["result"] = results.get(level)
    out["flags"] = sorted(flags)
    if names:
        out["names"] = names
    if unresolved:
        out["unresolved"] = unresolved
    return out
