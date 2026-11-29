import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import * as path from "node:path";
import { parse as parseYaml } from "yaml";
import { markdownLinks, resolveBundleTarget, resolvePathField } from "./links.js";

export interface BundleNode {
  /** Node id: frontmatter idField if present, otherwise the filename stem. */
  id: string;
  /** File path relative to the bundle root, POSIX separators. */
  file: string;
  frontmatter: Record<string, unknown>;
  body: string;
  /** Citations received (edges pointing at this node). */
  in: number;
  /** Citations made (edges leaving this node). */
  out: number;
  /** Id of the concept `superseded_by` resolves to (§5.4), when it resolves to one. */
  supersededBy?: string;
}

/**
 * The bundle-root `index.md` (OKF §8). It is not a concept — it never
 * becomes a node — but it is the bundle's own front page, so it is exposed
 * separately for a reader to browse.
 */
export interface BundleIndex {
  frontmatter: Record<string, unknown>;
  body: string;
}

export interface Bundle {
  nodes: BundleNode[];
  /** [sourceId, targetId] pairs, deduplicated, self-links excluded. */
  edges: [string, string][];
  /** Ids of nodes with no edges in either direction. */
  islands: string[];
  /** The bundle-root `index.md`, if the bundle has one. Nested ones are ignored. */
  index?: BundleIndex;
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/**
 * OKF reserves two filenames throughout the hierarchy: `index.md`
 * (directory listing, §8) and `log.md` (update history, §9). They are not
 * concept documents. `walkMarkdown` still returns them — conformance
 * checking has to inspect them — but `parseBundle` never makes them nodes.
 * The match is case-sensitive: the spec names only the lowercase files, so
 * `INDEX.md` is a concept like any other.
 */
export const RESERVED_FILENAMES: readonly string[] = ["index.md", "log.md"];

export function isReservedFilename(name: string): boolean {
  return RESERVED_FILENAMES.includes(name);
}

/**
 * Every `.md` file under `dir`, recursively, in a deterministic
 * (name-sorted, depth-first) order. Absolute paths. Files and directories whose
 * names start with `.` are not part of the bundle (§3.2) and are skipped.
 */
export function walkMarkdown(dir: string): string[] {
  const out: string[] = [];
  const visit = (d: string) => {
    for (const entry of readdirSync(d, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    )) {
      if (entry.name.startsWith(".")) continue;
      const p = path.join(d, entry.name);
      if (entry.isDirectory()) visit(p);
      else if (entry.isFile() && entry.name.endsWith(".md")) out.push(p);
    }
  };
  visit(dir);
  return out;
}

/**
 * The outcome of looking for a frontmatter block at the top of a file.
 *
 * The three cases are kept apart because conformance checking has to tell
 * "no block at all" from "a block that does not parse" — the viewer itself
 * treats both as "no frontmatter".
 */
export type FrontmatterResult =
  | { kind: "absent"; body: string }
  | { kind: "invalid"; body: string; error: string; duplicateKey: boolean }
  | { kind: "present"; data: unknown; body: string };

/** Split a markdown file into its frontmatter block (if any) and its body. */
export function readFrontmatter(text: string): FrontmatterResult {
  const m = FRONTMATTER_RE.exec(text);
  if (!m) return { kind: "absent", body: text };
  const body = text.slice(m[0].length);
  try {
    return { kind: "present", data: parseYaml(m[1] as string), body };
  } catch (err) {
    // The yaml parser rejects a repeated mapping key (§4) with this code.
    const duplicateKey = (err as { code?: unknown }).code === "DUPLICATE_KEY";
    return { kind: "invalid", body, error: (err as Error).message, duplicateKey };
  }
}

/**
 * Decoded `.md` link targets in a markdown body, in document order: relative
 * (`../X/target.md#anchor`) or bundle-absolute (`/X/target.md`, §6.1). See
 * `markdownLinks` for what counts as a link. Resolve them with
 * `resolveBundleTarget`, which does not decode again.
 */
export function markdownLinkTargets(body: string): string[] {
  return markdownLinks(body).map((l) => l.target);
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * §3.2: a `.md` file is a concept when its frontmatter is a mapping with a
 * non-empty string `type` (the viewer passes its configured `typeField`). A file without frontmatter or without `type` is not
 * (a README, say); a reserved filename never is (§3.1, checked by the caller).
 */
export function isConcept(fm: FrontmatterResult, typeField = "type"): boolean {
  if (fm.kind !== "present" || !isMapping(fm.data)) return false;
  const type = fm.data[typeField];
  return typeof type === "string" && type.trim() !== "";
}

/**
 * The `okf_version` a bundle-root `index.md` declares, as text; `undefined`
 * when there is none (no index, no frontmatter, or an empty value).
 */
export function declaredVersion(index: Record<string, unknown> | undefined): string | undefined {
  const v = index?.["okf_version"];
  if (typeof v === "string" && v.trim() !== "") return v.trim();
  if (typeof v === "number") return String(v);
  return undefined;
}

/**
 * §6.2, §12.1: whether a path field without a leading `/` may fall back to the
 * bundle root. True for a bundle that declares `okf_version` 0.2 or earlier,
 * or none. A version this code cannot read as `<major>.<minor>` gets no fallback.
 */
export function usesLegacyPaths(version: string | undefined): boolean {
  if (version === undefined) return true;
  const m = /^(\d+)\.(\d+)/.exec(version);
  if (!m) return false;
  const [major, minor] = [Number(m[1]), Number(m[2])];
  return major === 0 && minor <= 2;
}

/** A path field and where it sits in the frontmatter, e.g. `sources[1].resource`. */
export interface PathField {
  label: string;
  value: string;
}

/** The frontmatter fields whose values are paths or URIs (§6.2), non-empty strings only. */
export function pathFields(data: Record<string, unknown>): PathField[] {
  const out: PathField[] = [];
  const add = (label: string, value: unknown) => {
    if (typeof value === "string" && value.trim() !== "") out.push({ label, value: value.trim() });
  };
  add("resource", data["resource"]);
  add("computation", data["computation"]);
  add("superseded_by", data["superseded_by"]);
  for (const key of ["executor", "attester"]) {
    const v = data[key];
    if (isMapping(v)) add(`${key}.resource`, v["resource"]);
  }
  const sources = data["sources"];
  (Array.isArray(sources) ? sources : sources === undefined ? [] : [sources]).forEach((s, i) => {
    if (isMapping(s)) add(`sources[${i}].resource`, s["resource"]);
  });
  return out;
}

function splitFrontmatter(text: string): {
  frontmatter: Record<string, unknown>;
  body: string;
} {
  const result = readFrontmatter(text);
  // Malformed YAML: treat as no frontmatter rather than failing the build.
  const data = result.kind === "present" ? result.data : undefined;
  const frontmatter =
    data && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : {};
  return { frontmatter, body: result.body };
}

/** A frontmatter value naming ids: one string, or a list of them. */
export function idList(value: unknown): string[] {
  const values = Array.isArray(value) ? value : [value];
  return values.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim());
}

/**
 * Walk a bundle directory, parse every markdown file, and extract the
 * citation graph. Edges are the `.md` links between bodies, resolved by
 * `resolveBundleTarget` (so both `../REF/REF.001.md` and `/REF/REF.001.md`
 * work), the path fields that resolve to a concept (§6.4), plus the ids named in any of `relationFields` (typed relations, such
 * as a field naming the documents one replaces); links that resolve outside
 * the bundle and unknown ids are dropped.
 */
export function parseBundle(
  bundleDir: string,
  idField = "id",
  relationFields: readonly string[] = [],
  typeField = "type",
): Bundle {
  const root = path.resolve(bundleDir);
  const index = readBundleIndex(root);
  const legacyPaths = usesLegacyPaths(declaredVersion(index?.frontmatter));
  const files: string[] = [];

  const byFile = new Map<string, BundleNode>(); // resolved abs path -> node
  const nodes: BundleNode[] = [];
  for (const abs of walkMarkdown(root)) {
    if (isReservedFilename(path.basename(abs))) continue;
    const text = readFileSync(abs, "utf8");
    // §3.2: only a file with a non-empty `type` is a concept; the rest are skipped.
    if (!isConcept(readFrontmatter(text), typeField)) continue;
    files.push(abs);
    const { frontmatter, body } = splitFrontmatter(text);
    const rawId = frontmatter[idField];
    const id =
      typeof rawId === "string" && rawId.trim() !== ""
        ? rawId.trim()
        : path.basename(abs, ".md");
    const node: BundleNode = {
      id,
      file: path.relative(root, abs).split(path.sep).join("/"),
      frontmatter,
      body,
      in: 0,
      out: 0,
    };
    byFile.set(abs, node);
    nodes.push(node);
  }

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const edgeSet = new Set<string>();
  const edges: [string, string][] = [];
  const addEdge = (node: BundleNode, target: BundleNode | undefined) => {
    if (!target || target.id === node.id) return;
    const key = `${node.id}\u001f${target.id}`;
    if (edgeSet.has(key)) return;
    edgeSet.add(key);
    edges.push([node.id, target.id]);
  };
  for (const abs of files) {
    const node = byFile.get(abs) as BundleNode;
    for (const link of markdownLinkTargets(node.body)) {
      const resolved = resolveBundleTarget(root, abs, link);
      addEdge(node, resolved === undefined ? undefined : byFile.get(resolved));
    }
    for (const { label, value } of pathFields(node.frontmatter)) {
      const resolved = resolvePathField(root, abs, value, { legacy: legacyPaths, exists: isFile });
      const target = resolved === undefined ? undefined : byFile.get(resolved);
      addEdge(node, target);
      if (label === "superseded_by" && target && target !== node) node.supersededBy = target.id;
    }
    for (const field of relationFields) {
      for (const id of idList(node.frontmatter[field])) addEdge(node, byId.get(id));
    }
  }
  edges.sort((a, b) =>
    a[0] === b[0] ? (a[1] < b[1] ? -1 : 1) : a[0] < b[0] ? -1 : 1,
  );

  for (const [s, t] of edges) {
    const src = byId.get(s);
    const tgt = byId.get(t);
    if (src) src.out++;
    if (tgt) tgt.in++;
  }

  const islands = nodes
    .filter((n) => n.in === 0 && n.out === 0)
    .map((n) => n.id);

  return index ? { nodes, edges, islands, index } : { nodes, edges, islands };
}

/**
 * The bundle-root `index.md`, if present. Only this one is exposed: §8 lets
 * nested directories carry their own `index.md`, but only the bundle root's
 * may declare `okf_version`, and only it describes the bundle as a whole.
 */
const isFile = (abs: string): boolean => statSync(abs, { throwIfNoEntry: false })?.isFile() === true;

function readBundleIndex(root: string): BundleIndex | undefined {
  const abs = path.join(root, "index.md");
  if (!existsSync(abs) || !statSync(abs).isFile()) return undefined;
  return splitFrontmatter(readFileSync(abs, "utf8"));
}
