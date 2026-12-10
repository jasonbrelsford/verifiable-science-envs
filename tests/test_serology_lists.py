"""Serologic antigens and slash lists as /v1/match input (rules.py R1)."""
import pytest

from sci_envs.families.matching.rules import list_pieces, score, serology_antigen, serology_inputs, slot_token
from sci_envs.reference.imgt import ImgtReference


@pytest.fixture(scope="module")
def ref():
    try:
        return ImgtReference.load("v3.66.0-alpha")
    except Exception as e:  # pragma: no cover - offline runner without the cached release
        pytest.skip(f"IPD-IMGT/HLA release unavailable: {e}")


def test_serology_names(ref):
    assert serology_antigen(ref, "A", "A2") == "2"
    assert serology_antigen(ref, "A", "hla-a2") == "2"
    assert serology_antigen(ref, "A", "02") == "2"
    assert serology_antigen(ref, "C", "Cw6") == "6"
    assert serology_antigen(ref, "DRB1", "DR4") == "4"
    assert serology_antigen(ref, "DQB1", "DQ2") == "2"
    assert serology_antigen(ref, "A", "A9") == "?", "a broad with splits cannot be compared"
    assert serology_antigen(ref, "A", "DR4") == "?", "another locus's antigen"
    assert serology_antigen(ref, "A", "A99") == "?"
    assert serology_antigen(ref, "B", "Bw4") is None, "a public epitope is not a locus antigen"
    assert serology_antigen(ref, "A", "A*02:01") is None


def test_serology_sets_cover_common_antigens(ref):
    si = serology_inputs(ref)
    assert {"1", "2", "3", "11", "24"} <= set(si["A"]["antigens"])
    assert {"9", "10", "19", "28"} <= set(si["A"]["broad"])
    assert {"2", "3", "5", "6"} <= set(si["DRB1"]["broad"])


def test_list_pieces():
    assert list_pieces("A*02:01/A*02:05") == ["A*02:01", "A*02:05"]
    assert list_pieces("A*02:01/02:05") == ["A*02:01", "A*02:05"]
    assert list_pieces("A*02:01") is None
    assert list_pieces("A2/A28") is None
    assert list_pieces("A*02:01/") is None


def test_slot_tokens(ref):
    assert slot_token(ref, "A", "A*02:01/A*02:01:01", "allele") == ("A*02:01", {"allele_list"})
    assert slot_token(ref, "A", "A*02:01/A*02:05", "allele") == (None, {"allele_list"})
    assert slot_token(ref, "A", "A*02:01/A*02:05", "antigen") == ("2", {"allele_list"})
    assert slot_token(ref, "A", "A2", "allele") == (None, {"serology_input"})
    assert slot_token(ref, "A", "A2", "antigen") == ("2", {"serology_input"})
    assert slot_token(ref, "A", "A*02:01", "antigen") == ("2", set())


def test_match_with_serology(ref):
    rec = {"A": ["A2", "A24"], "B": ["B44", "B7"], "DRB1": ["DRB1*15:01", "DRB1*04:01"]}
    don = {"A": ["A*02:01", "A*24:02"], "B": ["B*44:02", "B*07:02"], "DRB1": ["DRB1*15:01", "DRB1*04:01"]}
    s = score(ref, "6/6", rec, don)
    assert s["count"] == "6/6"
    assert "serology_input" in s["flags"]
    s = score(ref, "6/6", {**rec, "A": ["A2", "A3"]}, don)
    assert s["verdicts"]["A"] == "mismatch"
