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
 * 只扫**我们自己写的、会被渲染的**文档：根目录四份 + `docs/**` + `.github/**`。
 * `skills/**` 是 vendor 面（逐字节一致，不归本仓库排版管辖），`tests/fixtures/**`
 * 刻意存放任意形态的样本，两者都不扫。
 *
 * 判定：空行的上一行与下一行都是表格行、且下下行**不是**分隔行（`|---|`）——
 * 下下行是分隔行说明这是另一张表的表头，属于合法的「两张表相邻」。
 * 围栏代码块（``` / ~~~）内的 `|` 行一律跳过。
 *
 * @module dsh-ppt-master-wrapper/scripts/check-docs
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 仓库根——以**模块位置**定位（scripts/ 的上一级），与 cwd 无关。 */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** 根目录下会被渲染的文档（缺一不可，新增请同步这里）。 */
export const AUTHORED_FILES = Object.freeze(['README.md', 'README.en.md', 'AGENTS.md', 'CONTRIBUTING.md']);

/** 递归扫描的文档目录。 */
export const AUTHORED_DIRS = Object.freeze(['docs', '.github']);

/** 分隔行：每个单元格都是 `-`、`:-`、`-:` 或 `:-:`（至少一个 `-`）。 */
export function isDelimiterRow(line) {
  const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
  return cells.length > 0 && cells.every((cell) => /^\s*:?-+:?\s*$/.test(cell));
}

/** 表格行：去掉缩进后以 `|` 开头（`> |` 这类引用内的表格不算，见限制说明）。 */
function isTableRow(line) {
  return line.trimStart().startsWith('|');
}

/** 围栏开/闭：最多 3 个前导空格 + 至少 3 个 ` 或 ~。 */
function fenceMarker(line) {
  const match = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
  return match === null ? null : match[1];
}

/**
 * 返回**表格体内空行**的 1-based 行号。
 *
 * @param {string} text Markdown 全文。
 * @returns {number[]}
 */
export function findTableBreaks(text) {
  const lines = text.split('\n');
  const breaks = [];
  let fence = null;
  for (let index = 0; index < lines.length; index += 1) {
    const marker = fenceMarker(lines[index]);
    if (marker !== null) {
      if (fence === null) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    if (fence !== null) continue;
    if (lines[index].trim() !== '') continue;
    const previous = lines[index - 1] ?? '';
    const next = lines[index + 1] ?? '';
    if (!isTableRow(previous) || !isTableRow(next)) continue;
    if (isDelimiterRow(lines[index + 2] ?? '')) continue;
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
export function authoredMarkdown(root = REPO_ROOT) {
  const files = [];
  for (const name of AUTHORED_FILES) {
    const full = join(root, name);
    if (existsSync(full)) files.push(full);
  }
  for (const dir of AUTHORED_DIRS) {
    const base = join(root, dir);
    if (!existsSync(base)) continue;
    for (const file of walk(base)) files.push(file);
  }
  return files.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

function walk(dirPath) {
  const found = [];
  for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
    const full = join(dirPath, entry.name);
    if (entry.isDirectory()) {
      found.push(...walk(full));
    } else if (entry.name.endsWith('.md') && statSync(full).isFile()) {
      found.push(full);
    }
  }
  return found;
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

function parseArgs(argv) {
  const parsed = { root: REPO_ROOT, help: false, error: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') parsed.help = true;
    else if (arg === '--root') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('-')) parsed.error = '--root 需要一个目录参数';
      else {
        parsed.root = resolve(value);
        index += 1;
      }
    } else parsed.error = `未知参数: ${arg}`;
  }
  return parsed;
}

function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv);
  if (parsed.error !== null) {
    console.error(`${parsed.error}\n${USAGE}`);
    process.exit(2);
  }
  if (parsed.help) {
    console.log(USAGE);
    return;
  }
  if (!existsSync(parsed.root)) {
    console.error(`目录不存在: ${parsed.root}\n${USAGE}`);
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
