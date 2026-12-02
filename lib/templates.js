/**
 * Personal template library (`templates/local`) kept outside the package.
 *
 * Upstream defines the personal library at
 * `skills/ppt-master/templates/local/<kind_dir>/` and promises it survives
 * repository updates (`update_repo.py`), but a plugin update replaces the whole
 * installed package — so anything the user put there is lost. This module makes
 * that directory a **link** to a location the user owns (default
 * `~/.ppt-master/templates/local`), maintained at `apply` time and re-pointed when
 * the configuration changes.
 *
 * Contract (issue #94):
 * - `apply` without a `templates` config reports `unmanaged` and performs **zero**
 *   filesystem writes — a checkout used for tests/CI must not grow a link that the
 *   prepack sentinel would then refuse.
 * - Decisions run in one fixed order: shared-store guard → `disabled` (no upstream
 *   templates directory, or a target that is, contains, or sits inside the skill
 *   directory — pointing the path back into the skill is the documented way to turn
 *   the feature off, and a link into a directory that contains itself would loop) →
 *   invalid path (`degraded/invalid-path`) → a target that exists but is not a
 *   directory (`degraded/not-a-directory`) → already the right link
 *   (`linked`/`unchanged`) → stage the link beside the placeholder, clear the
 *   placeholder, rename the staged link into place → a non-empty directory or a file
 *   in the way (`degraded/not-empty`) → any filesystem error (`degraded/fs-error`).
 *   The guard is scoped to the **skill** directory, not the package: a scan root may
 *   be any directory (tests, embeddings), so "the package" is not derivable from
 *   path depth. A target elsewhere in the package (`<pkg>/docs`) is therefore
 *   allowed — it is the user's call, and the intro above says the package is
 *   replaced on upgrade.
 * - Removals are single entries (`unlink` then `rmdir`, never recursive): one apply
 *   removes at most the staged link and the placeholder it replaces. A non-empty real
 *   directory is never deleted or moved; the staging entry is ours and is only ever a
 *   link (or an empty directory), so removal there refuses anything else.
 * - An installed pnpm package lives in `node_modules/.pnpm/` (a per-project virtual
 *   store the installer owns and prunes); a `link:` checkout reaches this module
 *   through a symlinked package directory. Both mean writes land in a tree we do
 *   not own: refuse with `shared-store` and write nothing.
 *
 * @module
 */

import {
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { expandHomePath } from './venv.js';

/** Defaults for the `templates` config block; kept verbatim with `Config`'s defaults. */
export const TEMPLATES_DEFAULTS = { localPath: '~/.ppt-master/templates/local' };

/** Directory name of the skill whose `templates/local` is externalized. */
const SKILL_DIR_NAME = 'ppt-master';

/** Relative path from the skill directory to the personal library. */
const LOCAL_REL = join('templates', 'local');

/**
 * Suffix of the transient link staged beside the library.
 *
 * The swap must be a same-directory rename, so the staged entry lives in the vendor
 * tree for two syscalls. A crash can leave it behind, which is why `verify-plugin`
 * and `sync-upstream` ignore this name (they must not read it as upstream drift).
 */
export const STAGED_LINK_SUFFIX = '.ppt-master-wrapper-tmp';

/** pnpm's per-project virtual store: a package resolved inside it belongs to the installer. */
const PNPM_STORE_SEGMENT = /[\\/]node_modules[\\/]\.pnpm[\\/]/;

/**
 * The skill directory the link lives in.
 *
 * Derived from the scan root rather than from a frontmatter scan: the packaged
 * layout is `<root>/ppt-master`, and a renamed skill simply reports `disabled`
 * instead of silently linking into an unrelated directory.
 *
 * @param {string} skillRoot Directory holding skill directories.
 * @returns {string}
 */
export function templatesSkillDir(skillRoot) {
  return join(skillRoot, SKILL_DIR_NAME);
}

/**
 * The packaged link position: `<skillDir>/templates/local`.
 *
 * Exported so the warning text and the link maintenance name the same directory
 * instead of each re-deriving it.
 *
 * @param {string} skillDir The `ppt-master` skill directory.
 * @returns {string}
 */
export function templatesLocalDir(skillDir) {
  return join(skillDir, LOCAL_REL);
}

/**
 * De-reference a volatile config leaf, falling back to the module default when the
 * leaf is absent.
 *
 * Mirrors `lib/venv.js`'s snapshot rule: an absent leaf takes the default, while a
 * present-but-wrong-typed value flows through unchanged so the resolver can report
 * it as invalid instead of hiding it.
 *
 * @param {*} raw Volatile reference object or plain value.
 * @param {*} fallback
 * @returns {*}
 */
function dereferenceLeaf(raw, fallback) {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw === 'object' && typeof raw.get === 'function') {
    // A throwing getter is **not** folded into the default: the default is a promise
    // about an absent leaf, not about an unreadable one. (`lib/venv.js`'s helper also
    // propagates — it just leaves the catch to its callers; here the snapshot below
    // owns it so the reported state is `degraded/invalid-path`, not a silent default.)
    const value = raw.get();
    return value === undefined ? fallback : value;
  }
  return raw;
}

/**
 * Snapshot the `templates` config block into a plain object.
 *
 * `undefined`/`null` stays `undefined`: that is "the host passed no templates
 * config" (tests, embeddings), which must not be confused with "configured with the
 * defaults" — only the latter may touch the filesystem.
 *
 * @param {*} raw Volatile reference bag or plain object.
 * @returns {{ localPath: * }|undefined}
 */
export function snapshotTemplatesConfig(raw) {
  if (raw === undefined || raw === null) return undefined;
  try {
    return { localPath: dereferenceLeaf(raw.localPath, TEMPLATES_DEFAULTS.localPath) };
  } catch {
    // A leaf that cannot be read is reported as "no usable value" (⇒ degraded/invalid-path,
    // zero writes) rather than silently substituting the default path — the default is a
    // promise about an absent leaf, not about an unreadable one.
    return { localPath: undefined };
  }
}

/** Case- and separator-insensitive comparison, matching the platform's rules. */
function samePath(left, right) {
  if (process.platform === 'win32') {
    return left.replaceAll('/', '\\').toLowerCase() === right.replaceAll('/', '\\').toLowerCase();
  }
  return left === right;
}

/**
 * Whether `entryPath` is itself a link (symlink, or a Windows junction).
 *
 * A junction is reported as a plain directory by `lstat`, so identity is decided by
 * comparing the fully-resolved path with "the resolved parent plus this entry's own
 * name" — the last-segment rule. Resolving the parent first keeps ancestor aliases
 * (`/var` → `/private/var`) from masquerading as a link.
 */
function isLinkEntry(entryPath, stat) {
  if (stat.isSymbolicLink()) return true;
  if (!stat.isDirectory()) return false;
  try {
    const parentReal = realpathSync.native(dirname(entryPath));
    const selfIfPlain = join(parentReal, basename(entryPath));
    return !samePath(realpathSync.native(entryPath), selfIfPlain);
  } catch {
    // Unreadable realpath: treat as a plain directory (the caller's emptiness check
    // then decides, and any error surfaces as `fs-error`).
    return false;
  }
}

/**
 * Classify the entry at `entryPath`.
 *
 * @returns {'missing'|'link'|'dir'|'other'}
 */
function classifyEntry(entryPath) {
  let stat;
  try {
    stat = lstatSync(entryPath);
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return 'missing';
    throw error;
  }
  if (isLinkEntry(entryPath, stat)) return 'link';
  return stat.isDirectory() ? 'dir' : 'other';
}

/** Whether the entry exists and is a directory (links included). */
/**
 * Whether `targetPath` exists and is not a directory (a regular file, socket, …).
 *
 * `stat` follows links, so a link to a directory is a directory; a dangling link or a
 * missing path reports `false` and is handled by the create path.
 */
function isNonDirectory(targetPath) {
  try {
    return !statSync(targetPath).isDirectory();
  } catch {
    return false;
  }
}

function isDirectory(dirPath) {
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Whether `targetPath` and `entryPath` resolve to the same directory.
 *
 * Both sides are fully resolved, so a configured path that is itself a link still
 * compares equal to the link pointing at it.
 */
function sameDirectory(entryPath, targetPath) {
  try {
    return samePath(realpathSync.native(entryPath), realpathSync.native(targetPath));
  } catch {
    return false;
  }
}

/**
 * Whether the package tree lives in a shared store.
 *
 * pnpm's isolated layout links `<profile>/node_modules/<pkg>` into
 * `node_modules/.pnpm/...`: writing a link inside that tree would modify a copy the
 * installer owns (and prunes on upgrade), so the feature refuses instead.
 *
 * Two signals, because either one alone misses the production case:
 * - the last-segment rule (resolve the parent, re-append the entry name) catches a
 *   path that still carries the link, i.e. `link:` development checkouts;
 * - a `node_modules/.pnpm/` segment in the resolved path catches an **installed**
 *   plugin — `import.meta.url` (and therefore the packaged root) is already the
 *   store realpath, so no ancestor is a link by the time this module sees it.
 */
function isSharedStore(skillDir) {
  if (typeof skillDir !== 'string' || skillDir === '') return false;
  const packageRoot = dirname(dirname(skillDir));
  for (const candidate of [skillDir, packageRoot]) {
    if (PNPM_STORE_SEGMENT.test(candidate)) return true;
    let stat;
    try {
      stat = lstatSync(candidate);
    } catch {
      continue;
    }
    if (isLinkEntry(candidate, stat)) return true;
  }
  return false;
}

/**
 * Whether one absolute path is the other or lives inside it (segment-aware).
 *
 * Used for the "point it back into the skill to turn the feature off" contract: a
 * target that is, contains, or sits inside the skill directory would make the link
 * point at itself (or at its own ancestor), so it is treated as "off" instead of
 * creating a cycle or writing into the vendor tree.
 *
 * @param {string} candidate absolute path to test.
 * @param {string} container absolute path that may contain it.
 * @param {NodeJS.Platform} [platform] separator/case rules; a seam so the Windows
 *   branch is testable on Linux, not a public option.
 * @returns {boolean}
 */
export function isSameOrInside(candidate, container, platform = process.platform) {
  const normalize = (value) => {
    // Windows separators must be unified *before* the prefix test: `join()` emits
    // `\\` there, so a `/`-only prefix would never match an ancestor or a child.
    let normalized = platform === 'win32' ? value.replaceAll('\\', '/') : value;
    while (normalized.length > 1 && normalized.endsWith('/')) normalized = normalized.slice(0, -1);
    return platform === 'win32' ? normalized.toLowerCase() : normalized;
  };
  const left = normalize(candidate);
  const right = normalize(container);
  if (left === right) return true;
  // A container may be a root (`/`, `C:/`): appending another separator would build
  // `//` and match nothing, so the root would stop being recognised as an ancestor.
  const prefix = right.endsWith('/') ? right : `${right}/`;
  return left.startsWith(prefix);
}

/**
 * Whether the configured target lands in the skill's own tree — inside it, on it, or
 * above it.
 *
 * The narrower test (against `templates/local` alone) misses a sibling such as
 * `templates/brands`: linking the personal library at a vendor directory would make
 * `register_template.py` write user templates into the byte-identical tree. An
 * ancestor of the skill directory (`skills/`, the package root, the home directory
 * containing both) makes the link resolve to a directory that contains itself. Both
 * are the "off" state, not a configuration to honour.
 *
 * Scoped to the skill directory rather than the package root on purpose: a scan root
 * may be an arbitrary directory (tests, embeddings), so "the package" is not derivable
 * from path depth — the skill directory is.
 */
function overlapsSkillDir(targetPath, skillDir) {
  if (isSameOrInside(targetPath, skillDir) || isSameOrInside(skillDir, targetPath)) return true;
  // The lexical test cannot see a symlinked alias of the skill tree. Compare real
  // paths as well, resolving the longest existing prefix of the target so a path
  // that is not created yet (`<alias>/templates/mine`) is still attributed to the
  // directory it would land in.
  const targetReal = realpathLoose(targetPath);
  const skillReal = realpathLoose(skillDir);
  if (targetReal === null || skillReal === null) return false;
  return isSameOrInside(targetReal, skillReal) || isSameOrInside(skillReal, targetReal);
}

/**
 * `realpath` that tolerates a missing tail: resolve the longest existing prefix and
 * re-append the rest.
 *
 * Uses the native resolver, like `isLinkEntry` / `sameDirectory`: on a
 * case-insensitive filesystem the JS implementation can hand back the spelling it
 * was given, which would let a case-variant alias of the skill tree slip through.
 *
 * @param {string} targetPath absolute path that may not exist yet.
 * @returns {string|null} canonical path, or `null` when not even the root resolves.
 */
function realpathLoose(targetPath) {
  const tail = [];
  let current = targetPath;
  for (;;) {
    try {
      return join(realpathSync.native(current), ...tail.reverse());
    } catch {
      const parent = dirname(current);
      if (parent === current) return null;
      tail.push(basename(current));
      current = parent;
    }
  }
}

/**
 * Remove a single placeholder entry.
 *
 * `unlink` first (symlinks and junctions on most platforms), then `rmdir` (an empty
 * real directory, and junctions on Windows where `unlink` refuses). A non-empty
 * directory is reported as `'not-empty'` and left untouched — nothing recursive is
 * ever run here.
 *
 * @returns {'removed'|'not-empty'}
 */
function clearEntry(entryPath) {
  try {
    unlinkSync(entryPath);
    return 'removed';
  } catch (error) {
    if (error?.code !== 'EPERM' && error?.code !== 'EISDIR' && error?.code !== 'EACCES') throw error;
  }
  try {
    rmdirSync(entryPath);
    return 'removed';
  } catch (error) {
    if (error?.code === 'ENOTEMPTY' || error?.code === 'EEXIST' || error?.code === 'EPERM') {
      return 'not-empty';
    }
    throw error;
  }
}

/**
 * Remove our own staging entry.
 *
 * The name is ours, so absence is the normal case; but only a link or an empty
 * directory is removed. A regular file or a non-empty directory under that name is
 * not ours — deleting it would be the one place this module loses user data — so it
 * is left in place and `createDirLink` reports the failure instead.
 */
function clearStaged(entryPath) {
  let stat;
  try {
    stat = lstatSync(entryPath);
  } catch {
    return; // nothing staged
  }
  if (!stat.isSymbolicLink() && !stat.isDirectory()) return;
  try {
    clearEntry(entryPath);
  } catch {
    // Leave it: the create below surfaces the real failure.
  }
}

/** Create the directory link: a junction on Windows (no elevation needed), else a symlink. */
function createDirLink(targetPath, linkPath) {
  symlinkSync(targetPath, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

/** Build the public result object; every branch returns the same shape. */
function result(state, action, { configured = null, effective = null, reason = null } = {}) {
  return { state, action, configured, effective, reason };
}

/**
 * Resolve the config and the two directories every decision needs.
 *
 * @returns {{ configured: *, effective: string|null,
 *   localDir: string|null, upstreamTemplatesDir: string|null }}
 */
function locate(templates, skillDir) {
  // `configured` 是**原值**（供人看），但 schema 声明 string|null：嵌入形态可能塞进
  // 非字符串，这里归一，免得 `ppt_master_info` 产出自己 schema 不允许的载荷。
  // `String()` 本身可能抛（`Object.create(null)`、自定义 `toString`），而本函数在两条
  // 通道的 try 之外被调用——归一失败就当作"没有可读值"，不能把探针变成抛错。
  const raw = templates?.localPath;
  const configured = (() => {
    if (typeof raw === 'string') return raw;
    if (raw === undefined || raw === null) return null;
    try {
      return String(raw);
    } catch {
      return null;
    }
  })();
  const resolved = expandHomePath(templates?.localPath);
  const known = typeof skillDir === 'string' && skillDir !== '';
  // `<skillDir>/templates` — the parent of the link position, not the personal
  // library itself (`localDir` is that).
  const upstreamTemplatesDir = known ? join(skillDir, 'templates') : null;
  return {
    configured,
    // `resolve` collapses `..`/`.` lexically (no filesystem access): without it a
    // path like `<skill>/templates/../templates` would pass the overlap guard and
    // then point the link at the skill tree.
    effective: resolved.path === null ? null : resolve(resolved.path),
    localDir: known ? templatesLocalDir(skillDir) : null,
    upstreamTemplatesDir,
  };
}

/**
 * Read the personal library's state without touching the filesystem.
 *
 * Used by `ppt_master_info`: the answer is what the **next decision** would be, so a
 * configuration change that has not been re-applied yet shows as `pending` rather
 * than claiming the new target is in place.
 *
 * `disabled` / `degraded` / `shared-store` mean "this run writes nothing and stops
 * managing the link" — they do **not** mean the link is gone. A link created under a
 * previous configuration stays exactly where it was (and personal templates keep
 * landing there) until the configuration is fixed or the link is removed by hand.
 *
 * @param {{ templates?: object, skillDir?: string }} options
 *   `templates` is the de-referenced config block (`undefined` ⇒ `unmanaged`).
 * @returns {{ state: 'unmanaged'|'disabled'|'shared-store'|'linked'|'pending'|'degraded',
 *   configured: string|null, effective: string|null,
 *   reason: 'invalid-path'|'not-empty'|'not-a-directory'|'fs-error'|null }}
 */
export function readTemplatesState({ templates, skillDir } = {}) {
  if (templates === undefined || templates === null) {
    return result('unmanaged', 'none');
  }
  const located = locate(templates, skillDir);
  const base = { configured: located.configured, effective: located.effective };
  // 判定序与 `syncTemplates` 逐行一致（issue #94）：共享 store → disabled（含「填回包内」）
  // → 路径非法。顺序即优先级，两条通道不得分叉。
  if (isSharedStore(skillDir)) {
    return result('shared-store', 'none', base);
  }
  if (located.upstreamTemplatesDir === null || !isDirectory(located.upstreamTemplatesDir)) {
    return result('disabled', 'none', base);
  }
  if (located.effective !== null && overlapsSkillDir(located.effective, skillDir)) {
    return result('disabled', 'none', base);
  }
  if (located.effective === null) {
    return result('degraded', 'none', { ...base, reason: 'invalid-path' });
  }
  if (isNonDirectory(located.effective)) {
    // 目标是一个文件：无论链接是否已建，"已就位"都是假象，上游往它下面写就会失败。
    return result('degraded', 'none', { ...base, reason: 'not-a-directory' });
  }
  try {
    switch (classifyEntry(located.localDir)) {
      case 'link':
        return result(sameDirectory(located.localDir, located.effective) ? 'linked' : 'pending', 'none', base);
      case 'missing':
        return result('pending', 'none', base);
      case 'dir': {
        const empty = readdirSync(located.localDir).length === 0;
        return result(empty ? 'pending' : 'degraded', 'none', empty ? base : { ...base, reason: 'not-empty' });
      }
      default:
        // A regular file (or anything else) is in the way: never deleted.
        return result('degraded', 'none', { ...base, reason: 'not-empty' });
    }
  } catch {
    return result('degraded', 'none', { ...base, reason: 'fs-error' });
  }
}

/**
 * Maintain the link: create it, re-point it, or clear an empty placeholder first.
 *
 * Idempotent by construction — an already-correct link performs no write. Every
 * degraded branch leaves the packaged directory untouched, so upstream keeps
 * working from its own `templates/local`. The one unavoidable window is between
 * clearing the placeholder and renaming the staged link into place (two syscalls):
 * a crash there leaves `templates/local` missing. Upstream tolerates that (its index
 * reads are optional) and the next `apply` recreates the link — but a
 * `create-template` run inside that window would `mkdir -p` a real directory, and
 * the next apply then reports `not-empty` rather than overwriting it.
 *
 * @param {{ templates?: object, skillDir?: string }} options
 * @returns {{ state: string, action: 'none'|'created'|'repointed'|'unchanged',
 *   configured: string|null, effective: string|null, reason: string|null }}
 */
export function syncTemplates({ templates, skillDir } = {}) {
  if (templates === undefined || templates === null) {
    return result('unmanaged', 'none');
  }
  const located = locate(templates, skillDir);
  const base = { configured: located.configured, effective: located.effective };
  // 判定序与 `readTemplatesState` 逐行一致（issue #94）：共享 store → disabled（含「填回
  // 包内」）→ 路径非法。顺序即优先级，两条通道不得分叉。
  if (isSharedStore(skillDir)) {
    return result('shared-store', 'none', base);
  }
  if (located.upstreamTemplatesDir === null || !isDirectory(located.upstreamTemplatesDir)) {
    return result('disabled', 'none', base);
  }
  if (located.effective !== null && overlapsSkillDir(located.effective, skillDir)) {
    return result('disabled', 'none', base);
  }
  if (located.effective === null) {
    return result('degraded', 'none', { ...base, reason: 'invalid-path' });
  }
  if (isNonDirectory(located.effective)) {
    return result('degraded', 'none', { ...base, reason: 'not-a-directory' });
  }

  // Classify before touching anything: every degraded branch below then performs zero
  // writes, which is what "the package directory stays usable" means in practice.
  let entry;
  try {
    entry = classifyEntry(located.localDir);
  } catch {
    return result('degraded', 'none', { ...base, reason: 'fs-error' });
  }

  if (entry === 'link' && sameDirectory(located.localDir, located.effective)) {
    return result('linked', 'unchanged', base);
  }
  if (entry === 'other') {
    // A regular file sits where the link belongs: report it, never delete it.
    return result('degraded', 'none', { ...base, reason: 'not-empty' });
  }

  // Staged beside the link position, so the swap is a same-directory rename.
  const staged = `${located.localDir}${STAGED_LINK_SUFFIX}`;
  try {
    if (entry === 'dir' && readdirSync(located.localDir).length > 0) {
      return result('degraded', 'none', { ...base, reason: 'not-empty' });
    }
    // The user-owned directory comes first: an unusable target (parent is a file,
    // permission denied) is a configuration-level failure, not a link-level one.
    mkdirSync(located.effective, { recursive: true });
    // Build the link **before** removing the placeholder: a failure here (no
    // permission, a filesystem without symlinks) must not leave the package without
    // a `templates/local`, which would make upstream recreate a real directory and
    // silently put personal templates back inside the package.
    clearStaged(staged);
    createDirLink(located.effective, staged);
    if (entry !== 'missing' && clearEntry(located.localDir) === 'not-empty') {
      clearStaged(staged);
      return result('degraded', 'none', { ...base, reason: 'not-empty' });
    }
    // `localDir` is now absent, so this rename cannot land on a live entry.
    renameSync(staged, located.localDir);
    return result('linked', entry === 'link' ? 'repointed' : 'created', base);
  } catch {
    clearStaged(staged);
    return result('degraded', 'none', { ...base, reason: 'fs-error' });
  }
}
