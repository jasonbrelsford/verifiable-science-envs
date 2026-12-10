"""Export the pinned IPD-IMGT/HLA release as sharded lookup tables for the
edge Worker (edge/).  Every fact in every shard is computed by the same
Python engine that grades HLA-Bench — the Worker only tokenizes, converts
legacy strings, and looks rows up.  Licence: PolyForm Noncommercial 1.0.0
(sci_envs/service/LICENSE).

Run:  python -m sci_envs.service.edge_export [--tag v3.66.0-alpha] [--out edge/public]

Row schema (compact keys; absent = null/false):
  s    classify status: v=valid (assigned or valid prefix), g=G/P group, d=deleted/historical
  dl   true if the name is in Deleted_alleles.txt (is_deleted)
  succ successor (renamed_to) for s=d
  rn   resolve_name() -> current name (null if unresolvable)
  rf   resolve_name() flags
  n2/ng/nf  normalize(): allele_2field, g_group, flags
  ag   antigen_of() (WMDA antigen, '∅' null, '?' uncertain)
  ex   true if assigned in this release (exists)
  g/p  G / P group of an assigned allele
  fr   first release the exact name appeared
  c    confirmed
  se   serology columns {unambiguous,possible,assumed,expert}
  hs   HATS antigen names (sorted, distinct over the name's member alleles) for s in v/g
  mc/ms members_count / first 10 members for a valid prefix or a G/P group (s=="g")
  lg   ligands(ref, pf, key) (sci_envs/service/lab.py §2) for s=="v" and s=="g" rows
       whose key is a class I (A/B/C) name; absent otherwise. Row facts only (leader/
       Bw/C-group/KIR-ligand labels), never a protein sequence.
  Keys are allele names, lower-resolution prefixes, deleted/historical names, G/P group
  names, and each of those with an 'HLA-' prefix. Reported shorthands with no row of their
  own (A*02:XX, A*02:01g, A*02:AB) are converted or classified by the Worker (engine.js)
  exactly as normalize.resolve_name() does.
"""
from __future__ import annotations

import argparse
import dataclasses
import functools
import json
import os
import re
import time
from pathlib import Path

from sci_envs.reference.imgt import ImgtReference, ImgtError, GROUP_RE, RAW_BASE, ALL_FILES, split_allele, strip_prefix
from sci_envs.reference.netfetch import fetch_bytes
from sci_envs.families.nomenclature.normalize import normalize, resolve_name, _members
from sci_envs.families.matching.rules import antigen_of, serology_inputs
from sci_envs.service import lab
from sci_envs.families.nomenclature.hats import hats_names

SHARD_RE = re.compile(r"^(?:HLA-)?([A-Za-z]+[0-9]*)\*(\d{2})")


def shard_of(name: str) -> str | None:
    """Shard path for a name: '<locus>/<first two digits>'. Mirrors edge/src/engine.js shardOf()."""
    m = SHARD_RE.match(name)
    return f"{m.group(1)}/{m.group(2)}" if m else None


def _classify_one(r: ImgtReference, t: str) -> str | None:
    """The status of one exported key; None = hallucinated (never exported).

    Mirrors imgt._classify_allele_token() for a key's own record: assigned, group, valid
    prefix, Deleted_alleles.txt (``dl``), or a historical name. A legacy spelling (A*0101,
    Cw*0702) therefore exports only as the historical row it may have (s=d, no ``dl``);
    the Worker answers for it with the row of the current name it stands for, as
    resolve_name() does (edge/src/engine.js classifyAlleleToken), so that row's rn/rf/n2
    are the source of truth and this one is only reached when there is no current form."""
    t = strip_prefix(t)   # exported keys include 'HLA-' forms; the release files carry no prefix
    if r.exists(t):
        return "v"
    if r.is_group_name(t):
        return "g"
    if r._valid_prefix(t):
        return "v"
    if GROUP_RE.match(t):
        return None  # fabricated_group — never exported
    if r.is_deleted(t) or (r.ids_for_name_ever(t) and not r.exists(t)):
        return "d"
    return None


def _row(r: ImgtReference, pf, key: str) -> dict | None:
    s = _classify_one(r, key)
    if s is None:
        return None
    row: dict = {"s": s}
    bare = strip_prefix(key)
    if r.is_deleted(bare):
        row["dl"] = True
    if s == "d" or row.get("dl"):   # a deleted name can also be a valid prefix of its successor
        succ = r.renamed_to(bare)
        if succ:
            row["succ"] = succ
    rn, rf = resolve_name(r, key)
    row["rn"] = rn
    if rf:
        row["rf"] = sorted(rf)
    n = normalize(r, key)
    row["n2"], row["ng"] = n["allele_2field"], n["g_group"]
    if n["flags"]:
        row["nf"] = n["flags"].split(";")
    row["ag"] = antigen_of(r, key)
    if s == "v":
        if r.exists(bare):
            row["ex"] = True
            row["g"], row["p"] = r.g_group(bare), r.p_group(bare)
            row["fr"], row["c"] = r.first_release(bare), r.confirmed(bare)
            sero = r.serology(bare)
            if sero is not None:
                d = dataclasses.asdict(sero)
                row["se"] = {k: list(v) for k, v in d.items() if k != "allele" and v}  # {} is real
        else:
            members = r.expand(bare if not split_allele(bare)[2] else
                               f"{split_allele(bare)[0]}*{':'.join(split_allele(bare)[1])}")
            if split_allele(bare)[2]:
                members = [m for m in members if split_allele(m)[2] == split_allele(bare)[2]]
            row["mc"], row["ms"] = len(members), members[:10]
    elif s == "g":                     # G/P group names: member count/sample for /v1/allele
        members = _members(r, bare)
        row["mc"], row["ms"] = len(members), members[:10]
    if s in ("v", "g"):
        hs = hats_names(r, bare)
        if hs:
            row["hs"] = hs
        locus = bare.split("*", 1)[0]
        if locus in ("A", "B", "C"):
            lg = lab.ligands(r, pf, bare)
            if lg is not None:
                row["lg"] = lg
    return {k: v for k, v in row.items() if v is not None and v is not False}


def keys_for(r: ImgtReference) -> set[str]:
    keys: set[str] = set()
    alleles = r.alleles()
    keys.update(alleles)
    prefixes: dict[str, set[str]] = {}
    for a in alleles:
        loc, f, suf = split_allele(a)
        for n in range(1, min(3, len(f)) + 1):
            if n < len(f) or True:
                p = f"{loc}*{':'.join(f[:n])}"
                prefixes.setdefault(p, set()).add(suf)
    for p, sufs in prefixes.items():
        keys.add(p)
        if len(sufs) == 1:
            s = next(iter(sufs))
            if s:
                keys.add(p + s)
    keys.update(r.deleted.keys())
    keys.update(r._name_index.keys())
    keys.update(r._g[1].keys())
    keys.update(r._p[1].keys())
    # The engine accepts 'HLA-'-prefixed names as lower-resolution prefixes (ALLELE_RE
    # tolerates the prefix; exists() does not), and their normalization can differ from
    # the bare name's.  Export those forms too so the Worker never special-cases them.
    keys.update("HLA-" + k for k in list(keys) if not k.startswith("HLA-"))
    return keys


def prefetch(tag: str, cache_dir: str | Path = "~/.cache/sci_envs/imgt") -> None:
    """Download any missing release file with retries before ImgtReference.load, whose own
    fetch is a single 60 s attempt: one slow read from the mirror must not fail the export."""
    root = Path(cache_dir).expanduser() / tag
    for f in ALL_FILES:
        if not (root / f).exists():
            (root / f).parent.mkdir(parents=True, exist_ok=True)
            (root / f).write_bytes(fetch_bytes(RAW_BASE.format(tag=tag, path=f)))


def export(tag: str, out: Path) -> dict:
    t0 = time.time()
    prefetch(tag)
    r = ImgtReference.load(tag)
    # memoize the two O(n) scans the normalizer leans on; pure functions of their argument
    r.alleles = functools.lru_cache(maxsize=None)(r.alleles)  # type: ignore[method-assign]
    r.expand = functools.lru_cache(maxsize=None)(r.expand)    # type: ignore[method-assign]
    pf = lab.get_protein_facts(r)
    keys = keys_for(r)
    shards: dict[str, dict[str, dict]] = {}
    n_rows = 0
    skipped = []
    for i, k in enumerate(sorted(keys)):
        sh = shard_of(k)
        if sh is None:
            skipped.append(k)
            continue
        row = _row(r, pf, k)
        if row is None:
            skipped.append(k)
            continue
        shards.setdefault(sh, {})[k] = row
        n_rows += 1
        if i % 20000 == 0:
            print(f"  {i}/{len(keys)} keys, {round(time.time() - t0)}s", flush=True)
    data = out / "data"
    for sh, rows in shards.items():
        p = data / (sh + ".json")
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(rows, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    manifest = {
        "release": r.release, "tag": tag, "alleles": len(r.alleles()),
        "rows": n_rows, "shards": len(shards), "keys_skipped": len(skipped),
        # Every locus with an assigned allele in this release. The Worker uses it to
        # tell "a well-formed name at a locus we know" from "a gene outside this
        # database" when it counts unmet request shapes (edge/src/unmet.js).
        "loci": sorted({split_allele(a)[0] for a in r.alleles()}),
        "exported_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "attribution": ("Computed from IPD-IMGT/HLA (Barker DJ et al., Nucleic Acids Res 2025), "
                        "fetched from the ANHIG/IMGTHLA mirror at export time and shipped with "
                        "this deployment, under CC-BY-ND."),
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    print(f"exported {n_rows} rows in {len(shards)} shards to {out} in {round(time.time() - t0)}s; "
          f"skipped {len(skipped)}: {skipped[:8]}")
    # The pharmacogenomics table (edge/src/pgx.js) ships beside the release tables, never
    # inside them: a separate CC BY-SA bundle from hla-pgx-open, vendored at deploy time.
    # Fails the deploy on a stale or half-built upstream snapshot (pgx_export.py).
    # Every allele name in every release since 1.05.0, for the release endpoints
    # (/v1/translate, /v1/releases/diff, /v1/allele/{name}/history; edge/src/history.js).
    from sci_envs.service.history_export import export as export_history
    manifest["history"] = export_history(r, out)
    # ARD reduction (G, P, lgx, W, exon, U2, S) of every reducible name, for /v1/reduce
    # (edge/src/reduce.js). Its own files beside the release tables, read only by that route.
    manifest["reduce"] = export_reduce(r, out)
    # Serologic antigens that /v1/match reads as typing input (rules.serology_inputs, R1),
    # so the Worker and the oracle accept the same antigens and refuse the same broads.
    manifest["serology_inputs"] = serology_inputs(r)
    (out / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    if os.environ.get("HLA_VERIFY_SKIP_PGX") != "1":
        from sci_envs.service.pgx_export import export as export_pgx
        export_pgx(out)
    return manifest


def export_reduce(r: ImgtReference, out: Path) -> dict:
    """reduce/<locus>/<first two digits>.json for molecular names and
    reduce/serology/<locus letters>.json (A, B, Cw, DR, DQ, DP) for serologic antigens:
    {name: export_row()} (sci_envs/families/nomenclature/reduce.py)."""
    from sci_envs.families.nomenclature.reduce import GP_LOCI, Reducer, export_keys, export_row
    red = Reducer(r)
    files: dict[str, dict] = {}
    for k in export_keys(red):
        sh = shard_of(k)
        if sh is None:
            sh = "serology/" + re.match(r"[A-Za-z]+", k).group(0)
        files.setdefault(sh, {})[k] = export_row(red, k)
    base = out / "reduce"
    for sh, rows in files.items():
        p = base / (sh + ".json")
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(rows, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    return {"rows": sum(len(v) for v in files.values()), "files": len(files),
            "loci": sorted(red.loci & set(GP_LOCI))}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tag", default=os.environ.get("HLA_VERIFY_TAG", "v3.66.0-alpha"))
    ap.add_argument("--out", default="edge/public")
    a = ap.parse_args()
    export(a.tag, Path(a.out))


if __name__ == "__main__":
    main()
