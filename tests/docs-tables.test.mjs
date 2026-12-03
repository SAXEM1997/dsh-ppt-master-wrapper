import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { findBrokenTables, findTableBreaks, isDelimiterRow } from '../scripts/check-docs.mjs';

const run = promisify(execFile);
const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'check-docs.mjs');

async function runScript(args) {
  try {
    const { stdout, stderr } = await run(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code ?? -1, stdout: error.stdout ?? '', stderr: error.stderr ?? '' };
  }
}

test('findTableBreaks: 表格体内的空行被报出行号，两张各自完整的表相邻则不报', () => {
  // issue #105 的形态：表头 + 分隔行 + 若干数据行，中间夹一个空行 ⇒ 后续行脱离表头。
  const broken = ['| h |', '|---|', '| v6.8.0-r2 |', '', '| v6.8.0-r3 |'].join('\n');
  assert.deepEqual(findTableBreaks(broken), [4]);

  // 空行前后各是一张完整的表（后一张自带表头与分隔行）：合法排版。
  assert.deepEqual(findTableBreaks('| a |\n|---|\n| 1 |\n\n| b |\n|---|\n| 2 |\n'), []);

  // 两张完整的表各自带表头与分隔行，中间空行是合法排版。
  const twoTables = '| a |\n|---|\n| 1 |\n\n| b |\n|---|\n| 2 |\n';
  assert.deepEqual(findTableBreaks(twoTables), []);
  // 下一行是分隔行 ⇒ 这是新表的表头，不是断裂。
  assert.equal(isDelimiterRow('| :--- | ---: |'), true);
  assert.equal(isDelimiterRow('| --- |'), true);
  assert.equal(isDelimiterRow('| 1 |'), false);
});

test('findTableBreaks: 围栏代码块与普通空行不误报', () => {
  const fenced = ['说明', '', '```', '| a |', '', '| b |', '```', ''].join('\n');
  assert.deepEqual(findTableBreaks(fenced), [], '代码块里的竖线行不属于表格');
  const tilde = ['~~~', '| a |', '', '| b |', '~~~'].join('\n');
  assert.deepEqual(findTableBreaks(tilde), []);
  // 表前/表后的空行是正常排版。
  assert.deepEqual(findTableBreaks('# t\n\n| a |\n|---|\n| 1 |\n\ntext\n'), []);
  // 表头后紧跟空行也是断裂：分隔行之后没有数据行，后续行失去表头。
  assert.deepEqual(findTableBreaks('| a |\n|---|\n\n| 1 |\n'), [3]);
});

test('仓库现存文档没有表格体内空行（README 双语 / AGENTS / docs / .github）', () => {
  const broken = findBrokenTables();
  assert.deepEqual(
    broken.map((entry) => `${entry.file}:${entry.lines.join(',')}`),
    [],
    '表格体内的空行会在 GitHub/npm 渲染时把表切成几张残表；删掉空行或给后一张表补表头',
  );
});

test('CLI: 干净退出 0，发现断裂退出 1 并打印文件与行号，参数错误退出 2', async () => {
  const root = mkdtempSync(join(tmpdir(), 'check-docs-'));
  try {
    writeFileSync(join(root, 'README.md'), '# t\n\n| a |\n|---|\n| 1 |\n');
    assert.equal((await runScript(['--root', root])).code, 0, '干净树应放行');

    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'docs', 'x.md'), '| a |\n|---|\n| 1 |\n\n| 2 |\n');
    const broken = await runScript(['--root', root]);
    assert.equal(broken.code, 1);
    assert.match(broken.stderr, /docs[/\\]x\.md: 4/, '要指出文件与行号，而不是只说失败');

    const usage = await runScript(['--nope']);
    assert.equal(usage.code, 2);
    assert.match(usage.stderr, /用法/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
