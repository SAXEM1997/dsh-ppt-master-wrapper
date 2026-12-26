<div align="center">

**English** | [简体中文](README.md)

</div>

<div align="center">

<img src="static/logo.svg" alt="dsh-ppt-master-wrapper" width="880">

</div>

# dsh-ppt-master-wrapper

**Faithfully wraps the upstream [ppt-master](https://github.com/hugohe3/ppt-master) skill set as a [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) plugin** — byte-for-byte vendored, zero rewriting, zero runtime dependencies, one-command upstream sync.

The upstream skill set is a complete AI presentation workflow (generate / reconstruct / beautify PPTX, Brand·Style·Layout·Deck workspaces, native template filling). This wrapper rewrites none of it — it only **mounts it reliably into DSH**: registers the skills, exposes lifecycle tools, and adds venv interpreter isolation, a graphical configuration card and tool-visibility scoping.

- **Zero rewriting**: the vendored `skills/ppt-master/` is **byte-identical** to the upstream release, passing upstream's `attribution_guard.py` integrity gate by construction;
- **Zero runtime npm dependencies**: pure Node built-ins; the skill's Python dependencies are installed on demand by a lifecycle tool;
- **Updatable**: `scripts/sync-upstream.mjs` syncs a new upstream release in one command (download → integrity gate → verify → replace → commit/tag/push);
- **Isolatable interpreter**: optional venv mode gives upstream scripts a dedicated interpreter, landable on persistent volumes in containers;
- **Graphical configuration**: ships its own client half — a configuration card on DSH's Plugins page (bilingual), saving **takes effect without a restart**.

## Architecture

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 320}}}%%
flowchart TB
    UP["Upstream ppt-master<br/>GitHub · MIT"]:::up
    SYNC["scripts/sync-upstream.mjs<br/>download → integrity gate → replace"]:::tool
    VENDOR["skills/ppt-master/<br/>byte-for-byte vendor"]:::artifact
    HOST["index.js<br/>ctx.skills · ctx.tools.register"]:::code
    CARD["lib/client.js<br/>Plugins-page config card"]:::code
    DSH["DeepSeek Harness<br/>3 skills · 3 tools<br/>+ config card"]:::host

    UP --> SYNC --> VENDOR --> HOST --> DSH
    CARD --> DSH

    classDef up fill:#d9a52122,stroke:#b8860b,stroke-width:1.5px,rx:6,ry:6
    classDef tool fill:#4f6ef722,stroke:#4f6ef7,stroke-width:1.5px,rx:6,ry:6
    classDef artifact fill:#2f9e7822,stroke:#2f9e78,stroke-width:1.5px,rx:6,ry:6
    classDef code fill:#4f6ef722,stroke:#4f6ef7,stroke-width:1.5px,rx:6,ry:6
    classDef host fill:#8c959f22,stroke:#8c959f,stroke-width:1.5px,rx:6,ry:6
```

The skill surface is registered by `index.js` through `ctx.skills`: the vendored `ppt-master` skill plus two **in-memory, never-on-disk** entry skills — `ppt-master-env` (interpreter routing entry) and `ppt-create-template` (personal template authoring entry, which only routes to upstream's `SKILL.md` / `workflows/routing.md` / `workflows/create-template.md`). DSH injects the skill directory's absolute path via `resourceBase`, which the executing agent substitutes for upstream's `${SKILL_DIR}` convention — mechanically satisfying the hard rule in upstream's `SKILL.md`.

## Installation

### Prerequisites

| Dependency | Purpose | Notes |
|---|---|---|
| **DeepSeek Harness** | Host runtime | The plugin needs **DSH ≥ 0.2.2-rc.1** (`engines.dsh` plus a load-time capability gate): 0.2.2 uses per-step `when`, 0.3.0 and later use `tools.include` + `getAll(scope)`, and both generations are adapted automatically. Older hosts refuse to load the **whole plugin** (all three tools and the vendored skill), because scoping would stop working silently; stay on `v6.9.0-r2` if you must run 0.2.1 — the last release that does not rely on a host visibility contract |
| **Node.js ≥ 22.12** | Plugin & tool runtime | Pure built-ins, no npm dependencies; 22.12 is the load-path floor (`require(esm)`) |
| **python3 ≥ 3.10** (`python` ≥ 3.10 also works on Windows) | Upstream scripts & integrity gate | `python3-venv` recommended (venv mode needs its ensurepip; POSIX layout only) |
| **pip3** (or `python -m pip` / `pip`) | Installing upstream Python deps | System mode resolves `pip3` → the resolved interpreter's `-m pip` → `pip`; venv mode uses `<venv>/bin/pip3` instead, unaffected by PEP 668 |
| **git** / **tar** | Sync script | Only needed when syncing upstream |

### Install into DSH

```bash
# Option 1: npm (recommended; same source as the plugin market)
dsh plugin --profile <name> add dsh-ppt-master-wrapper

# Option 2: install from GitHub
dsh plugin --profile <name> add https://github.com/SAXEM1997/dsh-ppt-master-wrapper.git

# Option 3: local path link (development machines)
dsh plugin --profile <name> add link:/path/to/dsh-ppt-master-wrapper
```

Option 4 — intranet mirror (optional, same source as GitHub): replace the URL with this repository's address on your intranet GitLab. Restart the session after installing and the `ppt-master` skill becomes visible to agents; the client half (config card) is loaded by the host **once after a restart** — afterwards saving configuration **takes effect without restarts**.

> **A note on npm versions**: wrapper revisions are named like `6.9.0-r1`, which semver treats as a **prerelease** (`6.9.0-r1 < 6.9.0`). The npm side always publishes the newest build under the `latest` tag, so `dsh plugin add dsh-ppt-master-wrapper` gets it; but a range such as `^6.9.0` will **not** include `6.9.0-r1` — pin the full version when you need a specific revision.

> **Back up your personal templates before upgrading (only when externalising is not in effect).** Since upstream v6.10.0, templates created
> through Create Template live under `skills/ppt-master/templates/local/` (git-ignored upstream, so
> they are runtime data rather than release content). Since v6.10.1-r1 this plugin keeps that directory as a link to `templates.localPath` (see "Personal template library" below), so upgrades do not lose it; only when the directory is still a **non-empty real directory inside the package** (upgrading from ≤v6.10.0, or state `disabled` / `degraded`) should you copy it somewhere outside the package first. This repo's `sync-upstream.mjs` only protects it during **in-repo** syncs; a `prepack` guard
> (`scripts/check-pack.mjs`) additionally keeps user templates out of the published tarball.

### First run

1. **Environment check**: call `ppt_master_check_env` — confirms Python readiness (`python3`, or `python` on Windows), the integrity gate, and installed Python dependencies.
2. **Install Python dependencies**: call `ppt_master_setup_deps` (idempotent), or run `pip3 install -r skills/ppt-master/requirements.txt` manually (on Windows: `python -m pip install -r …`).
3. **Configure `.env` (as needed)**: upstream image-generation scripts need an image backend. In your **session working directory** (position 1 of upstream's `.env` lookup order; the package root is the position-3 fallback) run
   `cp skills/ppt-master/.env.example .env` and fill in `IMAGE_BACKEND` plus the provider key/model per the comments inside (process environment variables work too). `.env` is gitignored; plugin tools never read or echo its contents.

## Lifecycle tools

| Tool | Parameters | Behaviour |
|---|---|---|
| `ppt_master_info` | none | Plugin version, upstream version, absolute `SKILL_DIR`, upstream repo link, and the personal template library state (one `templates:` line). Read-only; writes nothing. |
| `ppt_master_check_env` | none | Environment check: Python readiness (`python3`, falling back to a qualifying `python` when missing or below 3.10, and naming the command that answered); runs `attribution_guard.py`; probes Python dependency state; hints whether `.env` exists. Read-only. |
| `ppt_master_setup_deps` | `user?`, `breakSystemPackages?` | Idempotent `requirements.txt` install (system mode resolves the installer), re-runs the check afterwards. **The only tool with side effects**; venv creation/removal happens only here. |

All three tools are **venv-aware** (payloads carry a `venv` section; with `venv.enabled=true` the tool descriptions gain an interpreter hint). `user` / `breakSystemPackages` are **effective in system mode only** — ignored in venv mode, noted in the response.

## Configuration

The plugin declares a native cordis Config — three key groups, every leaf `.volatile()`. Saving through the **Plugins-page card** takes the host's volatile fast path and **takes effect without a restart** (all three tools re-read the configuration on every call, `venv.*` exactly like `scope.*`; the exception is the bodies of the two synthesized entry skills (`ppt-master-env` / `ppt-create-template`), which are registration-time snapshots and whose own footnote points at the two live tools); hand-editing the profile `cordis.patch.yml` **requires restarting DSH**. The two channels are equivalent — whichever writes first wins.

### The Plugins-page card (preferred entry)

GUI sidebar **Plugins → Installed → `dsh-ppt-master-wrapper`** → the card on the package detail page: three venv fields (`enabled` / `path` / `oldPathPolicy`), the personal template library path (`templates.localPath`), a "Tool visibility scope" section, and a version block — copy bilingual, following the interface language. In memory-mode sessions the card states explicitly that nothing will be written to the host configuration.

### venv isolation

| Key | Values | Default |
|---|---|---|
| `venv.enabled` | enable venv interpreter isolation | `false` |
| `venv.path` | venv directory (absolute or `~`-prefixed; relative paths are invalid) | `~/.ppt-master/venv` |
| `venv.oldPathPolicy` | what happens to the old venv after a path change: `keep` / `delete` | `keep` |

- **Lazy creation**: changing configuration has zero side effects; creation/removal happens only in `ppt_master_setup_deps`.
- **Platform**: venv isolation supports the POSIX layout only (`bin/python3`, `bin/pip3`); on Windows use system mode (the `python` fallback above applies).
- **Container advice**: point `venv.path` at a persistent volume (e.g. `/dsh-home/.ppt-master/venv`) — a venv's internal symlinks reference absolute container paths, so whether it survives an image change depends on the image staying the same.
- **Damage recovery**: delete and recreate (`rm -rf <venv.path>`, then re-run `setup_deps`); a half-built venv (missing `bin/pip3`) likewise — install `python3-venv` first if ensurepip is missing.
- **Deletion safety**: automatic deletion only touches old venvs that carry an **ownership marker** and satisfy the safety conditions; `enabled=false` deletes nothing; **do not store user data inside the venv directory**. Both kinds of orphan directories (unmarked / marked-but-unregistered) need manual `rm -rf`.
- **Configuration hot reload**: all three tools re-read `venv.*` on every call, so a card save applies immediately (no restart). The bodies of the two synthesized entry skills (`ppt-master-env` / `ppt-create-template`) are **registration-time snapshots** — after changing `venv.*` they still show the old routing guidance; defer to `ppt_master_info` / `ppt_master_check_env`, which their footnotes name (restarting DSH refreshes the bodies too).
- Full decision criteria and implementation details: [AGENTS.md](AGENTS.md) §6.

### Personal template library (`templates/local`)

Upstream keeps user-authored templates in `skills/ppt-master/templates/local/<kind_dir>/` and promises they survive **repository** updates; a plugin update, however, replaces the whole install directory, so anything stored inside the package is lost. At load time this plugin maintains that directory as a **link to a directory you own**:

| Key | Value | Default |
|---|---|---|
| `templates.localPath` | Library directory (absolute path or `~` prefix) | `~/.ppt-master/templates/local` |

- **When**: only on plugin load (`apply`) and on configuration hot-reload; changing the path re-points the link immediately and leaves the old directory's contents untouched.
- **Survives upgrades**: after `dsh plugin add` replaces the package, the next load recreates the link — your templates are still there.
- **Placeholders only**: an *empty* directory inside the package is cleared and replaced by the link; a **non-empty directory or a file is never deleted or moved** — `ppt_master_info` reports `degraded (not-empty)` and the warning tells you to back up and empty it, otherwise those templates still follow package updates. A target that resolves to a file reports `degraded (not-a-directory)` and likewise writes nothing.
- **Turning it off**: point `templates.localPath` inside `skills/ppt-master/` or at one of its parents (e.g. `skills/ppt-master/templates/local`, `skills/ppt-master/templates/brands`) — the state is `disabled` with zero writes, so the link can neither resolve to itself nor make personal templates land in the vendor tree. The test is scoped to the **skill directory**, not the whole package: a scan root may be any directory (tests, embeddings), so "the package" is not derivable from path depth; a target elsewhere in the package (`<pkg>/docs`) is still accepted — and is still lost on upgrade.
- **What `disabled` / `degraded` / `shared-store` mean**: "this run writes nothing and stops managing the link", **not** "the link is gone". A link created under an earlier configuration stays at `templates/local` (personal templates keep landing on the old target) until the configuration is fixed or you remove it by hand.
- **Shared stores are refused**: when the installer keeps the plugin under pnpm's `node_modules/.pnpm` (a per-project virtual store it owns and prunes on upgrade) the state is `shared-store` and **nothing is written**; a caller that still passes a symlinked path (tests, embeddings) is refused the same way. Note that `import.meta.url` realpaths the install path, so `dsh plugin add link:<checkout>` is **not** seen as `shared-store` in production — that form writes into your own checkout.
- **Observable**: the `templates:` line of `ppt_master_info` reports `linked` / `pending` / `degraded (reason)` / `disabled` / `shared-store`; the probe itself writes nothing (`unmanaged` appears only in embeddings that bypass the host loader).
- This plugin never copies, merges or deletes template files: wherever `templates.localPath` points is the single source of truth.

### Tool visibility scope (global / selected workspaces)

The three `ppt_master_*` tools are registered **globally** by default. If most of your workspaces have nothing to do with PPT, the scope keys remove them from those workspaces' tool tables **for real** — through the host's **visibility contract**, not a front-end filter. The host offers two generations and the plugin picks one per host: 0.2.2 uses **per-step `when`** (`tools.register(def, { when })`, with the host calling `tools.resolve()` on every model step), and 0.3.0 onward uses an **`include` registry** (`tools.include({ getAll(scope) })`, where the host passes the viewer on every query). Either way the effect is per step or per query, and saving the config takes effect immediately.

| Key | Value | Default |
|---|---|---|
| `scope.mode` | `global` (every workspace) / `selected` (only the listed ones) | `global` |
| `scope.workspaceIds` | array of workspace id strings | `[]` |

Under `selected`: a session's ownership is resolved by "workspace `sessionIds` membership → canonical path of the session `cwd`"; visible only when resolved **and** listed — **sessions belonging to no workspace stay invisible**. Failure policy (an explicit narrowing intent is never silently widened): registry not ready or unreadable, no `cwd`, path miss, empty list, or judgement not finished yet ⇒ invisible for that step (fail-closed), with a single `console.warn` when the registry is not ready; saving the config takes effect on the next step.

Host floor: `scope` relies on a host **visibility contract**, and both generations are supported — per-step `when` in 0.2.2 (`tools.register(def, { when })` + `tools.resolve`), and the `tools.include(registry)` + viewer-scoped `getAll(scope)` / `get(name, scope)` that replaces it from 0.3.0. If a host has neither (0.2.1 silently ignores `when`), this version declares the floor in `engines.dsh` and fails loud at load time instead of silently showing everything under `selected`.

Known limitations: only **tools** are narrowed, not the skill entry; judgement uses the session `cwd` (written by the host at creation and normally stable); a symlinked `cwd` may be invisible for the first step and visible from the next one after async canonicalisation; calling a hidden tool now fails with the host's `UNKNOWN_TOOL` (no custom denial message); ids of deleted workspaces are ignored; the `selected` flow on 0.3.0 hosts has not yet had a real-machine acceptance run (conclusions come from host contract checks); under `selected`, an unspecified viewer sees nothing, so host channels that run **without** a viewer cannot see these tools either (for example a name-checked `tools.restrict({ allow })` treats them as unknown, and duplicate-name checks defer to composition time) — that is the cost of fail-closed, not a defect; the marketplace screenshot `assets/screenshot-1-config-card.png` awaits regeneration (the card gained the scope section).

### Profile patch (the equivalent channel)

Edit the profile's `cordis.patch.yml` and append (**write every field** — a patch `config` replaces wholesale; **restart DSH afterwards**):

```yaml
- id: dsh-ppt-master-wrapper
  config:
    venv:
      enabled: true
      path: /dsh-home/.ppt-master/venv
      oldPathPolicy: keep
    scope:
      mode: selected
      workspaceIds:
        - b6ef89f7-74a6-4e4f-84eb-07581e390020
```

After a plugin upgrade adds new configuration fields, compare and complete existing patch entries (or simply re-save once on the card) — otherwise the new fields fall back to defaults.

## Restart boundaries and diagnostics

**What needs a restart**:

- Saving configuration on the card — **no** (volatile fast path; the tool side applies immediately, `venv.*` and `templates.localPath` included). The **bodies** of the two synthesized entry skills (`ppt-master-env` / `ppt-create-template`) are registration-time snapshots and do not rewrite themselves — their footnotes defer live state to `ppt_master_info` / `ppt_master_check_env`;
- Editing only `lib/client.js` — **no** (host hot-updates via stat polling, ~500 ms);
- Editing `package.json`'s `dsh.client` / `exports["./client"]` declarations, or the profile patch by hand — **yes**.

**Card missing / unavailable** — check in order: ① just edited the `package.json` declaration surface? restart DSH (most common); ② does the host Plugins page provide the `plugins.bundle.config` slot; ③ the card shows "configuration channel not connected" = host lacks the `configForms` service (optional wiring, everything else unaffected); ④ a host below 0.2.2-rc.1 (neither `tools.resolve` nor `tools.include`) refuses to load the **whole plugin** (not just the card) — upgrade the host; only a missing `dsh.client` declaration degrades to "no card, everything else works".

**Other**: a failed plugin load that takes the skill surface down with it is usually `@deepseek-ai/schemastery` resolution failure — an installed plugin resolves it by **bare import** from the profile's `node_modules` (the same path first-party plugins use), so first confirm the profile actually hoists the package; `DSH_NODE_MODULES` / `DSH_PROFILE_DIR` / `DSH_HOME` are only the fallback for `link:` development setups and are normally empty inside the host process (details in [AGENTS.md](AGENTS.md) §3). **Missing entry skill**: if the host rejects the synthetic candidate without `resourceBase`, only the entry skill is absent — the vendored skill and the tools are unaffected.

**Windows sandbox hosts: `--daemon` may be reclaimed for the preview servers (upstream #357 is closed)**: such hosts place the command in a Job Object that forbids process breakaway (DSH included), so `confirm_ui` / `svg_editor` / `spec_review` print `pid=…`, then die together with the launching command (stale lock files remain, and `--wait-only` starts another server). The workaround is to run the foreground server inside a **host background task** (no `--daemon`, `--timeout 0` to keep it alive):

```bash
python <skill>/scripts/confirm_ui/server.py <project> --timeout 0
```

The page, `--wait-only` and `--shutdown` keep working as usual. Upstream [#357](https://github.com/hugohe3/ppt-master/issues/357) was closed on 2026-11-20; since v6.10.1 `--daemon` falls back only on `ERROR_ACCESS_DENIED` and prints a warning suggesting a host-managed background task with the foreground server. On Job Object hosts that forbid breakaway it can still be reclaimed; the vendor tree is byte-identical, so this repository cannot patch it in place.

## Syncing a new upstream release

```bash
node scripts/sync-upstream.mjs [options]
```

| Option | Meaning |
|---|---|
| `--ref <tag\|branch\|commit>` | Upstream ref (default: latest semver release tag) |
| `--repo <url>` | Upstream repository URL (default `https://github.com/hugohe3/ppt-master.git`) |
| `--refresh` | Ignore the `.upstream/` cache and re-download |
| `--confirm-structural` | Structural changes confirmed by a human; force the automatic path |
| `--skip-guard` | Skip running `attribution_guard.py` (must combine with `--no-push` or `--dry-run`) |
| `--no-push` | Local commit + tag only, no push |
| `--dry-run` | Print what would happen |

Flow: resolve the latest tag → download (or reuse cache) → integrity gate → structural-change detection → automatic path: verification precedes replacement → replace `skills/` → bump the version (auto-rewriting the `lib/client.js` version constants) → commit + tag `v<version>` → push. **Structural changes 🔴** (skill dirs added/removed, renamed, `metadata.version` missing …) stop the run with a report (exit code 2, written to `sync-report.txt` at the repo root); assess manually and re-run with `--confirm-structural`.

**Push credentials**: set `DSH_PPT_GITLAB_PAT` (GitLab mirror) or configure a git credential helper; if missing, the push step fails with exit code 6 and prints guidance.

**Versioning**: `package.json` mirrors the upstream version (e.g. `6.7.1`); wrapper-only changes append an `-rN` suffix.

Exit codes: `0` ok/up-to-date · `1` usage · `2` structural change awaiting a human · `3` integrity gate · `4` verification · `5` network/source · `6` push/tag conflict · `7` missing toolchain.

## Repository layout

```
dsh-ppt-master-wrapper/
├── package.json / cordis.patch.yml   # DSH plugin manifest & bundle-layer patch
├── index.js                          # plugin entry
├── lib/                              # client half / tools / venv / skill provider / scope
├── skills/ppt-master/                # ★ upstream vendor tree (byte-for-byte)
├── scripts/                          # sync-upstream / verify-plugin / check-dsh-compat
├── tests/                            # full node:test suite (811 cases)
├── docs/superpowers/                 # design & plan documents (development history)
├── .github/                          # CI and issue/PR templates
└── README / AGENTS.md / CONTRIBUTING.md / NOTICE / LICENSE
```

## Development flow (GitHub Flow)

`main` is protected — **no direct pushes**. Every change goes **Issue → branch → PR → squash merge**; commit messages use conventional prefixes. Details in [CONTRIBUTING.md](CONTRIBUTING.md); agent-facing mechanism notes, the test map and version bookkeeping live in [AGENTS.md](AGENTS.md).

## Local verification (development)

```bash
node scripts/check-dsh-compat.mjs     # contract check: spec §7.7 six (+⑦) design-precondition probes
node --test tests/*.test.mjs          # full suite (811/809 CI-equivalent, 2 declared skips; a real-SDK machine adds 11 environment failures, signature in AGENTS §4; with `~/.ppt-master/.env` present, one more — `envFileExists`)
node scripts/verify-plugin.mjs --upstream .upstream/refs/tags/<ref>@<sha>   # integrity check (needs the cache dir)
```

Machines without the host SDK (CI included): build the default stub tree with `node tests/helpers/stub-sdk.mjs .ci-stub`, then run the first two commands with `DSH_NODE_MODULES=$PWD/.ci-stub/node_modules` (expected: 811/809/2 skipped — skips are declared explicitly); mechanisms and red-light signatures in [AGENTS.md](AGENTS.md) §4, CI in `.github/workflows/ci.yml`.

## Version history

| Version (tag) | Notes |
|---|---|
| `v8.0.0` | Upstream sync (rule ①): vendor tree byte-identical to v8.0.0 (`refs/tags/v8.0.0@d643acb3e500deafd46ad53f05a6b540fc96c725`, a lightweight tag pointing straight at the commit); `lib/client.js` constants and `package.json.version` move to `8.0.0`. **Two structural changes** confirmed by hand: `scripts/` gains top-level `delivery_artifacts.py` / `svg_slide.py` / `typography_summary.py`, and `references/` deletes `ai-image-comparison` (55 files) and `image-palettes` (15 files). A nested deletion also retires `scripts/confirm_ui/static/style_previews/` (18 files). The skill surface adds 26 files, removes 88 and modifies 166 (`+20569/−11886`); the vendor tree is now 13163 files. `requirements.txt` is **unchanged verbatim** ⇒ `DIST_TO_IMPORT` stays 19/19 and no venv rebuild is needed; there is no new third-party import or dependency (the newly imported `numpy` / `PIL` / `pptx` / `pathops` are all already listed), and the Python floor stays 3.10. `SKILL.md` changes 6 lines (+6/−5: version bump, Quick Mode / Guided Mode wording, `svg_slide.py` and the presets wording in the shapes list, `generation_mode` removed from the mode table, Serial execution wording, a seventh rule on Source authority); the step-2 guard command is unchanged, and `attribution_guard.py` plus the `templates/local/` convention are unchanged. Upstream highlights: Quick Mode as the default one-pass flow (standalone planning artifacts retired), Guided Mode redesigned as constraint-first (unspecified dimensions default to Unrestricted, Confirm UI redesigned, `generation_mode` retired), `svg_slide.py` compact Python slide composition with automatic `theme1.xml` derivation, one-command `project_manager.py quick-verify`, two-phase delivery via `svg_to_pptx.py --draft`/`--publish-draft`, the `inspect-reference` one-off reference PPTX workflow, automatic image staging, an expanded `prompt_audit`, and 88 gallery/preview assets retired within the vendor tree (upstream removed 106 in total; the other 18 sit under `docs/assets/` and are not vendored). Tests remain 811/809 (CI form 811/809/0/2) |
| `v8.0.1` | Upstream sync (rule ①): vendor tree byte-identical to v8.0.1 (`refs/tags/v8.0.1@9b53ddce7a1ddbe30048522488bb605718b216f2`, a lightweight tag); `lib/client.js` constants and `package.json.version` move to `8.0.1`. **No structural change**; the skill surface adds 54 files, removes none and modifies 108 (`+11022/−1498`), the additions including 18 restored `scripts/confirm_ui/static/style_previews/*.svg` (deleted in v8.0.0, restored byte-identical to v7.4.0), 20 `scripts/confirm_ui/static/rendering_previews/*.webp` (about 1.5 MB), 3 `svg_quality/` modules (`line_geometry.py` / `panel_spacing.py` / `text_containers.py`), 5 `visualization_layout/` chart modules (`advanced_charts.py` / `comparison_charts.py` / `flow_charts.py` / `radar.py` / `treemap.py`) and 8 upstream tests; the vendor tree is now 13217 files. `requirements.txt` is **unchanged verbatim** ⇒ `DIST_TO_IMPORT` stays 19/19 and no venv rebuild is needed; there is no new third-party import, and the Python floor stays 3.10. `SKILL.md` only bumps `metadata.version` (the step-2 guard command is untouched), and `attribution_guard.py`, `workflows/routing.md`, `workflows/create-template.md` plus the `templates/local/` convention are unchanged. Upstream highlights: restored default typography and spacing baselines (1280×720 five-role scale, CJK/Latin font pairings, contrast floor), modular slide scripts for ≥6-slide decks (`deck_common.py` + `slides_01_05.py`…), eight new layout and visual-craft checkers (`text_container_overflow` / `crowded_sibling_panels` / `near_axis_slanted_line` / `rule_crosses_text` / `cjk_orphan_wrap` / `deck_table_overuse` / `deck_flat_visual_craft` / `opaque_pattern_occludes_background`), `svg_slide.py` API expansion with 22 built-in chart types, restored Confirm UI preset catalogs (43 presets + 38 previews), and native export fidelity fixes (`.svg` embedding with PNG fallback, ChartEx series names, formulas/animations/paths). Tests remain 811/809 (CI form 811/809/0/2) |
| `v8.0.2` | Upstream sync (rule ①): vendor tree byte-identical to v8.0.2 (`refs/tags/v8.0.2@55c6df11c0f2655093904960d2f6692027ae124f`, annotated tag `da087273812b67fdc2ad29c1b4e20533c11904aa`); `lib/client.js` constants and `package.json.version` move to `8.0.2`. **No structural change**; the skill surface adds 1 file, removes none and modifies 28 (`+1333/−309`), adding `scripts/svg_quality/vertical_alignment.py` (`dangling_accent_bar` / `top_heavy_box_content` non-blocking warnings); the vendor tree is now 13218 files. `requirements.txt` is **unchanged verbatim** ⇒ `DIST_TO_IMPORT` stays 19/19 and no venv rebuild is needed; there is no new third-party import, and the Python floor stays 3.10. `SKILL.md` only bumps `metadata.version` (the step-2 guard command is untouched), and `attribution_guard.py`, `workflows/create-template.md` plus the `templates/local/` convention are unchanged; `workflows/routing.md` changes one line (Guided Mode Stage 2 wording). Upstream highlights: Quick Mode plans an internal `design_spec` before P01 (never on disk), resident capability menus (`preset-shape-vocabulary.md` / `chart-vocabulary.md` / `table-vocabulary.md` / `icons/README.md`), per-slide Python modules for ≥6-slide decks (`slide_01.py`…`slide_NN.py` plus a thin `build_slides.py`), unified typography scales (`text` 16–20/18 px, `balanced` 18–22/20 px, `presentation` 24–28/26 px) with the body-only blocking `readability_body_too_small`, optical vertical centering via `valign` / `box_h` in `svg_slide.py`, and two new layout-balance warnings. Tests remain 811/809 (CI form 811/809/0/2) |
| `v8.1.0` | Upstream sync (rule ①): vendor tree byte-identical to v8.1.0 (`refs/tags/v8.1.0@11f13e3fc85c9367130f9bb0d48e72d5509a1a02`, a lightweight tag); `lib/client.js` constants and `package.json.version` move to `8.1.0`. **Three structural changes** confirmed by hand (all additions): `scripts/` gains top-level `composition_recall.py` / `layout_bank.py` / `photo_layout.py` / `photo_layout_demo.py`, `templates/` gains `compositions/`, and `references/` gains `visual-intent.md`. The skill surface adds 13 files, removes none and modifies 36 (`+8257/−196`); the vendor tree is now 13231 files. `requirements.txt` is **unchanged verbatim** ⇒ `DIST_TO_IMPORT` stays 19/19 and no venv rebuild is needed; there is no new third-party import (the new modules are standard library only), and the Python floor stays 3.10. `SKILL.md` only bumps `metadata.version` (the step-2 guard command is untouched), and `attribution_guard.py`, `workflows/routing.md`, `workflows/create-template.md` plus the `templates/local/` convention are unchanged. Upstream highlights: the `visual-intent.md` visual planning contract, a built-in 753-page composition study library (540 business + 213 creative) with `Slide.study()` / `study.photos()`, `layout_bank.py learn` from PPTX (low-value page filtering, atomic writes, source protection), `photo_layout.py` with `g.photos()` / `s.photo_groups()` offering 13 multi-photo geometries (strip/fan/bow/wave/slant/fold/seam/focus/steps/album/gallery/poster/mosaic) and `keep=`/`avoid=` subject protection, `g.photo_view()` with `view.detail()` / `view.variant()`, native DrawingML picture effects (camera 62 presets, bevel, reflection, shadow, inner_shadow, soft_edge, luminance modifiers) and arched titles via `warp`, the `unpreviewed_effects` receipt in `quick-verify`, multilingual font pairings, and occlusion checks in `image_occlusion.py` plus stronger PDF delivery verification. Tests remain 811/809 (CI form 811/809/0/2) |
| `v8.2.0` | Upstream sync (rule ①): vendor tree byte-identical to v8.2.0 (`refs/tags/v8.2.0@bd7643d51b0cdfdc5e9e66297d5b896ce3b6b0dd`, a lightweight tag); `lib/client.js` constants and `package.json.version` move to `8.2.0`. **Two structural changes** confirmed by hand: `scripts/` gains top-level `pptx_patterns.py`, and `workflows/` removes `edit-native-pptx.md` (moved to `workflows/profiles/edit-native-pptx.md`). The skill surface adds 13 files, removes 1 and modifies 118 (`+11318/−2209`); the vendor tree is now 13243 files. `requirements.txt` is **unchanged verbatim** ⇒ `DIST_TO_IMPORT` stays 19/19 and no venv rebuild is needed; there is no new third-party import (`pptx_patterns.py` uses only `math` / `xml.etree` / `svg_draft`), and the Python floor stays 3.10. `SKILL.md` only bumps `metadata.version` (the step-2 guard command is untouched), and `attribution_guard.py`, `workflows/create-template.md` plus the `templates/local/` convention are unchanged; `workflows/routing.md` now names two top-level routes plus profiles (`edit-native-pptx` becomes a Quick-first profile). Upstream highlights: streamlined two-route top level, the grant defense template, editorial restraint and anti-boxification, the Quick Mode structured-template safeguard, PPTX-to-SVG roundtrip fidelity (3D pictures, text paint and glow, all 54 DrawingML patterns, shadows, dashes, animations, `clrMapOvr`), OMML math import with `\xleftrightarrow`, `svg_slide.py` ergonomics (`Slide(bg=None)`, `preset(adjust=...)`, `Group.text(italic=...)`, `Group.boolean(filter=...)`), text reflow and multilingual width calibration, native chart/table fidelity, layout and geometry checks, and hardened delivery verification in `pptx_delivery_check.py` (Arabic RTL PDF, ODP, `quick-verify` truncation flags). Tests remain 811/809 (CI form 811/809/0/2) |

> Versioning: the `base` mirrors upstream releases; wrapper revisions append `-rN`. This table keeps only the **5 most recent tags** (in release order); the full history lives in [AGENTS.md](AGENTS.md) §5 and this repository's Releases.

## Acknowledgements and licence

- Upstream project: [hugohe3/ppt-master](https://github.com/hugohe3/ppt-master) (MIT, © 2025-2026 Hugo He) — every capability of this wrapper comes from the upstream skill set; many thanks to the author.
- **Dual LICENSE attribution**: the root [`LICENSE`](LICENSE) is this project's own MIT licence; the vendored `skills/ppt-master/LICENSE` is the **upstream original, preserved byte-for-byte** (guarded by the integrity gate — do not modify). The full upstream copyright notice is in [`NOTICE`](NOTICE); the vendored `SPONSORS*.md` files are preserved likewise — consider sponsoring the original author.

MIT, see [LICENSE](LICENSE).
