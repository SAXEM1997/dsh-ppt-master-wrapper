/**
 * `lib/templates.js` — the personal template library link.
 *
 * Every case drives the real filesystem in a temp directory: the module's whole
 * job is filesystem decisions, so mocking `fs` would test the mock instead.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  TEMPLATES_DEFAULTS,
  readTemplatesState,
  snapshotTemplatesConfig,
  syncTemplates,
  templatesSkillDir,
} from '../lib/templates.js';

/** Build `<root>/skills/ppt-master/templates/` and return the skill directory. */
async function makeSkillDir(root, { withTemplates = true } = {}) {
  const skillDir = join(root, 'skills', 'ppt-master');
  await mkdir(skillDir, { recursive: true });
  if (withTemplates) await mkdir(join(skillDir, 'templates'), { recursive: true });
  return skillDir;
}

/** Temp root + cleanup registered on the test context. */
async function makeRoot(t) {
  const root = await mkdtemp(join(tmpdir(), 'templates-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const localPathOf = (skillDir) => join(skillDir, 'templates', 'local');

test('syncTemplates: no templates config ⇒ unmanaged and zero writes', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);

  const result = syncTemplates({ skillDir });

  assert.deepEqual(result, {
    state: 'unmanaged',
    action: 'none',
    configured: null,
    effective: null,
    reason: null,
  });
  assert.equal(existsSync(localPathOf(skillDir)), false);
});

test('syncTemplates: skill without a templates/ directory ⇒ disabled, no link', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root, { withTemplates: false });
  const target = join(root, 'library');

  const result = syncTemplates({ templates: { localPath: target }, skillDir });

  assert.equal(result.state, 'disabled');
  assert.equal(result.action, 'none');
  assert.equal(existsSync(target), false, 'the target must not be created when disabled');
  assert.equal(existsSync(localPathOf(skillDir)), false);
});

test('syncTemplates: relative path ⇒ degraded/invalid-path, no link', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);

  const result = syncTemplates({ templates: { localPath: 'relative/library' }, skillDir });

  assert.equal(result.state, 'degraded');
  assert.equal(result.reason, 'invalid-path');
  assert.equal(result.configured, 'relative/library');
  assert.equal(result.effective, null);
  assert.equal(existsSync(localPathOf(skillDir)), false);
});

test('syncTemplates: missing link ⇒ created, and the target directory exists', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const target = join(root, 'library', 'nested');

  const result = syncTemplates({ templates: { localPath: target }, skillDir });

  assert.equal(result.state, 'linked');
  assert.equal(result.action, 'created');
  assert.equal(result.effective, target);
  assert.equal(lstatSync(localPathOf(skillDir)).isSymbolicLink(), true);
  assert.equal(realpathSync(localPathOf(skillDir)), realpathSync(target));
});

test('syncTemplates: an already-correct link is unchanged (idempotent)', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const target = join(root, 'library');
  const first = syncTemplates({ templates: { localPath: target }, skillDir });
  assert.equal(first.action, 'created');

  const second = syncTemplates({ templates: { localPath: target }, skillDir });

  assert.equal(second.state, 'linked');
  assert.equal(second.action, 'unchanged');
});

test('syncTemplates: changing the configured path re-points the link, old target intact', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const firstTarget = join(root, 'library-a');
  const secondTarget = join(root, 'library-b');
  syncTemplates({ templates: { localPath: firstTarget }, skillDir });
  await writeFile(join(firstTarget, 'kept.md'), 'user content\n');

  const result = syncTemplates({ templates: { localPath: secondTarget }, skillDir });

  assert.equal(result.state, 'linked');
  assert.equal(result.action, 'repointed');
  assert.equal(realpathSync(localPathOf(skillDir)), realpathSync(secondTarget));
  assert.equal(await readFile(join(firstTarget, 'kept.md'), 'utf8'), 'user content\n');
});

test('syncTemplates: an empty real directory placeholder is cleared and linked', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const local = localPathOf(skillDir);
  await mkdir(local, { recursive: true });
  const target = join(root, 'library');

  const result = syncTemplates({ templates: { localPath: target }, skillDir });

  assert.equal(result.state, 'linked');
  assert.equal(result.action, 'created');
  assert.equal(lstatSync(local).isSymbolicLink(), true);
});

test('syncTemplates: a non-empty real directory is never deleted ⇒ degraded/not-empty', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const local = localPathOf(skillDir);
  await mkdir(join(local, 'brands', 'mine'), { recursive: true });
  await writeFile(join(local, 'brands', 'mine', 'DESIGN.md'), 'mine\n');
  const target = join(root, 'library');

  const result = syncTemplates({ templates: { localPath: target }, skillDir });

  assert.equal(result.state, 'degraded');
  assert.equal(result.reason, 'not-empty');
  assert.equal(result.action, 'none');
  assert.equal(await readFile(join(local, 'brands', 'mine', 'DESIGN.md'), 'utf8'), 'mine\n');
});

test('syncTemplates: a regular file in the link position is reported, not deleted', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const local = localPathOf(skillDir);
  await writeFile(local, 'not a directory\n');

  const result = syncTemplates({ templates: { localPath: join(root, 'library') }, skillDir });

  assert.equal(result.state, 'degraded');
  assert.equal(result.reason, 'not-empty');
  assert.equal(await readFile(local, 'utf8'), 'not a directory\n');
});

test('syncTemplates: shared-store outranks an invalid path (spec order)', async (t) => {
  const root = await makeRoot(t);
  const store = join(root, 'store', 'pkg');
  await mkdir(join(store, 'skills', 'ppt-master', 'templates'), { recursive: true });
  const linkedPackage = join(root, 'node_modules', 'wrapper');
  await mkdir(join(root, 'node_modules'), { recursive: true });
  await symlink(store, linkedPackage, 'dir');

  const result = syncTemplates({
    templates: { localPath: 'relative/lib' },
    skillDir: join(linkedPackage, 'skills', 'ppt-master'),
  });

  assert.equal(result.state, 'shared-store', '共享 store 守卫先于路径校验');
});

test('syncTemplates: a path that overlaps the packaged local is "off", never a self-link', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const packagedLocal = localPathOf(skillDir);
  await mkdir(packagedLocal, { recursive: true });

  for (const localPath of [packagedLocal, join(skillDir, 'templates'), join(packagedLocal, 'mine')]) {
    const result = syncTemplates({ templates: { localPath }, skillDir });
    assert.equal(result.state, 'disabled', `重叠路径应判关闭：${localPath}`);
    assert.equal(result.action, 'none');
    assert.equal(lstatSync(packagedLocal).isSymbolicLink(), false, '包内目录不得变成链接');
  }
});

test('syncTemplates: a symlinked package root (pnpm isolated) ⇒ shared-store, zero writes', async (t) => {
  const root = await makeRoot(t);
  const store = join(root, 'store', 'pkg');
  const storeSkillDir = join(store, 'skills', 'ppt-master');
  await mkdir(join(storeSkillDir, 'templates'), { recursive: true });
  const linkedPackage = join(root, 'node_modules', 'wrapper');
  await mkdir(join(root, 'node_modules'), { recursive: true });
  await symlink(store, linkedPackage, 'dir');
  const skillDir = join(linkedPackage, 'skills', 'ppt-master');

  const result = syncTemplates({ templates: { localPath: join(root, 'library') }, skillDir });

  assert.equal(result.state, 'shared-store');
  assert.equal(result.action, 'none');
  assert.equal(existsSync(join(storeSkillDir, 'templates', 'local')), false);
  assert.equal(existsSync(join(root, 'library')), false);
});

test('syncTemplates: unusable target ⇒ degraded/fs-error, package dir untouched', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const blocker = join(root, 'blocker');
  await writeFile(blocker, 'a file, not a directory\n');

  const result = syncTemplates({ templates: { localPath: join(blocker, 'library') }, skillDir });

  assert.equal(result.state, 'degraded');
  assert.equal(result.reason, 'fs-error');
  assert.equal(existsSync(localPathOf(skillDir)), false);
});

test('syncTemplates: a package replacement keeps the library reachable', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const target = join(root, 'library');
  syncTemplates({ templates: { localPath: target }, skillDir });
  await writeFile(join(target, 'mine.md'), 'survives\n');

  // Simulate `dsh plugin add`: the package tree is replaced, link and all.
  await rm(join(skillDir, 'templates'), { recursive: true, force: true });
  await mkdir(join(skillDir, 'templates'), { recursive: true });

  const result = syncTemplates({ templates: { localPath: target }, skillDir });

  assert.equal(result.state, 'linked');
  assert.equal(result.action, 'created');
  assert.equal(await readFile(join(localPathOf(skillDir), 'mine.md'), 'utf8'), 'survives\n');
});

test('syncTemplates: ~ expands against HOME, shared with venv.path', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const home = join(root, 'home');
  await mkdir(home, { recursive: true });
  const previous = process.env.HOME;
  process.env.HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
  });

  const result = syncTemplates({ templates: { localPath: '~/templates/local' }, skillDir });

  assert.equal(result.state, 'linked');
  assert.equal(result.effective, join(home, 'templates', 'local'));
  assert.equal(realpathSync(localPathOf(skillDir)), realpathSync(join(home, 'templates', 'local')));
});

test('readTemplatesState: observes without writing, and distinguishes pending from linked', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const target = join(root, 'library');

  assert.equal(readTemplatesState({ templates: undefined, skillDir }).state, 'unmanaged');
  assert.equal(readTemplatesState({ templates: { localPath: 'rel' }, skillDir }).reason, 'invalid-path');
  assert.equal(readTemplatesState({ templates: { localPath: target }, skillDir }).state, 'pending');
  assert.equal(existsSync(localPathOf(skillDir)), false, 'probing must not create the link');

  syncTemplates({ templates: { localPath: target }, skillDir });
  assert.equal(readTemplatesState({ templates: { localPath: target }, skillDir }).state, 'linked');

  const moved = readTemplatesState({ templates: { localPath: join(root, 'other') }, skillDir });
  assert.equal(moved.state, 'pending', 'a link pointing elsewhere is pending, not linked');
});

test('readTemplatesState: shared-store outranks an invalid path, and overlap reads as disabled', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const packagedLocal = localPathOf(skillDir);
  assert.equal(
    readTemplatesState({ templates: { localPath: packagedLocal }, skillDir }).state,
    'disabled',
    '填回包内＝关闭',
  );

  const store = join(root, 'store', 'pkg');
  await mkdir(join(store, 'skills', 'ppt-master', 'templates'), { recursive: true });
  const linkedPackage = join(root, 'node_modules', 'wrapper');
  await mkdir(join(root, 'node_modules'), { recursive: true });
  await symlink(store, linkedPackage, 'dir');
  assert.equal(
    readTemplatesState({
      templates: { localPath: 'relative/lib' },
      skillDir: join(linkedPackage, 'skills', 'ppt-master'),
    }).state,
    'shared-store',
  );
});

test('readTemplatesState: a non-empty real directory reports degraded/not-empty', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  await mkdir(join(skillDir, 'templates', 'local', 'mine'), { recursive: true });

  const state = readTemplatesState({ templates: { localPath: join(root, 'library') }, skillDir });

  assert.equal(state.state, 'degraded');
  assert.equal(state.reason, 'not-empty');
});

test('snapshotTemplatesConfig: de-references volatile leaves, defaults an absent leaf', () => {
  assert.equal(snapshotTemplatesConfig(undefined), undefined);
  assert.deepEqual(snapshotTemplatesConfig({ localPath: { get: () => '/abs/lib' } }), {
    localPath: '/abs/lib',
  });
  assert.deepEqual(snapshotTemplatesConfig({}), { localPath: TEMPLATES_DEFAULTS.localPath });
});

test('snapshotTemplatesConfig: a throwing leaf reports no usable value, not the default', () => {
  const throwing = { get: () => { throw new Error('volatile ref is gone'); } };
  assert.deepEqual(snapshotTemplatesConfig({ localPath: throwing }), { localPath: undefined });
});

test('templatesSkillDir: derives the packaged skill directory from a scan root', () => {
  assert.equal(templatesSkillDir('/pkg/skills'), join('/pkg/skills', 'ppt-master'));
});

test('readTemplatesState: a missing skillDir is disabled, never a throw', () => {
  assert.equal(readTemplatesState({ templates: { localPath: '/abs/lib' } }).state, 'disabled');
});
