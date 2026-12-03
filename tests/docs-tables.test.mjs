import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { findBrokenTables, findTableBreaks, isDelimiterRow, parseArgs } from '../scripts/check-docs.mjs';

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

test('findTableBreaks: issue #105 的形态被报出，两张各自完整的表相邻则放行', () => {
  // 表头 + 分隔行 + 数据行，中间夹空行 ⇒ 后续行脱离表头（README 版本历史表的原始形态）。
  const broken = ['| h |', '|---|', '| v6.8.0-r2 |', '', '| v6.8.0-r3 |'].join('\n');
  assert.deepEqual(findTableBreaks(broken), [4]);

  // 后一张表自带表头与分隔行：合法排版，不报。
  assert.deepEqual(findTableBreaks('| a |\n|---|\n| 1 |\n\n| b |\n|---|\n| 2 |\n'), []);
  assert.equal(isDelimiterRow('| :--- | ---: |'), true);
  assert.equal(isDelimiterRow('| --- |'), true);
  assert.equal(isDelimiterRow('| 1 |'), false);
});

test('findTableBreaks: 连续多个空行按一处报（报空行串首行）', () => {
  for (const blanks of [1, 2, 3]) {
    const text = `| a |\n|---|\n| 1 |\n${'\n'.repeat(blanks)}| 2 |\n`;
    assert.deepEqual(findTableBreaks(text), [4], `${blanks} 个空行也只报一次`);
  }
});

test('findTableBreaks: 代码块与缩进代码内的「|」行不误报', () => {
  assert.deepEqual(findTableBreaks('说明\n\n```\n| a |\n\n| b |\n```\n'), [], '围栏里的竖线行不属于表格');
  assert.deepEqual(findTableBreaks('~~~\n| a |\n\n| b |\n~~~\n'), []);
  // 闭合围栏其后只能是空白（CommonMark）：```js 不能关掉 ``` 围栏，故其后两张表不被
  // 当成「断开」，而误当闭合时会报出第 5 行。
  const infoFence = ['```md', '| a |', '```js', '| b |', '', '| c |', '```', ''].join('\n');
  assert.deepEqual(findTableBreaks(infoFence), [], '```js 不是闭合围栏');
  // 制表符缩进 = 4 列 ⇒ 是缩进代码，不是围栏，因此它不会把后面的真断裂吞掉。
  assert.deepEqual(findTableBreaks(['\t```', '| h |', '|---|', '| a |', '', '| b |', ''].join('\n')), [5]);
  // ≥4 空格缩进（或一个制表符，按 4 列算）是缩进代码块。
  assert.deepEqual(findTableBreaks('text\n\n    | a |\n\n    | b |\n'), []);
  assert.deepEqual(findTableBreaks('\t| a |\n\n\t| b |\n'), [], '制表符缩进按 4 列算');
});

test('findTableBreaks: CRLF 与 ≤3 空格缩进照常识别', () => {
  // 3 个空格的缩进仍是合法表格行，故这一处要报。
  assert.deepEqual(findTableBreaks('| h |\n|---|\n   | 1 |\n\n   | 2 |\n'), [4]);
  // CRLF 行尾不影响判定（readFileSync 不归一化换行）。
  assert.deepEqual(findTableBreaks('| a |\r\n|---|\r\n| 1 |\r\n\r\n| 2 |\r\n'), [4]);
});

test('findTableBreaks: 表前表后的空行、引用块内的表格不报', () => {
  assert.deepEqual(findTableBreaks('# t\n\n| a |\n|---|\n| 1 |\n\ntext\n'), []);
  // 已知限制：引用块内的表格不扫（漏报，不会误报）。
  assert.deepEqual(findTableBreaks('> | a |\n> |---|\n\n> | b |\n'), []);
  // 以 `|` 开头、但上方没有分隔行的普通文本，不是表格。
  assert.deepEqual(findTableBreaks('| x |\n\n| y |\n'), []);
  // 单独一行的 `---` 是分隔线/setext 下划线，不是表格分隔行，不能用来"放行"断裂。
  assert.deepEqual(findTableBreaks('| h |\n|---|\n| 1 |\n\n| 2 |\n---\n'), [4]);
});

test('仓库现存文档没有表格体内空行（根目录 *.md + docs/** + .github/**）', () => {
  const broken = findBrokenTables();
  assert.deepEqual(
    broken.map((entry) => `${entry.file}:${entry.lines.join(',')}`),
    [],
    '表格体内的空行会在 GitHub/npm 渲染时把表切成几张残表；删掉空行或给后一张表补表头',
  );
});

test('parseArgs: 未知参数与缺值报错，--help 命中即返回', () => {
  assert.equal(parseArgs([]).error, null);
  assert.match(parseArgs(['--nope']).error, /未知参数/);
  assert.match(parseArgs(['--root']).error, /需要一个目录参数/);
  assert.match(parseArgs(['--root', '--help']).error, /需要一个目录参数/, '缺值不得被当成 flag 吞掉');
  assert.equal(parseArgs(['--help']).help, true);
  assert.equal(parseArgs(['-h']).help, true);
});

test('CLI: 干净退出 0，发现断裂退出 1 并打印文件与行号，参数错误退出 2', async () => {
  const root = mkdtempSync(join(tmpdir(), 'check-docs-'));
  const cleanTable = '# t\n\n| a |\n|---|\n| 1 |\n';
  const brokenTable = '| a |\n|---|\n| 1 |\n\n| 2 |\n';
  try {
    writeFileSync(join(root, 'README.md'), cleanTable);
    writeFileSync(join(root, 'GLOSSARY.md'), cleanTable);
    mkdirSync(join(root, '.github'), { recursive: true });
    writeFileSync(join(root, '.github', 'guide.md'), cleanTable);
    assert.equal((await runScript(['--root', root])).code, 0, '干净树应放行');

    // 扫描面覆盖根目录任意 *.md 与 .github/**，不是只认 README/AGENTS/CONTRIBUTING。
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'docs', 'x.md'), brokenTable);
    const inDocs = await runScript(['--root', root]);
    assert.equal(inDocs.code, 1);
    assert.match(inDocs.stderr, /docs[/\\]x\.md: 4/, '要指出文件与行号，而不是只说失败');

    writeFileSync(join(root, 'docs', 'x.md'), cleanTable);
    writeFileSync(join(root, 'GLOSSARY.md'), brokenTable);
    assert.match((await runScript(['--root', root])).stderr, /GLOSSARY\.md: 4/, '根目录 *.md 要被扫到');

    writeFileSync(join(root, 'GLOSSARY.md'), cleanTable);
    writeFileSync(join(root, '.github', 'guide.md'), brokenTable);
    assert.match((await runScript(['--root', root])).stderr, /guide\.md: 4/, '.github/** 要被扫到');

    // --root 指向文件（不是目录）也按参数错误处理，而不是抛 ENOTDIR。
    const notDir = await runScript(['--root', join(root, 'README.md')]);
    assert.equal(notDir.code, 2);
    assert.match(notDir.stderr, /不是目录/);

    const usage = await runScript(['--nope']);
    assert.equal(usage.code, 2);
    assert.match(usage.stderr, /用法/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
