import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** 取出以 `header` 开头的表格的数据行（1-based 行号 + 首列文本）。 */
function tableRows(path, header) {
  const lines = readFileSync(join(ROOT, path), 'utf8').split('\n');
  const start = lines.findIndex((line) => line.startsWith(header));
  assert.notEqual(start, -1, `${path} 里找不到表头 ${header}`);
  assert.ok(lines[start + 1].startsWith('|---'), `${path} 的表头后不是分隔行`);
  const rows = [];
  for (let index = start + 2; index < lines.length && lines[index].startsWith('|'); index += 1) {
    rows.push({ line: index + 1, cell: lines[index].slice(1).split('|')[0].trim() });
  }
  return rows;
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
