import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createScopeRegistry, mountToolScope } from '../lib/scope-host.js';

/**
 * 0.3 世代（`tools.include` + `getAll(scope)`）的可见范围适配器。
 *
 * 与 `when` 世代共用同一个判定核（`mountToolScope`），差别只在调用形状：宿主把**查看者
 * scope**（agent）交给 `getAll(scope)` / `get(name, scope)`，而不是每步问一次 `when`。
 * 本文件钉住三条宿主侧硬约束：
 *  1. **永不抛**——`include()` 装载时会同步调一次 `getAll()`，步骤捕获也在同步路径上；
 *  2. **同步**——不能返回 Promise，异步精化只排后台；
 *  3. **未指明查看者时 fail-closed**（`selected`），与 0.2 世代「步外不可执行」等价。
 */

/** 可控注册表：`list()` 现取、`resolveByPath` 可选。 */
function makeRegistry({ workspaces = [], resolveByPath, listThrows = false } = {}) {
  return {
    registry: {
      list() {
        if (listThrows) throw new Error('registry.list exploded');
        return workspaces;
      },
      ...(resolveByPath === undefined ? {} : { async resolveByPath(cwd) { return resolveByPath(cwd); } }),
    },
  };
}

/** 假根 ctx：`inject` 立即回调；`on` 记下 volatile 处理器供测试触发。 */
function makeCtx({ registry } = {}) {
  const handlers = new Map();
  const ctx = {
    inject(keys, callback) {
      assert.deepEqual(keys, ['workspaceRegistry']);
      callback({ workspaceRegistry: registry });
    },
    on(event, handler) {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    },
  };
  return { ctx, emit: (event) => handlers.get(event)?.() };
}

const agent = (id, cwd) => ({ id, session: { header: cwd === undefined ? {} : { cwd } } });
const DEFINITIONS = Object.freeze([
  { name: 'ppt_master_info', marker: 'info' },
  { name: 'ppt_master_check_env', marker: 'check' },
  { name: 'ppt_master_setup_deps', marker: 'setup' },
]);

/** 挂载判定器并包成注册表（生产路径的同一组合）。 */
function mount({ registry, scopeConfig }) {
  const { ctx, emit } = makeCtx({ registry });
  const handle = mountToolScope(ctx, { scopeConfig });
  return { handle, emit, scopeRegistry: createScopeRegistry({ visibleToScope: handle.visibleToScope, definitions: DEFINITIONS }) };
}

test('global: 任意查看者（含未指明）都拿到全部三个工具', () => {
  const { scopeRegistry } = mount({
    registry: makeRegistry({ listThrows: true }).registry,
    scopeConfig: { mode: 'global', workspaceIds: [] },
  });

  assert.deepEqual(scopeRegistry.getAll().map((d) => d.name), DEFINITIONS.map((d) => d.name));
  assert.deepEqual(scopeRegistry.getAll(agent('a1', '/x')).map((d) => d.name), DEFINITIONS.map((d) => d.name));
  assert.equal(scopeRegistry.get('ppt_master_info', agent('a1', '/x'))?.marker, 'info');
  assert.equal(scopeRegistry.get('ppt_master_info')?.marker, 'info');
  assert.equal(scopeRegistry.get('nope', agent('a1', '/x')), undefined);
});

test('selected: 未指明查看者一律不可见（与 0.2 的「步外不可执行」对齐）', () => {
  const { scopeRegistry } = mount({
    registry: makeRegistry({ workspaces: [{ id: 'w1', path: '/w1', sessionIds: [] }] }).registry,
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });

  assert.deepEqual(scopeRegistry.getAll(), []);
  assert.deepEqual(scopeRegistry.getAll(undefined), []);
  assert.deepEqual(scopeRegistry.getAll(null), []);
  assert.equal(scopeRegistry.get('ppt_master_info', undefined), undefined);
});

test('selected: 名单内工作区的 agent 可见，名单外不可见', () => {
  const workspaces = [{ id: 'w1', path: '/w1', sessionIds: [] }, { id: 'w2', path: '/w2', sessionIds: [] }];
  const { scopeRegistry } = mount({
    registry: makeRegistry({ workspaces }).registry,
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });

  assert.deepEqual(scopeRegistry.getAll(agent('a1', '/w1')).map((d) => d.name), DEFINITIONS.map((d) => d.name));
  assert.deepEqual(scopeRegistry.getAll(agent('a2', '/w2')), []);
  assert.equal(scopeRegistry.get('ppt_master_info', agent('a2', '/w2')), undefined);
});

test('selected: 配置换代后同一 agent 的结论立即跟着变（缓存失效）', () => {
  const workspaces = [{ id: 'w1', path: '/w1', sessionIds: [] }, { id: 'w2', path: '/w2', sessionIds: [] }];
  const scopeConfig = { mode: 'selected', workspaceIds: ['w1'] };
  const { scopeRegistry, emit } = mount({ registry: makeRegistry({ workspaces }).registry, scopeConfig });

  const a1 = agent('a1', '/w1');
  const a2 = agent('a2', '/w2');
  assert.equal(scopeRegistry.getAll(a1).length, 3);
  assert.equal(scopeRegistry.getAll(a2).length, 0);

  // 宿主对 volatile-only 变更不重挂插件，只 emit 事件——判定必须现读配置。
  scopeConfig.workspaceIds = ['w2'];
  emit('loader/volatile-update');

  assert.equal(scopeRegistry.getAll(a1).length, 0);
  assert.equal(scopeRegistry.getAll(a2).length, 3);
});

test('selected: 工作区新增后 emit 即命中（负缓存按注册表指纹重排）', () => {
  const workspaces = [{ id: 'w1', path: '/w1', sessionIds: [] }];
  const scopeConfig = { mode: 'selected', workspaceIds: ['w1', 'w3'] };
  const { scopeRegistry, emit } = mount({ registry: makeRegistry({ workspaces }).registry, scopeConfig });

  const a3 = agent('a3', '/w3');
  // 第一问：注册表里没有 /w3 ⇒ 确定性 no-match 落负缓存（指纹绑定）。
  assert.equal(scopeRegistry.getAll(a3).length, 0);
  // 注册表新增工作区（真宿主没有变更事件，只能靠 emit 失效 + 指纹变化重排）。
  workspaces.push({ id: 'w3', path: '/w3', sessionIds: [] });
  emit('loader/volatile-update');
  assert.equal(scopeRegistry.getAll(a3).length, 3, '指纹变化后必须重排 ⇒ 否则 fail-closed 会退化成 fail-stuck');
});

test('selected: 注册表未注入 / list() 抛错 ⇒ 不可见且不抛（装载期 getAll() 亦然）', () => {
  const pending = mount({ registry: undefined, scopeConfig: { mode: 'selected', workspaceIds: ['w1'] } });
  assert.deepEqual(pending.scopeRegistry.getAll(agent('a1', '/w1')), []);

  const broken = mount({
    registry: makeRegistry({ listThrows: true }).registry,
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  assert.deepEqual(broken.scopeRegistry.getAll(agent('a1', '/w1')), []);
});

test('selected: agent 无 cwd ⇒ 不可见（不做路径判定）', () => {
  const { scopeRegistry } = mount({
    registry: makeRegistry({ workspaces: [{ id: 'w1', path: '/w1', sessionIds: [] }] }).registry,
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  assert.deepEqual(scopeRegistry.getAll(agent('a1')), []);
});

test('dispose 后一律不可见（即使 global）', () => {
  const { handle, scopeRegistry } = mount({
    registry: makeRegistry({ workspaces: [] }).registry,
    scopeConfig: { mode: 'global', workspaceIds: [] },
  });
  assert.equal(scopeRegistry.getAll(agent('a1', '/x')).length, 3);
  handle.dispose();
  assert.deepEqual(scopeRegistry.getAll(agent('a1', '/x')), []);
  assert.deepEqual(scopeRegistry.getAll(), []);
});

test('getAll 永不抛：visibleToScope 自身抛错也收敛成空', () => {
  const scopeRegistry = createScopeRegistry({
    visibleToScope: () => {
      throw new Error('boom');
    },
    definitions: DEFINITIONS,
  });
  assert.deepEqual(scopeRegistry.getAll(agent('a1', '/x')), []);
  assert.equal(scopeRegistry.get('ppt_master_info', agent('a1', '/x')), undefined);
});

test('适配器返回的定义顺序与传入一致（宿主按声明顺序渲染）', () => {
  const scopeRegistry = createScopeRegistry({ visibleToScope: () => true, definitions: DEFINITIONS });
  assert.deepEqual(scopeRegistry.getAll(undefined).map((d) => d.marker), ['info', 'check', 'setup']);
  // 空定义集（例如上游工具面变化）不炸
  const empty = createScopeRegistry({ visibleToScope: () => true, definitions: [] });
  assert.deepEqual(empty.getAll(), []);
});

test('getAll/get 返回同一批定义对象（宿主按身份比较 declares，克隆即 UNKNOWN_TOOL）', () => {
  // 0.3 的执行期：`ToolStep.capture()` 存下 `getAll(agent)` 的条目，`execute()` 用
  // `declares(entry)` 做**身份**比较（`entries.get(name) === entry`，见 dsh-tools
  // 的 `ToolStep.declares`）。我们若在 `getAll`/`get` 里克隆定义（`{...d}`），身份断链，
  // 三个工具每次调用都会 `UNKNOWN_TOOL`。这条用例就是那个性质的守卫。
  const { scopeRegistry } = mount({
    registry: makeRegistry({ workspaces: [{ id: 'w1', path: '/w1', sessionIds: [] }] }).registry,
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  const agentA = agent('a1', '/w1');
  const first = scopeRegistry.getAll(agentA);
  const second = scopeRegistry.getAll(agentA);
  assert.equal(first.length, 3);
  assert.equal(first[0], second[0], '两次 getAll 必须返回同一批对象');
  for (const definition of first) {
    assert.equal(scopeRegistry.get(definition.name, agentA), definition, 'get 必须返回同一对象');
  }
  assert.equal(first[0], DEFINITIONS[0], '也不得克隆传入的定义');
});

test('selected: 形如 { agent } 的 scope 不写步缓存——配置换代后同一对象立即翻转', () => {
  // `when` 会把「带 agent 字段的对象」当步上下文缓存，且该缓存按设计不随 invalidate 清空
  // （同一步三工具复用同一 context 的一致性要求）。0.3 的 scope 正常不带 agent 字段，
  // 但一旦调用方传了 `{ agent }`，走 when 就会把结论钉死到会话结束（fail-open）。
  const workspaces = [{ id: 'w1', path: '/w1', sessionIds: [] }, { id: 'w2', path: '/w2', sessionIds: [] }];
  const scopeConfig = { mode: 'selected', workspaceIds: ['w1'] };
  const { scopeRegistry, emit } = mount({ registry: makeRegistry({ workspaces }).registry, scopeConfig });
  const shapeLikeStepContext = { agent: agent('a1', '/w1') };

  assert.equal(scopeRegistry.getAll(shapeLikeStepContext).length, 3);
  scopeConfig.workspaceIds = ['w2'];
  emit('loader/volatile-update');
  assert.deepEqual(scopeRegistry.getAll(shapeLikeStepContext), [], '同一对象必须立刻跟着配置变');
});

test('定义集里重名 ⇒ 构造期 fail-loud（selected 下宿主看不到我们，冲突会推迟到每步抛）', () => {
  assert.throws(
    () => createScopeRegistry({
      visibleToScope: () => true,
      definitions: [{ name: 'ppt_master_info' }, { name: 'ppt_master_info' }],
    }),
    /工具名重复：ppt_master_info/,
  );
});
