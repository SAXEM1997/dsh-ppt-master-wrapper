#!/usr/bin/env node
/**
 * 文档表格体检：**表格体内的空行**会把一张表切成两张，第二段起没有表头。
 *
 * Markdown（CommonMark/GFM）里空行即结束表格，所以
 *
 * ```
 * | a | b |
 * |---|---|
 * | 1 | 2 |
 *            <- 这一行空行结束表格
 * | 3 | 4 |
 * ```
 *
 * 渲染出来是「一张 1 行的表 + 两行游离文本」——GitHub、npm 包页、编辑器预览都一样。
 * 这类断裂只有在渲染后才发现，源代码里看着仍是整齐的两行，所以放到测试里守。
 *
 * 扫描面：根目录所有 `*.md`（新增文档自动纳入）+ `docs/**` + `.github/**`。
 * `skills/**` 是 vendor 面（逐字节一致，不归本仓库排版管辖），`tests/fixtures/**`
 * 刻意存放任意形态的样本，两者都不扫。
 *
 * 判定：空行串的第一个空行，其上方与下方的最近非空行都是表格行，且下方再下一行
 * **不是**表头形态（表头 = 表格行 + 紧随的分隔行）——后者说明这是另一张表的表头，
 * 属合法的「两张表相邻」。
 *
 * 只报**确实是表格**的断裂：向上扫（空行可穿透，故同一张表里的多处断裂都会报）必须
 * 遇到一张真表——分隔行（`|---|`）与它上方的表头行，且两者的单元格数相同（GFM 要求
 * 相等，否则 GitHub 根本不渲染成表格）。
 *
 * 第二类问题：表格行的单元格数**多于**表头——多出来的单元格会被 GitHub 丢弃，内容
 * 静默消失。单元格里的竖线必须写成 `\|`（GFM 在代码段里也不豁免）。
 *
 * 已知漏报（不会触发误报，但会漏掉真实断裂）：
 * - 引用块内的表格（`> | a |`）不扫——行首是 `>` 而非 `|`；
 * - 表格行省略首尾竖线（`a | b`）不扫——行首不是 `|`；分隔行省略前导竖线
 *   （`--- | ---`）仍识别（否则相邻两表会被误报成一张表的断裂）；
 * - 列表项内缩进 ≥4 列的真表格会被当成缩进代码块，不扫；
 * - 围栏代码块按 CommonMark 识别：开围栏的前导缩进只认空格、反引号围栏的 info
 *   string 不得再含反引号，闭合围栏其后只能是空白。
 *
 * 已知边界（可能误报）：格数不匹配的分隔行之后若还有竖线行，可能仍被当成表格。
 *
 * 已知不建模的边界（可能误报）：HTML 块（`<pre>`、`<!-- -->` 等）里的文本按普通
 * 行处理——若其中出现「`|` 行 + 空行 + `|` 行」且上方有表头与分隔行，会被当成断裂。
 *
 * 退出码：0 干净；1 发现断裂；2 参数错误或读取失败（权限、目录不可读等）。
 *
 * @module dsh-ppt-master-wrapper/scripts/check-docs
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 仓库根——以**模块位置**定位（scripts/ 的上一级），与 cwd 无关。 */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 递归扫描的文档目录（根目录的 `*.md` 另行自动收集）。 */
const AUTHORED_DIRS = Object.freeze(['docs', '.github']);

/** 读盘失败（权限、目录不可读、悬空结构等）——与「发现断裂」区分开，退出码 2。 */
class ScanError extends Error {
  constructor(path, code) {
    super(`${path}: ${code ?? 'unknown'}`);
    this.path = path;
    this.code = code ?? 'unknown';
  }
}

function listDir(dirPath) {
  try {
    return readdirSync(dirPath, { withFileTypes: true });
  } catch (error) {
    throw new ScanError(dirPath, error.code);
  }
}

function readText(filePath) {
  try {
    return readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new ScanError(filePath, error.code);
  }
}

/** 分隔行：每个单元格都是 `-`、`:-`、`-:` 或 `:-:`（至少一个 `-`）。 */
export function isDelimiterRow(line) {
  // 必须真的含竖线：单独一行的 `---` 是 setext 下划线/分隔线，不是表格分隔行。
  if (!line.includes('|')) return false;
  const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
  return cells.length > 0 && cells.every((cell) => /^\s*:?-+:?\s*$/.test(cell));
}

/**
 * 按 GFM 切单元格：`\|` 是转义竖线（不切），其余未转义竖线都是单元格边界。
 * 注：GFM 在代码段（`a|b`）里也不豁免竖线，仍须写成 `\|`。
 */
function splitCells(line) {
  let body = line.trim();
  if (body.startsWith('|')) body = body.slice(1);
  if (body.endsWith('|')) body = body.slice(0, -1);
  const cells = [];
  let current = '';
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char === '\\' && (body[index + 1] === '|' || body[index + 1] === '\\')) {
      current += body[index + 1];
      index += 1;
      continue;
    }
    if (char === '|') {
      cells.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  cells.push(current);
  return cells;
}

/** 一行的单元格数。 */
function cellCount(line) {
  return splitCells(line).length;
}

/**
 * 去掉尾部空单元格后的格数。GFM 丢弃多出的格时，尾部空格的丢失不算内容损失
 * （`| 1 | 2 ||` 渲染出来仍是两格），所以 ragged 判定按它比。
 */
function trimmedCellCount(line) {
  const cells = splitCells(line);
  while (cells.length > 0 && cells[cells.length - 1].trim() === '') cells.pop();
  return cells.length;
}

/**
 * 行首缩进的宽度：空格记 1，制表符按 CommonMark 的规则进到下一个 4 的倍数。
 */
function indentation(line) {
  let width = 0;
  for (const char of line) {
    if (char === ' ') width += 1;
    else if (char === '\t') width += 4 - (width % 4);
    else break;
  }
  return width;
}

/**
 * 表格行：缩进 ≤3 列且去掉缩进后以 `|` 开头。
 *
 * ≥4 列在 CommonMark 里是缩进代码块，所以这类行不当表格行——否则代码块里的
 * 「`|` 行 + 空行 + `|` 行」会被误报。
 */
function isTableRow(line) {
  return indentation(line) <= 3 && line.trimStart().startsWith('|');
}

/**
 * 开围栏：最多 3 个前导空格 + 至少 3 个 ` 或 `~`，其后可以跟 info string。
 * CommonMark 另有两条约束：行首缩进只用空格（制表符算 4 列），且反引号围栏的
 * info string 不得再含反引号（否则它不是围栏）。
 */
function fenceOpen(line) {
  const match = /^ {0,3}(`{3,}|~{3,})/.exec(line);
  if (match === null) return null;
  const marker = match[1];
  if (marker[0] === '`' && line.slice(match[0].length).includes('`')) return null;
  return marker;
}

/** 闭围栏：同样形态，但**其后只能是空白**（带 info string 的不是闭合围栏）。 */
function fenceClose(line) {
  const match = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
  return match === null ? null : match[1];
}

function isBlank(line) {
  return line.trim() === '';
}

/**
 * 逐行分类（一次 O(n)），围栏内部与围栏标记行都记 `other`——它们既是代码，
 * 也要打断「同一张表」的连续性，避免表格状态跨围栏泄漏。
 *
 * @returns {('row'|'delimiter'|'blank'|'other')[]}
 */
function classify(lines) {
  const kinds = new Array(lines.length).fill('other');
  let fence = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (fence !== null) {
      const closing = fenceClose(line);
      if (closing !== null && closing[0] === fence[0] && closing.length >= fence.length) fence = null;
      continue;
    }
    const opening = fenceOpen(line);
    if (opening !== null) {
      fence = opening;
      continue;
    }
    if (isBlank(line)) kinds[index] = 'blank';
    else if (isTableRow(line)) kinds[index] = isDelimiterRow(line) ? 'delimiter' : 'row';
    // GFM 允许分隔行省略前导竖线（`--- | ---`）：它不是表格行，但仍是分隔行。
    else if (isDelimiterRow(line)) kinds[index] = 'delimiter';
  }
  return kinds;
}

/** 判定 `index` 是否是「表头 + 同格数分隔行」的表头行。 */
function isTableLine(kind) {
  return kind === 'row' || kind === 'delimiter';
}

function startsTable(kinds, lines, index) {
  return isTableLine(kinds[index])
    && kinds[index + 1] === 'delimiter'
    && cellCount(lines[index]) === cellCount(lines[index + 1]);
}

/**
 * 每行是否处于某张真表之后。表格行与空行可穿透（同一张表里可能有多处断裂），
 * 围栏与其它行会中断——这样「上方是不是表格」可以 O(1) 查。
 */
function markUnderTable(kinds, lines) {
  const under = new Array(kinds.length).fill(false);
  let current = false;
  // 当前「块」（上一处空行之后）里是否已经出现过表头：块内没有表头的分隔行是普通
  // 文本，不能让它把状态续下去（否则一张格数不匹配的假表会污染后面的竖线行）。
  let blockHasTable = false;
  for (let index = 0; index < kinds.length; index += 1) {
    const kind = kinds[index];
    if (kind === 'blank' || kind === 'other') blockHasTable = false;
    if (kind === 'other') {
      current = false;
      continue;
    }
    if (startsTable(kinds, lines, index)) {
      current = true;
      blockHasTable = true;
    } else if (kind === 'delimiter') {
      // 表头 + 分隔行之外的分隔行形态：块内已有真表时它只是一行数据（内容为 `---`），
      // 块内没有真表时它是普通文本，表格状态到此为止。
      if (!blockHasTable) current = false;
    }
    under[index] = current;
  }
  return under;
}

/** 每个下标最近的非空行下标（上/下各一份，O(n)）。 */
function nonBlankNeighbours(kinds) {
  const previous = new Array(kinds.length).fill(-1);
  const next = new Array(kinds.length).fill(-1);
  let seen = -1;
  for (let index = 0; index < kinds.length; index += 1) {
    previous[index] = seen;
    if (kinds[index] !== 'blank') seen = index;
  }
  seen = -1;
  for (let index = kinds.length - 1; index >= 0; index -= 1) {
    next[index] = seen;
    if (kinds[index] !== 'blank') seen = index;
  }
  return { previous, next };
}

/**
 * 返回**表格体内空行串首行**的 1-based 行号。
 *
 * @param {string} text Markdown 全文。
 * @returns {number[]}
 */
export function findTableBreaks(text) {
  const lines = text.split('\n');
  const kinds = classify(lines);
  const under = markUnderTable(kinds, lines);
  const { previous, next } = nonBlankNeighbours(kinds);
  const breaks = [];
  for (let index = 0; index < kinds.length; index += 1) {
    if (kinds[index] !== 'blank') continue;
    // 空行串（连续多个空行）只报第一行，免得同一处刷出多条。
    if (index > 0 && kinds[index - 1] === 'blank') continue;
    const above = previous[index];
    const below = next[index];
    if (above < 0 || below < 0) continue;
    // 上方可以是数据行或表头尾部的分隔行；空行下方只可能是数据行——分隔行形态在
    // 空行之后不是表格的一部分（它只能是普通文本或下一张表的残片）。
    if (!isTableLine(kinds[above]) || kinds[below] !== 'row') continue;
    // 下方是另一张表的表头 ⇒ 合法的「两张表相邻」。
    if (kinds[below + 1] === 'delimiter') continue;
    if (!under[above]) continue;
    breaks.push(index + 1);
  }
  return breaks;
}

/**
 * 表格行的单元格数**多于**表头时，多出的单元格会被 GFM 丢弃（数据静默消失）。
 * 只报「多于」：少于表头时 GFM 补空单元格，渲染仍完整；尾部空单元格不算内容。
 *
 * @param {string} text Markdown 全文。
 * @returns {number[]} 1-based 行号。
 */
export function findRaggedRows(text) {
  const lines = text.split('\n');
  const kinds = classify(lines);
  const ragged = [];
  let width = null;
  for (let index = 0; index < kinds.length; index += 1) {
    const kind = kinds[index];
    if (kind === 'blank' || kind === 'other') {
      width = null;
      continue;
    }
    if (kind === 'delimiter') {
      // 只有「表头 + 同格数分隔行」才定下表格宽度；不匹配的行不算表。
      if (width === null && startsTable(kinds, lines, index - 1)) width = cellCount(lines[index - 1]);
      continue;
    }
    if (width !== null && trimmedCellCount(lines[index]) > width) ragged.push(index + 1);
  }
  return ragged;
}

/**
 * 本仓库**应当保持排版正确**的 Markdown 文件（绝对路径，排序稳定）。
 *
 * @param {string} [root] 仓库根（缺省 `REPO_ROOT`）。
 * @returns {string[]}
 */
function authoredMarkdown(root = REPO_ROOT) {
  const files = [];
  for (const entry of listDir(root)) {
    if (entry.isFile() && entry.name.endsWith('.md')) files.push(join(root, entry.name));
  }
  for (const dir of AUTHORED_DIRS) {
    const base = join(root, dir);
    if (existsSync(base)) files.push(...walk(base));
  }
  return files.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

function walk(dirPath) {
  const found = [];
  for (const entry of listDir(dirPath)) {
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) found.push(...walk(full));
    else if (entry.name.endsWith('.md') && isFile(full)) found.push(full);
  }
  return found;
}

/** 跟随符号链接判断是否普通文件；悬空链接等异常一律当作"不是文件"。 */
function isFile(filePath) {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * 扫整棵树，返回 `[{file, breaks, ragged}]`（`file` 为相对仓库根的路径）。
 *
 * @param {string} [root]
 * @returns {{ file: string, breaks: number[], ragged: number[] }[]}
 * @throws {ScanError} 某个文件或目录读不出来时——读不到不等于没问题。
 */
export function findDocIssues(root = REPO_ROOT) {
  const issues = [];
  for (const file of authoredMarkdown(root)) {
    const text = readText(file);
    const breaks = findTableBreaks(text);
    const ragged = findRaggedRows(text);
    if (breaks.length > 0 || ragged.length > 0) {
      issues.push({ file: relative(root, file), breaks, ragged });
    }
  }
  return issues;
}

const USAGE = '用法: node scripts/check-docs.mjs [--root <dir>]';

/**
 * @param {string[]} argv
 * @returns {{ root: string, help: boolean, error: string|null }}
 */
export function parseArgs(argv) {
  const options = { root: REPO_ROOT, help: false, error: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--root') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) return { ...options, error: '--root 需要一个目录参数' };
      options.root = resolve(value);
      index += 1;
      continue;
    }
    if (arg === '--help' || arg === '-h') return { ...options, help: true };
    return { ...options, error: `未知参数: ${arg}` };
  }
  return options;
}

function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error !== null) {
    console.error(`${parsed.error}\n${USAGE}`);
    process.exit(2);
  }
  if (parsed.help) {
    console.log(USAGE);
    return;
  }
  let isDirectory = false;
  try {
    isDirectory = existsSync(parsed.root) && statSync(parsed.root).isDirectory();
  } catch {
    isDirectory = false;
  }
  if (!isDirectory) {
    console.error(`不是目录: ${parsed.root}\n${USAGE}`);
    process.exit(2);
  }
  let issues;
  try {
    issues = findDocIssues(parsed.root);
  } catch (error) {
    if (!(error instanceof ScanError)) throw error;
    // 读不到就说不清有没有问题，不能报成功（0），也不能报成「发现断裂」（1）。
    console.error(`读取失败: ${error.message}\n${USAGE}`);
    process.exit(2);
  }
  if (issues.length === 0) return;
  const breaks = issues.filter((entry) => entry.breaks.length > 0);
  const ragged = issues.filter((entry) => entry.ragged.length > 0);
  if (breaks.length > 0) {
    console.error('表格体内的空行会把一张表切成两张（空行即结束表格）：');
    for (const entry of breaks) console.error(`  ${entry.file}: ${entry.breaks.join(', ')}`);
    console.error('处理：删掉这些空行；若是两张表相邻，请让后一张表带上自己的表头与分隔行。');
  }
  if (ragged.length > 0) {
    console.error('表格行的单元格数多于表头时，多出的单元格会被 GitHub 丢弃：');
    for (const entry of ragged) console.error(`  ${entry.file}: ${entry.ragged.join(', ')}`);
    console.error('处理：把单元格内的竖线写成 \\|（GFM 在代码段里也不豁免），或删掉多余的单元格。');
  }
  process.exit(1);
}

const invokedDirectly = process.argv[1] !== undefined
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
