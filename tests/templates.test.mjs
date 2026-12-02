/**
 * `lib/templates.js` — the personal template library link.
 *
 * Every case drives the real filesystem in a temp directory: the module's whole
 * job is filesystem decisions, so mocking `fs` would test the mock instead.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  TEMPLATES_DEFAULTS,
  isSameOrInside,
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
  assert.equal(existsSync(target), false, '提前返回：目标目录都不得创建（否则就不是零写入）');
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
  assert.equal(existsSync(join(root, 'library')), false, '占位文件在位时不得创建目标目录');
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

  const target = join(root, 'library');
  const candidates = [
    packagedLocal,
    join(skillDir, 'templates'),
    join(packagedLocal, 'mine'),
    join(skillDir, 'templates', 'brands'), // 同级 vendor 目录：写进去会污染 vendor 树
    skillDir,
    root, // 包根及其祖先：链接会指向包含自己的目录
  ];
  for (const localPath of candidates) {
    const result = syncTemplates({ templates: { localPath }, skillDir });
    assert.equal(result.state, 'disabled', `包内路径应判关闭：${localPath}`);
    assert.equal(result.action, 'none');
    assert.equal(lstatSync(packagedLocal).isSymbolicLink(), false, '包内目录不得变成链接');
    assert.equal(existsSync(target), false, '关闭时不得创建目标目录');
  }
});

test('isSameOrInside: Windows separators and casing are normalised before the prefix test', () => {
  const local = 'C:\\pkg\\skills\\ppt-master\\templates\\local';
  const parent = 'C:\\pkg\\skills\\ppt-master\\templates';
  const child = `${local}\\mine`;

  assert.equal(isSameOrInside(local, local, 'win32'), true);
  assert.equal(isSameOrInside(local.toUpperCase(), local, 'win32'), true, '大小写不敏感');
  assert.equal(isSameOrInside(child, local, 'win32'), true, '子目录');
  assert.equal(isSameOrInside(local, child, 'win32'), false);
  assert.equal(isSameOrInside(parent, local, 'win32'), false);
  assert.equal(isSameOrInside(local, parent, 'win32'), true, '父目录');
  assert.equal(isSameOrInside(`${local}\\`, local, 'win32'), true, '尾分隔符');
  assert.equal(isSameOrInside('C:\\pkg\\x', 'C:\\', 'win32'), true, '盘根也是祖先');

  // 段感知：同前缀但不是子目录。
  assert.equal(isSameOrInside('/a/locality', '/a/local'), false);
  assert.equal(isSameOrInside('/a/local/mine', '/a/local'), true);
  // 根容器：归一化后仍是 `/`，前缀不得拼成 `//`（否则任何绝对路径都不再算祖先，
  // `localPath: '/'` 会把个人模板库链到根目录）。
  assert.equal(isSameOrInside('/x/skills/ppt-master', '/'), true);
  assert.equal(isSameOrInside('/', '/x'), false);
});

test('syncTemplates: localPath "/" is an ancestor of the skill ⇒ disabled, no link', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const packagedLocal = localPathOf(skillDir);

  const result = syncTemplates({ templates: { localPath: '/' }, skillDir });

  assert.equal(result.state, 'disabled');
  assert.equal(result.action, 'none');
  assert.equal(existsSync(packagedLocal), false, '关闭时不得创建链接');
});

test('syncTemplates: `..` cannot walk the target back into the skill tree', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const packagedLocal = localPathOf(skillDir);
  // 词法上从包外另一条分支进入（不以 skillDir 开头），`resolve` 折叠后落在
  // templates/ 里——`join()` 会就地归一，故必须用字符串拼接保留字面 `..`。
  const sneaky = `${root}/outside/../skills/ppt-master/templates/mine`;

  const result = syncTemplates({ templates: { localPath: sneaky }, skillDir });

  assert.equal(result.state, 'disabled', '折叠后落在 skill 目录内应判关闭');
  // 报出来的生效路径是折叠后的：`info` 展示与告警去重键都用它。
  assert.equal(result.effective, join(skillDir, 'templates', 'mine'));
  assert.equal(existsSync(packagedLocal), false);
  assert.equal(existsSync(join(skillDir, 'templates', 'mine')), false, '不得在 vendor 树里建目标');
});

test('syncTemplates: a symlinked alias of the skill tree is refused', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const alias = join(root, 'alias');
  await symlink(skillDir, alias, 'dir');

  const result = syncTemplates({ templates: { localPath: join(alias, 'templates', 'mine') }, skillDir });

  assert.equal(result.state, 'disabled', '别名解析后落在 skill 目录内应判关闭');
  assert.equal(existsSync(localPathOf(skillDir)), false);
  assert.equal(existsSync(join(skillDir, 'templates', 'mine')), false, '不得经别名写进 vendor 树');
});

test('syncTemplates: a failed link creation leaves the placeholder in place', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const packagedLocal = localPathOf(skillDir);
  await mkdir(packagedLocal); // 上游建的空占位目录
  // 暂存名被一个非空目录占住：清不掉、也建不了链接，正是“建链接失败”的形态。
  const staged = `${packagedLocal}.ppt-master-wrapper-tmp`;
  await mkdir(join(staged, 'junk'), { recursive: true });
  await writeFile(join(staged, 'junk', 'x'), 'x');

  const result = syncTemplates({ templates: { localPath: join(root, 'library') }, skillDir });

  assert.equal(result.state, 'degraded');
  assert.equal(result.reason, 'fs-error');
  assert.equal(existsSync(packagedLocal), true, '失败时占位目录不得被删掉');
  assert.equal(lstatSync(packagedLocal).isSymbolicLink(), false, '占位目录仍是真目录');
});

test('a link that resolves to a file is not "linked": degraded/not-a-directory, zero writes', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const packagedLocal = localPathOf(skillDir);
  const fileTarget = join(root, 'not-a-dir.txt');
  await writeFile(fileTarget, 'x\n');
  await symlink(fileTarget, packagedLocal, 'file');
  const templates = { localPath: fileTarget };

  const probed = readTemplatesState({ templates, skillDir });
  assert.equal(probed.state, 'degraded');
  assert.equal(probed.reason, 'not-a-directory', '目标不是目录时不得报 linked');

  const synced = syncTemplates({ templates, skillDir });
  assert.equal(synced.state, probed.state);
  assert.equal(synced.reason, probed.reason);
  assert.equal(synced.action, 'none', '不写盘');
  assert.equal(readFileSync(fileTarget, 'utf8'), 'x\n', '目标文件不得被碰');
  assert.equal(lstatSync(packagedLocal).isSymbolicLink(), true, '链接原样保留');
});

test('a target that is a file is not-a-directory even before any link exists', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const fileTarget = join(root, 'not-a-dir.txt');
  await writeFile(fileTarget, 'x\n');
  const templates = { localPath: fileTarget };

  const probed = readTemplatesState({ templates, skillDir });
  const synced = syncTemplates({ templates, skillDir });
  assert.equal(probed.state, 'degraded');
  assert.equal(probed.reason, 'not-a-directory');
  assert.equal(synced.state, probed.state);
  assert.equal(synced.reason, probed.reason);
  assert.equal(synced.action, 'none');
  assert.equal(existsSync(localPathOf(skillDir)), false, '不得建链接');
  assert.equal(readFileSync(fileTarget, 'utf8'), 'x\n', '目标文件不得被碰');
});

test('a hostile localPath value cannot turn the probe into a throw', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const hostile = { toString() { throw new Error('boom'); } };
  const nullProto = Object.create(null);

  for (const localPath of [hostile, nullProto]) {
    const probed = readTemplatesState({ templates: { localPath }, skillDir });
    const synced = syncTemplates({ templates: { localPath }, skillDir });
    assert.equal(probed.state, 'degraded');
    assert.equal(probed.reason, 'invalid-path');
    assert.equal(probed.configured, null, '读不出原值时不编造');
    assert.equal(synced.state, probed.state);
  }
});

test('configured is always a string or null (the info schema declares exactly that)', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const nonString = readTemplatesState({ templates: { localPath: 42 }, skillDir });
  assert.equal(nonString.state, 'degraded');
  assert.equal(nonString.reason, 'invalid-path');
  assert.equal(nonString.configured, '42', '嵌入形态塞进非字符串时归一为字符串');
  assert.equal(readTemplatesState({ templates: {}, skillDir }).configured, null);
});

test('syncTemplates: a foreign file on the staging name is never deleted', async (t) => {
  const root = await makeRoot(t);
  const skillDir = await makeSkillDir(root);
  const packagedLocal = localPathOf(skillDir);
  await mkdir(packagedLocal); // 上游建的空占位目录
  const staged = `${packagedLocal}.ppt-master-wrapper-tmp`;
  await writeFile(staged, 'not ours\n');

  const result = syncTemplates({ templates: { localPath: join(root, 'library') }, skillDir });

  assert.equal(result.state, 'degraded');
  assert.equal(result.reason, 'fs-error');
  assert.equal(readFileSync(staged, 'utf8'), 'not ours\n', '同名普通文件不是我们的暂存项，不得删除');
  assert.equal(lstatSync(packagedLocal).isSymbolicLink(), false, '失败时占位目录仍是真目录');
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

test('syncTemplates: an installed pnpm layout (resolved into .pnpm) ⇒ shared-store', async (t) => {
  // `import.meta.url` realpaths, so the packaged root of an installed plugin is the
  // store copy — no ancestor is a link any more. The `.pnpm` segment is what remains.
  const root = await makeRoot(t);
  const skillDir = join(root, 'node_modules', '.pnpm', 'wrapper@6.10.1', 'node_modules', 'wrapper',
    'skills', 'ppt-master');
  await mkdir(join(skillDir, 'templates'), { recursive: true });
  const target = join(root, 'library');

  const result = syncTemplates({ templates: { localPath: target }, skillDir });

  assert.equal(result.state, 'shared-store');
  assert.equal(existsSync(localPathOf(skillDir)), false);
  assert.equal(existsSync(target), false);
});

test('order: shared-store outranks a missing templates directory, and disabled outranks an invalid path', async (t) => {
  const root = await makeRoot(t);

  // 共享 store + 没有 templates/ 目录：store 守卫先答。
  const storeSkill = join(root, 'node_modules', '.pnpm', 'w@1', 'node_modules', 'w', 'skills', 'ppt-master');
  await mkdir(storeSkill, { recursive: true });
  assert.equal(
    syncTemplates({ templates: { localPath: 'relative/library' }, skillDir: storeSkill }).state,
    'shared-store',
  );

  // 没有 templates/ 目录 + 无效路径：disabled 先答（否则会报 invalid-path）。
  const bareSkill = join(root, 'skills', 'ppt-master');
  await mkdir(bareSkill, { recursive: true });
  assert.equal(
    syncTemplates({ templates: { localPath: 'relative/library' }, skillDir: bareSkill }).state,
    'disabled',
  );
  assert.equal(
    readTemplatesState({ templates: { localPath: 'relative/library' }, skillDir: bareSkill }).state,
    'disabled',
  );
});

test('parity: both channels answer every non-write branch identically', async (t) => {
  // 两条通道各自实现同一套判定序（一条要写、一条只探），这条用例是防止漂移的唯一
  // 守卫。只比**不写盘**的结局：写成功时探针报 `pending`、同步报 `linked`，那是刻意
  // 的差异（"现在还没链上" vs "我刚链上"），不算分叉。
  const same = (label, probed, synced) => {
    assert.equal(synced.state, probed.state, `${label}: state 不得分叉`);
    assert.equal(synced.reason, probed.reason, `${label}: reason 不得分叉`);
  };

  // ① unmanaged：未收到配置，两通道都零写。
  {
    const root = await makeRoot(t);
    const skillDir = await makeSkillDir(root);
    same('unmanaged', readTemplatesState({ skillDir }), syncTemplates({ skillDir }));
  }

  // ② 无 `templates/` 目录 ⇒ disabled（上游被裁剪、或自定义扫描根）。
  {
    const root = await makeRoot(t);
    const skillDir = join(root, 'skills', 'ppt-master');
    await mkdir(skillDir, { recursive: true });
    const templates = { localPath: join(root, 'library') };
    same('no templates dir', readTemplatesState({ templates, skillDir }), syncTemplates({ templates, skillDir }));
  }

  // ③ 共享 store（安装形态的 `.pnpm` 路径）⇒ shared-store，两通道都零写。
  // 两个子形态都测：有 `templates/` 的，以及**连 `templates/` 都没有**的——后者是
  // 「共享 store 优先于 disabled」的唯一可观测场景，顺序一改就分叉。
  for (const [label, withTemplates] of [['shared store', true], ['shared store without templates/', false]]) {
    const root = await makeRoot(t);
    const store = join(root, 'node_modules', '.pnpm', 'wrapper@6.10.1', 'node_modules', 'wrapper');
    const skillDir = join(store, 'skills', 'ppt-master');
    await mkdir(withTemplates ? join(skillDir, 'templates') : skillDir, { recursive: true });
    const templates = { localPath: join(root, 'library') };
    same(label, readTemplatesState({ templates, skillDir }), syncTemplates({ templates, skillDir }));
  }

  // ④ 同一棵树上的负向分支：非法路径、重叠、非空真目录。
  {
    const root = await makeRoot(t);
    const skillDir = await makeSkillDir(root);
    const target = join(root, 'library');
    for (const [label, templates] of [
      ['invalid path', { localPath: 'relative/library' }],
      ['overlap', { localPath: join(skillDir, 'templates', 'brands') }],
    ]) {
      same(label, readTemplatesState({ templates, skillDir }), syncTemplates({ templates, skillDir }));
    }

    await mkdir(join(localPathOf(skillDir), 'mine'), { recursive: true });
    await writeFile(join(localPathOf(skillDir), 'mine', 'x.md'), 'x\n');
    const templates = { localPath: target };
    const probed = readTemplatesState({ templates, skillDir });
    assert.equal(probed.state, 'degraded');
    assert.equal(probed.reason, 'not-empty');
    same('not-empty', probed, syncTemplates({ templates, skillDir }));
  }

  // ⑤ 已就位：同步先建链，随后两通道对同一世界给同一个 `linked`。
  {
    const root = await makeRoot(t);
    const skillDir = await makeSkillDir(root);
    const templates = { localPath: join(root, 'library') };
    assert.equal(syncTemplates({ templates, skillDir }).state, 'linked');
    same('linked', readTemplatesState({ templates, skillDir }), syncTemplates({ templates, skillDir }));
  }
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
