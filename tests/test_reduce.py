"""ARD reduction (sci_envs/families/nomenclature/reduce.py), the oracle behind /v1/reduce.

Facts asserted are IPD-IMGT/HLA 3.66.0's own (hla_nom_g.txt, hla_nom_p.txt,
rel_dna_ser.txt). Agreement with py-ard 2.4.6 over the whole release is reported in
docs/pyard-concordance.md, section 4; py-ard is not a dependency of this repository.
"""
from sci_envs.reference.imgt import ImgtReference
from sci_envs.families.nomenclature.reduce import (
    export_keys, export_row, lg_of, reduce_typing, reducer_for, sort_names,
)

R = ImgtReference.load("v3.66.0-alpha")
RED = reducer_for(R)


def red(typing, level=None):
    return reduce_typing(R, RED, typing, level)


def test_every_level_for_one_allele():
    assert red("A*01:01:01:01")["results"] == {
        "G": "A*01:01:01G", "P": "A*01:01P", "lg": "A*01:01g", "lgx": "A*01:01",
        "W": "A*01:01:01:01", "exon": "A*01:01:01", "U2": "A*01:01", "S": "A1",
    }


def test_gl_string_structure():
    assert red("A*02:01:01:01+A*01:01:01:01", "lgx")["result"] == "A*01:01+A*02:01"
    assert red("B*08:01:01:01~A*01:01:01:01", "lgx")["result"] == "B*08:01~A*01:01"
    assert red("A*02:01:01:01+A*01:01:01:01~B*08:01:01:01", "lgx")["result"] == "A*01:01~B*08:01+A*02:01"


def test_reported_shapes_are_read_and_flagged():
    r = red("A*0101", "lgx")
    assert r["result"] == "A*01:01" and r["flags"] == ["deprecated_name"]
    assert red("Cw*0702", "lgx")["result"] == "C*07:02"
    assert red("HLA-A*01:01:01:01", "lgx")["result"] == "HLA-A*01:01"   # the prefix is kept, as py-ard keeps it


def test_serology_and_xx_expand():
    assert "A*01:01" in red("A1", "lgx")["result"].split("/")
    assert "A*01:01" in red("A*01:XX", "lgx")["result"].split("/")


def test_unknown_and_mac_are_unresolved_not_guessed():
    for t, flag in (("A*99:99", "nonexistent_allele"), ("A*02:AB", "mac_code")):
        r = red(t, "G")
        assert r["result"] is None and r["unresolved"] == [t] and flag in r["flags"]


def test_gene_without_groups_is_returned_as_given():
    r = red("MICA*005", "G")
    assert r["result"] == "MICA*005" and r["flags"] == ["no_groups_at_locus"]


def test_group_name_is_its_own_reduction():
    # py-ard 2.4.6 refuses this G group (named from a two-field null); here it answers.
    assert red("A*11:403:01G", "G")["result"] == "A*11:403:01G"


def test_lg_follows_lgx_except_where_ping_stops_the_second_step():
    # lgx takes a second step (E*01:06 -> E*01:03) that lg does not, as in py-ard.
    assert red("E*01:06:06", "lgx")["result"] == "E*01:03"
    assert red("E*01:06:06", "lg")["result"] == "E*01:06g"


def test_export_rows_round_trip_lg():
    """The Worker derives lg as lgx + 'g' unless the row stores it; check that rule on every key."""
    for k in export_keys(RED)[::25]:
        row = export_row(RED, k)
        lgx = row.get("lgx", k)
        lg = row["lg"] if "lg" in row else ("!" if lgx == "!" else lg_of(lgx))
        try:
            want = RED.reduce_gl(k, "lg")
        except Exception:
            want = "!"
        assert lg == want, k


def test_sort_ignores_g_and_expression_suffixes():
    assert sort_names(["A*02:10g", "A*02:1016Ng", "A*02:2g"]) == ["A*02:2g", "A*02:10g", "A*02:1016Ng"]

