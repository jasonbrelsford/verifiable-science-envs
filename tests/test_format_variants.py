"""Formatting variants on typing inputs (normalize.format_candidates / resolve_lenient)."""
import pytest

from sci_envs.families.nomenclature.normalize import (format_candidates, normalize, normalize_lenient,
                                                     resolve_lenient, resolve_name)
from sci_envs.families.matching.rules import score


@pytest.fixture(scope="module")
def ref():
    from sci_envs.reference.imgt import ImgtReference
    try:
        return ImgtReference.load("v3.66.0-alpha")
    except Exception as e:  # pragma: no cover - offline
        pytest.skip(f"release files unavailable: {e}")


def test_candidates_leave_standard_names_alone():
    for s in ["A*02:01", "HLA-A*02:01", "Cw*07:02", "A*02:01:01G", "A*02:XX"]:
        assert format_candidates(s) == [], s


def test_candidates_name_each_cleanup():
    assert format_candidates("a*02:01") == ["A*02:01"]
    assert format_candidates("hla-a*02:01") == ["A*02:01"]
    assert format_candidates("A*02 :01") == ["A*02:01"]
    assert format_candidates("DRB1 04:01") == ["DRB1*04:01"]
    assert format_candidates("A0201") == ["A*0201"]
    assert format_candidates("DRB10401") == ["DRB1*0401"]
    assert format_candidates("cw*07:02") == ["Cw*07:02"]
    assert format_candidates("a*02:01:01g") == ["A*02:01:01g", "A*02:01:01G"]


def test_lenient_reads_variants_and_flags_them(ref):
    assert resolve_lenient(ref, "a*02:01") == ("A*02:01", {"format_variant"})
    assert resolve_lenient(ref, "cw*07:02") == ("C*07:02", {"deprecated_name", "format_variant"})
    assert resolve_lenient(ref, "a*02:01:01g")[0] == "A*02:01:01G"
    n = normalize_lenient(ref, "a*24:09n")
    assert n["allele_2field"] == "A*24:09N" and "format_variant" in n["flags"] and "null_allele" in n["flags"]


def test_strict_paths_unchanged(ref):
    assert resolve_name(ref, "a*02:01")[0] is None
    assert normalize(ref, "a*02:01")["allele_2field"] == "UNRESOLVABLE"
    assert resolve_lenient(ref, "A*02:01") == resolve_name(ref, "A*02:01")
    assert resolve_lenient(ref, "x*99:99")[0] is None
    assert "format_variant" not in resolve_lenient(ref, "A*99:99")[1]


def test_match_reads_variants(ref):
    rec = {"A": ["a*02:01", "A*01:01"], "B": ["B*07:02", "B*08:01"], "C": ["C*07:02", "C*07:01"],
           "DRB1": ["DRB1 15:01", "DRB1*03:01"]}
    don = {"A": ["A*02:01", "A*01:01"], "B": ["B*07:02", "B*08:01"], "C": ["cw*07:02", "C*07:01"],
           "DRB1": ["DRB1*15:01", "DRB1*03:01"]}
    s = score(ref, "8/8", rec, don)
    assert s["count"] == "8/8"
    assert s["flags"] == ["format_variant"]
