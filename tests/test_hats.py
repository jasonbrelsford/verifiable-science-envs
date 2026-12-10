"""HATS antigen names, DQ heterodimers on /v1/glstring, and /v1/crosscheck."""
from fastapi.testclient import TestClient

from sci_envs.service.app import app
from sci_envs.families.nomenclature.hats import hats_name, WHO_TABLE5_DQ

client = TestClient(app)


def test_hats_name_prefixes():
    assert hats_name("DQA1", "05") == "DQA05"
    assert hats_name("DQB1", "2") == "DQ2"
    assert hats_name("DRB1", "17") == "DR17"
    assert hats_name("C", "0702") == "Cw0702"
    assert hats_name("DPB1", "0401") == "DPB0401"
    assert hats_name("B", "Cw0408") == "Cw0408"     # a value that names its own locus is kept


def test_who_table5_has_15_cis_antigens():
    assert len(WHO_TABLE5_DQ) == 15 and len(set(WHO_TABLE5_DQ)) == 15


def test_allele_carries_hats():
    assert client.get("/v1/allele/DQA1*05:01").json()["hats"] == ["DQA05"]
    assert client.get("/v1/allele/DQB1*02:01").json()["hats"] == ["DQ2"]
    assert client.get("/v1/allele/DRB1*03:01:01G").json()["hats"] == ["DR17"]
    assert client.get("/v1/allele/DQA1*05:XX").json()["hats"] == ["DQA05"]
    assert "hats" not in client.get("/v1/allele/DQA1*99:99").json()


def _dq(gl):
    return client.post("/v1/glstring", json={"gl": gl}).json().get("dq_heterodimers", [])


def test_glstring_dq25_cis():
    [e] = _dq("DQA1*05:01~DQB1*02:01")
    assert e["phase"] == "cis" and e["antigens"] == ["DQA05~DQ2"]
    assert e["who_table5"] == ["DQA05~DQ2"] and e["names"] == ["DQ2.5"]


def test_glstring_trans_dq25_from_dq7_and_dq2_2():
    # DQ7 (DQA1*05:05~DQB1*03:01) with DQ2.2 (DQA1*02:01~DQB1*02:02) carries DQ2.5 in trans
    es = _dq("DQA1*05:05~DQB1*03:01+DQA1*02:01~DQB1*02:02")
    assert [e["phase"] for e in es] == ["cis", "cis", "trans", "trans"]
    trans = [e for e in es if e["phase"] == "trans"]
    assert any(e["names"] == ["DQ2.5"] and e["dqa1"] == "DQA1*05:05" for e in trans)
    assert [e["names"] for e in es[:2]] == [[], ["DQ2.2"]]


def test_glstring_dq81_and_body_without_dq():
    assert _dq("DQA1*03:01~DQB1*03:02")[0]["names"] == ["DQ8.1"]
    assert _dq("A*01:01+A*02:01") == []
    assert "dq_heterodimers" not in client.post("/v1/glstring", json={"gl": "A*01:01"}).json()


def test_crosscheck_verdicts():
    items = [
        {"kind": "two_field", "input": "A*02:01:01:01", "claim": "A*02:01"},
        {"kind": "two_field", "input": "A*02:01:01:01", "claim": "A*02:02"},
        {"kind": "g_group", "input": "A*02:01:01:01", "claim": "A*02:01:01G"},
        {"kind": "hats", "input": "DQA1*05:01", "claim": "DQA05"},
        {"kind": "hats", "input": "DRB1*03:01", "claim": "DR3"},
        {"kind": "hats", "input": "A*99:99", "claim": "A2"},
        {"kind": "dq_heterodimer", "input": "DQA1*05:01~DQB1*02:01", "claim": "DQ2.5"},
        {"kind": "dq_heterodimer", "input": "DQA1*02:01~DQB1*02:02", "claim": "DQ2.5"},
    ]
    d = client.post("/v1/crosscheck", json={"items": items}).json()
    assert [i["verdict"] for i in d["items"]] == ["pass", "fail", "pass", "pass", "fail", "unresolvable", "pass", "fail"]
    assert d["items"][4]["expected"] == ["DR17"]
    assert d["counts"] == {"pass": 4, "fail": 3, "unresolvable": 1} and d["all_pass"] is False


def test_crosscheck_g_group_none_accepts_the_allele_itself():
    items = [{"kind": "g_group", "input": "DQA1*02:01:12", "claim": c} for c in ("DQA1*02:01:12", "NONE", "DQA1*02:01:01G")]
    d = client.post("/v1/crosscheck", json={"items": items}).json()
    assert [i["expected"] for i in d["items"]] == ["NONE"] * 3
    assert [i["verdict"] for i in d["items"]] == ["pass", "pass", "fail"]


def test_crosscheck_rejects_bad_items():
    assert client.post("/v1/crosscheck", json={"items": "x"}).status_code == 422
    r = client.post("/v1/crosscheck", json={"items": [{"kind": "serology", "input": "A*02:01", "claim": "A2"}]})
    assert r.status_code == 422 and "kind must be one of" in r.json()["detail"]
