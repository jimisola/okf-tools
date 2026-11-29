import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { parseBundle, walkMarkdown } from "../src/parse.js";

const FIXTURE = fileURLToPath(new URL("./fixtures/bundle", import.meta.url));

describe("parseBundle", () => {
  const bundle = parseBundle(FIXTURE);
  const byId = new Map(bundle.nodes.map((n) => [n.id, n]));

  it("finds every markdown file as a node", () => {
    expect(bundle.nodes).toHaveLength(4);
    expect([...byId.keys()].sort()).toEqual([
      "DOC.001",
      "DOC.002",
      "REF.001",
      "island",
    ]);
  });

  it("falls back to the filename stem when the id field is missing", () => {
    expect(byId.get("island")?.frontmatter["title"]).toBe("No id field here");
  });

  it("extracts edges from relative links, including ../dir/file.md style", () => {
    expect(bundle.edges).toEqual([
      ["DOC.001", "DOC.002"],
      ["DOC.001", "REF.001"],
      ["DOC.002", "REF.001"],
    ]);
  });

  it("dedupes repeated links, skips self/external/mailto links and missing targets", () => {
    // DOC.001 links DOC.002 three times (once with an anchor) and itself once
    expect(bundle.edges.filter(([s]) => s === "DOC.001")).toHaveLength(2);
    // island.md links ./missing.md which does not exist
    expect(bundle.edges.some(([s]) => s === "island")).toBe(false);
  });

  it("computes indegree/outdegree", () => {
    expect(byId.get("REF.001")).toMatchObject({ in: 2, out: 0 });
    expect(byId.get("DOC.001")).toMatchObject({ in: 0, out: 2 });
    expect(byId.get("DOC.002")).toMatchObject({ in: 1, out: 1 });
  });

  it("counts islands (no edges in either direction)", () => {
    expect(bundle.islands).toEqual(["island"]);
  });

  it("parses frontmatter values generically", () => {
    const n = byId.get("DOC.001");
    expect(n?.frontmatter["tags"]).toEqual(["rest", "naming"]);
    expect(n?.frontmatter["count"]).toBe(42);
    expect(n?.frontmatter["source"]).toEqual({
      system: "wiki",
      url: "https://example.com/wiki/spaces/ARCH/pages/123456789/A-very-long-page-title-that-should-be-shortened",
      ref: "123",
    });
    expect(n?.body).toContain("# Alpha");
    expect(n?.body).not.toContain("---\nid:");
  });

  it("records bundle-relative POSIX file paths", () => {
    expect(byId.get("DOC.001")?.file).toBe("DOC/DOC.001.md");
  });
});

describe("configured typeField", () => {
  it("discovers concepts by the configured field, defaulting to `type`", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "okf-typefield-"));
    try {
      writeFileSync(path.join(dir, "a.md"), "---\nid: A\nkind: note\n---\n\nBody.\n");
      expect(parseBundle(dir).nodes).toEqual([]);
      expect(parseBundle(dir, "id", [], "kind").nodes.map((n) => n.id)).toEqual(["A"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("reserved filenames (OKF v0.3 §3.1)", () => {
  it("walks reserved files but never makes them concepts", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "okf-reserved-"));
    try {
      writeFileSync(path.join(dir, "index.md"), '---\nokf_version: "0.3"\n---\n\n* [A](a.md) - x\n');
      writeFileSync(path.join(dir, "log.md"), "## 2026-08-28\n\nEntry.\n");
      writeFileSync(path.join(dir, "a.md"), "---\nid: A\ntype: note\n---\n\nBody.\n");
      expect(parseBundle(dir).nodes.map((n) => n.id)).toEqual(["A"]);
      expect(walkMarkdown(dir).map((f) => path.basename(f)).sort()).toEqual([
        "a.md",
        "index.md",
        "log.md",
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("matches reserved names case-sensitively: INDEX.md and Log.md are concepts", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "okf-reserved-case-"));
    try {
      writeFileSync(path.join(dir, "INDEX.md"), "---\nid: I\ntype: note\n---\n\nBody.\n");
      writeFileSync(path.join(dir, "Log.md"), "---\nid: L\ntype: note\n---\n\nBody.\n");
      expect(parseBundle(dir).nodes.map((n) => n.id).sort()).toEqual(["I", "L"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("bundle-root index.md (OKF v0.3 §8)", () => {
  function withBundle(build: (dir: string) => void) {
    const dir = mkdtempSync(path.join(tmpdir(), "okf-index-"));
    try {
      writeFileSync(path.join(dir, "a.md"), "---\nid: A\ntype: note\n---\n\nBody.\n");
      build(dir);
      return parseBundle(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("exposes the root index separately, and still never as a node", () => {
    const bundle = withBundle((dir) =>
      writeFileSync(
        path.join(dir, "index.md"),
        '---\nokf_version: "0.3"\ntitle: The Bundle\n---\n\n# Welcome\n\n* [A](a.md) - the one concept\n',
      ),
    );
    expect(bundle.index?.frontmatter).toEqual({
      okf_version: "0.3",
      title: "The Bundle",
    });
    expect(bundle.index?.body).toContain("# Welcome");
    expect(bundle.index?.body).not.toContain("okf_version");
    // still not a concept, and its links are not citations
    expect(bundle.nodes.map((n) => n.id)).toEqual(["A"]);
    expect(bundle.edges).toEqual([]);
    expect(bundle.islands).toEqual(["A"]);
  });

  it("leaves index undefined when the bundle has no root index.md", () => {
    expect(withBundle(() => {}).index).toBeUndefined();
    expect(parseBundle(FIXTURE).index).toBeUndefined();
  });

  it("ignores a nested (non-root) index.md", () => {
    const bundle = withBundle((dir) => {
      mkdirSync(path.join(dir, "sub"));
      writeFileSync(path.join(dir, "sub", "index.md"), "# Nested\n\nNot the bundle root.\n");
    });
    expect(bundle.index).toBeUndefined();
  });
});

describe("bundle-absolute links (OKF v0.3 §6.1)", () => {
  it("resolves a leading / against the bundle root, not the filesystem root", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "okf-abs-"));
    try {
      mkdirSync(path.join(dir, "lib", "DOC"), { recursive: true });
      mkdirSync(path.join(dir, "lib", "REF"), { recursive: true });
      writeFileSync(
        path.join(dir, "lib", "DOC", "A.md"),
        "---\nid: A\ntype: note\n---\n\nSee [B](/lib/REF/B.md) and [gone](/lib/REF/gone.md).\n",
      );
      writeFileSync(path.join(dir, "lib", "REF", "B.md"), "---\nid: B\ntype: note\n---\n\nBody.\n");
      const bundle = parseBundle(dir);
      expect(bundle.edges).toEqual([["A", "B"]]);
      expect(bundle.islands).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("draws edges from bundle-absolute and reference-style links, not from links in code", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "okf-links-"));
    try {
      mkdirSync(path.join(dir, "DOC"));
      mkdirSync(path.join(dir, "REF"));
      writeFileSync(
        path.join(dir, "DOC", "A.md"),
        "---\ntype: note\nid: A\n---\n\n[b](/REF/B.md) [c][c] `[d](D.md)`\n\n```\n[d](D.md)\n```\n\n[c]: ../REF/C.md\n",
      );
      for (const id of ["B", "C"]) writeFileSync(path.join(dir, "REF", `${id}.md`), `---\ntype: note\nid: ${id}\n---\n\nBody.\n`);
      writeFileSync(path.join(dir, "DOC", "D.md"), "---\ntype: note\nid: D\n---\n\nBody.\n");
      expect(parseBundle(dir).edges).toEqual([
        ["A", "B"],
        ["A", "C"],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("draws an edge to a file whose link has a literal % (malformed percent-encoding)", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "okf-percent-"));
    try {
      writeFileSync(path.join(dir, "A.md"), "---\ntype: note\nid: A\n---\n\n[x](100%.md)\n");
      writeFileSync(path.join(dir, "100%.md"), "---\ntype: note\nid: P\n---\n\nBody.\n");
      expect(parseBundle(dir).edges).toEqual([["A", "P"]]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("draws edges from relationFields, a single id or a list, unknown ids and self dropped", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "okf-relations-"));
    try {
      writeFileSync(path.join(dir, "A.md"), "---\ntype: note\nid: A\nreplaces: B\nseeAlso: [C, A, nope]\n---\n\nBody.\n");
      for (const id of ["B", "C"]) writeFileSync(path.join(dir, `${id}.md`), `---\ntype: note\nid: ${id}\n---\n\nBody.\n`);
      expect(parseBundle(dir).edges).toEqual([]);
      expect(parseBundle(dir, "id", ["replaces", "seeAlso"]).edges).toEqual([
        ["A", "B"],
        ["A", "C"],
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("OKF v0.3: concepts, path fields as edges, version fallback", () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });
  function make(files: Record<string, string>): string {
    const dir = mkdtempSync(path.join(tmpdir(), "okf-v03-"));
    dirs.push(dir);
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), text);
    }
    return dir;
  }
  const c = (extra = "") => `---\ntype: note\n${extra}---\n\nBody.\n`;
  const V3 = '---\nokf_version: "0.3"\n---\n\n';
  const V2 = '---\nokf_version: "0.2"\n---\n\n';

  it("makes only .md files with a non-empty type into nodes (§3.2)", () => {
    const dir = make({
      "a.md": c(),
      "README.md": "# Readme\n",
      "notes.md": "---\ntitle: No type\n---\n",
      "empty.md": '---\ntype: ""\n---\n',
      "nonstring.md": "---\ntype: [a]\n---\n",
      "broken.md": "---\ntype: [unclosed\n---\n",
      "list.md": "---\n- a\n---\n",
      "image.png": "x",
    });
    expect(parseBundle(dir).nodes.map((n) => n.id)).toEqual(["a"]);
  });

  it("skips files and directories whose names start with a dot (§3.2)", () => {
    const dir = make({ "a.md": c(), ".hidden.md": c(), ".git/b.md": c(), "sub/.c.md": c() });
    expect(parseBundle(dir).nodes.map((n) => n.id)).toEqual(["a"]);
    expect(walkMarkdown(dir).map((f) => path.basename(f))).toEqual(["a.md"]);
  });

  it("draws no edge to a file that is not a concept", () => {
    const dir = make({ "a.md": c("computation: README.md\n") + "\n[r](README.md)\n", "README.md": "# Readme\n" });
    expect(parseBundle(dir).edges).toEqual([]);
  });

  it("draws an edge for every path field that resolves to a concept (§6.4)", () => {
    const dir = make({
      "index.md": V3,
      "x/a.md": c(
        "resource: ../r.md\ncomputation: ./c.md\nexecutor: { resource: /e.md }\nattester: { resource: ../at.md }\n" +
          "sources:\n  - resource: ../s.md\n  - resource: https://example.com\n  - resource: all queries in project X\nsuperseded_by: ../n.md\n",
      ),
      "r.md": c(),
      "x/c.md": c(),
      "e.md": c(),
      "at.md": c(),
      "s.md": c(),
      "n.md": c(),
    });
    const bundle = parseBundle(dir);
    expect(bundle.edges).toEqual(["at", "c", "e", "n", "r", "s"].map((t) => ["a", t]));
    expect(bundle.nodes.find((n) => n.id === "a")?.supersededBy).toBe("n");
    expect(bundle.nodes.find((n) => n.id === "n")?.supersededBy).toBeUndefined();
  });

  it("resolves a bare path from the file's directory, not the root, in a 0.3 bundle", () => {
    const files = { "x/a.md": c("superseded_by: n.md\n"), "n.md": c(), "x/m.md": c() };
    expect(parseBundle(make({ "index.md": V3, ...files })).edges).toEqual([]);
    expect(parseBundle(make({ "index.md": V3, ...files, "x/n.md": c() })).edges).toEqual([["a", "n"]]);
  });

  it("falls back to the bundle root for a 0.2 bundle, and for one with no version (§12.1)", () => {
    const files = { "x/a.md": c("superseded_by: n.md\n"), "n.md": c() };
    expect(parseBundle(make({ "index.md": V2, ...files })).edges).toEqual([["a", "n"]]);
    expect(parseBundle(make({ "index.md": "# Plain\n", ...files })).edges).toEqual([["a", "n"]]);
    expect(parseBundle(make(files)).edges).toEqual([["a", "n"]]);
    // The directory still wins when both exist.
    const both = make({ "index.md": V2, ...files, "x/n.md": c() });
    expect(parseBundle(both).edges).toEqual([["a", "n"]]);
    expect(parseBundle(both).nodes.find((n) => n.id === "a")?.supersededBy).toBe("n");
  });

  it("exposes the root index's title, description and license", () => {
    const dir = make({
      "index.md": '---\nokf_version: "0.3"\ntitle: Acme\ndescription: Scope.\nlicense: CC-BY-4.0\nx-acme-owner: me\n---\n\n# I\n',
      "a.md": c(),
    });
    expect(parseBundle(dir).index?.frontmatter).toMatchObject({
      title: "Acme",
      description: "Scope.",
      license: "CC-BY-4.0",
    });
  });
});
