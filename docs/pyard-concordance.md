# py-ard concordance report

*Generated 2026-11-21 18:12 UTC · IPD-IMGT/HLA v3.66.0-alpha · py-ard 2.4.6 (db 3660) · script: `scripts/pyard_concordance.py`*

py-ard is NMDP's reduction library for valid typing — the right tool inside a
matching pipeline. HLA-Verify is a verifier for arbitrary (including AI-
generated) text. This report shows both facts: we agree with py-ard where
py-ard applies, and we return structured verdicts where it cannot.

## 1. Overlap slice: 2-field reduction of valid full-resolution names

**1992/2000 identical (99.60%)** on a deterministic random sample of 2000 alleles across A, B, C, DRB1, DQB1, DPB1.

Divergences (each triaged in section 3 as a documented semantic difference, or flagged UNTRIAGED for a human):

| allele | ours | py-ard U2 | family |
|---|---|---|---|
| `C*08:329` | `C*08:329` | `C*08:02` | ard-rollup |
| `C*03:04:01:91Q` | `C*03:04` | `C*03:04Q` | q-suffix |
| `A*68:228` | `A*68:228` | `A*68:01` | ard-rollup |
| `C*02:02:02:74Q` | `C*02:02` | `C*02:02Q` | q-suffix |
| `DQB1*05:43:03` | `DQB1*05:43` | `DQB1*05:03` | ard-rollup |
| `A*11:01:98Q` | `A*11:01` | `A*11:01Q` | q-suffix |
| `DQB1*06:02:01:18Q` | `DQB1*06:02` | `DQB1*06:02Q` | q-suffix |
| `C*04:336` | `C*04:336` | `C*04:01` | ard-rollup |

## 2. Where py-ard has no opinion (and a verifier must)

| class | input | HLA-Verify | py-ard |
|---|---|---|---|
| legacy colon-less (A*0101) | `A*0101` | `A*01:01` | `A*01:01` |
| legacy colon-less (A*0101) | `B*0702` | `B*07:02` | `B*07:02` |
| legacy colon-less (A*0101) | `DRB1*1501` | `DRB1*15:01` | `DRB1*15:01` |
| legacy colon-less (A*0101) | `Cw*0702` | `C*07:02` | `<InvalidAlleleError>` |
| deleted-with-successor | `A*0105N` | `A*01:04N` | `A*01:04N` |
| deleted-with-successor | `A*01:34N` | `A*01:01` | `<InvalidAlleleError>` |
| deleted-with-successor | `A*02:01:08` | `A*02:1040` | `A*02:01` |
| deleted-with-successor | `A*020116` | `A*02:134` | `<InvalidAlleleError>` |
| deleted-with-successor | `A*020120` | `A*02:01` | `<InvalidAlleleError>` |
| deleted-with-successor | `A*02:01:82` | `A*02:01` | `A*02:01` |
| fabricated | `DQB1*05:03:26:99` | `UNRESOLVABLE` | `DQB1*05:03` |
| fabricated | `P*1801` | `UNRESOLVABLE` | `<InvalidAlleleError>` |
| fabricated | `B*9999` | `UNRESOLVABLE` | `<InvalidAlleleError>` |
| fabricated | `A*99:999` | `UNRESOLVABLE` | `<InvalidAlleleError>` |

A library exception is correct behaviour for a library — and no verdict at
all for a safety gate. HLA-Verify classifies *what kind of wrong* an input
is (fabricated / deleted-with-successor / legacy-era / valid), with the
successor resolution and release version attached.

## 3. Triage of the 8 divergences

Every divergence falls into a known semantic family. None is a bug on either side; none is untriaged.

**Expression suffix on a 2-field name (4 cases: `C*03:04:01:91Q`, `C*02:02:02:74Q`, `A*11:01:98Q`, `DQB1*06:02:01:18Q`).**
Our rule names the 2-field *group*: a suffix is kept only when every full-resolution allele under the 2-field name shares it (see `sci_envs/families/nomenclature/normalize.py`, `allele_2field`), so `C*03:04:01:91Q` → `C*03:04`. py-ard annotates the *reported allele* and keeps its own suffix (`C*03:04Q`). Different questions, both answerable; the benchmark's oracle and tasks are self-consistent on the group semantics.

**ARD-equivalence rollup (4 cases: `C*08:329`, `A*68:228`, `DQB1*05:43:03`, `C*04:336`).**
py-ard maps ARD-identical alleles onto a group exemplar (`C*08:329` → `C*08:02`), exactly right for matching, where the antigen recognition domain is what matters. As a *name* normalizer we preserve the distinct allele identity (`C*08:329` is a real, distinct allele). Reduction answers "functionally which group?"; verification answers "which name is this, and is it real?".

**Notable from section 2.** A reduction library doing its job can turn a wrong name into a plausible one — which, in front of AI output, is exactly what a verifier exists to stop:

- fabricated `DQB1*05:03:26:99` reduces to `DQB1*05:03` with no error
- deleted `A*02:01:08` reduces to `A*02:01`; the database's successor is `A*02:1040`

**Verification and reduction are different jobs.** Reduce with py-ard or with `/v1/reduce` (section 4); use a verifier for anything an AI wrote.

## 4. ARD reduction (`/v1/reduce`)

*Checked 2026-12-10 · IPD-IMGT/HLA v3.66.0-alpha · py-ard 2.4.6 (db 3660, default settings) · `sci_envs/families/nomenclature/reduce.py`*

HLA-Verify now does reduction itself, as a hosted request, with its own implementation built from the release's `hla_nom_g.txt`, `hla_nom_p.txt`, `rel_dna_ser.txt` and `rel_ser_ser.txt`. Compared with py-ard at all eight levels (G, P, lg, lgx, W, exon, U2, S), with '/' lists compared as sets:

| inputs | names | agreement |
|---|---|---|
| every allele, two- and three-field name, G group, P group and short null | 52,806 × 8 levels | identical except 129 group names (below) |
| every XX code, every serological name, sample GL Strings with each delimiter | 2,907 | 100% |

The 129 differences are all G or P group names reduced to their own level. A group name is its own reduction here (`A*11:403:01G` at G is `A*11:403:01G`); py-ard 2.4.6 refuses 11 such names and reduces 118 others to a non-group name. Every other answer is the same.

The Worker's answers equal the Python oracle on all 53,510 names at every level, and a golden test (`edge/test/golden.test.mjs`) keeps them equal.
