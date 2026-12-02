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
 *   templates directory, or a target that overlaps the packaged `templates/local`
 *   — pointing the path back into the package is the documented way to turn the
 *   feature off) → invalid path (`degraded/invalid-path`) → already the right link
 *   (`linked`/`unchanged`) → clear the placeholder and link → non-empty real
 *   directory (`degraded/not-empty`) → any filesystem error (`degraded/fs-error`).
 * - Only a single entry is ever removed (`unlink` then `rmdir`); a non-empty real
 *   directory is never deleted or moved.
 * - The package directory being a link (pnpm isolated layout) means the tree lives
 *   in a store shared by every project: refuse with `shared-store` and write
 *   nothing.
 *
 * @module
 */

import {
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { expandHomePath } from './venv.js';

/** Defaults for the `templates` config block; kept verbatim with `Config`'s defaults. */
export const TEMPLATES_DEFAULTS = { localPath: '~/.ppt-master/templates/local' };

/** Directory name of the skill whose `templates/local` is externalized. */
const SKILL_DIR_NAME = 'ppt-master';

/** Relative path from the skill directory to the personal library. */
const LOCAL_REL = join('templates', 'local');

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
    // Unlike `lib/venv.js`'s helper, a throwing getter is **not** folded into the
    // default: the default is a promise about an absent leaf, not about an unreadable
    // one. It propagates to `snapshotTemplatesConfig`, which reports "no usable value".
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
 * `node_modules/.pnpm/...`: writing a link inside that tree would modify the store
 * shared by every project, so the feature refuses instead. Detection is the
 * last-segment rule again (resolve the parent, re-append the entry name) so an
 * aliased ancestor does not read as a store.
 */
function isSharedStore(skillDir) {
  if (typeof skillDir !== 'string' || skillDir === '') return false;
  const packageRoot = dirname(dirname(skillDir));
  for (const candidate of [skillDir, packageRoot]) {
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
 * Used for the "point it back into the package to turn the feature off" contract:
 * a target that is, contains, or sits inside the packaged `templates/local` would
 * make the link point at itself (or at its own child), so it is treated as "off"
 * instead of creating a cycle.
 */
function isSameOrInside(candidate, container) {
  const strip = (value) => (value.length > 1 && value.endsWith('/') ? value.slice(0, -1) : value);
  const left = process.platform === 'win32' ? strip(candidate).toLowerCase() : strip(candidate);
  const right = process.platform === 'win32' ? strip(container).toLowerCase() : strip(container);
  if (left === right) return true;
  const prefix = right.endsWith('/') ? right : `${right}/`;
  return left.startsWith(prefix);
}

/**
 * Whether the configured target overlaps the packaged library path — either the
 * target is the link position itself, an ancestor of it, or a descendant of it.
 * Any of the three would make the created link resolve to itself.
 */
function overlapsPackagedLocal(targetPath, localDir) {
  return isSameOrInside(targetPath, localDir) || isSameOrInside(localDir, targetPath);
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
 * @returns {{ configured: *, effective: string|null, reason: string|null,
 *   localDir: string|null, templatesDir: string|null }}
 */
function locate(templates, skillDir) {
  const configured = templates?.localPath ?? null;
  const resolved = expandHomePath(templates?.localPath);
  const templatesDir = typeof skillDir === 'string' && skillDir !== '' ? join(skillDir, 'templates') : null;
  return {
    configured,
    effective: resolved.path,
    reason: resolved.invalidReason,
    localDir: templatesDir === null ? null : join(templatesDir, 'local'),
    templatesDir,
  };
}

/**
 * Read the personal library's state without touching the filesystem.
 *
 * Used by `ppt_master_info`: the answer is what is **observable now**, so a
 * configuration change that has not been re-applied yet shows as `pending` rather
 * than claiming the new target is in place.
 *
 * @param {{ templates?: object, skillDir?: string }} options
 *   `templates` is the de-referenced config block (`undefined` ⇒ `unmanaged`).
 * @returns {{ state: 'unmanaged'|'disabled'|'shared-store'|'linked'|'pending'|'degraded',
 *   configured: string|null, effective: string|null,
 *   reason: 'invalid-path'|'not-empty'|'fs-error'|null }}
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
  if (located.templatesDir === null || !isDirectory(located.templatesDir)) {
    return result('disabled', 'none', base);
  }
  if (located.effective !== null && overlapsPackagedLocal(located.effective, located.localDir)) {
    return result('disabled', 'none', base);
  }
  if (located.effective === null) {
    return result('degraded', 'none', { ...base, reason: 'invalid-path' });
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
 * working from its own `templates/local`.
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
  // 判定序与 `syncTemplates` 逐行一致（issue #94）：共享 store → disabled（含「填回包内」）
  // → 路径非法。顺序即优先级，两条通道不得分叉。
  if (isSharedStore(skillDir)) {
    return result('shared-store', 'none', base);
  }
  if (located.templatesDir === null || !isDirectory(located.templatesDir)) {
    return result('disabled', 'none', base);
  }
  if (located.effective !== null && overlapsPackagedLocal(located.effective, located.localDir)) {
    return result('disabled', 'none', base);
  }
  if (located.effective === null) {
    return result('degraded', 'none', { ...base, reason: 'invalid-path' });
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

  try {
    if (entry === 'dir' && readdirSync(located.localDir).length > 0) {
      return result('degraded', 'none', { ...base, reason: 'not-empty' });
    }
    // The user-owned directory comes first: an unusable target (parent is a file,
    // permission denied) is a configuration-level failure, not a link-level one.
    mkdirSync(located.effective, { recursive: true });
    if (entry !== 'missing' && clearEntry(located.localDir) === 'not-empty') {
      return result('degraded', 'none', { ...base, reason: 'not-empty' });
    }
    createDirLink(located.effective, located.localDir);
    return result('linked', entry === 'link' ? 'repointed' : 'created', base);
  } catch {
    return result('degraded', 'none', { ...base, reason: 'fs-error' });
  }
}
