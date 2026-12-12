/**
 * dsh-ppt-master wrapper entry: registers the packaged ppt-master skill set on
 * `ctx.skills`, exposes the three model-facing tools on `ctx.tools`, and declares
 * the cordis `Config` schema behind the venv-isolation settings page.
 *
 * Zero *declared* npm dependencies (package.json carries none). The Config schema is
 * built from the host-provided `@deepseek-ai/schemastery`, resolved in two steps: a
 * plain ESM bare import first (a normally installed plugin is resolved by Node from
 * the profile's `node_modules`), then — only for a symlinked `link:` checkout, where
 * the package is unreachable from inside the package — the env location chain plus
 * `createRequire` anchored there, spec §5.1/§6.1⓪.
 * Resolution failure is **fail-loud at module load**: the whole plugin (and with it
 * the vendor skill surface) is unavailable, never a Config-less degradation.
 *
 * @module dsh-ppt-master-wrapper
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { createScopeRegistry, mountToolScope, resolveVisibilityMode } from './lib/scope-host.js';
import { createSkillProvider, parseFrontmatter } from './lib/skill-provider.js';
import { createTools } from './lib/tools.js';
import { assembleInjectionBag, effectiveInterpreter, snapshotVenvConfig } from './lib/venv.js';
import {
  TEMPLATES_DEFAULTS,
  snapshotTemplatesConfig,
  syncTemplates,
  templatesLocalDir,
  templatesSkillDir,
} from './lib/templates.js';

export const name = 'dsh-ppt-master-wrapper';

/** `skills` is a hard dependency; `tools` is probed at apply time and degraded. */
export const inject = ['skills', 'tools'];

/** This package's root directory (the entry sits at the package root). */
const PACKAGE_ROOT = dirname(fileURLToPath(import.meta.url));

// ─── 宿主 schemastery 受控解析（spec §5.1 / §6.1⓪）────────────────

/** 非空字符串 → 原值；否则 null（空串环境变量视为未设置，与 compat 脚本同判据）。 */
function nonEmpty(value) {
  return typeof value === 'string' && value !== '' ? value : null;
}

/** 存在且是目录（探测判据；statSync 失败按不存在计）。 */
function isDirectory(path) {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 定位宿主 profile 的 `node_modules`（插件侧 **env 四级**，无 explicit 参数可用）。
 *
 * ① `$DSH_NODE_MODULES`
 * ② `$DSH_PROFILE_DIR/node_modules`
 * ③ `$DSH_HOME/profiles/$DSH_PROFILE/node_modules`（两级都要有值）
 * ④ `$DSH_HOME/profiles/node_modules`
 *
 * 与 `scripts/check-dsh-compat.mjs` 的 `resolveDshModules` 前四级**语义相同、各自实现**
 * （插件不得反向 import `scripts/`：循环依赖 + CLI 副作用）。**有意收窄**：插件侧不含
 * 该脚本的 explicit 级，也不含第五级未命中时 `$DSH_HOME/profiles/<star>/node_modules` 的
 * 无序扫描回落——装载期不做候选消歧，未命中即 fail-loud（§6.1⓪ 触发面）。
 *
 * @returns {{ dir: string|null, via: string|null, attempted: string[] }}
 */
function locateDshModules() {
  const env = process.env;
  const home = nonEmpty(env?.DSH_HOME);
  const tiers = [
    ['DSH_NODE_MODULES', nonEmpty(env?.DSH_NODE_MODULES)],
    [
      'DSH_PROFILE_DIR',
      nonEmpty(env?.DSH_PROFILE_DIR) === null ? null : join(env.DSH_PROFILE_DIR, 'node_modules'),
    ],
    [
      'DSH_HOME/DSH_PROFILE',
      home !== null && nonEmpty(env?.DSH_PROFILE) !== null
        ? join(home, 'profiles', env.DSH_PROFILE, 'node_modules')
        : null,
    ],
    ['DSH_HOME/profiles', home === null ? null : join(home, 'profiles', 'node_modules')],
  ];

  const attempted = [];
  for (const [via, dir] of tiers) {
    if (dir === null) continue;
    attempted.push(`${via}=${dir}`);
    if (isDirectory(dir)) return { dir, via, attempted };
  }
  return { dir: null, via: null, attempted };
}

/**
 * 解析宿主 `@deepseek-ai/schemastery`（async；顶层 `await` 调用，见下）。
 *
 * 解析顺序两段：
 * ① **裸导入**。装好的插件由 Node 从 profile 的 `node_modules` 解析（提升或 peer 安装
 *    都命中），**不依赖任何环境变量**——`DSH_HOME` / `DSH_PROFILE` / `DSH_PROFILE_DIR`
 *    只由 `dsh-shell-env` 在每次 shell 调用时现造，宿主进程里恒为空，`dsh-app-boot` 的
 *    `.env` 分层又把 `DSH_*` 前缀列入 bootstrap-only 直接拒绝。`exports.import` 指向 ESM
 *    构建，顺带绕开下面 CJS 路径的 `require(esm)` 竞态（issue #36）。
 * ② 裸导入未命中（`link:` 的符号链接 checkout：包内向上找不到 profile）→ env 定位链。
 *
 * `createRequire` **必须以定位到的 node_modules 为锚**（锚点取该目录下的占位文件路径，
 * 且先经 `resolve` 落成绝对路径——定位命中的 `dir` 可能是相对拼写）：
 * 锚在 `index.js` 上即便 `DSH_PROFILE_DIR` 正确也会 `MODULE_NOT_FOUND`（本机实测）——
 * 本包被符号链接装载，从包内向上找不到 profile 的 node_modules。
 *
 * 与原同步版的唯一行为差：先**顺序 `await import()` 预热 cosmokit**，再同步
 * `require('@deepseek-ai/schemastery')`。根因（DSH 0.2.2-rc.1 上 6/6 复现，issue #36）：
 * schemastery `lib/index.cjs:1` 同步 `require()` ESM-only 的 cosmokit，而 cordis 以并行
 * 动态 `import()` 装载插件——cosmokit 尚未加载完时该 require 抛
 * `ERR_REQUIRE_ESM_RACE_CONDITION`（"not yet fully loaded"）。Node 自身的报错建议正是
 * "Try await-ing the import() sequentially in a loop instead"：顺序 import 等同一份加载
 * 完成后再 require，即可命中已加载态。预热失败一律吞掉、落回原 require 路径（stub SDK
 * 测试环境里 cosmokit 根本不存在，仍走老路；真失败仍由下面 require 的同一条点名诊断
 * 报出，文案约束不变）。本包 `type: module`，顶层 await 可用；`z` 只用于其后 `Config`。
 *
 * 任一级未命中或 require 失败 → 在**模块加载期**抛出（不捕获、不降级为无 Config 导出）。
 * 错误文案约束（Task 5 Step 3a）：不得含「用法 / unknown / 未知」（否则 compat 的
 * `CLI: 未知参数 → exit 1 usage 提示` 例会被装载期文案抢先匹配而不转红），也不得含
 * 「无法定位」（否则 `CLI: 无 --dsh-modules 且 env 无定位线索` 例取 `error.stdout` 的
 * 断言会被装载期文案污染）；包名 `@deepseek-ai/schemastery` 须留在**首行**（compat 的
 * 不可解析态子进程用例以它作唯一正向标记，`firstLine` 只上抛首行）。
 *
 * @returns {Promise<Function>} 可调用的 schemastery 命名空间（`object/string/boolean/union/const`）。
 * @throws {Error} 定位链未命中或宿主未安装该包。
 */
async function loadSchemastery() {
  let bareImportFailure = null;
  try {
    // `.default` 对两种形态都成立：ESM 构建 `export { Schema as default }`，CJS 替身
    // 经 ESM 装载时 `module.exports` 也落在 `default` 上。上游若改成纯命名导出
    // （只有 `Schema`、无 default），退回命名导出——否则失败点会退化成 `z.object`
    // 上的裸 TypeError，把「包在，但导出形态变了」误报成装载期定位失败。
    const mod = await import('@deepseek-ai/schemastery');
    return mod.default ?? mod.Schema ?? mod;
  } catch (error) {
    bareImportFailure = error;
  }

  const { dir, via, attempted } = locateDshModules();

  if (dir === null) {
    throw new Error(
      `@deepseek-ai/schemastery 未能解析：裸导入未命中（${bareImportFailure?.code ?? bareImportFailure}），`
        + `宿主 node_modules 定位链四级均未命中`
        + `（已探测：${attempted.length > 0 ? attempted.join('；') : '无任何级别可探测'}）。`
        + '正常安装下即表示 profile 未提升该包（重装依赖即可）；'
        + '或设置 DSH_NODE_MODULES / DSH_PROFILE_DIR / DSH_HOME(+DSH_PROFILE) '
        + '指向已安装该包的宿主 profile。',
    );
  }

  // `resolve` 先行：定位命中的 `dir` 允许是**相对拼写**（`DSH_NODE_MODULES=.`、相对
  // `DSH_PROFILE_DIR`——`isDirectory` 以宿主 cwd 为基即可命中），而 `createRequire` 只接受
  // 绝对路径/文件 URL：相对锚点会抛**不含包名**的裸 `ERR_INVALID_ARG_VALUE`，使 §6.1⓪ /
  // README 承诺的"点名宿主包的可诊断 fail-loud"在该可达配置下退化成一句参数错误
  // （Gate 3 G3-08，实测 `Received 'node_modules/noop-anchor.cjs'`）。锚点先解析为绝对路径，
  // 且 `createRequire` 本身也留在 try 内——即使锚点仍不可用，也归到同一条点名诊断，
  // 不泄漏裸 TypeError。
  const requireFromHost = createRequire(join(resolve(dir), 'noop-anchor.cjs'));
  try {
    // 预热的**解析锚点必须落在 schemastery 自己身上**：cosmokit 是它的依赖、不是本包的
    // 依赖，profile 根的提升副本只是 npm 布局的巧合。非提升布局（pnpm 严格）下根锚点
    // 解析不到，`catch` 一吞，预热就静默退化成旧行为——恰好在最可能中招的安装形态上。
    // 以 schemastery 入口为锚，命中的就是它随后 `require()` 的那一份 cosmokit。
    const requireFromSchemastery = createRequire(requireFromHost.resolve('@deepseek-ai/schemastery'));
    await import(pathToFileURL(requireFromSchemastery.resolve('@deepseek-ai/cosmokit')).href);
  } catch {
    // 预热失败（stub 环境无 cosmokit / 解析失败）不致命：落回下面 require，
    // 真失败仍由同一条点名诊断报出。
  }
  try {
    return requireFromHost('@deepseek-ai/schemastery');
  } catch (error) {
    throw new Error(
      `@deepseek-ai/schemastery 未能解析（node_modules=${dir}，via ${via}）: `
        + `${error?.message ?? error}`,
    );
  }
}

const z = await loadSchemastery();

// ─── Config 注解（spec §4.1/§5.1；模块加载期求值一次）────────────

/** 插件自身版本（package.json，模块加载期读一次）。 */
const PLUGIN_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8'))?.version ?? '（不可读）';
  } catch {
    return '（不可读）';
  }
})();

/** 上游 vendor 单一 skill 根＝`<包根>/skills/ppt-master`（本包只 vendor 它一个）。 */
const SKILL_DIR = join(PACKAGE_ROOT, 'skills', 'ppt-master');

/** 上游 skill 版本（vendor SKILL.md 的 `metadata.version`；不可读时降级为占位串）。 */
const UPSTREAM_VERSION = (() => {
  try {
    const parsed = parseFrontmatter(readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf8'));
    const version = parsed?.data?.metadata?.version;
    return typeof version === 'string' && version !== '' ? version : '（不可读）';
  } catch {
    return '（不可读）';
  }
})();

/**
 * 配置页版本注解：插件版本 / 上游版本 / SKILL_DIR——模块加载期求值并**烘焙进 schema
 * description**，模块缓存内不重求值。机制注记（spec §4.1）：设置页的 `applies:"live"`
 * 是宿主 describe 的固定输出，真正的可编辑性由字段 volatile 声明决定；本注解随插件
 * 升级（版本变化 → 模块重载）换代，**不随热重载换代**。
 */
const CONFIG_ANNOTATION =
  `ppt-master 包装层配置（插件版本 ${PLUGIN_VERSION}；上游 ppt-master ${UPSTREAM_VERSION}；`
  + `SKILL_DIR ${SKILL_DIR}）。venv 隔离开关、路径与个人母版库路径在此配置，`
  + '变更经宿主热重载即时生效。';

/** 打包的 `skills/` 根：apply 未收到 `skillRoots` 时个人母版库链接的落点依据。 */
const PACKAGED_SKILLS_ROOT = fileURLToPath(new URL('./skills/', import.meta.url));

/**
 * 原生配置页 schema（spec §5.1）。
 *
 * 三叶子**逐个** `.volatile()`（宿主惯例，如 dsh-agent-loop `maxParallelToolCalls`）：
 * 未标 volatile 的叶子宿主不出页、写入被拒；标注只钉叶子级、不两层叠加（嵌套标注在
 * 校验期即抛 ValidationError）。`.volatile()` 同时把解析值包成 `.get()` 引用对象，故
 * apply 边界必须经 `assembleInjectionBag` 去引用（`lib/venv.js`）。
 *
 * 默认值与 `lib/venv.js` 的 `VENV_DEFAULTS` 逐字一致（两提供者：cordis 校验填默认 vs
 * apply 自填）；路径形状约束不在 schema 层声明（schemastery 无法表达路径谓词），
 * 非法值可保存，反馈通道＝入口 skill「配置无效」态 + check_env 的 `venv.path=null`
 * 提示 + apply 期 warn（spec §5.1 编辑期校验闭环）。
 */
export const Config = z.object({
  venv: z.object({
    enabled: z
      .boolean()
      .default(false)
      .description(
        'venv 隔离开关：true 时在下方路径创建/复用独立 venv 并以其中解释器运行上游脚本；'
          + 'false（默认）沿用系统解释器（python3，缺失或低于 3.10 时回退 python）与系统 pip3。',
      )
      .volatile(),
    path: z
      .string()
      .default('~/.ppt-master/venv')
      .description(
        'venv 路径：~ 于使用处按 DSH 宿主进程 HOME 展开；须为绝对路径或 ~ 前缀'
          + '（相对路径判无效——venv 视为关闭并告警）。',
      )
      .volatile(),
    oldPathPolicy: z
      .union([z.const('keep'), z.const('delete')])
      .default('keep')
      .description(
        '路径变更后对旧标记 venv 的处理：keep（默认）保留待手动清理；'
          + 'delete 在下次 setup_deps 成功后删除（仅删带所有权标记的旧 venv）。',
      )
      .volatile(),
  }).description('venv 隔离与旧路径清理策略。'),
  scope: z.object({
    mode: z
      .union([z.const('global'), z.const('selected')])
      .default('global')
      .description(
        '工具可见范围：global（默认）＝所有工作区都能看到 ppt_master_* 三个工具；'
          + 'selected＝只有下方名单里的工作区能看到（不属于任何工作区的会话也看不到）。',
      )
      .volatile(),
    workspaceIds: z
      .array(z.string())
      .default([])
      .description(
        'selected 模式下可见的工作区 id 列表（工作区 id 可在插件页卡片的勾选列表里取，'
          + '无需手输）。名单为空时谁都看不到这三个工具。',
      )
      .volatile(),
  }).description('工具可见范围：仅影响 ppt_master_info / ppt_master_check_env / ppt_master_setup_deps 三个工具；技能条目不受影响。'),
  templates: z.object({
    localPath: z
      .string()
      .default(TEMPLATES_DEFAULTS.localPath)
      .description(
        '个人母版库路径（templates/local）：~ 于使用处按 DSH 宿主进程 HOME 展开；'
          + '插件装载与配置热更新时把包内 skills/ppt-master/templates/local 维护成指向该目录的'
          + '目录链接，故插件更新替换包目录后个人模板仍在。路径须为绝对路径或 ~ 前缀；'
          + '包内已有非空目录或文件时不动它（个人模板仍会随包更新丢失，需手动清空后重启）；'
          + '插件包由安装器持有时拒绝写入（pnpm 的 node_modules/.pnpm 布局，或软链形式的包目录）。',
      )
      .volatile(),
  }).description('个人母版库外置：让 templates/local 跨插件更新保留；装载与配置热更新时维护链接。'),
}).description(CONFIG_ANNOTATION);

// ─── apply ───────────────────────────────────────────────────────

/**
 * 组装「venv.path 无效」的降级日志正文（纯函数，apply 期与 volatile 更新期共用同一文案，
 * 保证两条通道不会各自漂移）。措辞与 R8 之前逐字一致——本修复只改**何时**报，不改**报什么**。
 *
 * @param {*} venv 已去引用的普通值（可能是 `undefined`：未配置）。
 * @param {string} reason `effectiveInterpreter` 给出的 `invalidReason`。
 * @returns {string} 单行告警正文。
 */
function invalidVenvWarning(venv, reason) {
  return `${name}: venv.path 无效（${reason}）——venv 视为关闭，按系统模式运行；`
    + `请在设置页修正 venv.path（当前值：${String(venv?.path)}）`;
}

/** 个人模板库外置失败的降级日志正文（apply 期与 volatile 更新期共用同一文案）。 */
function templatesWarning(outcome, localDir) {
  const target = outcome.effective ?? String(outcome.configured);
  if (outcome.state === 'shared-store') {
    return `${name}: 个人模板库未外置——插件包位于安装器管理的目录`
      + `（pnpm 的 node_modules/.pnpm，或调用方传入的软链路径），写入会被安装/升级覆盖；`
      + `请改用非共享布局安装（templates.localPath：${target}）`;
  }
  if (outcome.reason === 'invalid-path') {
    return `${name}: templates.localPath 无效（须为绝对路径或 ~ 前缀）——个人模板库未按当前配置外置；`
      + `此前若已建过链接，它仍在原地。请在设置页修正（当前值：${String(outcome.configured)}）`;
  }
  if (outcome.reason === 'not-empty') {
    return `${name}: ${localDir} 已存在非空目录或文件，未改动——其中的个人模板仍会随插件更新丢失；`
      + `请备份后清空该路径再重启（目标：${target}）`;
  }
  if (outcome.reason === 'not-a-directory') {
    return `${name}: 个人模板库目标不是目录（${target}）——未改动；`
      + `请把 templates.localPath 指到一个目录（此前若已建过链接，它仍在原地）`;
  }
  return `${name}: 个人模板库链接失败（文件系统错误）——个人模板未按当前配置外置（目标：${target}）`;
}

/**
 * Assemble the plugin.
 *
 * The skill provider is mandatory: without `ctx.skills.registerProvider` there
 * is nothing to contribute, so this throws rather than booting a half-plugin.
 * The tool registry is optional: when `ctx.tools.register` is unusable the
 * provider is still registered and the degradation is announced on the console.
 *
 * `opts` is the **unified injection bag** assembled by `assembleInjectionBag`
 * (Task 5): on the loader path it is the cordis-validated config (`venv` leaves are
 * `.volatile()` reference objects, defaults already filled by the schema); on the
 * test/embedding path it is `{ skillRoots }` or omitted, and `venv` defaults are
 * filled here. Below the boundary everything sees plain values **except `venv`**: the
 * tools receive the original source (`venvSource`) and re-read it per call, because the
 * host does not re-run `apply` for volatile-only changes (design R8 / issue #16) —
 * `scope` is the other such exception, handled by `mountToolScope`.
 *
 * @param {object} ctx Registrant context carrying the skill and tool registries.
 * @param {{ skillRoots?: string[], venv?: object }} [opts] Unified injection bag:
 *   explicit skill scan roots (test/embedding hook, forwarded verbatim) and the
 *   de-referenced venv config. Omitted (the production loader path) means the
 *   provider defaults to this package's `skills/` and venv falls back to
 *   `enabled: false`. An assembly exception (an unexpected shape whose leaf `.get()`
 *   throws) degrades to `VENV_DEFAULTS` plus one warn instead of propagating — the
 *   `skillRoots` passthrough survives the fallback (spec §6.1③, Gate 3 G3-12).
 * @throws {Error} When `ctx.skills.registerProvider` is missing or not a function.
 */
export function apply(ctx, opts) {
  const skills = ctx?.skills;
  if (typeof skills?.registerProvider !== 'function') {
    throw new Error(`${name}: ctx.skills.registerProvider is required`);
  }

  // 统一注入包：唯一形态差转换点（volatile 引用 → 普通值），下游只见普通值。
  // **例外（2026-10-18 工具可见范围）**：`opts.scope` 不走这里——它必须保持 volatile 引用，
  // 由 `mountToolScope` 每轮现读（宿主对 volatile-only 变更不重挂插件，见文件末尾）。
  // 装配带异常包装
  // （spec §6.1③ / Gate 3 G3-12）：入参是宿主/嵌入方给的**任意形状**，"异常形态视为关闭"不得
  // 靠"叶子缺省补默认"静默达成——装配抛错时回落 `VENV_DEFAULTS`（经 `snapshotVenvConfig(undefined)`
  // 取得，默认值仍只有 `lib/venv.js` 一份字面量）、保留 `skillRoots` 原样透传语义、把异常送进
  // warn 通道，插件其余部分照常注册。
  let bag;
  try {
    bag = assembleInjectionBag(opts);
  } catch (error) {
    let skillRoots;
    try {
      skillRoots = opts?.skillRoots;
    } catch {
      // 连 roots 读取本身都抛：一并降级（`undefined` ＝ 消费方自取包内默认根），注册面不受影响。
      skillRoots = undefined;
    }
    console.warn(
      `${name}: 注入包装配异常（assembleInjectionBag 抛错）——回落默认配置（venv 视为关闭，`
        + `按系统模式运行）：${error?.message ?? error}`,
    );
    bag = { skillRoots, venv: snapshotVenvConfig(undefined) };
  }

  // R8（issue #16）：工具侧必须**现读**，故把原始来源传下去——loader 形态下 `opts.venv`
  // 是 volatile 引用袋（宿主 `_commitVolatile()` 对 volatile-only 变更原地换代引用且不重跑
  // apply，拍平即永久陈旧）；测试/嵌入形态下没有引用袋，退回 `bag.venv` 这份装配期快照，
  // 与旧行为逐字相同。`opts.venv` 读取本身抛错时同样保持快照（与上面装配降级同口径）。
  let venvSource = bag.venv;
  try {
    if (opts?.venv !== undefined && opts?.venv !== null) venvSource = opts.venv;
  } catch {
    // 保持装配期快照
  }

  // 个人母版库外置（issue #94）：把包内 `skills/ppt-master/templates/local` 维护成指向
  // 用户目录的链接。`opts.templates` 缺省（测试/嵌入形态）⇒ `unmanaged`、零写入——检出树
  // 里绝不留下链接（`prepack` 哨兵会拦发布）。装载期与 volatile 更新期共用 `syncTemplates`，
  // 故改路径保存后旧目录内容原地不动、链接当场重指。
  let templatesSource;
  try {
    templatesSource = opts?.templates;
  } catch {
    templatesSource = undefined; // 属性读取抛错＝未配置：不写盘、info 报 unmanaged
  }
  const templatesRoot = Array.isArray(bag.skillRoots) && bag.skillRoots.length > 0
    ? bag.skillRoots[0]
    : PACKAGED_SKILLS_ROOT;
  const templatesSkillDirPath = templatesSkillDir(templatesRoot);
  let lastTemplatesKey = null;
  // 整个函数体都在 try 里：装载期与 `loader/volatile-update` 共用它，任何意外都不该
  // 中断 apply（装载期抛错＝插件不装载）或冒泡进宿主的 emit 循环。
  const applyTemplates = () => {
    try {
      const outcome = syncTemplates({
        templates: snapshotTemplatesConfig(templatesSource),
        skillDir: templatesSkillDirPath,
      });
      // `configured` 也在键里：把无效路径改成另一个无效路径时，告警文案里的当前值变了，
      // 应当再报一次（只按 state/reason 去重会让第二次编辑静默）。
      const key = [outcome.state, outcome.reason ?? '', outcome.effective ?? '', outcome.configured ?? ''].join(':');
      if (key === lastTemplatesKey) return;
      lastTemplatesKey = key;
      if (outcome.state === 'degraded' || outcome.state === 'shared-store') {
        console.warn(templatesWarning(outcome, templatesLocalDir(templatesSkillDirPath)));
      }
    } catch {
      // 读配置、写盘、甚至告警文案构造都可能出错：apply 不能因此中断，也无可信
      // 结论可报，故静默（`ppt_master_info` 的 templates 小节另有回落）。
    }
  };
  applyTemplates();

  // 降级视图（spec §6 配置无效行）：与消费方**同一次** `effectiveInterpreter` 求值取
  // `invalidReason` 供 warn——本 Task 不替消费方判定 `state`、不另立判定路径。
  // `invalid × disabled`（enabled:false + 相对路径）的 invalidReason 沿用
  // `resolveVenvPath` 的原因，故该组合下 warn 照常触发；路径合法而仅 disabled 时为
  // `null`，不 warn（默认配置因此静默）。console.warn 仅作日志补充——可见反馈通道是
  // 入口 skill「配置无效」态与 check_env 的 `venv.path=null`。注入包保留原值：此处
  // **不改写** venv 值，行为层降级归各消费方。
  //
  // R8（issue #16）：这条告警原先只在 apply 期报一次——用户在卡片里把路径改坏后，直到
  // 下次启动才看得见。现补一条 `loader/volatile-update` 订阅：保存即报。同一原因不重复刷。
  const applied = effectiveInterpreter(bag.venv);
  let lastInvalidReason = applied.invalidReason;
  if (lastInvalidReason !== null) console.warn(invalidVenvWarning(bag.venv, lastInvalidReason));
  if (typeof ctx.on === 'function') {
    const off = ctx.on('loader/volatile-update', () => {
      try {
        const live = snapshotVenvConfig(venvSource);
        const reason = effectiveInterpreter(live).invalidReason;
        if (reason !== lastInvalidReason) {
          lastInvalidReason = reason;
          if (reason !== null) console.warn(invalidVenvWarning(live, reason));
        }
      } catch {
        // 引用袋读不出当前值就没有可信结论：不告警（工具侧另有回落快照的兜底）
      }
      // 个人母版库：改路径保存后当场重指（旧目录内容原地不动）。
      applyTemplates();
    });
    // 同一订阅也重算 templates 链接（处理器末尾无条件调用 `applyTemplates`）。
    // 订阅装在根 ctx 上，插件卸载不会自动回收：与 scope 的 disposer 同样显式挂 effect。
    if (typeof ctx.effect === 'function') ctx.effect(() => off, `${name}: config watch`);
  }

  // The registry takes a factory, matching the upstream reference shape. The second
  // argument is the venv subset of the injection bag (方案甲：roots 保持首参数组；
  // Task 6 起由 createSkillProvider 消费——本 Task 只接线，多出的实参被一参签名忽略)。
  const provider = createSkillProvider(bag.skillRoots, { venv: bag.venv });
  // Method-form invocation (`skills.registerProvider(...)`, never extracting the
  // function first): on a real cordis context every service access is wrapped by a
  // traceable proxy that rebinds `this` for method calls only — a detached call
  // lands in the implementation with `this === undefined` and throws. Caught by
  // scripts/check-dsh-compat.mjs against the installed SDK (Task 9).
  skills.registerProvider(() => provider);

  const tools = ctx?.tools;
  if (typeof tools?.register !== 'function') {
    console.warn(`${name}: tools 不可用，降级仅注册 skill provider`);
    return;
  }
  // Same scan-root channel as the provider: the tools resolve SKILL_DIR from the
  // very roots the provider lists from, so the two can never describe different
  // trees. `undefined` (production) means each tool's packaged default. The venv
  // subset travels the same bag; the test-only `testSeams` channel is deliberately
  // omitted on the production path (Task 9 consumes it through `createTools`).
  // Method form here too, for the same traceable-`this` reason as above.
  const toolDefinitions = createTools({ skillRoots: bag.skillRoots, venv: venvSource, templates: templatesSource });

  // 工具可见范围：两代宿主契约，先探测再按代装配（`lib/scope-host.js` 头注有对照表）。
  //  - `when` 世代（0.2.2）：`register(def, { when })`，宿主每步 `tools.resolve()` 逐个问；
  //  - `include` 世代（0.3.0）：`resolve()` 已删除，改为把三个工具放进自建注册表并
  //    `tools.include(...)`，宿主每次查询把查看者 scope 传进来。
  // 两代都没有 ⇒ fail-loud（更早的宿主会静默忽略 `when` 第二参，selected 失效且无报错）。
  // `scopeConfig` 传的是**原始 volatile 引用容器**：宿主对 volatile-only 配置变更不重挂
  // 插件（`cordis-plugin-loader` 的 `_commitVolatile()`），故判定每次现读，绝不拍平。
  const visibility = resolveVisibilityMode(tools);
  const scopeHandle = mountToolScope(ctx, {
    scopeConfig: opts?.scope,
    warn: (message) => console.warn(message),
    mode: visibility,
  });
  if (visibility === 'when') {
    for (const tool of toolDefinitions) {
      tools.register(tool, { when: scopeHandle.when });
    }
  } else {
    const scopeRegistry = createScopeRegistry({
      visibleToScope: scopeHandle.visibleToScope,
      definitions: toolDefinitions,
    });
    const removeInclusion = tools.include(scopeRegistry);
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => () => removeInclusion(), `${name}: tool scope registry`);
    }
  }
  // 判定器持有注册表引用与异步精化的缓存，插件卸载时显式释放。
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => scopeHandle.dispose(), `${name}: tool scope`);
  }
}
