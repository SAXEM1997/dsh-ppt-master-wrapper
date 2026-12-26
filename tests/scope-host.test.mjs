import { test } from 'node:test';
import assert from 'node:assert/strict';

import { mountToolScope, resolveVisibilityMode } from '../lib/scope-host.js';

/**
 * 步骤级可见性（2026-11-18 迁移）：`mountToolScope` 产出的 `when(context)` 是唯一
 * 可见性判定面。宿主每步对每个工具调用一次，条件必须**同步、永不抛**，并把一切
 * 不确定收敛成 `false`（`selected`）或 `true`（`global`）。
 *
 * 本文件只测判定器本身：不需要 restrict/guard/agent 生命周期——那套机制已删除，
 * 「装在别人身上的层」不再存在，因此也没有可测的安装/拆卸时序。
 */

/** 可控注册表：`list()` 现取、`resolveByPath` 可选。 */
function makeRegistry({ workspaces = [], resolveByPath, listThrows = false } = {}) {
  const calls = { list: 0, resolveByPath: [] };
  return {
    calls,
    registry: {
      list() {
        calls.list += 1;
        if (listThrows) throw new Error('registry.list exploded');
        return workspaces;
      },
      ...(resolveByPath === undefined
        ? {}
        : {
            async resolveByPath(cwd) {
              calls.resolveByPath.push(cwd);
              return resolveByPath(cwd);
            },
          }),
    },
  };
}

/** 假根 ctx：`inject` 立即（或延迟）回调；返回句柄供测试手动驱动注入。 */
function makeCtx({ registry, defer = false } = {}) {
  const pending = [];
  const handlers = new Map();
  const ctx = {
    inject(keys, callback) {
      assert.deepEqual(keys, ['workspaceRegistry']);
      if (defer) pending.push(callback);
      else callback({ workspaceRegistry: registry });
    },
    on(event, handler) {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    },
  };
  return {
    ctx,
    flush() {
      const list = pending.splice(0);
      for (const callback of list) callback({ workspaceRegistry: registry });
      return list.length;
    },
    emit(event) {
      handlers.get(event)?.();
    },
  };
}

/** 一个进行中的 Promise 控制器（测代际竞态用）。 */
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const tick = () => new Promise((done) => setImmediate(done));
const agent = (id, cwd) => ({ id, session: { header: cwd === undefined ? {} : { cwd } } });

test('resolveVisibilityMode: when 世代 → 0.3 的 include 世代 → 两者皆无即抛', () => {
  assert.equal(resolveVisibilityMode({ resolve: async () => ({}) }), 'when');
  // 0.2.2 同时具备 include 也仍走 when（先探测的世代优先，避免两代混用）
  assert.equal(resolveVisibilityMode({ resolve: async () => ({}), include() {}, getAll() {} }), 'when');
  assert.equal(resolveVisibilityMode({ register() {}, include() {}, getAll() {} }), 'include');
  // 半套 include（缺 getAll）不算能力：宿主查询面不完整
  assert.throws(() => resolveVisibilityMode({ include() {} }), /tools\.include/);
  assert.throws(() => resolveVisibilityMode({ register() {} }), /tools\.resolve/);
  assert.throws(() => resolveVisibilityMode(undefined), /tools\.include/);
});

test('global: when 恒 true，且完全不读注册表', () => {
  const { registry, calls } = makeRegistry({ listThrows: true });
  const { ctx } = makeCtx({ registry });
  const handle = mountToolScope(ctx, { scopeConfig: { mode: 'global', workspaceIds: ['w1'] } });

  for (let i = 0; i < 5; i += 1) assert.equal(handle.when({ agent: agent('a1', '/x') }), true);
  assert.equal(handle.when({ agent: agent('a2') }), true);
  assert.equal(handle.when(undefined), true);
  assert.equal(handle.when({ agent: null }), true);
  assert.equal(calls.list, 0, 'global 不读注册表（listThrows 也不会被触发）');
});

test('未配置 scope ⇒ global（与"没有该特性"同形）', () => {
  const { ctx } = makeCtx({});
  const handle = mountToolScope(ctx, {});
  assert.equal(handle.when({ agent: agent('a1', '/x') }), true);
});

test('selected: 会话成员命中 → 可见；名单为空 → 不可见', () => {
  const workspaces = [{ id: 'w1', path: '/repo/a', sessionIds: ['a1'] }];
  const { ctx } = makeCtx({ registry: makeRegistry({ workspaces }).registry });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  assert.equal(handle.when({ agent: agent('a1', '/elsewhere') }), true, '成员优先于路径');

  const empty = mountToolScope(makeCtx({ registry: makeRegistry({ workspaces }).registry }).ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: [] },
  });
  assert.equal(empty.when({ agent: agent('a1', '/repo/a') }), false, '空名单 fail-closed');
});

test('selected: 字符串路径命中且在工作区内 → 可见；界外 → 不可见', () => {
  const workspaces = [{ id: 'w1', path: '/repo/a', sessionIds: [] }];
  const { ctx } = makeCtx({ registry: makeRegistry({ workspaces }).registry });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  assert.equal(handle.when({ agent: agent('a1', '/repo/a') }), true);
  assert.equal(handle.when({ agent: agent('a2', '/repo/b') }), false);
  assert.equal(handle.when({ agent: agent('a3') }), false, '无 cwd fail-closed');
});

test('selected: 0.4.0 工作区实体（无 path，经 environments.mainDirectory）⇒ 首步同步命中', () => {
  // DSH 0.4.0 起 Workspace.path 移除：路径在 defaultEnvironmentId 指向的 environment 里。
  const workspaces = [{ id: 'w1', defaultEnvironmentId: 'e1', title: 'A', sessionIds: [] }];
  const registry = {
    list() { return workspaces; },
    environments: {
      mainDirectory(id) {
        if (id !== 'e1') throw new Error('unknown environment');
        return '/repo/a';
      },
    },
  };
  const handle = mountToolScope(makeCtx({ registry }).ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  assert.equal(handle.when({ agent: agent('a1', '/repo/a') }), true, '不经异步精化即命中');
  assert.equal(handle.when({ agent: agent('a2', '/repo/b') }), false);
});

test('selected: 0.4.0 实体缺 path 且 environments 查不到 ⇒ fail-closed、不抛', () => {
  const registry = {
    list() { return [{ id: 'w1', defaultEnvironmentId: 'e-missing', sessionIds: [] }]; },
    environments: { mainDirectory() { throw new Error('unknown environment'); } },
  };
  const handle = mountToolScope(makeCtx({ registry }).ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  assert.equal(handle.when({ agent: agent('a1', '/repo/a') }), false);
});

test('selected: 路径相等但工作区不在名单 → 不可见（isVisible 严格序）', () => {
  const workspaces = [{ id: 'w1', path: '/repo/a', sessionIds: [] }];
  const { ctx } = makeCtx({ registry: makeRegistry({ workspaces }).registry });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w2'] },
  });
  assert.equal(handle.when({ agent: agent('a1', '/repo/a') }), false);
});

test('selected: 注册表注入未到 ⇒ fail-closed，且只告警一次', () => {
  const warnings = [];
  const { ctx } = makeCtx({ registry: undefined, defer: true });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
    warn: (message) => warnings.push(message),
  });
  assert.equal(handle.when({ agent: agent('a1', '/repo/a') }), false);
  assert.equal(handle.when({ agent: agent('a1', '/repo/a') }), false);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /workspaceRegistry/);
});

test('selected: list() 抛错 ⇒ fail-closed，不升级成步骤失败', () => {
  const { ctx } = makeCtx({ registry: makeRegistry({ listThrows: true }).registry });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  assert.equal(handle.when({ agent: agent('a1', '/repo/a') }), false);
});

test('异步精化：字符串未命中 → 首步不可见，resolveByPath 命中后下一步可见', async () => {
  const workspaces = [{ id: 'w1', path: '/repo/real', sessionIds: [] }];
  const { registry, calls } = makeRegistry({
    workspaces,
    resolveByPath: async () => ({ id: 'w1' }),
  });
  const { ctx } = makeCtx({ registry });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });

  const user = agent('a1', '/repo/link');
  assert.equal(handle.when({ agent: user }), false, '精化前本步不可见');
  await tick();
  assert.equal(calls.resolveByPath.length, 1);
  assert.equal(handle.when({ agent: user }), true, '精化后下一步可见');
});

test('异步精化失败 ⇒ 保持不可见，且不抛', async () => {
  const workspaces = [{ id: 'w1', path: '/repo/real', sessionIds: [] }];
  const { registry } = makeRegistry({
    workspaces,
    resolveByPath: async () => {
      throw new Error('nope');
    },
  });
  const { ctx } = makeCtx({ registry });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  const user = agent('a1', '/repo/link');
  assert.equal(handle.when({ agent: user }), false);
  await tick();
  assert.equal(handle.when({ agent: user }), false);
});

test('精化结果按 agent 节流：同一 agent 连续步不重复排精化', async () => {
  const workspaces = [{ id: 'w1', path: '/repo/real', sessionIds: [] }];
  const { registry, calls } = makeRegistry({
    workspaces,
    resolveByPath: async () => ({ id: 'w2' }),
  });
  const { ctx } = makeCtx({ registry });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
    now: () => 1_000,
  });
  const user = agent('a1', '/repo/link');
  handle.when({ agent: user });
  handle.when({ agent: user });
  handle.when({ agent: user });
  await tick();
  assert.equal(calls.resolveByPath.length, 1);
});

test('配置热变更：同一 handle 下一步即按新配置判定', () => {
  const workspaces = [{ id: 'w1', path: '/repo/a', sessionIds: [] }];
  const { ctx } = makeCtx({ registry: makeRegistry({ workspaces }).registry });
  const config = { mode: 'global', workspaceIds: [] };
  const handle = mountToolScope(ctx, { scopeConfig: config });
  const user = agent('a1', '/repo/b');

  assert.equal(handle.when({ agent: user }), true);
  config.mode = 'selected';
  config.workspaceIds = ['w1'];
  assert.equal(handle.when({ agent: user }), false, 'selected 后立刻生效（volatile 现读）');
  config.mode = 'global';
  assert.equal(handle.when({ agent: user }), true);
});

test('代际：invalidate 后旧精化结果不得写回缓存', async () => {
  const workspaces = [{ id: 'w1', path: '/repo/real', sessionIds: [] }];
  const gate = deferred();
  const { registry } = makeRegistry({
    workspaces,
    resolveByPath: () => gate.promise,
  });
  const { ctx } = makeCtx({ registry });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  const user = agent('a1', '/repo/link');
  assert.equal(handle.when({ agent: user }), false);
  handle.invalidate();
  gate.resolve({ id: 'w1' });
  await tick();
  assert.equal(handle.when({ agent: user }), false, '旧代际结果被丢弃');
});

test('dispose 后 when 恒 false，且不排精化', () => {
  const workspaces = [{ id: 'w1', path: '/repo/a', sessionIds: [] }];
  const { registry, calls } = makeRegistry({ workspaces });
  const { ctx } = makeCtx({ registry });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  handle.dispose();
  assert.equal(handle.when({ agent: agent('a1', '/repo/a') }), false);
  assert.equal(calls.list, 0);
  assert.deepEqual(handle.hostState(), { state: 'pending', reason: '作用域已释放' });
});

test('when 永不抛：agent 的 id 取用抛错时按不可见处理', () => {
  const { ctx } = makeCtx({ registry: makeRegistry({ workspaces: [] }).registry });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  const hostile = {
    get id() {
      throw new Error('boom');
    },
  };
  assert.equal(handle.when({ agent: hostile }), false);
  assert.equal(handle.when({ get agent() { throw new Error('boom'); } }), false);
});

test('注入晚到：flush 之前 fail-closed，到达后老会话按路径命中', async () => {
  const workspaces = [{ id: 'w1', path: '/repo/a', sessionIds: [] }];
  const { ctx, flush } = makeCtx({ registry: makeRegistry({ workspaces }).registry, defer: true });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  const user = agent('a1', '/repo/a');
  assert.equal(handle.when({ agent: user }), false);
  assert.equal(flush(), 1);
  assert.equal(handle.when({ agent: user }), true);
});

test('缓存按 agent 对象：同 id 的新会话对象不继承旧的 realpath 命中（cwd 移出工作区）', async () => {
  const workspaces = [{ id: 'w1', path: '/repo/real', sessionIds: [] }];
  const { registry } = makeRegistry({ workspaces, resolveByPath: async () => ({ id: 'w1' }) });
  const { ctx } = makeCtx({ registry });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });

  const first = agent('reused-id', '/repo/link');
  assert.equal(handle.when({ agent: first }), false);
  await tick();
  assert.equal(handle.when({ agent: first }), true);

  const second = agent('reused-id', '/repo/outside');
  assert.equal(handle.when({ agent: second }), false, '同 id 新对象不得继承旧结论');
});

test('精化命中后 cwd 消失：无 cwd 一律不可见（不得读旧缓存）', async () => {
  const workspaces = [{ id: 'w1', path: '/repo/real', sessionIds: [] }];
  const { registry } = makeRegistry({ workspaces, resolveByPath: async () => ({ id: 'w1' }) });
  const { ctx } = makeCtx({ registry });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  const user = { id: 'a1', session: { header: { cwd: '/repo/link' } } };
  handle.when({ agent: user });
  await tick();
  assert.equal(handle.when({ agent: user }), true);

  delete user.session.header.cwd;
  assert.equal(handle.when({ agent: user }), false, '同一对象丢 cwd 后不得继续可见');
});

test('确定性 no-match 落负缓存：后续步骤不再触发 resolveByPath', async () => {
  const workspaces = [{ id: 'w1', path: '/repo/real', sessionIds: [] }];
  const { registry, calls } = makeRegistry({ workspaces, resolveByPath: async () => undefined });
  const { ctx } = makeCtx({ registry });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  const user = agent('a1', '/repo/elsewhere');
  assert.equal(handle.when({ agent: user }), false);
  await tick();
  assert.equal(calls.resolveByPath.length, 1);
  for (let i = 0; i < 5; i += 1) assert.equal(handle.when({ agent: user }), false);
  assert.equal(calls.resolveByPath.length, 1, 'no-match 不重试');
});

test('瞬时失败重试有界：最多 MAX_UNRESOLVED_RETRIES 次', async () => {
  const workspaces = [{ id: 'w1', path: '/repo/real', sessionIds: [] }];
  const { registry, calls } = makeRegistry({
    workspaces,
    resolveByPath: async () => {
      throw new Error('boom');
    },
  });
  const { ctx } = makeCtx({ registry });
  let t = 0;
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
    now: () => t,
  });
  const user = agent('a1', '/repo/x');
  for (let i = 0; i < 6; i += 1) {
    assert.equal(handle.when({ agent: user }), false);
    t += 3000;
    await tick();
  }
  assert.equal(calls.resolveByPath.length, 3, '瞬时失败最多重试 3 次');
});

test('一步一结论：同一 context 对象内精化落定也不改变本步答案', async () => {
  const workspaces = [{ id: 'w1', path: '/repo/real', sessionIds: [] }];
  const { registry } = makeRegistry({ workspaces, resolveByPath: async () => ({ id: 'w1' }) });
  const { ctx } = makeCtx({ registry });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  const context = { agent: agent('a1', '/repo/link') };
  assert.equal(handle.when(context), false);
  await tick();
  assert.equal(handle.when(context), false, '同一步（同一 context）三工具结论必须一致');
  assert.equal(handle.when({ agent: context.agent }), true, '下一步用新 context 才看到精化结果');
});

test('两类注册表失败各占一条告警：启动期 pending 不会吃掉 list() 抛错', () => {
  const warnings = [];
  const { registry } = makeRegistry({ listThrows: true });
  const { ctx, flush } = makeCtx({ registry, defer: true });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
    warn: (message) => warnings.push(message),
  });

  // ① 注入未到：selected 下 fail-closed，并留下"尚未注入"这一条。
  assert.equal(handle.when({ agent: agent('a1', '/a') }), false);
  assert.equal(warnings.filter((line) => /尚未注入/.test(line)).length, 1);

  // ② 注入到达后 list() 抛错：要能报出"读取失败"，不能被上一条吃掉。
  flush();
  assert.equal(handle.when({ agent: agent('a1', '/a') }), false);
  assert.equal(warnings.filter((line) => /读取失败/.test(line)).length, 1, 'list() 抛错必须单独告警一次');
});

test('非法配置：selected + 空名单 fail-closed，且只告警一次', () => {
  const warnings = [];
  const { ctx } = makeCtx({ registry: makeRegistry({ workspaces: [] }).registry });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'bogus', workspaceIds: [] },
    warn: (message) => warnings.push(message),
  });
  assert.equal(handle.when({ agent: agent('a1', '/repo/a') }), false);
  assert.equal(handle.when({ agent: agent('a2', '/repo/b') }), false);
  assert.equal(warnings.filter((line) => /配置非法/.test(line)).length, 1);
});

test('volatile 换代：invalidate 后负缓存作废，新工作区可命中', async () => {
  const workspaces = [{ id: 'w1', path: '/repo/a', sessionIds: [] }];
  const { registry } = makeRegistry({ workspaces, resolveByPath: async () => undefined });
  const { ctx, emit } = makeCtx({ registry });
  const config = { mode: 'selected', workspaceIds: ['w1'] };
  const handle = mountToolScope(ctx, { scopeConfig: config });
  const user = agent('a1', '/repo/b');
  assert.equal(handle.when({ agent: user }), false);
  await tick();

  workspaces.push({ id: 'w2', path: '/repo/b', sessionIds: [] });
  config.workspaceIds = ['w1', 'w2'];
  emit('loader/volatile-update');
  assert.equal(handle.when({ agent: user }), true, '换代后按新清单重判');
});

test('no-match 负缓存与注册表指纹绑定：清单不变不重排，新增工作区后重排命中', async () => {
  const workspaces = [{ id: 'w1', path: '/repo/real', sessionIds: [] }];
  let hit;
  const { registry, calls } = makeRegistry({ workspaces, resolveByPath: async () => hit });
  const { ctx } = makeCtx({ registry });
  let t = 1_000;
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1', 'w2'] },
    now: () => t,
  });
  const user = agent('a1', '/repo/new');

  assert.equal(handle.when({ agent: user }), false);
  await tick();
  assert.equal(calls.resolveByPath.length, 1);
  assert.equal(handle.when({ agent: user }), false, '指纹不变 ⇒ 复用负结论');
  await tick();
  assert.equal(calls.resolveByPath.length, 1, '清单不变时不再精化');

  hit = { id: 'w2' };
  workspaces.push({ id: 'w2', path: '/repo/other', sessionIds: [] });
  t += 3_000;
  assert.equal(handle.when({ agent: user }), false);
  await tick();
  assert.equal(calls.resolveByPath.length, 2, '指纹变了 ⇒ 重排一次');
  assert.equal(handle.when({ agent: user }), true, '新工作区立即生效，不必重启');
});

test('裸 agent 对象不走步缓存：cwd 变更立即反映', () => {
  const workspaces = [{ id: 'w1', path: '/repo/real', sessionIds: [] }];
  const { registry } = makeRegistry({ workspaces });
  const { ctx } = makeCtx({ registry });
  const handle = mountToolScope(ctx, { scopeConfig: { mode: 'selected', workspaceIds: ['w1'] } });
  const user = agent('a1', '/repo/real');

  assert.equal(handle.when(user), true);
  user.session.header.cwd = '/elsewhere';
  assert.equal(handle.when(user), false, '同一 agent 对象第二次调用必须重算');
});

test('精化按成员命中：移出工作区名单后下一步不可见', async () => {
  const workspaces = [{ id: 'w1', path: '/repo/other', sessionIds: ['a1'] }];
  let calls = 0;
  const registry = { list() { calls += 1; return calls === 1 ? [] : workspaces; } };
  const { ctx } = makeCtx({ registry });
  const handle = mountToolScope(ctx, { scopeConfig: { mode: 'selected', workspaceIds: ['w1'] } });
  const user = agent('a1', '/repo/x');

  assert.equal(handle.when({ agent: user }), false, '首步名单为空 ⇒ 先排精化');
  await tick();
  assert.equal(handle.when({ agent: user }), true, '精化按成员命中');

  workspaces[0].sessionIds = [];
  assert.equal(handle.when({ agent: user }), false, '成员被移出后不得沿用旧正缓存');
});

test('同一对象 cwd 变更：正缓存绑定 cwd，移出工作区后立即不可见', async () => {
  const workspaces = [{ id: 'w1', path: '/repo/real', sessionIds: [] }];
  const { registry } = makeRegistry({ workspaces, resolveByPath: async () => ({ id: 'w1' }) });
  const { ctx } = makeCtx({ registry });
  const handle = mountToolScope(ctx, {
    scopeConfig: { mode: 'selected', workspaceIds: ['w1'] },
  });
  const user = { id: 'a1', session: { header: { cwd: '/repo/link' } } };
  handle.when({ agent: user });
  await tick();
  assert.equal(handle.when({ agent: user }), true);

  user.session.header.cwd = '/repo/outside';
  assert.equal(handle.when({ agent: user }), false, 'cwd 变了就不能沿用旧的精化命中');
});
