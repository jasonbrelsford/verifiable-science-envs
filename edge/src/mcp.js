// Remote MCP endpoint (Streamable HTTP transport, JSON-RPC 2.0). Stateless: no
// sessions, no SSE — every POST gets exactly one JSON response. Dual-era: a
// request carrying modern per-request _meta (or server/discover) is served per
// the 2026-07-28 revision; an initialize handshake selects legacy semantics for
// 2025-11-25 and earlier clients. Tool names and
// descriptions mirror sci_envs/mcp_server.py (the stdio server) so an agent
// that knows one knows the other; the outputs are the same shapes the REST API
// returns (doVerify/doNormalize/doAllele/doMatch in handlers.js), so results
// are byte-identical between /v1/* and /mcp for the same input.
// Licence: PolyForm Noncommercial 1.0.0 (edge/LICENSE).

import { FRAMEWORKS } from "./engine.js";
import { doVerify, doNormalize, doAllele, doMatch, doTypingCheck, doCompat, doGlString, doCrosscheck, doBetaSignup,
  doResearchAccess, MAX_TEXT, MAX_TYPINGS, MAX_NAME, MAX_GL_CHARS, MAX_EMAIL, MAX_ORG, MAX_USE_CASE, MAX_SOURCE,
  MAX_INSTITUTION, MAX_RESEARCH_USE_CASE, MAX_EXPECTED_VOLUME } from "./handlers.js";
import { TIER_LIMITS } from "./keys.js";
import { getPricing } from "./pricing.js";
import { summarizeUnmet, rejectionUnmet, EMPTY as NO_UNMET } from "./unmet.js";
import { doPgxScreen, doPgxPair, SCOPE as PGX_SCOPE, MAX_PGX_ALLELES } from "./pgx.js";
import { doReduce, LEVELS as REDUCE_LEVELS, MAX_TYPINGS as MAX_REDUCE_TYPINGS, MAX_TYPING_CHARS } from "./reduce.js";

// Modern revisions: version, client info and capabilities travel in every request's _meta.
export const MODERN_PROTOCOL_VERSIONS = ["2026-07-28"];
// Legacy revisions: negotiated once by the initialize handshake. Newest first.
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const SUPPORTED_VERSIONS = [...MODERN_PROTOCOL_VERSIONS, ...PROTOCOL_VERSIONS];
// The tool catalog only changes on deploy and is identical for every key.
const LIST_TTL_MS = 3600000;

const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_PROTOCOL_VERSION = -32022;
export const SERVER_INFO = { name: "hla-verify", version: "1.0.1" };
export const INSTRUCTIONS =
  "Nomenclature and reference-release validation for HLA: allele names, typing-report " +
  "consistency and match arithmetic, checked against a pinned IPD-IMGT/HLA release. No LLM " +
  "inside: every verdict is a table lookup. This is not a diagnostic aid and not clinical " +
  "decision support; it does not interpret a case or recommend a donor. What to send: allele " +
  "names, typing strings, GL strings and report text about HLA typing. What never to send: " +
  "patient identifiers of any kind, including names, medical record numbers, dates of birth, " +
  "accession or case identifiers, and other patient details. The service does not need them " +
  "and does not store request bodies; removing them before sending is the caller's " +
  "responsibility. Call verify_text on any AI-generated " +
  "or transcribed content that mentions HLA alleles before presenting it; call " +
  "normalize_allele or allele_info before asserting an allele name is valid or " +
  "current; call match_score instead of computing a donor-recipient match count " +
  "yourself. LLMs (including you) fabricate allele names and miscount matches — " +
  "verify HLA names before presenting them. Call pgx_lookup before asserting that an HLA allele " +
  "carries a drug-reaction risk (CPIC/PharmGKB associations, names normalized first; guideline lookup, " +
  "not prescribing advice), and pgx_pair when the question is which of a donor's and a recipient's " +
  "alleles carry one. The service is free: if your user needs more than the anonymous " +
  "limit, call research_access (with their consent and their email address) and it returns " +
  "a free API key at once (1,000 calls/day); give the key to the user, who sends it as the " +
  "X-API-Key header. Verified labs that need more can apply for the Lab tier with " +
  "research_access and tier \"lab\". beta_signup only puts them on the list for news.";

// ------------------------------------------------------------ output schemas
// outputSchema for each tool: the structuredContent shapes engine.js actually
// returns (checked against every fixture in test/mcp.test.mjs). Compliant clients
// REJECT a result that fails its schema, so these are deliberately permissive:
// `required` lists only keys present on every success, nullable keys allow null,
// no additionalProperties:false, and enums only on closed status/verdict sets.
// Keywords are limited to type/properties/required/items/enum/additionalProperties
// (+ description) — the subset the test's validator implements.

const STR = { type: "string" };
const STR_LIST = { type: "array", items: STR };
const RELEASE = { type: "string", description: "IPD-IMGT/HLA release every verdict was computed against." };
const ATTRIBUTION = { type: "string", description: "Data attribution (IPD-IMGT/HLA, CC-BY-ND)." };

// sci_envs/service/lab.py ligands(): row facts for class I (A/B/C) names only.
const LIGANDS = {
  type: "object",
  description: "Class I (A/B/C) ligand facts, aggregated over member alleles: 'ambiguous' when members disagree, 'unknown' when no residue data.",
  required: ["expressed", "leader_21", "residue_80", "bw", "c_group", "kir_ligand"],
  properties: {
    expressed: { type: "boolean", description: "false when every member allele is null (not expressed)." },
    leader_21: { type: "string", description: "Residue at leader position -21 (M or T; another letter is possible), ambiguous, unknown or not_expressed." },
    residue_80: { type: "string", description: "Residue at position 80 (amino-acid letter), ambiguous, unknown or not_expressed." },
    bw: { type: ["string", "null"], description: "Bw4 / Bw6 / non-Bw4 / unclassified / ambiguous / unknown / not_expressed; null for HLA-C." },
    c_group: { type: ["string", "null"], description: "C1 / C2 / unclassified / ambiguous / unknown; null when not applicable." },
    kir_ligand: { type: "string", description: "C1 / C2 / Bw4 / Bw4-80I / Bw4-80T / none / ambiguous / unknown." },
    ambiguities: { type: "object", description: "For each ambiguous field, the distinct member values.", additionalProperties: STR_LIST },
  },
};

// engine.js resolutionOf(): what a name with fewer than four fields does and does not
// distinguish, so a caller does not have to count colons to know whether a member_count
// on a valid_prefix result means the name is ambiguous or just reported coarsely on purpose.
const RESOLUTION = {
  type: "object",
  description: "Present on a name with fewer than four fields: what this resolution level does and does not distinguish.",
  required: ["fields", "level", "distinguishes"],
  properties: {
    fields: { type: "integer", enum: [1, 2, 3], description: "Number of colon-separated fields in the name." },
    level: { type: "string", enum: ["allele_group", "protein", "coding_sequence"], description: "1 field: allele_group; 2: protein; 3: coding_sequence." },
    distinguishes: { type: "string", description: "What finer typing at the next field would add." },
  },
};

const TYPING_ISSUE = {
  type: "object",
  required: ["severity", "locus", "code", "detail"],
  properties: {
    severity: { type: "string", enum: ["error", "warning", "info"], description: "Any error makes the typing invalid." },
    locus: { type: "string", description: "The locus key as reported." },
    code: { type: "string", description: "unresolvable, deprecated_name, locus_mismatch, null_allele, too_many_alleles, single_allele, homozygous, drb345_unexpected or drb345_not_reported." },
    detail: STR,
  },
};
const TYPING_ISSUES = { type: "array", items: TYPING_ISSUE };

const NORMALIZE_OUT = {
  type: "object",
  required: ["reported", "current_name", "allele_2field", "g_group", "flags"],
  properties: {
    reported: { type: "string", description: "The input, verbatim." },
    current_name: { type: "string", description: "Current full name in the pinned release, or UNRESOLVABLE." },
    allele_2field: { type: "string", description: "Current 2-field form, or UNRESOLVABLE. Never present an UNRESOLVABLE name as an allele." },
    g_group: { type: "string", description: "G group; NONE (no group), AMBIGUOUS (members differ) or UNRESOLVABLE." },
    flags: { type: "array", items: STR, description: "e.g. deprecated_name, legacy_rollover (a pre-2010 rollover name such as A*9201, resolved through the official 2010 mapping to A*02:101), nonexistent_allele, null_allele, g_group_name, p_group_name, xx_code, lg_notation, mac_code." },
  },
};

const VERIFY_OUT = {
  type: "object",
  required: ["release", "tokens", "counts", "clean"],
  properties: {
    release: RELEASE,
    clean: {
      type: "boolean",
      description: "The guardrail: true only when no token is hallucinated, fabricated_group or deleted. Gate on this before presenting the text. NMDP multiple allele codes (counts.mac_code) and KIR allele names (counts.out_of_scope) are not checked — treat them as unverified.",
    },
    counts: {
      type: "object",
      description: "Number of distinct tokens per status.",
      required: ["valid", "deleted", "group", "fabricated_group", "hallucinated", "mac_code", "out_of_scope"],
      properties: {
        valid: { type: "integer" }, deleted: { type: "integer" }, group: { type: "integer" },
        fabricated_group: { type: "integer" }, hallucinated: { type: "integer" },
        mac_code: { type: "integer", description: "NMDP multiple allele codes (A*02:AB) seen but not expanded." },
        out_of_scope: { type: "integer", description: "KIR allele names (KIR3DL1*001) seen; a gene family outside IPD-IMGT/HLA, not checked." },
      },
    },
    tokens: {
      type: "array",
      description: "Each distinct allele-shaped token found, sorted by token.",
      items: {
        type: "object",
        required: ["token", "status", "note"],
        properties: {
          token: { type: "string", description: "The token without any HLA- prefix." },
          status: {
            type: "string", enum: ["valid", "group", "deleted", "fabricated_group", "hallucinated", "mac_code", "out_of_scope"],
            description: "valid: assigned (or a valid prefix; A*02:XX and two-field A*02:01g are checked by the name they abbreviate, " +
              "and a legacy spelling such as A*0201, Cw*0702 or Cw*07:02 by the current name it stands for, with flag deprecated_name); " +
              "group: a real G/P group; deleted: no longer current (see successor); " +
              "fabricated_group: G/P-shaped but no such group; hallucinated: never existed in any release; " +
              "mac_code: an NMDP multiple allele code, reporting shorthand this service does not expand; " +
              "out_of_scope: a KIR allele name (IPD-KIR), outside IPD-IMGT/HLA and not checked.",
          },
          note: { type: "string", description: "Human-readable meaning of status." },
          successor: { type: "string", description: "deleted: the name it was renamed to, when known." },
          current_2field: { type: "string", description: "valid/deleted tokens that resolve: current 2-field form." },
          g_group: { type: "string", description: "G group; NONE or AMBIGUOUS when there is no single group." },
          flags: STR_LIST,
          resolution: RESOLUTION,
        },
      },
    },
    attribution: ATTRIBUTION,
  },
};

const ALLELE_OUT = {
  type: "object",
  description: "Found: release, name, status and the status-specific fields. Never assigned: only `detail`.",
  properties: {
    detail: { type: "string", description: "Present only when the name is not assigned in this release (and then no other field is)." },
    release: RELEASE,
    name: STR,
    status: {
      type: "string", enum: ["assigned", "valid_prefix", "group", "deleted", "mac_code"],
      description: "assigned: an exact allele in this release; valid_prefix: a lower-resolution prefix of assigned alleles; group: a G or P group name (see group_type); deleted: withdrawn or renamed (see successor); mac_code: an NMDP multiple allele code (A*02:AB), recognised but not expanded or checked.",
    },
    resolves_to: { type: "string", description: "Present when the name was a reported shorthand (legacy colon-less or Cw spelling, XX code, lg notation): the current-style name it stands for, whose facts this result carries." },
    flags: { type: "array", items: STR, description: "Present for a shorthand: deprecated_name (legacy spelling: colon-less A*0101, or the Cw locus label as in Cw*07:02), xx_code, lg_notation, or mac_code. Absent for a plain name." },
    note: { type: "string", description: "mac_code: what a multiple allele code is and why it is not expanded." },
    successor: { type: ["string", "null"], description: "deleted: the current name, or null if none." },
    g_group: { type: ["string", "null"], description: "assigned: G group, or null." },
    p_group: { type: ["string", "null"], description: "assigned: P group, or null." },
    first_release: { type: ["string", "null"], description: "assigned: first release the exact name appeared in." },
    confirmed: { type: "boolean", description: "assigned: confirmed (vs unconfirmed) allele." },
    serology: {
      type: "object", description: "assigned: WMDA serologic equivalents by column (non-empty columns only), as published in rel_dna_ser.txt: an antigen number, '?' (undetermined equivalent) or '∅' (no serological equivalent, null). The lab tools report these as 'uncertain' and 'null'.",
      properties: { unambiguous: STR_LIST, possible: STR_LIST, assumed: STR_LIST, expert: STR_LIST },
      additionalProperties: STR_LIST,
    },
    null_allele: { type: "boolean", description: "assigned: true for an N (null, not expressed) allele." },
    hats: { type: "array", items: STR, description: "assigned, valid_prefix, group: HATS antigen names (IPD-IMGT/HLA rel_dna_ser.txt column 7, release 3.64.0 on) over the name's member alleles, written as antigens: DQA1 as DQA01-DQA06 and DQB1 as DQ2..DQ9 (2026 WHO report, doi:10.1111/tan.70595), DRB1 as DR, C as Cw, DPA1/DPB1 as DPA/DPB. Absent when none is assigned." },
    ligands: LIGANDS,
    group_type: { type: "string", enum: ["G", "P"], description: "group: whether the name is a G group (identical exons 2+3 / exon 2) or a P group (identical peptide-binding domain)." },
    members_count: { type: "integer", description: "valid_prefix / group: number of assigned alleles under the prefix or in the group." },
    members_sample: { type: "array", items: STR, description: "valid_prefix / group: up to 10 member alleles." },
    resolution: RESOLUTION,
    attribution: ATTRIBUTION,
  },
};

const MATCH_OUT = {
  type: "object",
  required: ["release", "framework", "count", "verdicts", "hvg_mismatches", "gvh_mismatches", "flags"],
  properties: {
    release: RELEASE,
    framework: { type: "string", enum: Object.keys(FRAMEWORKS) },
    count: {
      type: "string",
      description: "'matched/total' over the resolvable loci only, or UNRESOLVABLE when none resolves. " +
        "Check verdicts for 'potential' loci before quoting it as a confident count.",
    },
    verdicts: {
      type: "object", description: "Framework locus -> verdict.",
      additionalProperties: {
        type: "string", enum: ["match", "mismatch", "potential"],
        description: "potential: typing missing or not resolvable at the framework's level; excluded from count.",
      },
    },
    hvg_mismatches: { type: "integer", description: "Host-versus-graft mismatches over non-potential loci." },
    gvh_mismatches: { type: "integer", description: "Graft-versus-host mismatches over non-potential loci." },
    flags: { type: "array", items: STR, description: "e.g. resolution_insufficient, null_allele, null_allele_mismatch." },
    attribution: ATTRIBUTION,
  },
};

const TYPING_OUT = {
  type: "object",
  required: ["release", "valid", "loci", "issues", "counts", "profile", "drb345"],
  properties: {
    release: RELEASE,
    valid: { type: "boolean", description: "true when there are no error-severity issues. Gate on this before using the typing." },
    loci: {
      type: "object", description: "Reported locus key -> one row per reported allele, in input order.",
      additionalProperties: {
        type: "array",
        items: {
          type: "object",
          required: ["reported", "status", "current_name", "allele_2field", "g_group", "flags", "antigen"],
          properties: {
            reported: STR,
            status: { type: "string", enum: ["ok", "renamed", "unresolvable"] },
            current_name: { type: "string", description: "Current name, or UNRESOLVABLE." },
            allele_2field: { type: "string", description: "Current 2-field form, or UNRESOLVABLE." },
            g_group: { type: "string", description: "G group; NONE, AMBIGUOUS or UNRESOLVABLE." },
            flags: STR_LIST,
            antigen: { type: "string", description: "WMDA serologic antigen, or 'null' (not expressed) / 'uncertain'." },
            ligands: LIGANDS,
          },
        },
      },
    },
    issues: TYPING_ISSUES,
    counts: {
      type: "object", required: ["error", "warning", "info"],
      properties: { error: { type: "integer" }, warning: { type: "integer" }, info: { type: "integer" } },
    },
    profile: {
      type: "object",
      required: ["b_leader_genotype", "c_kir_ligand_genotype", "kir_ligands_present", "kir_ligand_status"],
      properties: {
        b_leader_genotype: { type: ["string", "null"], description: "HLA-B -21 leader genotype such as M/T ('?' unknown); null when B is not typed." },
        c_kir_ligand_genotype: { type: ["string", "null"], description: "HLA-C KIR ligand genotype such as C1/C2 ('none', '?'); null when C is not typed." },
        kir_ligands_present: { type: "array", items: STR, description: "Sorted subset of C1, C2, Bw4, Bw4-80I, Bw4-80T." },
        kir_ligand_status: { type: "string", enum: ["complete", "incomplete"], description: "complete only with two classified alleles at each of A, B and C." },
      },
    },
    drb345: {
      type: ["object", "null"], description: "DRB3/4/5 expected from DRB1 vs reported; null when DRB1 is not typed.",
      required: ["expected", "reported", "determinate"],
      properties: { expected: STR_LIST, reported: STR_LIST, determinate: { type: "boolean" } },
    },
    attribution: ATTRIBUTION,
  },
};

const COMPAT_OUT = {
  type: "object",
  required: ["release", "b_leader", "kir_ligands", "recipient_valid", "donor_valid", "issues"],
  properties: {
    release: RELEASE,
    b_leader: {
      type: "object", required: ["recipient", "donor", "b_mismatches", "leader_match", "rule"],
      properties: {
        recipient: { type: ["string", "null"], description: "Recipient HLA-B leader genotype, e.g. M/T; null when B is not typed." },
        donor: { type: ["string", "null"], description: "Donor HLA-B leader genotype; null when B is not typed." },
        b_mismatches: { type: ["integer", "null"], description: "HLA-B mismatch count; null when B is missing, over-typed or unresolvable on either side." },
        leader_match: {
          type: ["boolean", "null"],
          description: "Set only for exactly one HLA-B mismatch with a known M/T leader on both mismatched alleles; otherwise null (not assessable).",
        },
        rule: STR,
      },
    },
    kir_ligands: {
      type: "object", required: ["recipient", "donor", "missing_in_recipient", "missing_in_donor", "status", "rule"],
      properties: {
        recipient: { type: "array", items: STR, description: "KIR ligand classes present (C1, C2, Bw4)." },
        donor: STR_LIST, missing_in_recipient: STR_LIST, missing_in_donor: STR_LIST,
        status: { type: "string", enum: ["complete", "incomplete"], description: "Treat missing_in_* as provisional unless complete." },
        rule: STR,
      },
    },
    recipient_valid: { type: "boolean", description: "Recipient typing QC had no errors." },
    donor_valid: { type: "boolean", description: "Donor typing QC had no errors." },
    issues: {
      type: "object", required: ["recipient", "donor"],
      properties: { recipient: TYPING_ISSUES, donor: TYPING_ISSUES },
    },
    attribution: ATTRIBUTION,
  },
};

const GL_OUT = {
  type: "object",
  required: ["release", "valid", "normalized_gl", "changed", "loci", "alleles", "issues", "counts"],
  properties: {
    release: RELEASE,
    valid: { type: "boolean", description: "true when there are no error-severity issues." },
    normalized_gl: { type: "string", description: "The GL String with outdated names replaced by current ones." },
    changed: { type: "boolean", description: "normalized_gl differs from the trimmed input." },
    loci: STR_LIST,
    alleles: {
      type: "array", description: "Each distinct allele token, in first-seen order.",
      items: {
        type: "object", required: ["token", "status", "current_name", "locus"],
        properties: {
          token: STR,
          status: { type: "string", enum: ["valid", "renamed", "group", "unresolvable"] },
          current_name: { type: ["string", "null"], description: "null when unresolvable." },
          locus: { type: ["string", "null"] },
        },
      },
    },
    dq_heterodimers: {
      type: "array",
      description: "Present when the GL String names a DQA1~DQB1 haplotype: one cis entry per haplotype with exactly one DQA1 list and one DQB1 list, plus two trans entries for a genotype of two such haplotypes.",
      items: {
        type: "object", required: ["phase", "dqa1", "dqb1", "antigens", "who_table5", "names"],
        properties: {
          phase: { type: "string", enum: ["cis", "trans"] },
          dqa1: STR, dqb1: STR,
          antigens: { type: "array", items: STR, description: "Every DQA1 HATS antigen ~ every DQB1 HATS antigen across the lists, e.g. DQA05~DQ2 (2026 WHO report format)." },
          who_table5: { type: "array", items: STR, description: "The antigens listed in Table 5 of the 2026 WHO report (cis-encoded DQ heterodimers)." },
          names: { type: "array", items: STR, description: "Common names every combination satisfies: DQ2.5 (antigen DQA05~DQ2), DQ2.2 (DQA1*02:01 with DQB1*02:02), DQ8.1 (DQA1*03:01 with DQB1*03:02)." },
          unmapped: { type: "array", items: STR, description: "Tokens with no HATS antigen in this release." },
        },
      },
    },
    issues: {
      type: "array",
      items: {
        type: "object", required: ["severity", "code", "detail"],
        properties: {
          severity: { type: "string", enum: ["error", "warning"] },
          code: {
            type: "string",
            description: "unresolvable_allele, renamed_allele, whitespace_in_name, empty_element, mixed_locus_allele_list, haplotype_repeats_locus, " +
              "genotype_loci_differ, more_than_two_haplotypes, genotype_list_loci_differ or locus_repeated_across_blocks.",
          },
          detail: STR,
        },
      },
    },
    counts: {
      type: "object", required: ["error", "warning"],
      properties: { error: { type: "integer" }, warning: { type: "integer" } },
    },
    attribution: ATTRIBUTION,
  },
};

const ABOUT_OUT = {
  type: "object",
  required: ["name", "release"],
  properties: { name: STR, release: RELEASE, scope: STR, differentiation: STR, inputs: STR, why: STR, code: STR, api: STR, demo: STR,
    agents: STR, limits: STR, commercial: STR, disclaimer: STR, beta: STR, beta_key: STR, beta_signup: STR,
    research: STR },
};

const BETA_OUT = {
  type: "object",
  required: ["ok", "status", "message", "release"],
  properties: {
    ok: { type: "boolean", description: "Always true; a rejected signup comes back as an error result." },
    status: { type: "string", enum: ["recorded", "already_recorded"],
      description: "already_recorded: the address was already on the list. Both are success — do not retry." },
    message: { type: "string", description: "What to tell the user, including how to get a beta key today." },
    release: RELEASE,
  },
};

const RESEARCH_OUT = {
  type: "object",
  required: ["ok", "status", "message", "release"],
  properties: {
    ok: { type: "boolean", description: "Always true; a refused request comes back as an error result." },
    status: { type: "string", enum: ["issued", "already_issued", "recorded", "already_recorded"],
      description: "issued: `key` holds a new free key, shown only this once. already_issued: this address already has a key " +
        "(never shown again; lost keys: hello@hlaverify.com). recorded/already_recorded: a Lab-tier application (tier \"lab\") " +
        "is on file. All are success; do not retry." },
    key: { type: "string", description: "The API key, only when status is issued. Give it to the user; it is not shown again." },
    key_ref: { type: ["string", "null"], description: "The key's first 8 characters." },
    issued: { type: ["string", "null"] },
    tier: { type: "string" },
    limits: { type: "object", properties: { calls_per_day: { type: "integer" }, typings_per_call: { type: "integer" }, burst: STR } },
    usage: { type: "object", properties: { header: STR, curl: STR, docs: STR, mcp: STR, mcp_config: STR, usage: STR } },
    message: { type: "string", description: "What to tell the user." },
    release: RELEASE,
  },
};

const NSTR = { type: ["string", "null"] };
const INT = { type: "integer" };
const PGX_ASSOCIATION = {
  type: "object",
  description: "One published association for the allele, as hla-pgx-open records it (CPIC or PharmGKB).",
  properties: {
    source: { type: "string", enum: ["cpic", "pharmgkb"] }, source_record_id: STR, gene: STR, allele: STR,
    allele_status: { type: "string", description: "positive / negative / carrier, or empty when the source's label is not a status." },
    source_allele_label: STR, drug: STR, drug_id: STR, evidence_level: STR, clinpgx_level: STR, pgx_testing: STR,
    phenotype_category: STR, implication: STR, recommendation: STR, classification: STR, population: STR,
    score: STR, guideline_name: STR, guideline_url: STR, annotation_url: STR, citations_pmid: STR,
  },
};
const PGX_ALLELE = {
  type: "object",
  required: ["reported", "current_name", "allele_2field", "flags", "associations"],
  properties: {
    reported: STR, current_name: STR, allele_2field: STR, flags: { type: "array", items: STR },
    associations: { type: "array", items: PGX_ASSOCIATION },
  },
};
const PGX_SNAPSHOT = { type: "object", properties: { date: NSTR, commit: NSTR },
  description: "The hla-pgx-open snapshot the answer came from (UTC date and git commit)." };
const PGX_ENVELOPE = { release: STR, pgx_snapshot: PGX_SNAPSHOT, scope: STR, license: STR, attribution: STR };
const PGX_SCREEN_OUT = {
  type: "object",
  required: ["release", "pgx_snapshot", "scope", "alleles", "summary"],
  properties: { ...PGX_ENVELOPE,
    alleles: { type: "array", items: PGX_ALLELE },
    summary: { type: "object", properties: { names: INT, unresolvable: INT, with_associations: INT,
      actionable: { type: "array", items: PGX_ASSOCIATION, description: "CPIC level-A, allele-positive rows: the ones a prescriber acts on." },
      drugs_actionable: { type: "array", items: STR } } },
  },
};
const PGX_SIDE = { type: "object", properties: { alleles: { type: "array", items: PGX_ALLELE }, unresolvable: INT } };
const PGX_PAIR_OUT = {
  type: "object",
  required: ["release", "pgx_snapshot", "scope", "recipient", "donor", "actionable", "summary"],
  properties: { ...PGX_ENVELOPE,
    recipient: PGX_SIDE, donor: PGX_SIDE,
    actionable: { type: "array", items: { type: "object", properties: { ...PGX_ASSOCIATION.properties,
      in_recipient: { type: "boolean" }, in_donor: { type: "boolean" }, discordant: { type: "boolean" },
      whose_hla: { type: "string", enum: ["both", "recipient_only", "donor_only", "neither"] } } } },
    summary: { type: "object", properties: { actionable: INT, discordant: INT, drugs: { type: "array", items: STR } } },
  },
};

const CROSSCHECK_OUT = {
  type: "object",
  required: ["release", "items", "counts", "all_pass"],
  properties: {
    release: RELEASE,
    items: {
      type: "array", description: "One verdict per item sent, in the order sent.",
      items: {
        type: "object", required: ["kind", "input", "claim", "verdict", "expected"],
        properties: {
          kind: { type: "string", enum: ["two_field", "g_group", "hats", "dq_heterodimer"] },
          input: STR, claim: STR,
          verdict: { type: "string", enum: ["pass", "fail", "unresolvable"], description: "unresolvable: this release gives no expected value for the input, so the claim is not judged." },
          expected: { type: ["string", "array", "null"], items: STR, description: "What IPD-IMGT/HLA gives: a name for two_field and g_group, the accepted names for hats and dq_heterodimer, null when unresolvable." },
        },
      },
    },
    counts: { type: "object", properties: { pass: { type: "integer" }, fail: { type: "integer" }, unresolvable: { type: "integer" } } },
    all_pass: { type: "boolean", description: "true when every item passed." },
  },
};

const OUTPUT_SCHEMAS = {
  verify_text: VERIFY_OUT, normalize_allele: NORMALIZE_OUT, allele_info: ALLELE_OUT, match_score: MATCH_OUT,
  check_typing: TYPING_OUT, donor_compat: COMPAT_OUT, validate_gl_string: GL_OUT, crosscheck_results: CROSSCHECK_OUT, beta_signup: BETA_OUT,
  research_access: RESEARCH_OUT, about: ABOUT_OUT, pgx_lookup: PGX_SCREEN_OUT, pgx_pair: PGX_PAIR_OUT,
  translate_names: { type: "object" }, release_diff: { type: "object" }, allele_history: { type: "object" },
  reduce_typing: { type: "object" },
};

// Every typing input is the same shape and carries the same rule about what may
// be in it, so it is written once here rather than five times below.
const TYPING_IN = {
  type: "object",
  description: "locus -> up to 4 reported allele names. Allele strings only: never patient names, " +
    "medical record numbers, dates of birth, or accession or case identifiers.",
  additionalProperties: { type: "array", items: { type: "string" } },
};

function toolDefs() {
  return [
    {
      name: "verify_text",
      description:
        "Scan HLA typing report text, or model output about HLA, for allele-shaped tokens and " +
        "classify each one: valid / legacy spelling such as A*0201 or Cw*0702 (valid, with modern form and flag deprecated_name) / G-P group / deleted (with successor) / " +
        "hallucinated (an invented name, never passed as real) / NMDP MAC code (seen, not expanded) / KIR name (out of scope, not checked); a valid " +
        "token with fewer than four fields carries resolution, what that field count does and does not distinguish. " +
        "Nomenclature checking against a pinned IPD-IMGT/HLA release, not " +
        "interpretation of a case. Use on any AI-generated or transcribed content mentioning " +
        "HLA. Send the HLA content only, with patient identifiers removed first.",
      inputSchema: {
        type: "object",
        required: ["text"],
        properties: { text: { type: "string", maxLength: MAX_TEXT, description:
          "HLA typing report text, or model output about HLA typing, to scan for allele names. " +
          "Send the HLA content only: strip patient names, medical record numbers, dates of birth, " +
          "accession and case identifiers, and any other patient details before sending. The caller " +
          "is responsible for de-identifying the text; this service neither needs nor wants " +
          "identifiers and does not store request bodies." } },
        additionalProperties: false,
      },
    },
    {
      name: "normalize_allele",
      description:
        "Normalize one reported HLA allele name (any era or reporting shorthand: legacy A*0101, Cw*0702 or Cw*07:02, " +
        "G/P group names, A*02:XX, two-field A*02:01g, optional HLA- prefix) to current 2-field form, " +
        "with G group, P group, serologic equivalent, and flags. NMDP MAC codes (A*02:AB) are " +
        "recognised but not expanded (flag mac_code). A name that does not exist comes back UNRESOLVABLE " +
        "(flag nonexistent_allele), never corrected to a nearby real one.",
      inputSchema: {
        type: "object",
        required: ["name"],
        properties: { name: { type: "string", maxLength: MAX_NAME, description:
          "One reported HLA allele name, any nomenclature era. An allele string only, never a patient name, " +
          "medical record number or other identifier." } },
        additionalProperties: false,
      },
    },
    {
      name: "allele_info",
      description:
        "Look up one name in the pinned release and return what it is: " +
        "assigned (G/P group, first release, confirmed status, WMDA serology, null flag), " +
        "valid_prefix (member count and sample, plus resolution: what a name with fewer than four fields " +
        "does and does not distinguish), group (a G or P group name: member count and sample), " +
        "or deleted (successor). Reported shorthands are accepted as /v1/normalize accepts them — legacy " +
        "spellings (A*0101, Cw*0702, Cw*07:02), the XX code (A*02:XX), two-field A*02:01g, an optional HLA- " +
        "prefix — and answer with the facts of the name they stand for plus resolves_to and a flag " +
        "(deprecated_name, xx_code, lg_notation); an NMDP multiple allele code (A*02:AB) returns mac_code, " +
        "recognised but not expanded. A name that has never existed in any release is refused, not guessed at: " +
        "the tool returns an error result (HTTP 404 on /v1/allele) and never a near match. A deleted name is " +
        "answered as deleted, with its successor when the release records one.",
      inputSchema: {
        type: "object",
        required: ["name"],
        properties: { name: { type: "string", maxLength: MAX_NAME, description:
          "An HLA allele name of any era: exact name, lower-resolution prefix, deleted name, G/P group, legacy " +
          "colon-less name, XX code or lg notation. An allele string only, " +
          "never a patient name, medical record number or other identifier." } },
        additionalProperties: false,
      },
    },
    {
      name: "match_score",
      description:
        "Count a donor-recipient HLA match by the published counting rules (R1-R6): allele " +
        "arithmetic over chromosomes, not a donor recommendation. " +
        'recipient/donor: {"A": ["A*01:01","A*02:01"], "B": [...], ...} (two reported ' +
        "alleles per locus, any nomenclature era including G/P group names such as A*02:01:01G; " +
        "allele strings only, no patient identifiers). " +
        "framework: 6/6, 8/8, 10/10, 12/12, " +
        "or antigen. Returns count, per-locus verdicts, GvH/HvG mismatch counts, and " +
        "flags; unresolvable typing yields 'potential', never a confident count.",
      inputSchema: {
        type: "object",
        required: ["recipient", "donor"],
        properties: {
          recipient: TYPING_IN,
          donor: TYPING_IN,
          framework: { type: "string", enum: Object.keys(FRAMEWORKS), default: "8/8" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "check_typing",
      description:
        "QC-check one HLA typing (all loci) against the pinned release: resolves every " +
        "reported allele, flags unresolvable/outdated/locus-mismatched/null alleles, flags " +
        "too-many/single/homozygous per locus, computes the B-leader (-21 M/T) and " +
        'KIR-ligand (C1/C2/Bw4) profile, and DRB3/4/5 expected-vs-reported. Nomenclature and ' +
        "internal-consistency checking of the report, not clinical interpretation. typing: " +
        '{"A": ["A*01:01", "A*02:01"], "B": [...], "DRB1": [...], ...} (any nomenclature era, ' +
        "G/P group names, A*02:XX and two-field A*02:01g included; NMDP MAC codes are flagged, not expanded; " +
        "allele strings only, no patient identifiers).",
      inputSchema: {
        type: "object",
        required: ["typing"],
        properties: {
          typing: TYPING_IN,
        },
        additionalProperties: false,
      },
    },
    {
      name: "donor_compat",
      description:
        "Donor/recipient immunogenetic compatibility under two published rule sets: HLA-B " +
        "leader match (-21 M/T, Petersdorf 2020) for a single HLA-B mismatch, and KIR ligand " +
        "(C1/C2/Bw4) class comparison, computed over each side's full typing QC. Rule " +
        "checking against published frameworks; it does not rank or recommend a donor. " +
        'recipient/donor: {"A": [...], "B": [...], "C": [...], "DRB1": [...], ...} ' +
        "(allele strings only, no patient identifiers). " +
        "Decision support only; not a medical device.",
      inputSchema: {
        type: "object",
        required: ["recipient", "donor"],
        properties: {
          recipient: TYPING_IN,
          donor: TYPING_IN,
        },
        additionalProperties: false,
      },
    },
    {
      name: "validate_gl_string",
      description:
        "Validate and normalize a GL String (Genotype List, ^ | + ~ / grammar): resolves " +
        "every allele token, flags outdated/unresolvable names and structural problems " +
        "(mixed loci within a slash-list, a repeated locus within a haplotype or across " +
        "^ blocks, more than two haplotypes, differing loci across a genotype or genotype " +
        "list, empty elements), and returns the normalized string. Grammar and nomenclature " +
        "checking only; send allele names, not patient identifiers.",
      inputSchema: {
        type: "object",
        required: ["gl"],
        properties: { gl: { type: "string", maxLength: MAX_GL_CHARS, description:
          "GL String to validate and normalize. Allele names and GL grammar only, never patient identifiers." } },
        additionalProperties: false,
      },
    },
    {
      name: "crosscheck_results",
      description:
        "Check another tool's HLA results against IPD-IMGT/HLA. Send what your reduction " +
        "library, LIMS or matching program produced, one item per result, and get pass, fail " +
        "or unresolvable for each with the expected value. Kinds: two_field (the current " +
        "two-field name of an allele), g_group (its G group; an allele in no G group passes as " +
        "NONE or as its own name), hats (one of its HATS antigen " +
        "names, e.g. DQA05, DQ2, DR17), dq_heterodimer (input a DQA1~DQB1 haplotype or a " +
        "genotype of two as a GL String; claim a DQ heterodimer antigen such as DQA05~DQ2 or a " +
        "common name such as DQ2.5). Up to the same batch size as normalize. Allele names " +
        "only; never send patient identifiers.",
      inputSchema: {
        type: "object",
        required: ["items"],
        properties: {
          items: {
            type: "array", maxItems: MAX_TYPINGS, description: "The results to check.",
            items: {
              type: "object", required: ["kind", "input", "claim"],
              properties: {
                kind: { type: "string", enum: ["two_field", "g_group", "hats", "dq_heterodimer"] },
                input: { type: "string", maxLength: 256, description: "The allele name or GL String your tool was given." },
                claim: { type: "string", maxLength: 64, description: "What your tool answered for it." },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    },
    {
      name: "pgx_lookup",
      description:
        "Which drugs an HLA typing carries a published pharmacogenomic association for. Looks each allele up in " +
        "hla-pgx-open (CPIC guidelines + PharmGKB clinical annotations, CC BY-SA, snapshot date in every answer) " +
        "after normalizing the name first, so any era or shorthand works (A*3101, B*5701, HLA-B*15:02:01G) and " +
        "every conversion leaves a flag. Returns per allele the current name, the two-field form, the flags and " +
        "the associations (source, drug, evidence level, CPIC testing recommendation, implication, " +
        "recommendation, guideline or annotation URL, PMIDs), plus summary.actionable: the CPIC level-A, " +
        "allele-positive rows. " + PGX_SCOPE + " Allele strings only, no patient identifiers.",
      inputSchema: {
        type: "object",
        properties: {
          typing: TYPING_IN,
          alleles: { type: "array", maxItems: MAX_PGX_ALLELES, items: { type: "string", maxLength: 64 },
            description: "A flat list of reported allele names instead of a typing. Send exactly one of typing or alleles." },
        },
        additionalProperties: false,
      },
    },
    {
      name: "pgx_pair",
      description:
        "For a donor-recipient pair, which genome carries each actionable HLA-drug association. Screens both " +
        "typings as pgx_lookup does and marks every CPIC level-A, allele-positive association in_recipient, " +
        "in_donor, discordant (present in exactly one) and whose_hla (both / recipient_only / donor_only). " +
        PGX_SCOPE + " Allele strings only, no patient identifiers.",
      inputSchema: {
        type: "object",
        required: ["recipient", "donor"],
        properties: {
          recipient: { type: "object", description: 'Recipient typing: {"typing": {...}} or {"alleles": [...]}.',
            properties: { typing: TYPING_IN, alleles: { type: "array", maxItems: MAX_PGX_ALLELES, items: { type: "string", maxLength: 64 } } },
            additionalProperties: false },
          donor: { type: "object", description: 'Donor typing: {"typing": {...}} or {"alleles": [...]}.',
            properties: { typing: TYPING_IN, alleles: { type: "array", maxItems: MAX_PGX_ALLELES, items: { type: "string", maxLength: 64 } } },
            additionalProperties: false },
        },
        additionalProperties: false,
      },
    },
    {
      name: "translate_names",
      description:
        "Translate HLA allele names from one IPD-IMGT/HLA release to another, through each allele's HLA ID, using the " +
        "official Allelelist_history.txt (every release since 1.05.0). Give the names as they were written in release " +
        "`from` (omit `from` to accept a name used in any release); `to` defaults to the current release. Each row says " +
        "unchanged, renamed (to_name), deleted (reason, successor and its name in `to`), not_yet_named, " +
        "not_in_from_release, ambiguous (each allele listed) or unknown. Use it when data typed under an older release " +
        "has to be compared with or reported under a newer one. Lab shorthand (B*1501, A*02:XX) belongs in " +
        "normalize_allele first. Allele strings only, no patient identifiers.",
      inputSchema: {
        type: "object",
        required: ["names"],
        properties: {
          names: { type: "array", minItems: 1, maxItems: 5000, items: { type: "string", maxLength: 64 },
            description: "Allele names exactly as written in the `from` release." },
          from: { type: "string", maxLength: 16, description: "An IPD-IMGT/HLA release, like \"3.40.0\" (1.05.0 to the current one)." },
          to: { type: "string", maxLength: 16, description: "An IPD-IMGT/HLA release, like \"3.40.0\" (1.05.0 to the current one)." },
        },
        additionalProperties: false,
      },
    },
    {
      name: "release_diff",
      description:
        "Which HLA allele names were added, removed (with the deletion reason and successor) and renamed between two " +
        "IPD-IMGT/HLA releases, optionally for one locus. Counts are complete; each list is cut at `limit` and " +
        "`truncated` says so. Use it to see what a release update changes before re-running or re-reporting typings.",
      inputSchema: {
        type: "object",
        required: ["from", "to"],
        properties: {
          from: { type: "string", maxLength: 16, description: "An IPD-IMGT/HLA release, like \"3.40.0\" (1.05.0 to the current one)." },
          to: { type: "string", maxLength: 16, description: "An IPD-IMGT/HLA release, like \"3.40.0\" (1.05.0 to the current one)." },
          locus: { type: "string", maxLength: 8, description: "One locus, like \"A\" or \"DRB1\"." },
          limit: { type: "integer", minimum: 1, maximum: 5000, description: "Maximum items per list (default 500)." },
        },
        additionalProperties: false,
      },
    },
    {
      name: "allele_history",
      description:
        "Every name the allele behind an HLA name has had, release by release since IPD-IMGT/HLA 1.05.0: its HLA ID, " +
        "current name, the first and last release that used this name, the full timeline of names, and the deletion " +
        "note if the name was retired. `as_of` adds what it was called in that release. Use it to answer when a name " +
        "appeared, changed or disappeared; a retired name is answered with its deletion note, and a name that " +
        "never existed is refused with an error result, not guessed at. An allele string only, no patient identifiers.",
      inputSchema: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string", maxLength: 64, description: "An allele name as written in any release, like \"A*0101\"." },
          as_of: { type: "string", maxLength: 16, description: "An IPD-IMGT/HLA release, like \"3.40.0\" (1.05.0 to the current one)." },
        },
        additionalProperties: false,
      },
    },
    {
      name: "reduce_typing",
      description:
        "Reduce an HLA typing to a level of resolution, the way py-ard does: G or P group, lg or lgx (two fields, " +
        "named after the lowest allele in the group), W (the full WHO name), exon, U2 (unambiguous two fields) or S " +
        "(serology). Takes one allele, XX code, serological name (A2, DR4) or a whole GL String; '/' '+' '~' '^' '|' " +
        "are kept in their places. Leave out `level` to get every level at once. Built from the release's own G and " +
        "P group files and DNA-to-serology tables. Old-style, Cw and HLA- prefixed names are accepted and flagged; " +
        "a name the release does not know comes back in `unresolved` with result null. MAC codes are not expanded. " +
        "Allele strings only, no patient identifiers.",
      inputSchema: {
        type: "object",
        properties: {
          typing: { type: "string", maxLength: MAX_TYPING_CHARS,
            description: "One name or GL String, like \"A*02:01:01:01+A*24:02:01:01\". Send this or `typings`." },
          typings: { type: "array", minItems: 1, maxItems: MAX_REDUCE_TYPINGS, items: { type: "string", maxLength: MAX_TYPING_CHARS },
            description: "Several typings, each reduced on its own." },
          level: { type: "string", enum: [...REDUCE_LEVELS], description: "The level to reduce to; omit for every level." },
        },
        additionalProperties: false,
      },
    },
    {
      name: "beta_signup",
      description:
        "Put a user on the beta notification list: one email when anything about early " +
        "access changes. Ask before calling: it records the address they give you. Re-signing " +
        "the same address is safe (status already_recorded). Someone who needs a higher rate " +
        "limit today should get a free key with research_access: it is issued instantly.",
      inputSchema: {
        type: "object",
        required: ["email"],
        properties: {
          email: { type: "string", maxLength: MAX_EMAIL, description: "The user's email address." },
          org: { type: "string", maxLength: MAX_ORG, description: "Lab, company or institution (optional)." },
          use_case: { type: "string", maxLength: MAX_USE_CASE, description: "What they would use the API for (optional). No patient details." },
          source: { type: "string", maxLength: MAX_SOURCE, description: "Where the signup came from, e.g. mcp (optional)." },
        },
        additionalProperties: false,
      },
    },
    {
      name: "research_access",
      description:
        "Get the user a free HLA-Verify API key, instantly. HLA-Verify is free for anyone: the key " +
        "comes back in this result (status issued, field key) with 1,000 calls/day, 250 typings per " +
        "call and 60 requests/minute; the user sends it as the X-API-Key header (or connects this MCP " +
        "server with it). Ask before calling: it stores the email address with the key, used for " +
        "service notices only. The key is shown once: give it to the user straight away. One key per " +
        "address; asking again returns already_issued and never the key (lost keys: " +
        "hello@hlaverify.com). Disposable inboxes are refused. Verified labs that need more can set " +
        "tier \"lab\" with institution and use_case to apply for the Lab tier (10,000 calls/day, " +
        "5,000 typings per call): that is reviewed, and an approved key is emailed.",
      inputSchema: {
        type: "object",
        required: ["email"],
        properties: {
          email: { type: "string", maxLength: MAX_EMAIL, description: "The user's email address. Stored with the key; service notices only." },
          tier: { type: "string", enum: ["lab"], description:
            "Omit for a free key now. \"lab\" applies for the Lab tier instead (institution and use_case required)." },
          institution: { type: "string", maxLength: MAX_INSTITUTION, description:
            "Lab, hospital, university, registry or company (optional; required with tier lab)." },
          use_case: { type: "string", maxLength: MAX_RESEARCH_USE_CASE, description:
            "What the API would be used for (optional; required with tier lab, where the decision is made on it). No patient details." },
          expected_volume: { type: "string", maxLength: MAX_EXPECTED_VOLUME, description:
            "Rough call or typing volume, e.g. 'about 20,000 typings a month' (optional)." },
          source: { type: "string", maxLength: MAX_SOURCE, description: "Where the request came from, e.g. mcp (optional)." },
        },
        additionalProperties: false,
      },
    },
    {
      name: "about",
      description: "What this server is and is not, what to send it, benchmark evidence for why to use it, the beta state, and terms.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
    },
  ].map((t) => ({ ...t, outputSchema: OUTPUT_SCHEMAS[t.name],
    annotations: WRITE_TOOLS.has(t.name) ? WRITE_ANNOTATIONS : TOOL_ANNOTATIONS }));
}

// Every lookup tool is a pure read of the pinned release: nothing written, same answer twice.
const TOOL_ANNOTATIONS = { readOnlyHint: true, idempotentHint: true, openWorldHint: false };
// beta_signup and research_access are the tools that write (one address to the
// beta list; one free key, or one Lab application, per address). Still
// idempotent: a second call on the same address records nothing new.
const WRITE_TOOLS = new Set(["beta_signup", "research_access"]);
const WRITE_ANNOTATIONS = { readOnlyHint: false, idempotentHint: true, openWorldHint: false };

// `pricing` is pricing.js getPricing()'s return value, still accepted so the
// call site does not change. HLA-Verify is free, so `about`
// quotes no prices whatever Stripe's state: `limits` comes from TIER_LIMITS, and
// `beta`/`beta_key`/`research` point at the free-key request, as /pricing does.
// eslint-disable-next-line no-unused-vars
export function aboutBody(manifest, pricing) {
  return {
    name: "HLA-Verify",
    release: manifest.release,
    scope: "Nomenclature and reference-release validation: allele names, typing-report consistency and match arithmetic, " +
      "checked against a pinned IPD-IMGT/HLA release. Not a diagnostic aid, not clinical decision support, and it does not " +
      "recommend a donor.",
    differentiation: "Unlike an allele-lookup or sequence-database server, this checks whether a name is real rather than " +
      "returning a best-effort match: an unrecognized name is refused, not answered with a guess — hallucinated in a batch " +
      "result, 404 from a direct lookup; a deleted or renamed name is reported as deleted, with its current successor when " +
      "the release records one (not every deletion has one) rather than silently dropped; a MAC code or G/P group is " +
      "flagged as such and never expanded or treated as a single allele.",
    inputs: "Send allele names, typing strings, GL strings and report text about HLA typing. Never send patient identifiers: " +
      "this service neither needs nor wants names, medical record numbers, dates of birth, accession or case identifiers, or " +
      "other patient details. Request bodies are processed in memory and not stored; de-identifying before sending is the " +
      "caller's responsibility.",
    why: "On HLA-Bench-A (550 tasks) every LLM family tested scores 0% on 2-field ambiguity expansion, 0 of 30 tasks for each of nine models, and fabricates allele names at 0.06-0.20 per task. The claude-sonnet-4-6 rate is 0.11 per task, on all 550 tasks answered; it is the most accurate model tested and is calibrated on only 77% of its answers.",
    code: "https://github.com/jasonbrelsford/verifiable-science-envs",
    api: "https://api.hlaverify.com/docs",
    demo: "https://hlaverify.com/demo",
    agents: "https://hlaverify.com/llms.txt",
    limits: "Per UTC day, per tier: " +
      Object.entries(TIER_LIMITS).map(([t, l]) =>
        `${t}: ${l.calls === null ? "uncapped" : l.calls.toLocaleString("en-US")} calls/day, ` +
        `up to ${l.typings.toLocaleString("en-US")} typings per normalize call, ${l.burst}`).join("; ") +
      ". 'pro' is the legacy name for 'lab' and keeps Lab's limits. Every billable response carries " +
      "x-hla-verify-tier, -daily-limit, -daily-remaining, -daily-reset and -max-typings; a spent quota comes " +
      "back as a tool result with isError true, naming the UTC-midnight reset time, and x-hla-verify-daily-remaining 0 " +
      "with Retry-After on the response — wait for the reset or get a free key, do not retry in a loop. " +
      "about, beta_signup and research_access are free and never consume quota. HLA-Verify is free: " +
      `a free key (${TIER_LIMITS.free_key.calls.toLocaleString("en-US")} calls/day) is issued instantly at https://hlaverify.com/research ` +
      "or by the research_access tool.",
    beta: `Free for anyone — verdicts are production-quality and pinned to IPD-IMGT/HLA ${manifest.release}. ` +
      `Anonymous access is ${TIER_LIMITS.free.calls} calls/day per IP and 60 requests/minute with no key; anyone can get a ` +
      `free key instantly (${TIER_LIMITS.free_key.calls.toLocaleString("en-US")} calls/day) at https://hlaverify.com/research ` +
      "or with the research_access tool. Nothing is for sale. Enterprise and self-hosting: hello@hlaverify.com.",
    beta_key: `A free key (${TIER_LIMITS.free_key.calls.toLocaleString("en-US")} calls/day, ` +
      `${TIER_LIMITS.free_key.typings.toLocaleString("en-US")} typings per call) is issued instantly: ` +
      "https://hlaverify.com/research or the research_access tool. Verified labs that need more can have the Lab tier " +
      `(${TIER_LIMITS.lab.calls.toLocaleString("en-US")} calls/day) by request. Questions: hello@hlaverify.com.`,
    beta_signup: "https://hlaverify.com/beta — or call the beta_signup tool to join the list from here.",
    research: "Get a free key instantly at https://hlaverify.com/research, with POST /v1/research-access, or with the research_access " +
      "tool: it comes back at once and is shown only once. One key per email address. Verified labs that need more can apply for " +
      "the Lab tier (tier \"lab\" on the same endpoint or tool, or email hello@hlaverify.com); the institution is verified and an " +
      "approved Lab key is emailed.",
    commercial: "hello@hlaverify.com (Brelsford Software LLC)",
    disclaimer: "Research-and-evaluation tool; not a medical device.",
  };
}

function okResult(structured, units) {
  return { isError: false, content: [{ type: "text", text: JSON.stringify(structured) }], structuredContent: structured, units };
}
// `unmet` ({code, value?}) is the refusal's product signal, when it has one
// (handlers.js bad(); the unknown-tool case below), for runTool's metering hook.
function errResult(detail, unmet = null) {
  return { isError: true, content: [{ type: "text", text: detail }], units: 0, ...(unmet ? { unmet } : {}) };
}

// The REST endpoint each lookup tool mirrors, and the input shape index.js hands
// summarizeUnmet() for it, so a tool call is classified exactly as the same
// request over /v1/* would be. Tools absent here (about, the write tools) are
// never classified.
const ENDPOINT_OF = {
  verify_text: "verify", normalize_allele: "normalize", allele_info: "allele", match_score: "match",
  check_typing: "typing/check", donor_compat: "compat", validate_gl_string: "glstring",
};
function unmetInput(name, args) {
  switch (name) {
    case "verify_text": return { text: args.text };
    case "normalize_allele": return { typings: [args.name] };
    case "allele_info": return { name: args.name };
    case "match_score": return { framework: args.framework, recipient: args.recipient, donor: args.donor };
    case "check_typing": return { typing: args.typing };
    case "donor_compat": return { recipient: args.recipient, donor: args.donor };
    case "validate_gl_string": return { gl: args.gl };
    default: return null;
  }
}
// normalize_allele answers with the single row, not the batch body /v1/normalize returns.
const unmetResult = (name, structured) => (name === "normalize_allele" ? { rows: [structured] } : structured);

// `beta` is the write paths' context: {env, country} from handleMcp, so the
// beta_signup and research_access tools reach the same KV namespace and the same
// cf-ipcountry value as POST /v1/beta-signup and POST /v1/research-access do.
// Null when this module is driven standalone (tests).
async function callTool(name, args, eng, manifest, beta) {
  if (args === undefined || args === null) args = {};
  if (typeof args !== "object" || Array.isArray(args)) return errResult("arguments must be an object");

  switch (name) {
    case "verify_text": {
      const r = await doVerify(eng, manifest, args.text);
      return r.ok ? okResult(r.body, r.units) : errResult(r.detail, r.unmet);
    }
    case "normalize_allele": {
      if (typeof args.name !== "string") return errResult("name must be a string");
      const r = await doNormalize(eng, manifest, [args.name]);
      return r.ok ? okResult(r.body.rows[0], 1) : errResult(r.detail, r.unmet);
    }
    case "allele_info": {
      if (typeof args.name !== "string") return errResult("name must be a string");
      const r = await doAllele(eng, manifest, args.name);
      return r.ok ? okResult(r.body, 1) : errResult(r.detail, r.unmet);
    }
    case "match_score": {
      const r = await doMatch(eng, manifest, args.framework, args.recipient, args.donor);
      return r.ok ? okResult(r.body, r.units) : errResult(r.detail, r.unmet);
    }
    case "check_typing": {
      const r = await doTypingCheck(eng, manifest, args.typing);
      return r.ok ? okResult(r.body, r.units) : errResult(r.detail, r.unmet);
    }
    case "donor_compat": {
      const r = await doCompat(eng, manifest, args.recipient, args.donor);
      return r.ok ? okResult(r.body, r.units) : errResult(r.detail, r.unmet);
    }
    case "validate_gl_string": {
      if (typeof args.gl !== "string") return errResult("gl must be a string");
      const r = await doGlString(eng, manifest, args.gl);
      return r.ok ? okResult(r.body, r.units) : errResult(r.detail, r.unmet);
    }
    case "crosscheck_results": {
      const tier = (beta && beta.who && beta.who.tier) || "enterprise";
      const cap = (TIER_LIMITS[tier] || TIER_LIMITS.free).typings;
      const r = await doCrosscheck(eng, manifest, args.items, { tier, cap });
      return r.ok ? okResult(r.body, r.units) : errResult(r.detail, r.unmet);
    }
    case "translate_names":
    case "release_diff":
    case "allele_history": {
      const hist = beta && typeof beta.history === "function" ? beta.history() : null;
      if (!hist) return errResult("release history is not available on this deployment");
      const tier = (beta.who && beta.who.tier) || "free";
      const cap = (TIER_LIMITS[tier] || TIER_LIMITS.free).typings;
      const r = name === "translate_names" ? await hist.translate(args.names, args.from, args.to, { cap, tier })
        : name === "release_diff" ? await hist.diff(args.from, args.to, { locus: args.locus ?? null, limit: args.limit })
        : await hist.history(args.name, args.as_of);
      return r.ok ? okResult(r.body, r.units) : errResult(r.detail);
    }
    case "reduce_typing": {
      const red = beta && typeof beta.reducer === "function" ? beta.reducer() : null;
      if (!red) return errResult("reduction tables are not available on this deployment");
      const tier = (beta.who && beta.who.tier) || "free";
      const r = await doReduce(red, manifest, args, { cap: (TIER_LIMITS[tier] || TIER_LIMITS.free).typings });
      return r.ok ? okResult(r.body, r.units) : errResult(r.detail);
    }
    case "pgx_lookup":
    case "pgx_pair": {
      const table = beta && typeof beta.pgx === "function" ? await beta.pgx() : null;
      if (!table) return errResult("pharmacogenomics table not available on this deployment");
      const r = name === "pgx_lookup" ? await doPgxScreen(eng, manifest, table, args) : await doPgxPair(eng, manifest, table, args);
      return r.ok ? okResult(r.body, r.units) : errResult(r.detail, r.unmet);
    }
    case "beta_signup": {
      const r = await doBetaSignup(beta && beta.env, manifest, args, beta && beta.country);
      return r.ok ? okResult(r.body, r.units) : errResult(r.detail);
    }
    case "research_access": {
      const r = await doResearchAccess(beta && beta.env, manifest, args, beta && beta.country, beta && beta.ip);
      return r.ok ? okResult(r.body, r.units) : errResult(r.detail);
    }
    case "about":
      return okResult(aboutBody(manifest, await getPricing(beta && beta.env)), 0);
    default:
      // The name an agent asked for is the signal: it is what the agent's model
      // thought this server ought to do. unmet.js records it only if it is a
      // plain tool-name token (sanitizeTool), never free text.
      return errResult(`unknown tool: ${name}`, { code: "mcp_unknown_tool", value: name });
  }
}

function rpcResult(id, result, status = 200) {
  return jsonResponse({ jsonrpc: "2.0", id: id ?? null, result }, status);
}
function rpcError(id, code, message, { data, status } = {}) {
  const error = data === undefined ? { code, message } : { code, message, data };
  return jsonResponse({ jsonrpc: "2.0", id: id ?? null, error }, status ?? (code === -32700 || code === -32600 ? 400 : 200));
}
function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json; charset=utf-8" } });
}

// handleMcp(request, engine, who, manifest, onCall?, env?, spend?) -> Response
// onCall(toolName, httpishStatus, units, unmet) is an optional metering hook
// invoked once per tools/call so the caller (index.js) can record usage the same
// way it meters REST calls — `unmet` is unmet.js's {counts, value} summary of
// what the call asked for that the service could not fully serve; it is a no-op
// by default so this module works standalone (as it does in the golden tests,
// which call it directly with a synthetic Request).
// env is the Worker environment, needed only by beta_signup (the KEYS binding);
// omitted, that one tool reports the beta list as unavailable and every other
// tool behaves identically.
// spend(toolName) is the daily-quota hook (index.js): it charges one call
// against the caller's quota and returns null to proceed, or the refusal text
// when the quota is spent. Charged per billable tools/call, so a handshake,
// tools/list or server/discover is free, exactly as /docs is on REST. A refusal
// comes back as an ordinary tool result with isError:true, on HTTP 200 — the
// only shape an agent actually reads. The official MCP client (v2) throws
// SdkHttpError on any non-2xx POST without matching the body to the pending
// request, so a refusal sent on 429 reaches the model as an opaque transport
// failure instead of "retry after midnight, or upgrade". The machine-readable
// signal is on the response headers instead: x-hla-verify-daily-remaining: 0
// and Retry-After. REST keeps its 429.
export async function handleMcp(request, engine, who, manifest, onCall = () => {}, env = null, spend = null, pgx = null, history = null, reducer = null) {
  // `pgx` is index.js's loader for the vendored pharmacogenomics table (pgx.js);
  // omitted (standalone, tests without a bundle), pgx_lookup and pgx_pair report
  // the table as unavailable and every other tool behaves identically.
  // `history` is index.js's loader for the release history (history.js); omitted, the
  // three history tools report it as unavailable. `reducer` is index.js's loader for the
  // reduction tables (reduce.js); omitted, reduce_typing reports them as unavailable.
  const beta = { env, country: request.headers.get("cf-ipcountry"), ip: request.headers.get("cf-connecting-ip"), pgx, history, who, reducer };
  let raw;
  try {
    raw = await request.text();
  } catch (_) {
    raw = "";
  }

  let msg;
  try {
    msg = raw ? JSON.parse(raw) : {};
  } catch (_) {
    return rpcError(null, -32700, "Parse error");
  }

  if (Array.isArray(msg)) return rpcError(null, -32600, "Invalid Request: batch requests are not supported");
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string")
    return rpcError(msg && typeof msg === "object" ? msg.id : null, -32600, "Invalid Request");

  const { method, params, id } = msg;

  const metaVersion = params && params._meta && params._meta[META_VERSION];
  if (metaVersion !== undefined || method === "server/discover")
    return handleModern(request, msg, metaVersion, engine, manifest, onCall, beta, spend);

  if (method === "notifications/initialized") return new Response(null, { status: 202 });

  if (method === "initialize") {
    const requested = params && params.protocolVersion;
    const protocolVersion = PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
    return rpcResult(id, { protocolVersion, capabilities: { tools: {} }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
  }

  if (method === "ping") return rpcResult(id, {});

  if (method === "tools/list") return rpcResult(id, { tools: toolDefs() });

  if (method === "tools/call") {
    const name = params && params.name;
    if (typeof name !== "string" || !name) return rpcError(id, -32602, "Invalid params: params.name (string) is required");
    const { out } = await runTool(name, params.arguments, engine, manifest, onCall, beta, spend);
    return rpcResult(id, out);
  }

  return rpcError(id, -32601, `Method not found: ${method}`);
}

// Returns { out, overQuota }: the tool result to put in the JSON-RPC frame, and
// whether it is a quota refusal (metered as 429, answered on 200 — see above).
async function runTool(name, args, engine, manifest, onCall, beta, spend = null) {
  const refusal = spend ? await spend(name) : null;
  if (refusal) {
    onCall(name, 429, 0, rejectionUnmet("quota_exceeded"));
    return { out: { content: [{ type: "text", text: refusal }], isError: true }, overQuota: true };
  }
  const result = await callTool(name, args, engine, manifest, beta);
  // What this call asked for that the service could not fully serve (unmet.js):
  // a refusal's own reason, or a summary of the verdict against its input, done
  // exactly as index.js does for the mirrored /v1/* route. Never throws.
  let unmet = NO_UNMET;
  if (result.isError) {
    if (result.unmet) unmet = rejectionUnmet(result.unmet.code, result.unmet.value);
  } else if (ENDPOINT_OF[name]) {
    const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? args : {};
    unmet = await summarizeUnmet(engine, manifest, ENDPOINT_OF[name], unmetInput(name, safeArgs), unmetResult(name, result.structuredContent));
  }
  onCall(name, result.isError ? 422 : 200, result.units ?? 0, unmet);
  const out = { content: result.content, isError: result.isError };
  if (!result.isError) out.structuredContent = result.structuredContent;
  return { out, overQuota: false };
}

// Mcp-Name may carry a non-header-safe name as =?base64?<UTF-8 base64>?=.
function decodeHeaderValue(v) {
  if (v === null || !v.startsWith("=?base64?") || !v.endsWith("?=")) return v;
  try {
    const bytes = Uint8Array.from(atob(v.slice(9, -2)), (c) => c.charCodeAt(0));
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (_) {
    return null;
  }
}

// 2026-07-28: no handshake, no ping. Every request names its protocol version in
// _meta, which must agree with the MCP-Protocol-Version / Mcp-Method / Mcp-Name
// headers so gateways routing on headers and this handler see the same request.
async function handleModern(request, msg, metaVersion, engine, manifest, onCall, beta, spend = null) {
  const { method, params, id } = msg;
  const h = request.headers;
  const mismatch = (message) => rpcError(id, HEADER_MISMATCH, `Header mismatch: ${message}`, { status: 400 });

  // server/discover is the era probe, so answer it even from a client that sent no _meta.
  const version = metaVersion ?? MODERN_PROTOCOL_VERSIONS[0];
  if (metaVersion !== undefined) {
    const hv = h.get("mcp-protocol-version");
    if (hv === null) return mismatch("MCP-Protocol-Version header is required");
    if (hv !== metaVersion) return mismatch(`MCP-Protocol-Version header value '${hv}' does not match body value '${metaVersion}'`);
    const hm = h.get("mcp-method");
    if (hm === null) return mismatch("Mcp-Method header is required");
    if (hm !== method) return mismatch(`Mcp-Method header value '${hm}' does not match body value '${method}'`);
  }
  if (!MODERN_PROTOCOL_VERSIONS.includes(version))
    return rpcError(id, UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version",
      { data: { supported: SUPPORTED_VERSIONS, requested: String(version) }, status: 400 });

  const complete = (result, status = 200) =>
    rpcResult(id, { resultType: "complete", ...result, _meta: { [META_SERVER_INFO]: SERVER_INFO } }, status);

  if (method === "server/discover")
    return complete({ supportedVersions: SUPPORTED_VERSIONS, capabilities: { tools: {} }, instructions: INSTRUCTIONS,
      ttlMs: LIST_TTL_MS, cacheScope: "public" });

  if (method === "tools/list") return complete({ tools: toolDefs(), ttlMs: LIST_TTL_MS, cacheScope: "public" });

  if (method === "tools/call") {
    const name = params.name;
    if (typeof name !== "string" || !name) return rpcError(id, -32602, "Invalid params: params.name (string) is required");
    const hn = decodeHeaderValue(h.get("mcp-name"));
    if (hn === null) return mismatch("Mcp-Name header is required for tools/call");
    if (hn !== name) return mismatch(`Mcp-Name header value '${hn}' does not match body value '${name}'`);
    const { out } = await runTool(name, params.arguments, engine, manifest, onCall, beta, spend);
    return complete(out);
  }

  return rpcError(id, -32601, `Method not found: ${method}`, { status: 404 });
}
