# okf-tools

A validator and a viewer for [OKF](https://github.com/GoogleCloudPlatform/open-knowledge-format)
bundles — directories of markdown files with YAML frontmatter.

| Tool | What it does | Entry point |
| --- | --- | --- |
| **Validator** | Checks a bundle against the OKF v0.3 §11 conformance rules and reports everything else as advice. Text or JSON. | `src/validate-cli.ts` (library: `src/validate.ts`) |
| **Viewer** | Extracts the citation graph and generates **one self-contained HTML file** — force layout, filter chips, search, impact analysis, in-pane reader. | `src/cli.ts` (library: `src/generate.ts`) |

Both target OKF v0.3. Bundles that declare `okf_version: "0.2"`, or no version,
are still read, with the v0.2 fallback for bare path fields (see below).

Point either at any directory of frontmatter-bearing markdown — a documentation
set, an architecture-decision log, a research bibliography, a policy
collection.

## Install

```sh
git clone https://github.com/jimisola/okf-tools.git
cd okf-tools
npm install
```

Node 24 or newer is required.

## Validator

```sh
npx tsx src/validate-cli.ts <bundleDir> [--json] [--strict] [--allow <code>]...
                            [--orphans [--id-field <name>] [--relation-field <name>]...]
                            [--config <viewer.config.json>]
```

```
bundle: ./my-bundle
12 concepts, 3 index files, 1 log files

errors (1):
  DOC/beta.md [§11.1 frontmatter.unparseable] frontmatter is not parseable YAML: …

warnings (2):
  DOC/alpha.md [§5.5 concept.stale] stale: `stale_after` (2020-01-01T00:00:00.000Z) has passed
  DOC/alpha.md [§6.1 link.broken] link target does not resolve inside the bundle: gone.md

NOT CONFORMANT with OKF v0.3 (1 error, 2 warnings)
```

Exit code is `0` when the bundle is conformant, `1` when it is not, `2` on a
bad invocation. `--strict` makes warnings fail too; `--allow <code>`
(repeatable) exempts one warning code from that while still reporting it —
e.g. `--allow concept.stale`, since staleness changes with the date rather
than with the bundle. `--json` prints the
machine-readable report instead:

```jsonc
{
  "bundle": "./my-bundle",
  "conformant": false,
  "counts": {"concepts": 12, "indexes": 3, "logs": 1},
  "errors":   [{"file": "DOC/beta.md", "section": "§11.1",
                "code": "frontmatter.unparseable", "message": "…"}],
  "warnings": [{"file": "DOC/alpha.md", "section": "§5.5",
                "code": "concept.stale", "message": "…", "line": 4}]
}
```

`--orphans` adds an advisory `concept.orphan` warning (§6) for every concept
no other concept links to. Links from `index.md` and `log.md` don't count,
since a listing links to everything; an orphan is reachable only by browsing
the index or by search. Pass the same `--config` as the viewer, so typed
relations such as `supersedes` (its `relationFields`, resolved by its
`idField`) count as links the same way the graph draws them. `--id-field` and
`--relation-field` override the config; any `--relation-field` replaces its
`relationFields` list rather than adding to it. An explicit `--id-field` with
no relation field from either source is rejected, since it would have no
effect. The check is
off unless asked for, because the spec has no such rule and `--strict` would
otherwise start failing on existing bundles.

### Errors versus warnings

The separation is the whole point, and it comes straight from the spec.
**Errors are only the three numbered §11 conformance rules** (cited as
`§11.1`–`§11.3`):

1. every frontmatter block in a `.md` file parses as a YAML mapping (§4); a
   repeated key (`frontmatter.duplicate_key`) is an error too;
2. (reserved files) an `index.md` carries no frontmatter — the bundle-root one
   may carry `okf_version`, `title`, `description`, `license` and `x-*`
   extension keys (§8.1) — and groups its entries in sections, at least one
   heading followed by `* [Title](url) - description` entries (§8); a
   `log.md` has no frontmatter and uses ISO 8601 `YYYY-MM-DD` date headings
   (§9).

Which files are concepts follows §3.2: a `.md` file with a non-empty `type` is
one. A `.md` file with no frontmatter, or no `type` (a `README.md`, say), is
skipped with a warning, not an error. Files and directories starting with `.`
are not part of the bundle, and files that do not end in `.md` are assets.

**Everything else is a warning**, because §11 says consumers MUST NOT reject a
bundle for missing optional fields, unknown `type` values, unknown extra
frontmatter keys, broken cross-links or missing `index.md` files. A bundle with
warnings and no errors is `"conformant": true`. Each warning cites the section
that states the rule:

| Section | Warns about |
| --- | --- |
| §3.2 | a `.md` file that is not a concept: no frontmatter (`frontmatter.missing`), no `type` (`type.missing`), or an empty or non-string `type` (`type.empty`) |
| §4.1 | absent `title` / `description` |
| §5 | a timestamp (`stale_after`, `generated.at`, `verified[].at`, `sources[].last_modified`, `usage_window`) that is neither an RFC 3339 date-time with an offset nor a date (`2026-06-30`, the start of that day in UTC); a date-time with no `Z`/`±hh:mm` is invalid |
| §5.1 | malformed `sources`, an entry without `resource`, a malformed `usage_window` |
| §5.2 | malformed `generated` / `verified`, a missing `by`, a `verified` event without `by` or `at` |
| §5.3 | as advice, content whose latest `verified[].at` predates `generated.at` (no event is current) |
| §5.4 | an unknown `status` value (it is not `stable`); `superseded_by` that is not one path, resolves to a non-concept, or is set without `status: deprecated` |
| §5.5 | an elapsed `stale_after` (stale when now ≥ `stale_after`), or one that does not parse, which is never fresh |
| §6 | (with `--orphans`, advisory rather than a spec rule) a concept no other concept links to |
| §6.1 | a broken link |
| §6.2 | a path field (`computation`, `executor.resource`, `attester.resource`, `superseded_by`, or a `resource` written as a path) that resolves to no file (`path.unresolved`) or outside the bundle (`path.outside_bundle`); a bare path that exists only from the bundle root (`path.root_relative`) |
| §7 | an actor (`generated.by`, `verified[].by`, `sources[].author`) that is neither `<scheme>:<id>` (`human:`, `team:`, `process:`, …) nor `<producer>/<version>` |
| §8 | a missing root `index.md`, an index entry that is not `* [Title](url) - description` |
| §9 | out-of-order log entries |
| §10.2 | a `type: Attested Computation` concept with no `runtime`, or a `parameters` entry without `name` or `type` |
| §12 | a bundle-root `index.md` that declares no `okf_version`, or a value other than the quoted strings `"0.3"` and `"0.2"` (the bundle is still read best-effort) |

A bare `verified:` mapping is treated as a one-element list (§5.2), and so is a
single `sources` or `parameters` entry; null, empty and `[]` values count as
absent (§11.2). Links and path fields may be relative or bundle-absolute
(`/dir/doc.md`); a value without a leading `/` resolves from the directory of
its file (§6). **v0.2 fallback (§6.2, §12.1):** in a bundle that declares
`okf_version` 0.2 or earlier, or none, a path field without a leading `/` that
resolves to no file from the file's directory is tried from the bundle root.
A 0.3 bundle gets the `path.root_relative` warning instead.

**Extension keys (§4.1).** Keys named `x-<producer>-<name>` are valid at every
level, including inside `sources` entries, `generated`, `verified` and the
bundle-root `index.md`, and are never reported. No unknown key is ever warned
about.

Using it as a library:

```ts
import { validateBundle, formatReport } from "./src/validate.js";

const report = validateBundle("./my-bundle");
if (!report.conformant) console.error(formatReport(report));
```

## Viewer

```sh
npx tsx src/cli.ts <bundleDir> <outFile> [--config viewer.config.json]
```

Example:

```sh
npx tsx src/cli.ts ./my-bundle out/graph.html --config viewer.config.json
```

It walks the bundle, extracts the citation graph from the `.md` links between
document bodies — relative, or bundle-absolute (`/dir/doc.md`, resolved from the
bundle root per OKF §6.1) — and writes a single portable file you can open
locally, attach to an email, or drop on any static host. The page loads nothing
from any CDN or network. Open `out/graph.html` in a browser; there is no server
and no build step beyond that one command.

### Viewer configuration

Every key is optional — `{}` (or no `--config` at all) works on any bundle.

```jsonc
{
  "name": "My Corpus",                // header title (default "OKF Bundle")
  "idField": "id",                    // node id; falls back to the filename stem
  "relationFields": ["replaces"],     // frontmatter keys naming ids that are edges too
  "titleField": "title",
  "typeField": "type",                // drives node color + the legend
  "facets": [                         // facet filter groups; values are discovered
    "type",                           // from the bundle. A string is shorthand for
    {                                 // {"key": "..."} — both forms mix freely.
      "key": "domain",
      "widget": "dropdown",           // "chips" | "dropdown"; forces the rendering.
                                      // Absent = adaptive: chips up to 8 discovered
                                      // values, a checkbox dropdown above that.
      "label": "Domain"               // displayed group name (default: the key)
    },
    "x-*"                             // opt-in: a key ending in * is a prefix pattern;
                                      // every frontmatter key that matches and holds
                                      // strings becomes its own facet, e.g. the
                                      // x-<producer>-<name> extension keys (OKF §4.1)
  ],
  "typeLabels": {"policy": "must", "guideline": "should"}, // legend: "policy (must)"
  "palette": {"policy": "#3b82f6"}, // per-type colors; unknown types get a
                                      // stable hash-derived HSL color
  "draft": {"field": "lifecycle", "value": "draft"},
                                      // what counts as a draft: hollow node,
                                      // drafts stat, show/hide toggle
  "searchFields": [],                 // frontmatter keys the search box matches;
                                      // empty/absent = id, title, plus every string
                                      // or string-array frontmatter value
  "backLink": "../",                  // optional header back-link
  "sourceBaseUrl": "https://github.com/org/repo/blob/main/my-bundle/",
                                      // optional: detail pane gets a link,
                                      // labeled with the filename, to
                                      // sourceBaseUrl + node.file
  "remoteImages": false               // let body images load from https: URLs
                                      // (off by default: see the security note)
}
```

Frontmatter is rendered **generically**: whatever keys a document has appear
in the detail pane — strings as text, string arrays as chips, objects as
compact `key: value` lines. Nothing about the schema is hardcoded.

### What the generated page does

- Stats bar: documents, citations, islands (no edges either way), drafts.
- Legend: one entry per discovered type; clicking filters by that type.
- Faceted filtering: within a facet, selected values OR together; across
  facets, AND (standard faceted search). Small facets render as toggleable
  chip rows (the "all" chip clears the group); facets with many values render
  as a compact dropdown ("domain: all" / "domain: 3 selected") with
  checkboxes, per-value document counts, and a clear action — keyboard
  accessible, Escape closes, outside clicks close. The type facet stays
  linked to the legend: legend clicks toggle the same selection.
- Live search (case-insensitive substring) — one box in the header, driving
  the graph and the Index together.
- Three deterministic layouts: force (seeded simulation, no randomness between
  builds or reloads), concentric (rings by citations received), grid.
- Node size = citations received; drafts render as hollow rings.
- Detail pane: full frontmatter, the rendered markdown body, and
  "Cites" / "Cited by — impact if this changes" lists. Relative and
  bundle-absolute `.md` links inside a body navigate in-pane. Frontmatter values that are absolute
  `http(s)` URLs — at any nesting depth — render as clickable links; every
  other scheme (`javascript:`, `data:`, `mailto:`) stays inert text. With
  `sourceBaseUrl` set, the header also gets a link — labeled with the
  filename, not the word "source" — to the node's markdown file, since a
  bundle's own frontmatter often has its own `source`/`sources` provenance
  fields and this link isn't that; it's just the file being read.
- Under the title, badges derived when the page is viewed, since OKF stores
  neither: **stale since <date>** once `stale_after` has passed (§5.5), or
  **stale_after is malformed** when it does not parse (never fresh), and
  the trust tier from `verified` (§5.3): `unverified`, `machine-confirmed`
  (any non-`human:` actor, `team:` included) or `human-reviewed` (a `human:`
  actor). Only current events count: one older than `generated.at` is
  ignored. An event without a §7 actor in `by` or a timestamp in `at` does not
  count. The tier is shown only when at
  least one page in the bundle has a valid `verified` entry; otherwise every
  page would read `unverified`, which says nothing. The badge shows the day as written in `stale_after`.
  A date (`2026-06-30`) is the start of that day in UTC; a date-time without
  an offset, and an impossible date (`2026-02-30`), are malformed (see
  [Errors versus warnings](#errors-versus-warnings)).
- A page whose `status` is not `stable` (and not `draft`, which `draft` config
  handles) gets a marker with the raw value, such as `deprecated`; when
  `superseded_by` resolves to a concept, a **superseded by <id>** link follows.
- Graph edges are the body links between concepts plus every path field that
  resolves to a concept (§6.4): `resource`, `sources[].resource`,
  `computation`, `executor.resource`, `attester.resource` and `superseded_by`.
  Only files with a non-empty `type` are nodes (§3.2).
- The Overview shows the bundle-root `index.md` metadata: `title`,
  `description` and `license` (§8.1), above the rendered body.
- Deep links: opening a page puts `#/<id>` in the address bar, and a URL with
  one opens that page, so a single page can be linked to from elsewhere. Back
  and Forward move between opened pages; loading the page adds no entry. The
  `#/` prefix keeps these apart from fragment links inside a document body,
  which scroll the panel to their target and leave the URL alone; an unknown
  id opens nothing.
- Empty detail pane (nothing selected): a two-option toggle between
  **Index** — a table of every publication currently visible — and
  **Overview**, the bundle-root `index.md` rendered as markdown, with its
  relative `.md` links navigating in-pane like any body link. The Index is
  the default; the choice is persisted in `localStorage`, and bundles with no
  root `index.md` show the Index and no toggle.
- The Index is driven by the page's one filter state: the header search box
  and the facet controls filter it exactly as they filter the graph, so it
  always lists what is on screen and never becomes a second, competing
  filter. It reports `12 of 200 publications` when filtered and offers
  **Clear filters**, which resets the search box, the facets and the drafts
  toggle from where you are reading. Sort on any column — ID, Title, or
  citations received: click a header to sort, click again to reverse.
  Citations descending is the default, and the chosen sort is persisted.
- **`indexColumns`** is the Index's column list, in order:
  `["id", "owner", { "field": "domain", "label": "Domain" }, "title", "citations"]`.
  `id`, `title` and `citations` are built in and can be placed anywhere;
  anything else is a frontmatter key, whose array values render joined with
  `", "`, showing `—` where a node has none. Every column sorts, and blanks
  sort last rather than clumping at the top of an ascending sort. Empty (the
  default) is `id`, `title`, `citations`; a list naming neither `id` nor
  `title` gets `id` prepended so a row always has something to navigate by.
- Index columns size themselves to their content — a column holding short
  codes stays narrow, one holding longer names grows — until you drag a
  header divider, which trades width with the next column and is remembered
  as a fraction so it survives resizing the panel. Double-click a divider to
  hand the widths back to the browser.
- The Overview folds. An `index.md` grows with the corpus, and a wall of
  prose is the one thing an overview must not be, so each top section — the
  shallowest heading level below the title — becomes a collapsible
  `<details>`, closed by default, with the number of items it holds shown on
  the summary. Whatever sits above the first section stays open as the lede,
  and there is an expand/collapse-all control. Which sections are open is
  remembered in `localStorage`. A front page with fewer than two such
  sections is left exactly as it was.
- **`overviewGroupings`** replaces those authored sections with groups built
  from frontmatter, and adds a **Group by** control to switch between them.
  Each entry is `{ "fields": ["owner", "type"], "label": "Owner + Type" }` —
  one field groups flat, two nest the second inside the first; array values
  put a node in every group they name. The authored lede is kept either way,
  and the empty default leaves the Overview folding `index.md` as above.
  The default choice is **adaptive**: the first grouping whose *innermost*
  field has more than one distinct value. An outer level that is uniform
  today is still worth keeping — one owner is a stable parent that gains
  siblings later — but a leaf level with a single value groups nothing. A
  stored choice always beats the adaptive one. Groups are ordered largest
  first, ties alphabetical; `typeLabels` annotate the type level.
- The view toggle sits at the top of the details pane whatever it is showing,
  so a selected publication — whose document and citation lists can run long
  — always has a visible way back; picking a view clears the selection.
- **Clear filters** sits beside the search box, where you are looking when
  you want out of a filter, and is hidden entirely while there is nothing to
  clear. It drops the selection, the search, the facets and the drafts
  toggle — the same action the Index offers next to its count — and
  deliberately leaves preferences alone: layout, theme, Index sort and which
  Overview sections are open.
- Header counts describe what is on screen: unfiltered they are corpus
  totals, filtered they read `12 of 200 publications` — including citations
  between visible nodes and islands within the filtered set.
- Layout and theme sit in the foot bar with the legend: they are view
  settings, not filters, so they stay out of the header, which holds the one
  search box.
- The bundle-root `index.md` is never a node, so it never distorts the
  citation metrics.
- Theme: follows `prefers-color-scheme`, with a manual system/light/dark
  toggle persisted in `localStorage`.

### Screenshots

_Coming soon._

### Security note — untrusted bundles

The markdown **bodies** in the bundle are rendered as HTML (via
[marked](https://github.com/markedjs/marked)) and then sanitized with
[DOMPurify](https://github.com/cure53/DOMPurify), both inlined into the page at
build time. Scripts, event handlers, `<iframe>`/`<object>`/`<form>`/`<style>`
elements and `style` attributes are removed, and link and image targets are
kept only when they are `http(s)`, relative or a `#` fragment. The only form
control kept is a disabled checkbox (a GFM task list), and a body's `id` and
`name` attributes are prefixed with `user-content-` so they cannot shadow the
page's own. If DOMPurify is
missing, a body is shown as plain text rather than as unsanitized HTML.
Frontmatter is always rendered inertly (`textContent`/`createElement`), never
as HTML.

The page also carries a `Content-Security-Policy` that allows only its own
inline scripts (by SHA-256 hash), so a bundle cannot make the page run script
even if markup slips through. No script, style or frame is loaded from any
network.

**Remote images are off by default.** An image in a body that loads from
another server is a beacon: whoever runs that server learns who opened the
page, and when. Body images therefore load only from the page's own origin.
Set `"remoteImages": true` in the config to let them load from `https:` URLs,
for bundles you trust.

## Development

```sh
npm test              # vitest
npm run typecheck     # tsc --noEmit
npm run validate -- ./my-bundle
npm run viewer -- ./my-bundle out/graph.html
```

Both tools share `src/parse.ts` — the bundle walk and the frontmatter split.
The test suite runs against the fixture bundle in `test/fixtures/bundle`. To
additionally smoke-test the parser against a bundle of your own, set
`OKF_BUNDLE_DIR` to its path before running the tests.

Determinism is a feature: two builds over the same bundle are byte-identical,
and the force layout is a seeded LCG — the graph looks the same on every load.

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to contribute.

## License

[Apache-2.0](LICENSE) © 2026 jimisola
