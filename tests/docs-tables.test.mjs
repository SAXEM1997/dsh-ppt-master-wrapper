import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { findDocIssues, findRaggedRows, findTableBreaks, isDelimiterRow, parseArgs } from '../scripts/check-docs.mjs';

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
  // 围栏里的表格形态（带表头与分隔行）整体都在围栏内：去掉围栏识别就会报出空行所在的第 6 行。
  assert.deepEqual(
    findTableBreaks(['```', '| h |', '|---|', '| 1 |', '', '| 2 |', '```', ''].join('\n')),
    [],
    '围栏里的竖线行不属于表格',
  );
  assert.deepEqual(
    findTableBreaks(['~~~', '| h |', '|---|', '| 1 |', '', '| 2 |', '~~~', ''].join('\n')),
    [],
  );
  // 闭合围栏其后只能是空白（CommonMark）：```js 不能关掉 ``` 围栏。若误当闭合，
  // 围栏内的「| h |/|---|/| 1 | + 空行 + | 2 |」就会在第 6 行报出。
  const infoFence = ['```md', '```js', '| h |', '|---|', '| 1 |', '', '| 2 |', '```', ''].join('\n');
  assert.deepEqual(findTableBreaks(infoFence), [], '```js 不是闭合围栏');
  // 反引号围栏的 info string 含反引号 ⇒ 整行不是围栏，其后的表格照常体检（第 5 行）。
  assert.deepEqual(findTableBreaks(['``` a `b`', '| h |', '|---|', '| 1 |', '', '| 2 |', ''].join('\n')), [5]);
  // 制表符缩进 = 4 列 ⇒ 不是围栏（围栏前导缩进只认空格），故不会吞掉后面的真断裂。
  assert.deepEqual(findTableBreaks(['\t```', '| h |', '|---|', '| a |', '', '| b |', ''].join('\n')), [5]);
  // ≥4 空格缩进（或一个制表符，按 4 列算）是缩进代码块：不报。
  assert.deepEqual(findTableBreaks('text\n\n    | h |\n    |---|\n    | 1 |\n\n    | 2 |\n'), []);
  assert.deepEqual(findTableBreaks('\t| h |\n\t|---|\n\t| 1 |\n\n\t| 2 |\n'), [], '制表符缩进按 4 列算');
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
  // 分隔行与表头的单元格数不一致的「表」在 GFM 里不成立，按表格报就是误报。
  assert.deepEqual(findTableBreaks('| a | b |\n| :-: |\n| 1 | 2 |\n\n| 3 | 4 |\n'), []);
  // 同一张表里的多处断裂都要报出来（中间的空行不打断向上找表头）。
  assert.deepEqual(findTableBreaks('| h |\n|---|\n| 1 |\n\n| 2 |\n\n| 3 |\n'), [4, 6]);
  // 围栏打断表格状态：围栏后另一张表的表头不能被当成上一张表的数据行。
  const acrossFence = ['| a | b |', '|---|---|', '| 1 | 2 |', '```', 'x', '```', '| h | i | j |', '|---|---|---|', '| 1 | 2 | 3 |', '', '| 4 | 5 | 6 |', ''].join('\n');
  assert.deepEqual(findTableBreaks(acrossFence), [10]);
  assert.deepEqual(findRaggedRows(acrossFence), []);
  // 围栏之后没有表头的竖线行，不得继承围栏前那张表的「在表内」状态。
  const orphanRows = ['| a | b |', '|---|---|', '| 1 | 2 |', '```', 'x', '```', '| 9 | 9 |', '', '| 8 | 8 |', ''].join('\n');
  assert.deepEqual(findTableBreaks(orphanRows), []);

  // GFM 允许分隔行省略前导竖线：两张表相邻仍放行（GitHub 渲染为两张表）。
  assert.deepEqual(findTableBreaks(['| a | b |', '|---|---|', '| 1 | 2 |', '', '| c | d |', '--- | ---', '| 3 | 4 |'].join('\n')), []);
  // 分隔行后直接空行：表头区被切断，其后的数据行脱离表头。
  assert.deepEqual(findTableBreaks(['| a | b |', '|---|---|', '', '| 1 | 2 |'].join('\n')), [3]);
  // 格数不匹配的分隔行不构成表格，也不得延续上一张表的「在表内」状态。
  assert.deepEqual(findTableBreaks(['| a | b |', '|---|---|', '| 1 | 2 |', '', '| c | d |', '|---|', '| 3 | 4 |', '', '| 5 | 6 |'].join('\n')), []);
  // 分隔行形态的表头（`|---|---|` 打头）GitHub 仍渲染成表格，其断裂照报。
  assert.deepEqual(findTableBreaks(['|---|---|', '|---|---|', '| 1 | 2 |', '', '| 3 | 4 |'].join('\n')), [4]);
  // 空行下方那行即使长得像分隔行，也只是普通文本（GitHub 渲染成段落），不是断裂。
  assert.deepEqual(findTableBreaks(['| a | b |', '|---|---|', '| 1 | 2 |', '', '--- | ---', '', 'prose', ''].join('\n')), []);
  // 表内一格内容为 `---` 的数据行之后再出现空行：仍是同一张表，断裂照报。
  assert.deepEqual(findTableBreaks(['| a | b |', '|---|---|', '| 1 | 2 |', '|---|', '| 3 | 4 |', '', '| 5 | 6 |'].join('\n')), [6]);
  // 块内没有真表的分隔行形态只是普通文本，不把「在表内」带进后面的竖线行。
  assert.deepEqual(findTableBreaks(['| a | b |', '|---|---|', '| 1 | 2 |', '', '| c | d |', '|---|', '| 3 | 4 |', '', '| 5 | 6 |'].join('\n')), []);
});

test('findRaggedRows: 单元格数多于表头的行才报（GFM 会丢弃多出的单元格）', () => {
  // 表头 2 格、数据行 3 格 ⇒ 第 3 格会被丢弃。
  assert.deepEqual(findRaggedRows('| a | b |\n|---|---|\n| 1 | 2 | 3 |\n'), [3]);
  // 少于表头：GFM 补空单元格，渲染完整，不报。
  assert.deepEqual(findRaggedRows('| a | b |\n|---|---|\n| 1 |\n'), []);
  // 竖线写成 `\|` 是转义（内容里的竖线），不算多出一格。
  assert.deepEqual(findRaggedRows('| a | b |\n|---|---|\n| `x\\|y` | 2 |\n'), []);
  // 尾部空单元格（`| 1 | 2 ||`）在 2 列表里渲染仍是 2 格，不算多出内容。
  assert.deepEqual(findRaggedRows('| a | b |\n|---|---|\n| 1 | 2 ||\n'), []);
  // 不在表格里的竖线行没有「表头」，不报。
  assert.deepEqual(findRaggedRows('| a | b | c |\n'), []);
  // 表头与分隔行格数不一致 ⇒ GFM 不渲染成表格，别按表格去比。
  assert.deepEqual(findRaggedRows('| a | b |\n|---|---|---|\n| 1 | 2 | 3 |\n'), []);
  // 围栏代码块里的也不报。
  assert.deepEqual(findRaggedRows(['```', '| a | b |', '|---|---|', '| 1 | 2 | 3 |', '```', ''].join('\n')), []);
});

test('仓库现存文档没有表格问题（根目录 *.md + docs/** + .github/**）', () => {
  const issues = findDocIssues();
  assert.deepEqual(
    issues.map((entry) => `${entry.file}: breaks=${entry.breaks.join(',')} ragged=${entry.ragged.join(',')}`),
    [],
    '表格体内的空行会把表切成残表；单元格数多于表头会让 GitHub 丢弃内容',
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

    // 第二类问题：单元格数多于表头，也要报出来（行 3）。
    writeFileSync(join(root, 'docs', 'x.md'), '| a | b |\n|---|---|\n| 1 | 2 | 3 |\n');
    const ragged = await runScript(['--root', root]);
    assert.equal(ragged.code, 1);
    assert.match(ragged.stderr, /docs[/\\]x\.md: 3/);
    assert.match(ragged.stderr, /多出的单元格/);

    // 扫描面里有个「该是目录却是文件」的条目 ⇒ 读取失败按 2 退出，不能报成 0 或 1。
    rmSync(join(root, 'docs'), { recursive: true, force: true });
    writeFileSync(join(root, 'docs'), 'not a directory');
    const unreadable = await runScript(['--root', root]);
    assert.equal(unreadable.code, 2);
    assert.match(unreadable.stderr, /读取失败/);

    const usage = await runScript(['--nope']);
    assert.equal(usage.code, 2);
    assert.match(usage.stderr, /用法/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
