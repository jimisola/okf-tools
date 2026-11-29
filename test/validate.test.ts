import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
  blockingWarnings,
  formatReport,
  normalizeVerified,
  validateBundle,
  type Finding,
  type ValidationReport,
} from "../src/validate.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/bundle", import.meta.url));

const roots: string[] = [];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** Write a throwaway bundle: `{ "REF/REF.001.md": "…" }`. */
function bundle(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "okf-validate-"));
  roots.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return root;
}

const codes = (findings: Finding[]) => findings.map((f) => f.code);
const has = (findings: Finding[], code: string) =>
  findings.some((f) => f.code === code);

const CONCEPT = `---
type: note
title: A note
description: Something.
---

Body.
`;

describe("§11.1 — every non-reserved .md has a parseable frontmatter block", () => {
  it("accepts a concept with a frontmatter block", () => {
    const report = validateBundle(bundle({ "a.md": CONCEPT }));
    expect(report.conformant).toBe(true);
    expect(report.errors).toEqual([]);
  });

  it("does not reject a .md file with no frontmatter block: it is not a concept (§3.2)", () => {
    const report = validateBundle(bundle({ "a.md": "# Just a heading\n" }));
    expect(report.conformant).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.counts.concepts).toBe(0);
    expect(report.warnings).toEqual([
      expect.objectContaining({ file: "a.md", section: "§3.2", code: "frontmatter.missing" }),
      expect.objectContaining({ code: "index.missing" }),
    ]);
  });

  it("rejects a concept whose frontmatter is not parseable YAML", () => {
    const report = validateBundle(
      bundle({ "deep/a.md": "---\ntype: [unclosed\n---\n\nBody.\n" }),
    );
    expect(report.conformant).toBe(false);
    expect(codes(report.errors)).toEqual(["frontmatter.unparseable"]);
    expect(report.errors[0]?.file).toBe("deep/a.md");
  });
});

describe("§3.2 — a .md file is a concept only with a non-empty type", () => {
  const notConcept = (content: string, code: string) => {
    const report = validateBundle(bundle({ "a.md": content }));
    expect(report.conformant).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.counts.concepts).toBe(0);
    expect(report.warnings.find((w) => w.file === "a.md")).toMatchObject({ code, section: "§3.2" });
  };

  it("accepts a non-empty type", () => {
    const report = validateBundle(bundle({ "a.md": CONCEPT }));
    expect(report.errors).toEqual([]);
    expect(report.counts.concepts).toBe(1);
  });

  it("skips, with a warning, a file with frontmatter but no type", () => notConcept("---\ntitle: X\n---\n", "type.missing"));
  it("skips, with a warning, an empty type", () => notConcept('---\ntype: ""\n---\n', "type.empty"));
  it("skips, with a warning, a whitespace-only type", () => notConcept('---\ntype: "   "\n---\n', "type.empty"));
  it("skips, with a warning, a non-string type", () => notConcept("---\ntype: 5\n---\n", "type.empty"));

  it("still rejects frontmatter that is not a YAML mapping (§11.1)", () => {
    const report = validateBundle(bundle({ "a.md": "---\n- a\n- b\n---\n" }));
    expect(codes(report.errors)).toEqual(["frontmatter.not_mapping"]);
  });

  it("rejects a repeated frontmatter key (§4)", () => {
    for (const file of [CONCEPT.replace("title: A note", "title: A\ntitle: B"), "---\ntitle: A\ntitle: B\n---\n"]) {
      const report = validateBundle(bundle({ "a.md": file }));
      expect(report.conformant).toBe(false);
      expect(codes(report.errors)).toEqual(["frontmatter.duplicate_key"]);
    }
  });

  it("ignores files and directories whose names start with a dot, and non-.md files", () => {
    const report = validateBundle(
      bundle({
        "index.md": '---\nokf_version: "0.3"\n---\n\n# B\n\n* [A](a.md) - a\n',
        "a.md": CONCEPT,
        ".hidden.md": "no frontmatter\n",
        ".git/x.md": "---\n- not a mapping\n---\n",
        "assets/logo.png": "not markdown",
        "notes.txt": "---\n- x\n---\n",
      }),
    );
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.counts).toEqual({ concepts: 1, indexes: 1, logs: 0 });
  });
});

describe("§11.3 / §8 — index.md structure", () => {
  it("accepts an index.md with no frontmatter", () => {
    const report = validateBundle(
      bundle({
        "index.md": "# Bundle\n\n* [A](a.md) - the a concept\n",
        "a.md": CONCEPT,
      }),
    );
    expect(report.errors).toEqual([]);
    expect(report.counts).toEqual({ concepts: 1, indexes: 1, logs: 0 });
  });

  it("accepts okf_version in the bundle-root index.md", () => {
    const report = validateBundle(
      bundle({
        "index.md": '---\nokf_version: "0.3"\n---\n\n# Bundle\n\n* [A](a.md) - a\n',
        "a.md": CONCEPT,
      }),
    );
    expect(report.conformant).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
  });

  it("accepts title, description, license and x-* extension keys in the bundle-root index.md (§8.1)", () => {
    const report = validateBundle(
      bundle({
        "index.md":
          '---\nokf_version: "0.3"\ntitle: Acme\ndescription: Retail analytics.\nlicense: CC-BY-4.0\nx-acme-owner: data-team\n---\n\n# Bundle\n\n* [A](a.md) - a\n',
        "a.md": CONCEPT,
      }),
    );
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
  });

  it("rejects other keys in the bundle-root index.md", () => {
    const report = validateBundle(
      bundle({
        "index.md": '---\nokf_version: "0.3"\ntype: index\n---\n\n# Bundle\n\n* [A](a.md) - a\n',
        "a.md": CONCEPT,
      }),
    );
    expect(report.conformant).toBe(false);
    expect(codes(report.errors)).toEqual(["index.frontmatter.extra_keys"]);
    expect(report.errors[0]?.message).toContain("`type`");
  });

  it("rejects frontmatter in a non-root index.md", () => {
    const report = validateBundle(
      bundle({
        "sub/index.md": '---\nokf_version: "0.3"\n---\n\n# Sub\n\n* [A](a.md) - a\n',
        "sub/a.md": CONCEPT,
      }),
    );
    expect(report.conformant).toBe(false);
    expect(codes(report.errors)).toEqual(["index.frontmatter.present"]);
    expect(report.errors[0]?.file).toBe("sub/index.md");
  });

  it("accepts an entry whose title escapes brackets", () => {
    const report = validateBundle(bundle({ "index.md": "# Bundle\n\n* [Tokens \\[JWT\\]](a.md) - a\n", "a.md": CONCEPT }));
    expect(has(report.warnings, "index.entry.malformed")).toBe(false);
  });

  it("warns, but does not reject, on a malformed entry line", () => {
    const report = validateBundle(
      bundle({ "index.md": "# Bundle\n\n* a plain bullet\n* [A](a.md) - a\n", "a.md": CONCEPT }),
    );
    expect(report.conformant).toBe(true);
    expect(has(report.warnings, "index.entry.malformed")).toBe(true);
  });

  it("rejects an index.md with no section of entries — prose only, or entries before any heading", () => {
    for (const body of [
      "This bundle holds notes about A.\n",
      "# Bundle\n\nJust prose.\n",
      "* [A](a.md) - a\n\n# Bundle\n",
    ]) {
      const report = validateBundle(bundle({ "index.md": body, "a.md": CONCEPT }));
      expect(report.conformant, body).toBe(false);
      expect(codes(report.errors), body).toEqual(["index.structure.no_sections"]);
      expect(report.errors[0]).toMatchObject({ file: "index.md", section: "§11.3" });
    }
  });

  it("reads code the way the link parser does: a fence opened on a list item's line", () => {
    // The closing `  ~~~` closes that fence; it must not open a new one that
    // swallows the section below.
    const body = "- ~~~\n  # Fake\n  ~~~\n\n# Docs\n\n* [A](a.md) - a\n";
    const report = validateBundle(bundle({ "index.md": body, "a.md": CONCEPT }));
    expect(codes(report.errors)).toEqual([]);
  });

  it("accepts setext headings (=== and --- underlines) as section headings", () => {
    for (const body of ["Docs\n====\n\n* [A](a.md) - a\n", "Docs\n----\n\n* [A](a.md) - a\n"]) {
      const report = validateBundle(bundle({ "index.md": body, "a.md": CONCEPT }));
      expect(report.errors, body).toEqual([]);
    }
  });

  it("does not take a wrapped list item or quote above --- for a setext heading", () => {
    const report = validateBundle(
      bundle({
        "log.md": "## 2026-02-01\n\n- Bumped the parser\n  to version 4.0.1\n---\n\n## 2026-01-01\n\n- created\n",
        "index.md": "> Quoted\n> 4.0.1\n---\n\n# B\n\n* [A](a.md) - a\n",
        "a.md": CONCEPT,
      }),
    );
    expect(report.errors).toEqual([]);
  });

  it("accepts an empty ATX heading and setext text that starts with a marker character", () => {
    for (const body of ["#\n\n* [A](a.md) - a\n", "-text\n---\n\n* [A](a.md) - a\n", "1.foo\n---\n\n* [A](a.md) - a\n"]) {
      expect(validateBundle(bundle({ "index.md": body, "a.md": CONCEPT })).errors, body).toEqual([]);
    }
  });

  it("does not take seven or more hashes for a heading", () => {
    const report = validateBundle(bundle({ "index.md": "#######\n\n* [A](a.md) - a\n", "a.md": CONCEPT }));
    expect(codes(report.errors)).toEqual(["index.structure.no_sections"]);
  });

  it("counts entries of a nested list indented four or more columns", () => {
    for (const group of ["* Group\n    ", "1. Group\n    ", "* Group\n\t"]) {
      const valid = validateBundle(bundle({ "index.md": `## Section\n\n${group}* [A](a.md) - a\n`, "a.md": CONCEPT }));
      expect(valid.errors, group).toEqual([]);
      const malformed = validateBundle(bundle({ "index.md": `## Section\n\n${group}* A, unlinked\n`, "a.md": CONCEPT }));
      const lines = malformed.warnings.filter((w) => w.code === "index.entry.malformed").map((w) => w.line);
      expect(lines, group).toContain(4);
    }
  });

  it("does not count a bullet in indented code as an entry", () => {
    for (const body of [
      "# Bundle\n\n    * [A](a.md) - a\n",
      "# Bundle\n\n    example\n    * [A](a.md) - a\n",
      "# Bundle\n\n    example\n\n    * [A](a.md) - a\n",
      "# Bundle\n\nText.\n\n    * [A](a.md) - a\n",
      "# Bundle\n\n* Group\n\n---\n    * [A](a.md) - a\n",
      "# Bundle\n\n* Group\n* * *\n    * [A](a.md) - a\n",
      "# Bundle\n\n* Group\n> Quote.\n    * [A](a.md) - a\n",
      "# Bundle\n\n* Group\n\nSection\n=======\n    * [A](a.md) - a\n",
    ]) {
      const report = validateBundle(bundle({ "index.md": body, "a.md": CONCEPT }));
      expect(codes(report.errors), body).toEqual(["index.structure.no_sections"]);
    }
  });

  it("counts a nested entry under a lazily wrapped item, or after a blank line in a loose list", () => {
    for (const items of ["* Group\nwrapped\n", "* Group\n\n", "* Group\nwrapped\n\n", "1. Group\n\n    Notes.\n\n"]) {
      const body = `## Section\n\n${items}    * [A](a.md) - a\n`;
      expect(validateBundle(bundle({ "index.md": body, "a.md": CONCEPT })).errors, body).toEqual([]);
    }
  });

  it("treats a lazily wrapped bullet's later paragraph as list content, not setext heading text", () => {
    const report = validateBundle(
      bundle({
        "log.md": "## 2026-02-01\n\n- Bumped the parser\nlazily wrapped\n\n  to version 4.0.1\n---\n\n## 2026-01-01\n\n- created\n",
        "a.md": CONCEPT,
      }),
    );
    expect(report.errors).toEqual([]);
  });

  it("accepts setext heading text indented up to three spaces, as CommonMark does", () => {
    for (const body of ["  Docs\n  ----\n\n* [A](a.md) - a\n", "# Bundle\n\n   Docs\n   ====\n\n* [A](a.md) - a\n"]) {
      const report = validateBundle(bundle({ "index.md": body, "a.md": CONCEPT }));
      expect(report.errors, body).toEqual([]);
    }
  });

  it("does not take an HTML block or a loose list item's paragraph above --- for a setext heading", () => {
    const report = validateBundle(
      bundle({
        "log.md":
          "## 2026-03-01\n\n<!-- synced 2026-02-01 -->\n---\n\n## 2026-02-01\n\n- Bumped the parser\n\n  to version 4.0.1\n---\n\n## 2026-01-01\n\n- created\n",
        "a.md": CONCEPT,
      }),
    );
    expect(report.errors).toEqual([]);
  });

  it("does not take a --- after a list or a blank line for a setext heading", () => {
    const report = validateBundle(bundle({ "index.md": "* [A](a.md) - a\n---\n\n* [B](a.md) - b\n", "a.md": CONCEPT }));
    expect(codes(report.errors)).toEqual(["index.structure.no_sections"]);
  });

  it("does not count entries inside fenced code, nor warn about bullets there", () => {
    const report = validateBundle(
      bundle({ "index.md": "# Bundle\n\nEntries look like this:\n\n```\n* [A](a.md) - a\n* not an entry\n```\n", "a.md": CONCEPT }),
    );
    expect(codes(report.errors)).toEqual(["index.structure.no_sections"]);
    expect(has(report.warnings, "index.entry.malformed")).toBe(false);
  });

  it("keeps a longer fence open past a shorter or labelled inner fence", () => {
    const sample = "````\n```text\n# Bundle\n\n* [A](a.md) - a\n```\n````\n";
    const report = validateBundle(bundle({ "index.md": `Prose.\n\n${sample}`, "a.md": CONCEPT }));
    expect(codes(report.errors)).toEqual(["index.structure.no_sections"]);
  });

  it("checks nested index.md files for sections too", () => {
    const report = validateBundle(
      bundle({ "sub/index.md": "Prose.\n", "sub/a.md": CONCEPT, "index.md": "# B\n\n* [S](sub/) - s\n" }),
    );
    expect(report.errors.map((e) => e.file)).toEqual(["sub/index.md"]);
  });
});

describe("§12 — okf_version in the bundle-root index.md", () => {
  const root = (fm: string) =>
    validateBundle(bundle({ "index.md": `${fm}# Bundle\n\n* [A](a.md) - a\n`, "a.md": CONCEPT }));

  it("warns when the declaration is missing, so a regenerated index that dropped it is noticed", () => {
    const report = root("");
    expect(report.conformant).toBe(true);
    expect(codes(report.warnings)).toEqual(["okf_version.missing"]);
  });

  it("tells an unquoted 0.3 to quote it", () => {
    const report = root("---\nokf_version: 0.3\n---\n\n");
    const w = report.warnings.find((x) => x.code === "okf_version.unsupported");
    expect(w?.message).toContain('quote it: `okf_version: "0.3"`');
  });

  it('warns on any value but the quoted strings "0.3" and "0.2", including an unquoted number', () => {
    for (const value of ["0.3", "0.2", '"0.1"', '"1.0"']) {
      const report = root(`---\nokf_version: ${value}\n---\n\n`);
      expect(report.conformant, value).toBe(true);
      expect(codes(report.warnings), value).toEqual(["okf_version.unsupported"]);
    }
  });

  it("adds no version warning to an unparseable frontmatter block, which is already an error", () => {
    const report = root("---\nokf_version: [unclosed\n---\n\n");
    expect(codes(report.errors)).toEqual(["index.frontmatter.unparseable"]);
    expect(report.warnings.filter((w) => w.code.startsWith("okf_version"))).toEqual([]);
  });

  it("does not ask nested index.md files for a declaration", () => {
    const report = validateBundle(
      bundle({
        "index.md": '---\nokf_version: "0.3"\n---\n\n# B\n\n* [S](sub/) - s\n',
        "sub/index.md": "# Sub\n\n* [A](a.md) - a\n",
        "sub/a.md": CONCEPT,
      }),
    );
    expect(report.warnings).toEqual([]);
  });

  it("reports line numbers as they appear in the file, not in the body", () => {
    const report = validateBundle(
      bundle({
        "index.md": '---\nokf_version: "0.3"\n---\n\n# Bundle\n\n* a plain bullet\n',
      }),
    );
    expect(report.warnings.find((w) => w.code === "index.entry.malformed")?.line).toBe(
      7,
    );
  });
});

describe("§11.3 / §9 — log.md structure", () => {
  it("accepts ISO 8601 date headings, newest first", () => {
    const report = validateBundle(
      bundle({
        "log.md": "# Update history\n\n## 2026-02-01\n\n- b\n\n## 2026-01-15\n\n- a\n",
      }),
    );
    expect(report.conformant).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.counts.logs).toBe(1);
  });

  it("rejects a non-ISO date heading", () => {
    const report = validateBundle(
      bundle({ "log.md": "# Update history\n\n## 2026/02/01\n\n- b\n" }),
    );
    expect(report.conformant).toBe(false);
    expect(codes(report.errors)).toEqual(["log.date.not_iso"]);
    expect(report.errors[0]).toMatchObject({ file: "log.md", section: "§9" });
    expect(report.errors[0]?.line).toBe(3);
  });

  it("rejects an impossible ISO-shaped date", () => {
    const report = validateBundle(bundle({ "log.md": "## 2026-02-31\n" }));
    expect(codes(report.errors)).toEqual(["log.date.not_iso"]);
  });

  it("warns, but does not reject, when entries are not newest first", () => {
    const report = validateBundle(
      bundle({ "log.md": "## 2026-01-01\n\n- a\n\n## 2026-02-01\n\n- b\n" }),
    );
    expect(report.conformant).toBe(true);
    expect(has(report.warnings, "log.order")).toBe(true);
  });
});

describe("§11 — what a consumer MUST NOT reject a bundle for", () => {
  it("accepts unknown type values, unknown keys and missing optional fields", () => {
    const report = validateBundle(
      bundle({
        "a.md": "---\ntype: wholly-invented-kind\nquux: 7\n---\n\nBody.\n",
      }),
    );
    expect(report.conformant).toBe(true);
    expect(report.errors).toEqual([]);
    expect(has(report.warnings, "field.title.missing")).toBe(true);
    expect(codes(report.warnings)).not.toContain("type.unknown");
  });

  it("accepts broken cross-links", () => {
    const report = validateBundle(
      bundle({ "a.md": `${CONCEPT}\nSee [gone](./missing.md).\n` }),
    );
    expect(report.conformant).toBe(true);
    expect(has(report.warnings, "link.broken")).toBe(true);
  });

  it("resolves bundle-absolute links against the bundle root (§6.1)", () => {
    const report = validateBundle(
      bundle({
        "lib/DOC/a.md": `${CONCEPT}\nSee [b](/lib/REF/b.md).\n`,
        "lib/REF/b.md": CONCEPT,
      }),
    );
    expect(has(report.warnings, "link.broken")).toBe(false);
    const broken = validateBundle(
      bundle({ "lib/DOC/a.md": `${CONCEPT}\nSee [gone](/lib/REF/gone.md).\n` }),
    );
    expect(broken.warnings.find((w) => w.code === "link.broken")?.message).toContain(
      "/lib/REF/gone.md",
    );
  });

  it("accepts a bundle with no index.md", () => {
    const report = validateBundle(bundle({ "a.md": CONCEPT }));
    expect(report.conformant).toBe(true);
    expect(has(report.warnings, "index.missing")).toBe(true);
  });

  it("accepts an unknown status value as a warning only", () => {
    const report = validateBundle(
      bundle({ "a.md": "---\ntype: note\nstatus: retired\n---\n" }),
    );
    expect(report.conformant).toBe(true);
    expect(has(report.warnings, "status.unknown")).toBe(true);
  });
});

describe("§5.2 — a bare verified mapping is a one-element list", () => {
  it("normalizes a bare mapping, a list and an absent value", () => {
    expect(normalizeVerified({ by: "someone", at: "2026-01-01" })).toEqual([
      { by: "someone", at: "2026-01-01" },
    ]);
    expect(normalizeVerified([{ by: "a" }, { by: "b" }])).toHaveLength(2);
    expect(normalizeVerified(undefined)).toEqual([]);
  });

  it("validates a bare mapping exactly like a one-element list", () => {
    const fm = (verified: string) =>
      `---\ntype: note\ntitle: T\ndescription: D\n${verified}---\n`;
    const bare = validateBundle(
      bundle({ "a.md": fm('verified:\n  by: someone\n  at: "2026-01-01"\n') }),
    );
    const list = validateBundle(
      bundle({ "a.md": fm('verified:\n  - by: someone\n    at: "2026-01-01"\n') }),
    );
    expect(bare.conformant).toBe(true);
    expect(codes(bare.warnings)).toEqual(codes(list.warnings));
    expect(codes(bare.warnings)).not.toContain("verified.malformed");
  });

  const trust = (verified: string) =>
    "---\ntype: note\ntitle: T\ndescription: D\n" +
    'generated:\n  by: exporter/1.0\n  at: "2026-05-01T00:00:00Z"\n' +
    `verified:\n${verified}---\n`;

  it("advises, without calling it attestation, when content changed since verification", () => {
    const report = validateBundle(
      bundle({ "a.md": trust('  by: human:someone\n  at: "2026-01-01T00:00:00Z"\n') }),
    );
    expect(report.conformant).toBe(true);
    const finding = report.warnings.find((w) => w.code === "verified.superseded");
    expect(finding).toMatchObject({ section: "§5.3" });
    expect(finding?.message).toContain("advisory");
    expect(finding?.message).not.toContain("attestation");
  });

  it("judges supersession by the latest verification only", () => {
    const report = validateBundle(
      bundle({
        "a.md": trust(
          '  - { by: process:nightly, at: "2026-01-01T00:00:00Z" }\n' +
            '  - { by: human:someone, at: "2026-06-01T00:00:00Z" }\n',
        ),
      }),
    );
    expect(report.warnings).toEqual([expect.objectContaining({ code: "index.missing" })]);
  });
});

describe("§5 — timestamps carry an explicit UTC offset", () => {
  const fm = (line: string) => `---\ntype: note\ntitle: T\ndescription: D\n${line}\n---\n`;
  const warningsFor = (line: string) =>
    validateBundle(bundle({ "a.md": fm(line) }), { now: new Date("2026-01-01T00:00:00Z") })
      .warnings.filter((w) => w.code !== "index.missing");

  it("accepts Z and numeric offsets, quoted or not", () => {
    expect(warningsFor('stale_after: "2027-01-01T00:00:00Z"')).toEqual([]);
    expect(warningsFor("stale_after: 2027-01-01T00:00:00Z")).toEqual([]);
    expect(warningsFor('stale_after: "2027-01-01T02:00:00+02:00"')).toEqual([]);
  });

  it("accepts a bare date as the start of that day in UTC (§5)", () => {
    for (const value of ['"2027-01-01"', "2027-01-01"]) expect(warningsFor(`stale_after: ${value}`), value).toEqual([]);
    expect(warningsFor('generated: { by: human:a, at: "2026-01-01" }')).toEqual([]);
    const stale = validateBundle(bundle({ "a.md": fm('stale_after: "2026-01-01"') }), {
      now: new Date("2026-01-01T00:00:00Z"),
    });
    expect(has(stale.warnings, "concept.stale")).toBe(true);
    const fresh = validateBundle(bundle({ "a.md": fm('stale_after: "2026-01-01"') }), {
      now: new Date("2025-12-31T23:59:59Z"),
    });
    expect(has(fresh.warnings, "concept.stale")).toBe(false);
  });

  it("warns, but does not reject, an offset-less date-time", () => {
    for (const value of ['"2027-01-01T00:00:00"']) {
      const report = validateBundle(bundle({ "a.md": fm(`stale_after: ${value}`) }));
      expect(report.conformant).toBe(true);
      expect(codes(report.warnings)).toContain("stale_after.no_offset");
      expect(report.warnings.find((w) => w.code === "stale_after.no_offset")?.section).toBe("§5");
    }
  });

  it("checks every timestamp-valued key", () => {
    expect(codes(warningsFor('generated: { by: human:a, at: "2026-01-01T00:00:00" }'))).toEqual([
      "generated.at.no_offset",
    ]);
    expect(codes(warningsFor('verified: { by: human:a, at: "2026-01-01T00:00:00" }'))).toEqual([
      "verified.at.no_offset",
    ]);
    expect(
      codes(
        warningsFor(
          'sources:\n  - { resource: x, last_modified: "2026-01-01T00:00:00", usage_window: { from: "2026-01-01", to: never } }\n' +
            'usage_window: { from: "2026-01-01T00:00:00Z", to: "2026-02-01T00:00:00" }',
        ),
      ),
    ).toEqual([
      "sources.last_modified.no_offset",
      "usage_window.no_offset",
      "usage_window.unparseable",
    ]);
  });

  it("treats null or blank usage_window endpoints as absent", () => {
    const report = validateBundle(
      bundle({ "a.md": "---\ntype: note\ntitle: T\ndescription: D\nusage_window: { from: null, to: '' }\n---\n" }),
    );
    expect(codes(report.warnings)).not.toContain("usage_window.unparseable");
  });

  it("does not let an event without `by` suppress verified.superseded", () => {
    const report = validateBundle(
      bundle({
        "a.md":
          "---\ntype: note\ntitle: T\ndescription: D\n" +
          'generated:\n  by: exporter/1.0\n  at: "2026-05-01T00:00:00Z"\n' +
          'verified:\n  - { by: human:a, at: "2026-01-01T00:00:00Z" }\n  - { at: "2026-07-01T00:00:00Z" }\n---\n',
      }),
    );
    expect(codes(report.warnings)).toContain("verified.by.missing");
    expect(codes(report.warnings)).toContain("verified.superseded");
  });

  it("reads an offset-less value as UTC, whatever the host zone", () => {
    const report = validateBundle(
      bundle({ "a.md": fm('stale_after: "2026-06-01T00:00:00"') }),
      { now: new Date("2026-06-01T00:00:00Z") },
    );
    expect(has(report.warnings, "concept.stale")).toBe(true);
  });
});

describe("§7 — actor convention", () => {
  const fm = (lines: string) => `---\ntype: note\ntitle: T\ndescription: D\n${lines}---\n`;
  const actorWarnings = (lines: string) =>
    validateBundle(bundle({ "a.md": fm(lines) })).warnings.filter((w) =>
      w.code.endsWith(".actor"),
    );

  it("accepts human:<id>, process:<id> and <producer>/<version>", () => {
    expect(
      actorWarnings(
        'generated: { by: reference_agent/gemini-2.5-pro, at: "2026-01-01T00:00:00Z" }\n' +
          "verified:\n" +
          '  - { by: human:ahormati, at: "2026-01-02T00:00:00Z" }\n' +
          '  - { by: process:finance-nightly, at: "2026-01-03T00:00:00Z" }\n',
      ),
    ).toEqual([]);
  });

  it("warns, but does not reject, any other actor", () => {
    const found = actorWarnings(
      'generated: { by: pipeline, at: "2026-01-01T00:00:00Z" }\n' +
        'verified: { by: "human:", at: "2026-01-02T00:00:00Z" }\n',
    );
    expect(found.map((f) => [f.code, f.section])).toEqual([
      ["generated.by.actor", "§7"],
      ["verified.by.actor", "§7"],
    ]);
    expect(found[0]?.message).toContain('"pipeline"');
  });
});

describe("§10.2 — Attested Computation contract", () => {
  const ac = (extra: string) =>
    `---\ntype: Attested Computation\ntitle: T\ndescription: D\n${extra}---\n`;

  it("warns, but does not reject, a computation with no runtime", () => {
    const report = validateBundle(bundle({ "a.md": ac("") }));
    expect(report.conformant).toBe(true);
    expect(report.warnings.find((w) => w.code === "runtime.missing")?.section).toBe("§10.2");
  });

  it("accepts a computation that names its runtime, and ignores other types", () => {
    for (const file of [ac("runtime: bigquery\n"), CONCEPT]) {
      const report = validateBundle(bundle({ "a.md": file }));
      expect(has(report.warnings, "runtime.missing")).toBe(false);
    }
  });
});

describe("section citations", () => {
  it("cites the spec section that states each rule", () => {
    const report = validateBundle(
      bundle({
        "a.md":
          "---\ntype: note\nstatus: retired\nstale_after: never\ngenerated: 1\nsources: 3\n---\n\n[x](gone.md)\n",
      }),
    );
    const sections = Object.fromEntries(report.warnings.map((w) => [w.code, w.section]));
    expect(sections).toEqual({
      "field.title.missing": "§4.1",
      "field.description.missing": "§4.1",
      "status.unknown": "§5.4",
      "stale_after.unparseable": "§5",
      "concept.stale": "§5.5",
      "generated.malformed": "§5.2",
      "sources.malformed": "§5.1",
      "link.broken": "§6.1",
      "index.missing": "§8",
    });
  });
});

describe("§5.5 — staleness", () => {
  const now = new Date("2026-06-01T00:00:00Z");

  it("marks a concept whose stale_after has passed", () => {
    const report = validateBundle(
      bundle({ "a.md": '---\ntype: note\nstale_after: "2026-01-01T00:00:00Z"\n---\n' }),
      { now },
    );
    expect(report.conformant).toBe(true);
    expect(report.warnings.find((w) => w.code === "concept.stale")?.section).toBe("§5.5");
  });

  it("is stale at the stale_after instant itself (now >= stale_after)", () => {
    const report = validateBundle(
      bundle({ "a.md": '---\ntype: note\nstale_after: "2026-06-01T00:00:00Z"\n---\n' }),
      { now },
    );
    expect(has(report.warnings, "concept.stale")).toBe(true);
  });

  it("leaves a future stale_after alone", () => {
    const report = validateBundle(
      bundle({ "a.md": '---\ntype: note\nstale_after: "2027-01-01"\n---\n' }),
      { now },
    );
    expect(has(report.warnings, "concept.stale")).toBe(false);
  });

  it("warns, but does not reject, an unparseable stale_after", () => {
    const report = validateBundle(
      bundle({ "a.md": "---\ntype: note\nstale_after: sometime soon\n---\n" }),
      { now },
    );
    expect(report.conformant).toBe(true);
    expect(has(report.warnings, "stale_after.unparseable")).toBe(true);
  });

  it("treats an impossible calendar date as unparseable, not as a normalised instant", () => {
    for (const value of ['"2026-02-30T00:00:00Z"', '"2026-02-31"']) {
      const report = validateBundle(
        bundle({ "a.md": `---\ntype: note\nstale_after: ${value}\n---\n` }),
        { now },
      );
      expect(has(report.warnings, "stale_after.unparseable")).toBe(true);
      // §5.5: a value that does not parse is never fresh.
      expect(has(report.warnings, "concept.stale")).toBe(true);
    }
  });
});

describe("report shape", () => {
  let report: ValidationReport;
  const dir = bundle({
    "index.md": '---\nokf_version: "0.3"\n---\n\n# Bundle\n\n* [A](DOC/a.md) - a\n',
    "log.md": "## 2026-01-01\n\n- created\n",
    "DOC/a.md": CONCEPT,
    "DOC/b.md": "---\ntype: [unclosed\n---\n",
  });

  it("counts each kind of file and separates errors from warnings", () => {
    report = validateBundle(dir);
    expect(report.bundle).toBe(dir);
    expect(report.counts).toEqual({ concepts: 1, indexes: 1, logs: 1 });
    expect(report.conformant).toBe(false);
    expect(report.errors).toHaveLength(1);
    expect(report.errors[0]?.file).toBe("DOC/b.md");
    expect(report.warnings.every((w) => w.section !== "§11.1")).toBe(true);
  });

  it("uses bundle-relative POSIX paths and cites a section everywhere", () => {
    for (const f of [...report.errors, ...report.warnings]) {
      expect(f.file).not.toContain("\\");
      expect(path.isAbsolute(f.file)).toBe(false);
      expect(f.section.startsWith("§")).toBe(true);
      expect(f.code).toBeTruthy();
    }
  });

  it("renders a human-readable summary", () => {
    const text = formatReport(report);
    expect(text).toContain("1 concepts, 1 index files, 1 log files");
    expect(text).toContain("NOT CONFORMANT");
    expect(formatReport(validateBundle(bundle({ "a.md": CONCEPT })))).toContain(
      "CONFORMANT with OKF v0.3",
    );
  });
});

describe("control characters in the text report", () => {
  const target = "x\x1b[31my\u009bz\u202eq\u2066.md";
  const report = validateBundle(bundle({ "a.md": `${CONCEPT}\n[bad](${target})\n` }));

  it("prints a link target's control and bidi characters escaped", () => {
    const text = formatReport(report);
    expect(text).toContain(
      "link target does not resolve inside the bundle: x\\x1b[31my\\x9bz\\u202eq\\u2066.md",
    );
    expect(
      text.split("\n").every((line) => !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(line)),
    ).toBe(true);
  });

  it("keeps the raw value in the report and its --json form", () => {
    const broken = report.warnings.find((w) => w.code === "link.broken");
    expect(broken?.message).toContain(target);
    expect(JSON.parse(JSON.stringify(report))).toEqual(report);
    expect(JSON.stringify(report)).not.toMatch(/[\x00-\x1f]/);
  });
});

describe("the repository's own fixture bundle", () => {
  it("is conformant", () => {
    const report = validateBundle(FIXTURE);
    expect(report.errors).toEqual([]);
    expect(report.conformant).toBe(true);
    expect(report.counts.concepts).toBe(4);
  });
});

describe("--strict --allow", () => {
  const fm = (line: string) => `---\ntype: note\ntitle: T\ndescription: D\n${line}\n---\n`;
  it("excludes allowed codes from the warnings strict fails on, and nothing else", () => {
    const report = validateBundle(
      bundle({
        "a.md": fm('stale_after: "2026-01-01T00:00:00Z"'),
        "b.md": fm('generated: { by: "nobody", at: "2026-01-01T00:00:00Z" }'),
        "index.md": '---\nokf_version: "0.3"\n---\n\n# Docs\n\n* [A](a.md) - D\n* [B](b.md) - D\n',
      }),
      { now: new Date("2026-06-01T00:00:00Z") },
    );
    const codes = (fs: Finding[]) => fs.map((f) => f.code).sort();
    expect(codes(blockingWarnings(report))).toEqual(["concept.stale", "generated.by.actor"]);
    expect(codes(blockingWarnings(report, new Set(["concept.stale"])))).toEqual([
      "generated.by.actor",
    ]);
    expect(report.warnings).toHaveLength(2);
  });
});

describe("orphans (opt-in, advisory)", () => {
  const note = (extra = "", body = "") =>
    `---\ntype: note\ntitle: T\ndescription: D\n${extra}---\n\n${body}\n`;
  const files = {
    "index.md": "# Docs\n\n* [A](a.md) - D\n* [B](b.md) - D\n* [C](c.md) - D\n* [D](sub/d.md) - D\n",
    "log.md": "# Log\n\n## 2026-01-01\n\n* Added [C](c.md).\n",
    "a.md": note("", "See [B](b.md)."),
    "b.md": note(),
    "c.md": note("id: C\n"),
    "sub/d.md": note("supersedes: C\n"),
  };
  const orphans = (r: ValidationReport) =>
    r.warnings.filter((w) => w.code === "concept.orphan").map((w) => w.file);

  it("is off by default", () => {
    expect(orphans(validateBundle(bundle(files)))).toEqual([]);
  });

  it("warns about concepts no other concept links to; index.md and log.md links don't count", () => {
    const report = validateBundle(bundle(files), { orphans: {} });
    expect(orphans(report)).toEqual(["a.md", "c.md", "sub/d.md"]);
    expect(report.warnings.find((w) => w.code === "concept.orphan")).toMatchObject({
      section: "§6",
      message: expect.stringMatching(/^advisory:/),
    });
    expect(report.conformant).toBe(true);
  });

  it("counts relation fields as links, resolved by the id field", () => {
    const report = validateBundle(bundle(files), { orphans: { relationFields: ["supersedes"] } });
    expect(orphans(report)).toEqual(["a.md", "sub/d.md"]);
  });

  it("tells apart files that share an id", () => {
    const shared = note("id: X\n");
    expect(
      orphans(validateBundle(bundle({ "a.md": shared, "b.md": shared, "x.md": note("", "[A](a.md)") }), { orphans: {} })),
    ).toEqual(["b.md", "x.md"]);
    expect(
      orphans(
        validateBundle(bundle({ "a.md": note("id: X\n", "[B](b.md)"), "b.md": note("id: X\n", "[A](a.md)") }), {
          orphans: {},
        }),
      ),
    ).toEqual([]);
  });

  it("credits every file carrying a related id", () => {
    const report = validateBundle(
      bundle({ "a.md": note("id: X\n"), "b.md": note("id: X\n"), "r.md": note("supersedes: X\n") }),
      { orphans: { relationFields: ["supersedes"] } },
    );
    expect(orphans(report)).toEqual(["r.md"]);
  });

  it("does not take a link to a file whose name is another file's id for a self-link", () => {
    const report = validateBundle(
      bundle({ "c.md": note(), "z.md": note("id: c\n", "[C](c.md)") }),
      { orphans: {} },
    );
    expect(orphans(report)).toEqual(["z.md"]);
  });

  it("counts bundle-absolute and ../ links, but not a link to itself", () => {
    const report = validateBundle(
      bundle({
        "a.md": note("", "[D](/sub/d.md) [A](a.md)"),
        "sub/d.md": note("", "[E](../e.md)"),
        "e.md": note(),
      }),
      { orphans: {} },
    );
    expect(orphans(report)).toEqual(["a.md"]);
  });

  it("falls back to the file name for a concept without the id field", () => {
    const report = validateBundle(
      bundle({ "a.md": note("supersedes: b\n"), "b.md": note("", "[A](a.md)") }),
      { orphans: { idField: "key", relationFields: ["supersedes"] } },
    );
    expect(orphans(report)).toEqual([]);
  });
});

describe("§6, §6.2 — path fields resolve from the file's directory", () => {
  const INDEX = (version: string) =>
    `${version}# Bundle\n\n* [A](a.md) - a\n`;
  const V3 = '---\nokf_version: "0.3"\n---\n\n';
  const V2 = '---\nokf_version: "0.2"\n---\n\n';
  const comp = (fields: string) => `---\ntype: note\ntitle: T\ndescription: D\n${fields}---\n`;
  const pathCodes = (r: ValidationReport) => r.warnings.filter((w) => w.code.startsWith("path.")).map((w) => w.code);

  it("follows a leading / from the root and a bare or ./ path from the file's directory", () => {
    const report = validateBundle(
      bundle({
        "index.md": INDEX(V3),
        "refs/run.py": "",
        "x/a.md": comp("computation: ../refs/run.py\nexecutor: { resource: ./run.md }\nattester: { resource: /refs/run.py }\n"),
        "x/run.md": CONCEPT,
      }),
    );
    expect(pathCodes(report)).toEqual([]);
  });

  it("warns when a bare path exists only from the bundle root, in a 0.3 bundle", () => {
    const files = { "refs/run.py": "", "x/a.md": comp("computation: refs/run.py\n") };
    const report = validateBundle(bundle({ "index.md": INDEX(V3), ...files }));
    expect(report.conformant).toBe(true);
    expect(pathCodes(report)).toEqual(["path.root_relative"]);
    expect(report.warnings.find((w) => w.code === "path.root_relative")?.message).toContain("`/refs/run.py`");
  });

  it("falls back to the bundle root in a 0.2 bundle, and in one with no version (§12.1)", () => {
    const files = { "refs/run.py": "", "x/a.md": comp("computation: refs/run.py\nattester: { resource: refs/run.py }\n") };
    expect(pathCodes(validateBundle(bundle({ "index.md": INDEX(V2), ...files })))).toEqual([]);
    expect(pathCodes(validateBundle(bundle({ "index.md": INDEX(""), ...files })))).toEqual([]);
    expect(pathCodes(validateBundle(bundle({ ...files })))).toEqual([]);
  });

  it("prefers the file's directory over the root, even in a 0.2 bundle", () => {
    const files = { "refs/run.py": "", "x/refs/run.py": "", "x/a.md": comp("computation: refs/run.py\n") };
    expect(pathCodes(validateBundle(bundle({ "index.md": INDEX(V2), ...files })))).toEqual([]);
  });

  it("warns about a computation, executor or attester path that resolves to no file", () => {
    const report = validateBundle(
      bundle({
        "index.md": INDEX(V3),
        "a.md": comp("computation: nope.sql\nexecutor: { resource: ./nope.md }\nattester: { resource: ../outside.py }\n"),
      }),
    );
    expect(pathCodes(report).sort()).toEqual(["path.outside_bundle", "path.unresolved", "path.unresolved"]);
  });

  it("does not follow URIs or scope descriptors in resource and sources[].resource", () => {
    const report = validateBundle(
      bundle({
        "index.md": INDEX(V3),
        "a.md": comp(
          "resource: bigquery://proj/ds/tbl\nsources:\n  - resource: https://example.com/x\n  - resource: all queries in BigQuery project X\n  - resource: acme.sales.orders\n",
        ),
      }),
    );
    expect(pathCodes(report)).toEqual([]);
  });

  it("checks sources[].resource when it is written as a path", () => {
    const report = validateBundle(
      bundle({ "index.md": INDEX(V3), "a.md": comp("sources:\n  - resource: ./gone.md\n  - resource: /a.md\n") }),
    );
    expect(pathCodes(report)).toEqual(["path.unresolved"]);
  });
});

describe("§5.4 — superseded_by", () => {
  const fm = (lines: string) => `---\ntype: note\ntitle: T\ndescription: D\n${lines}---\n`;
  const supCodes = (files: Record<string, string>) =>
    validateBundle(bundle(files)).warnings.filter((w) => w.code.startsWith("superseded_by") || w.code.startsWith("path.")).map((w) => w.code);

  it("accepts a path to a concept, relative or from the root", () => {
    expect(supCodes({ "old/a.md": fm("status: deprecated\nsuperseded_by: ../new/b.md\n"), "new/b.md": CONCEPT })).toEqual([]);
    expect(supCodes({ "old/a.md": fm("status: deprecated\nsuperseded_by: /new/b.md\n"), "new/b.md": CONCEPT })).toEqual([]);
  });

  it("warns when the target is missing, is not a concept, or the status is not deprecated", () => {
    expect(supCodes({ "a.md": fm("status: deprecated\nsuperseded_by: gone.md\n") })).toEqual(["path.unresolved"]);
    expect(supCodes({ "a.md": fm("status: deprecated\nsuperseded_by: README.md\n"), "README.md": "# Readme\n" })).toEqual([
      "superseded_by.not_concept",
    ]);
    expect(supCodes({ "a.md": fm("superseded_by: b.md\n"), "b.md": CONCEPT })).toEqual(["superseded_by.not_deprecated"]);
    expect(supCodes({ "a.md": fm("status: deprecated\nsuperseded_by: [b.md]\n"), "b.md": CONCEPT })).toEqual([
      "superseded_by.malformed",
    ]);
  });

  it("uses the root fallback for a 0.2 bundle", () => {
    const files = { "old/a.md": fm("status: deprecated\nsuperseded_by: new/b.md\n"), "new/b.md": CONCEPT };
    expect(supCodes({ "index.md": '---\nokf_version: "0.2"\n---\n\n# B\n\n* [A](old/a.md) - a\n', ...files })).toEqual([]);
    expect(supCodes({ "index.md": '---\nokf_version: "0.3"\n---\n\n# B\n\n* [A](old/a.md) - a\n', ...files })).toEqual([
      "path.root_relative",
    ]);
  });

  it("warns that an unknown status is not stable, and keeps the raw value", () => {
    const w = validateBundle(bundle({ "a.md": fm("status: retired\n") })).warnings.find((x) => x.code === "status.unknown");
    expect(w?.message).toContain('"retired"');
    expect(w?.message).toContain("not `stable`");
  });
});

describe("§5.2, §7, §10.2, §11.2 — entries, actors and empty values", () => {
  const fm = (lines: string) => `---\ntype: note\ntitle: T\ndescription: D\n${lines}---\n`;
  const warningsFor = (lines: string, type = "note") =>
    validateBundle(bundle({ "a.md": fm(lines).replace("type: note", `type: ${type}`) })).warnings
      .filter((w) => w.code !== "index.missing")
      .map((w) => w.code);

  it("accepts the team: actor scheme and other schemes", () => {
    expect(warningsFor('generated: { by: "team:finance-fpa", at: "2026-01-01T00:00:00Z" }\nverified: { by: "team:x", at: "2026-01-02T00:00:00Z" }\n')).toEqual([]);
    expect(warningsFor('sources:\n  - { resource: x, author: "team:finance-fpa" }\n')).toEqual([]);
    expect(warningsFor("sources:\n  - { resource: x, author: nobody }\n")).toEqual(["sources.author.actor"]);
  });

  it("requires by and at in a verified event", () => {
    expect(warningsFor('verified: { by: "human:a" }\n')).toEqual(["verified.at.missing"]);
    expect(warningsFor('verified: [{ at: "2026-01-01T00:00:00Z" }]\n')).toEqual(["verified.by.missing"]);
  });

  it("requires name and type in a parameters entry of an Attested Computation", () => {
    const ok = "runtime: bigquery\nparameters:\n  - { name: year, type: integer, required: true }\n";
    expect(warningsFor(ok, "Attested Computation")).toEqual([]);
    expect(warningsFor("runtime: bigquery\nparameters:\n  - { name: year }\n  - { type: date }\n", "Attested Computation")).toEqual([
      "parameters.name.missing",
      "parameters.type.missing",
    ]);
    // A single entry is a list with one item (§11.2 rule 2).
    expect(warningsFor("runtime: bigquery\nparameters: { name: year }\n", "Attested Computation")).toEqual(["parameters.type.missing"]);
  });

  it("treats null, empty strings and empty lists as absent keys, and one source as a list", () => {
    expect(warningsFor('stale_after:\nstatus: ""\nverified: []\nsources: []\nsuperseded_by: null\n')).toEqual([]);
    expect(warningsFor("sources: { resource: x }\n")).toEqual([]);
  });
});

describe("§4.1 — extension keys", () => {
  it("never warns about x-* keys, at any level, or about other unknown keys", () => {
    const report = validateBundle(
      bundle({
        "index.md": '---\nokf_version: "0.3"\nx-acme-owner: data\n---\n\n# B\n\n* [A](a.md) - a\n',
        "a.md":
          "---\ntype: note\ntitle: T\ndescription: D\nx-acme-owner: finance\nx-acme-nested: { a: 1 }\nwhatever: 1\n" +
          'generated: { by: "agent/1", at: "2026-01-01T00:00:00Z", x-acme-run: 7 }\n' +
          'verified: [{ by: "human:a", at: "2026-01-02T00:00:00Z", x-acme-note: ok }]\n' +
          "sources:\n  - { resource: https://example.com, x-acme-weight: 2 }\n---\n",
      }),
    );
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
  });
});

describe("§9 — log.md has no frontmatter", () => {
  it("rejects frontmatter in log.md", () => {
    const report = validateBundle(bundle({ "log.md": "---\ntype: log\n---\n\n## 2026-01-01\n\n- x\n" }));
    expect(report.conformant).toBe(false);
    expect(report.errors).toEqual([expect.objectContaining({ code: "log.frontmatter.present", section: "§9", file: "log.md" })]);
  });

  it("accepts a log.md without it", () => {
    expect(validateBundle(bundle({ "log.md": "## 2026-01-01\n\n- x\n" })).errors).toEqual([]);
  });
});

describe("§12 — okf_version 0.2 and no version are accepted", () => {
  it("accepts 0.2 and 0.3 without a version warning, and the declaration's absence as a warning only", () => {
    for (const v of ["0.2", "0.3"]) {
      const r = validateBundle(bundle({ "index.md": `---\nokf_version: "${v}"\n---\n\n# B\n\n* [A](a.md) - a\n`, "a.md": CONCEPT }));
      expect(r.conformant).toBe(true);
      expect(r.warnings).toEqual([]);
    }
    const none = validateBundle(bundle({ "index.md": "# B\n\n* [A](a.md) - a\n", "a.md": CONCEPT }));
    expect(none.conformant).toBe(true);
    expect(codes(none.warnings)).toEqual(["okf_version.missing"]);
  });
});
