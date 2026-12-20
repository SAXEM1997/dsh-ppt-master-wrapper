import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 取出以 `header` 开头的表格的数据行（1-based 行号 + 首列文本 + 整行原文）。 */
function tableRows(path, header) {
  const lines = readFileSync(join(ROOT, path), 'utf8').split('\n');
  const start = lines.findIndex((line) => line.startsWith(header));
  assert.notEqual(start, -1, `${path} 里找不到表头 ${header}`);
  assert.ok(lines[start + 1].startsWith('|---'), `${path} 的表头后不是分隔行`);
  const rows = [];
  for (let index = start + 2; index < lines.length && lines[index].startsWith('|'); index += 1) {
    rows.push({ line: index + 1, cell: lines[index].slice(1).split('|')[0].trim(), text: lines[index] });
  }
  return rows;
}

/** 仓库里被跟踪的 vendor 文件数（skills/ 下；未跟踪与忽略项不计）。 */
function trackedVendorFiles() {
  const out = execFileSync('git', ['ls-files', '--', 'skills'], { cwd: ROOT, encoding: 'utf8' });
  return out.split('\n').filter(Boolean).length;
}

/** 版本行声明的 vendor 文件数（中文 `vendor 13225 files`，英文 `the vendor tree is now 13225 files`）。 */
function vendorFilesOf(text) {
  const match = /vendor(?:\s+tree)?(?:\s+is\s+now)?\s+([\d,]+)\s+files/i.exec(text);
  return match ? Number(match[1].replaceAll(',', '')) : null;
}

/** 版本行声明的增删数（中文 `+34 文件 / −0`，英文 `adds 34 files, removes none`）。 */
function addedRemovedOf(text) {
  let match = /skills 面\s*\+(\d+)[^/]*\/\s*[−-](\d+)/.exec(text);
  if (match) return { added: Number(match[1]), removed: Number(match[2]) };
  match = /skill surface adds (\d+)[^,]*,\s*removes (none|\d+)/.exec(text);
  if (match) return { added: Number(match[1]), removed: match[2] === 'none' ? 0 : Number(match[2]) };
  return null;
}

/** 一个单元格里的 tag（`v6.7.0-r1` … `r2` 这种合并行只取第一个，合并行都在表头侧）。 */
function tagsOf(rows) {
  return rows.map(({ cell }) => {
    const match = /`(v\d[^`]*)`/.exec(cell);
    assert.ok(match, `版本表首列缺少 tag：${cell}`);
    return match[1];
  });
}

test('README 双语版本表恰是 AGENTS §5 末尾的 5 个 tag，且顺序一致', () => {
  const history = tagsOf(tableRows('AGENTS.md', '| 版本（tag） | 详细说明 |'));
  const zh = tagsOf(tableRows('README.md', '| 版本（tag） | 说明 |'));
  const en = tagsOf(tableRows('README.en.md', '| Version (tag) | Notes |'));

  assert.equal(zh.length, 5, `README.md 保留 ${zh.length} 行，规则是最近 5 个 tag`);
  assert.deepEqual(zh, en, 'README 双语版本表的 tag 与顺序必须一致');
  assert.deepEqual(zh, history.slice(-5), 'README 的 5 行必须是 AGENTS §5 的末尾 5 个 tag（按发布顺序）');
});

test('版本行声明的 vendor 文件数与仓库一致，且与相邻行的增删吻合', () => {
  const actual = trackedVendorFiles();
  const tables = [
    ['AGENTS.md', tableRows('AGENTS.md', '| 版本（tag） | 详细说明 |').slice(-5)],
    ['README.md', tableRows('README.md', '| 版本（tag） | 说明 |')],
    ['README.en.md', tableRows('README.en.md', '| Version (tag) | Notes |')],
  ];

  for (const [label, rows] of tables) {
    const latest = rows[rows.length - 1];
    const declared = vendorFilesOf(latest.text);
    assert.ok(declared !== null, `${label}:${latest.line} 未声明 vendor 文件数`);
    assert.equal(declared, actual, `${label}:${latest.line} 声明 vendor ${declared} files，仓库实际 ${actual}`);
    assert.ok(addedRemovedOf(latest.text), `${label}:${latest.line} 未声明 skills 面增删数`);
  }

  for (const [label, rows] of tables) {
    for (let index = 1; index < rows.length; index += 1) {
      const previous = vendorFilesOf(rows[index - 1].text);
      const current = vendorFilesOf(rows[index].text);
      const delta = addedRemovedOf(rows[index].text);
      if (previous === null || current === null || delta === null) continue;
      assert.equal(
        previous + delta.added - delta.removed,
        current,
        `${label}:${rows[index].line} 的 vendor ${current} files 与上一行 ${previous} 及声明的 +${delta.added}/−${delta.removed} 对不上`,
      );
    }
  }
});
