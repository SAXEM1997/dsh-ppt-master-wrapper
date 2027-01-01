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
| **DeepSeek Harness** | Host runtime | The plugin needs **DSH ≥ 0.2.2-rc.1** (`engines.dsh` plus a load-time capability gate): 0.2.2 uses per-step `when`, 0.3.0 and later use `tools.include` + `getAll(scope)`, and both generations are adapted automatically. Since 0.4.0, workspace paths are resolved through `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)` (`Workspace.path` was removed) and `scope` is adapted accordingly. Older hosts refuse to load the **whole plugin** (all three tools and the vendored skill), because scoping would stop working silently; stay on `v6.9.0-r2` if you must run 0.2.1 — the last release that does not rely on a host visibility contract |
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

Host floor: `scope` relies on a host **visibility contract**, and both generations are supported — per-step `when` in 0.2.2 (`tools.register(def, { when })` + `tools.resolve`), and the `tools.include(registry)` + viewer-scoped `getAll(scope)` / `get(name, scope)` that replaces it from 0.3.0. If a host has neither (0.2.1 silently ignores `when`), this version declares the floor in `engines.dsh` and fails loud at load time instead of silently showing everything under `selected`. Since 0.4.0, `Workspace.path` is gone (workspaces hold a `defaultEnvironmentId`), so the path is derived via `workspaceRegistry.environments.mainDirectory(id)`; 0.3.x entities still carry `path` directly.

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
├── tests/                            # full node:test suite (815 cases)
├── docs/superpowers/                 # design & plan documents (development history)
├── .github/                          # CI and issue/PR templates
└── README / AGENTS.md / CONTRIBUTING.md / NOTICE / LICENSE
```

## Development flow (GitHub Flow)

`main` is protected — **no direct pushes**. Every change goes **Issue → branch → PR → squash merge**; commit messages use conventional prefixes. Details in [CONTRIBUTING.md](CONTRIBUTING.md); agent-facing mechanism notes, the test map and version bookkeeping live in [AGENTS.md](AGENTS.md).

## Local verification (development)

```bash
node scripts/check-dsh-compat.mjs     # contract check: spec §7.7 six (+⑦) design-precondition probes
node --test tests/*.test.mjs          # full suite (815/813 CI-equivalent, 2 declared skips; a real-SDK machine adds 11 environment failures, signature in AGENTS §4; with `~/.ppt-master/.env` present, one more — `envFileExists`)
node scripts/verify-plugin.mjs --upstream .upstream/refs/tags/<ref>@<sha>   # integrity check (needs the cache dir)
```

Machines without the host SDK (CI included): build the default stub tree with `node tests/helpers/stub-sdk.mjs .ci-stub`, then run the first two commands with `DSH_NODE_MODULES=$PWD/.ci-stub/node_modules` (expected: 815/813, 2 skipped — skips are declared explicitly); mechanisms and red-light signatures in [AGENTS.md](AGENTS.md) §4, CI in `.github/workflows/ci.yml`.

## Version history

| Version (tag) | Notes |
|---|---|
| `v8.4.0-r1` | Documentation revision (#160, **no runtime behaviour change**): corrects two inaccurate statements in the `v8.4.0` artifacts — the bilingual README and `AGENTS` version row described the expanded cover/section contour pool as a "142 cover/section contour pool" (now lists the seven newly added contour IDs per the upstream release: `C014` / `B450` / `B506` / `B527` / `C022` / `C063` / `B201`), and the local verification note in both READMEs plus the PR template still carried the 811/809 test baseline (now 815/813); the plugin code, the vendor tree is now 13266 files (unchanged) and the dependency declaration are identical to `8.4.0`; the skill surface adds 0 files, removes none; the upgrade only aligns the README inside the npm package with the repository. Tests stay 815/813 (CI-equivalent 815/813/0/2) |
| `v8.4.1` | Upstream sync (rule ①): vendor tree byte-identical to v8.4.1 (`refs/tags/v8.4.1@d30c0e26ee7ed401d98bbecef55eb79b927a72f3`, a lightweight tag); `lib/client.js` constants and `package.json.version` linked to `8.4.1`; the wrapper `v8.4.0-r1` revision resets under rule ①. Structural change **1 item** confirmed: `scripts/` gains top-level `preflight.py`. The skill surface adds 6 files, removes none, 46 modified (`+3718/−291`); the vendor tree is now 13272 files. The non-comment lines of `requirements.txt` are unchanged verbatim (comments only) ⇒ `DIST_TO_IMPORT` 19/19 still holds and no virtualenv rebuild is needed; the only new third-party import is `packaging` (lazily imported by `preflight.py` with an ImportError fallback to a built-in PEP 440 comparison); `lxml` is a transitive dependency of `python-pptx`, not newly introduced; the Python floor stays 3.10. `SKILL.md` changes `+6/−3`: a new "Reference — not a constraint" sentence, a new step-4 mandatory `preflight.py` dependency gate (old step 4 becomes step 5) and a non-public-URL handling sentence in step 7; the step-2 guard command `python3 "${SKILL_DIR}/scripts/attribution_guard.py"` is unchanged; `attribution_guard.py`, `workflows/create-template.md` and the `templates/local/` convention are unchanged; `workflows/routing.md` changes 2 lines. Upstream highlights: tiered `preflight.py` startup dependency gate (`--profile`/`--require`, interpreter-path preservation, real version/API probes, Windows quoting fixes), Live Preview and local UI hardening (auto-start before P01, route-revision gates, loopback proxy bypass, PID lock recovery), HTML/web intake and image-validation security (non-public targets, WeChat anti-bot false positives, bounded streams, XML ENTITY guards), default composition-recall sampling raised from 3 to 9 (3×3), role-tiered reusable canvas grounds and transparent spot-illustration sheets, composite backdrop contrast verification (`svg_quality/backdrop_contrast.py`), automatic provenance for AI-generated and sliced assets (`images/image_sources.json`). Tests stay 815/813 (CI-equivalent 815/813/0/2) |
| `v8.5.0` | Upstream sync (rule ①): vendor tree byte-identical to v8.5.0 (`refs/tags/v8.5.0@9da5fb9e16524010dd74be36a1b4dd0eccc662ea`, a lightweight tag); `lib/client.js` constants and `package.json.version` linked to `8.5.0`. Structural change **1 item** confirmed: `references/` gains the top-level file `surface-archetypes.md`. The skill surface adds 4 files, removes none, 73 modified (`+4770/−746`); the vendor tree is now 13276 files. The non-comment lines of `requirements.txt` are unchanged verbatim (comments only) ⇒ `DIST_TO_IMPORT` 19/19 still holds and no virtualenv rebuild is needed; there is no new third-party import (the new modules use only the standard library plus the existing `PIL` / `contact_sheet` / `pptx_delivery.pdf` / `preflight`); the Python floor stays 3.10. `SKILL.md` changes `+2/−2` (`metadata.version`; step-4 preflight adds `--require pdf-reference` and a `--source` usage note), with step numbering and the step-2 guard command unchanged; `attribution_guard.py` and the `templates/local/` convention are unchanged; `workflows/routing.md` changes `+8/−5` (visual references extended to PDF/static images, `inspect-reference` defaults to full-deck scanning with paginated 4×4 contact sheets, new Reference inspection section); `workflows/create-template.md` changes `+3/−3` (boundaries now point to `routing.md` §4 and visual PDFs go through `inspect-reference`). `preflight.py` gains a `pdf-reference` capability (requires PyMuPDF, with a Poppler `pdfinfo`+`pdftoppm` fallback when absent); verified on the local venv: `--profile quick` / `--profile quick --require pdf-reference` / `--all` all OK. Upstream highlights: a 25-preset multi-surface canvas system (presentation/print/social/cover/ultra-wide/standee/card/e-commerce, with preset margins and safe zones, alias normalisation, Confirm UI catalog and validation), `surface-archetypes.md` with viewing-distance typography norms (non-slide surfaces default to static: notes/animation off), a surface-aware quality checker, `inspect-reference` extended to PDF/static images with full-deck default scanning and paginated 4×4 contact sheets, transition-only default for dense decks, Beautify VI colour anchoring, ChartEx waterfall and `svg_to_pptx` structured placeholder slot-width fixes, `pdf_to_md` table reconstruction and orientation-aware image search dimension floors. Tests stay 815/813 (CI-equivalent 815/813/0/2) |
| `v8.5.2` | Upstream sync (rule ①): vendor tree byte-identical to v8.5.2 (`refs/tags/v8.5.2@a75f83209f125be8fc57b213def55fb6bdff04d0`, a lightweight tag); `lib/client.js` constants and `package.json.version` linked to `8.5.2`; covers both upstream v8.5.1 and v8.5.2. Structural change **0 items** (automatic path). The skill surface adds 3 files, removes none, 60 modified (`+2554/−862`); all three additions are upstream tests (`test_pptx_clone_jumps.py` / `test_pptx_image_cache.py` / `test_roundtrip_slide_parts.py`); the vendor tree is now 13279 files. `requirements.txt`, `attribution_guard.py`, `preflight.py`, `workflows/routing.md` and `workflows/create-template.md` are unchanged; `SKILL.md` only bumps `metadata.version` (1 line), with the step-2 guard and step-4 preflight commands untouched; there is no new third-party import (the set of 36 third-party modules is unchanged); the Python floor stays 3.10 and no virtualenv rebuild is needed. Upstream highlights: v8.5.1 — per-export media optimisation cache (up to ~5.9× faster native export on image-reuse decks with byte-identical media/XML), fast lossless 150 DPI preview PNGs (Poppler PPM + Pillow `compress_level=1`, up to ~8× with pixel-identical RGB, PyMuPDF fallback without Poppler), project-scoped backdrop contrast cache and advisory grouping, post-publish cleanup of disposable draft staging (`validation/` footprints cut by ~94–95%), three-state animation semantics with on-demand ODP, transposed slice-grid diagnostics, Wikimedia rate-limit error classification, `svg_slide.py describe study` reflection, aesthetic-fit self-checks for canvas grounds and spot-illustration sheets plus Quick Mode clarity; v8.5.2 — Python 3.10–3.13 compatibility fixes (`svg_quality/checker.py` missing `Optional` import, fixing an import-time `NameError` on Python 3.11 in v8.5.0; `slide_to_svg.py` missing `Any`; new `typing.get_type_hints()` regression tests), relationship-ordered OOXML slide part resolution from `presentation.xml` (`parse_slide_refs` / `PptxStructureContext.slide_refs`, covering preserve export, hyperlinks, notes, transitions, animations, delivery and OPC validation, fixing crashes on non-consecutive filenames and silent wrong-slide corruption on reordered names), slide-jump hyperlink remapping before cloning private slide dependencies in page-plan cloning, and SmartArt part resolution from original ZIP relationships in `ppt_to_md.py`. Tests stay 815/813 (CI-equivalent 815/813/0/2) |
| `v8.6.0` | Upstream sync (rule ①): vendor tree byte-identical to v8.6.0 (`refs/tags/v8.6.0@10418bdd618ac3258cf21e7986b2564490aec17e`, a lightweight tag); `lib/client.js` constants and `package.json.version` linked to `8.6.0`. Wrapper adaptation: `DIST_TO_IMPORT` gains `fonttools: 'fontTools'` (coverage 19/19 → 20/20). Structural changes **2 items** confirmed: `scripts/` gains top-level `font_assets.py` / `font_catalog.json` / `font_resolver.py` / `font_subsetting.py`; `references/` gains top-level `typography.md`. The skill surface adds 17 files, removes none, 105 modified (`+17027/−1032`); the new files also include 12 upstream tests, and the vendor tree is now 13296 files. `requirements.txt` gains two `fonttools` lines (with `python_version` markers; 20 distributions after de-duplication) ⇒ the local venv already has `fontTools 4.69.1`, so no rebuild is needed; re-run `ppt_master_setup_deps` after upgrading to install it. `SKILL.md` only bumps `metadata.version`, the step-2 guard command is unchanged; `attribution_guard.py`, `workflows/routing.md`, `workflows/create-template.md` and the `templates/local/` convention are unchanged; the only new third-party import is `fontTools` (lazy, in `font_subsetting.py`); the Python floor stays 3.10. Upstream highlights: an 18-family / 23-source curated OFL-1.1 open font catalog (5-tier availability, no silent downgrade to Microsoft YaHei), automatic PowerPoint EOT v2.1 subset embedding (`--font-embed subset` default, plus `editable`/`full`/`none`), cross-platform user-level font install via `font_assets.py install/uninstall/sync`, preflight `font-embed` / `fonts` capabilities with a curated-font readiness probe (quick only WARNs; `--require fonts` BLOCKS when missing), `references/typography.md` and HarfBuzz metrics calibration; UTF-32 BOM decoding, HTML `data:` URI parsing, XML/image-backend hardening. The font cache `~/.cache/ppt-master/fonts` (overridable via `PPT_MASTER_FONT_CACHE_DIR`, must stay outside Git repositories) and the user font directory live outside the workspace, so installation may be denied under the DSH `workspace-write` sandbox; set `PPT_MASTER_FONT_OFFLINE=1` for offline use. Tests stay 815/813 (CI-equivalent 815/813/0/2) |

> Versioning: the `base` mirrors upstream releases; wrapper revisions append `-rN`. This table keeps only the **5 most recent tags** (in release order); the full history lives in [AGENTS.md](AGENTS.md) §5 and this repository's Releases.

## Acknowledgements and licence

- Upstream project: [hugohe3/ppt-master](https://github.com/hugohe3/ppt-master) (MIT, © 2025-2026 Hugo He) — every capability of this wrapper comes from the upstream skill set; many thanks to the author.
- **Dual LICENSE attribution**: the root [`LICENSE`](LICENSE) is this project's own MIT licence; the vendored `skills/ppt-master/LICENSE` is the **upstream original, preserved byte-for-byte** (guarded by the integrity gate — do not modify). The full upstream copyright notice is in [`NOTICE`](NOTICE); the vendored `SPONSORS*.md` files are preserved likewise — consider sponsoring the original author.

MIT, see [LICENSE](LICENSE).
