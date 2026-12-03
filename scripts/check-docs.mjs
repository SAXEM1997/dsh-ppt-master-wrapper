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
 * 判定：空行串的第一个空行，其上方最近的非空行与下方最近的非空行都是表格行，且
 * 下方再下一行**不是**分隔行（`|---|`）——后者说明这是另一张表的表头，属合法的
 * 「两张表相邻」。
 *
 * 只报**确实是表格**的断裂：空行上方连续的 `|` 行里必须出现过分隔行（`|---|`），
 * 否则那些只是以 `|` 开头的普通文本。
 *
 * 已知漏报（不会触发误报，但会漏掉真实断裂）：
 * - 引用块内的表格（`> | a |`）不扫——行首是 `>` 而非 `|`；
 * - 省略首尾竖线的 GFM 表格（`a | b` / `--- | ---`）不扫——行首不是 `|`；
 * - 缩进 ≥4 列（含一个制表符）的 `|` 行按缩进代码块处理，不作为表格行（列表项内
 *   的相对缩进未建模）；
 * - 围栏代码块按 CommonMark 识别：前导缩进不用制表符，闭合围栏其后只能是空白，
 *   故 ` ```js ` 不会关掉一个 ``` 围栏。
 *
 * 已知不建模的边界（可能误报）：HTML 块（`<pre>`、`<!-- -->` 等）里的文本按普通
 * 行处理——若其中出现「`|` 行 + 空行 + `|` 行」且上方有分隔行，会被当成表格断裂。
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

/** 分隔行：每个单元格都是 `-`、`:-`、`-:` 或 `:-:`（至少一个 `-`）。 */
export function isDelimiterRow(line) {
  // 必须真的含竖线：单独一行的 `---` 是 setext 下划线/分隔线，不是表格分隔行。
  if (!line.includes('|')) return false;
  const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
  return cells.length > 0 && cells.every((cell) => /^\s*:?-+:?\s*$/.test(cell));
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
 * 表格行：缩进 ≤3 空格且去掉缩进后以 `|` 开头。
 *
 * ≥4 空格在 CommonMark 里是缩进代码块，所以这类行不当表格行——否则代码块里的
 * 「`|` 行 + 空行 + `|` 行」会被误报。
 */
function isTableRow(line) {
  return indentation(line) <= 3 && line.trimStart().startsWith('|');
}

/** 开围栏：最多 3 个前导空格 + 至少 3 个 ` 或 `~`（后面可以跟 info string）。 */
function fenceOpen(line) {
  const match = /^ {0,3}(`{3,}|~{3,})/.exec(line);
  return match === null ? null : match[1];
}

/** 闭围栏：同样形态，但**其后只能是空白**（带 info string 的不是闭合围栏）。 */
function fenceClose(line) {
  const match = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
  return match === null ? null : match[1];
}

function isBlank(line) {
  return line.trim() === '';
}

/** 从 `from` 起向上找最近的非空行下标，找不到返回 -1。 */
function previousNonBlank(lines, from) {
  for (let index = from; index >= 0; index -= 1) {
    if (!isBlank(lines[index])) return index;
  }
  return -1;
}

/** 从 `from` 起向上扫连续的表格行，其中出现过分隔行才算「这是一张表」。 */
function hasDelimiterAbove(lines, from) {
  for (let index = from; index >= 0 && isTableRow(lines[index]); index -= 1) {
    if (isDelimiterRow(lines[index])) return true;
  }
  return false;
}

/** 从 `from` 起向下找最近的非空行下标，找不到返回 -1。 */
function nextNonBlank(lines, from) {
  for (let index = from; index < lines.length; index += 1) {
    if (!isBlank(lines[index])) return index;
  }
  return -1;
}

/**
 * 返回**表格体内空行串首行**的 1-based 行号。
 *
 * @param {string} text Markdown 全文。
 * @returns {number[]}
 */
export function findTableBreaks(text) {
  const lines = text.split('\n');
  const breaks = [];
  let fence = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (fence === null) {
      const opening = fenceOpen(line);
      if (opening !== null) {
        fence = opening;
        continue;
      }
    } else {
      const closing = fenceClose(line);
      if (closing !== null && closing[0] === fence[0] && closing.length >= fence.length) {
        fence = null;
      }
      continue;
    }
    if (!isBlank(line)) continue;
    // 空行串（连续多个空行）只报第一行，免得同一处刷出多条。
    if (index > 0 && isBlank(lines[index - 1])) continue;
    const above = previousNonBlank(lines, index - 1);
    const below = nextNonBlank(lines, index + 1);
    if (above < 0 || below < 0) continue;
    if (!isTableRow(lines[above]) || !isTableRow(lines[below])) continue;
    if (isDelimiterRow(lines[below + 1] ?? '')) continue;
    // 上方没有分隔行 ⇒ 这些只是以 `|` 开头的普通文本，不是表格。
    if (!hasDelimiterAbove(lines, above)) continue;
    breaks.push(index + 1);
  }
  return breaks;
}

/**
 * 本仓库**应当保持排版正确**的 Markdown 文件（绝对路径，排序稳定）。
 *
 * @param {string} [root] 仓库根（缺省 `REPO_ROOT`）。
 * @returns {string[]}
 */
function authoredMarkdown(root = REPO_ROOT) {
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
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
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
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
 * 扫整棵树，返回 `[{file, lines}]`（`file` 为相对仓库根的路径）。
 *
 * @param {string} [root]
 * @returns {{ file: string, lines: number[] }[]}
 */
export function findBrokenTables(root = REPO_ROOT) {
  const broken = [];
  for (const file of authoredMarkdown(root)) {
    const lines = findTableBreaks(readFileSync(file, 'utf8'));
    if (lines.length > 0) broken.push({ file: relative(root, file), lines });
  }
  return broken;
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
  if (!existsSync(parsed.root) || !statSync(parsed.root).isDirectory()) {
    console.error(`不是目录: ${parsed.root}\n${USAGE}`);
    process.exit(2);
  }
  const broken = findBrokenTables(parsed.root);
  if (broken.length === 0) return;
  console.error('表格体内的空行会把一张表切成两张（空行即结束表格）：');
  for (const entry of broken) console.error(`  ${entry.file}: ${entry.lines.join(', ')}`);
  console.error('处理：删掉这些空行；若是两张表相邻，请让后一张表带上自己的表头与分隔行。');
  process.exit(1);
}

const invokedDirectly = process.argv[1] !== undefined
  && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
