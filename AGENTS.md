# AGENTS.md — 面向在本仓库工作的 AI agent

> 本文件是**给 agent 看的**：机制备忘、红线、测试地图与版本记账。人类向文档见
> [README.md](README.md)（中文）/ [README.en.md](README.en.md)（English）；协作流程见
> [CONTRIBUTING.md](CONTRIBUTING.md)。机制细节的**权威源是代码**，本文件只做索引与摘录。

## 1. 红线（先读，违反即返工）

- **`skills/` 是 vendor 面**：与上游 release **逐字节一致**，受上游 `attribution_guard.py`
  完整性门校验。任何改动（哪怕一行注释）都会破坏同步与校验链——上游更新只能经
  `scripts/sync-upstream.mjs` 进入。
- **`venv` 三叶子必须一起现读**（R8，issue #16 已修）：`venv.enabled` / `path` /
  `oldPathPolicy` 共享同一语义（`effectiveInterpreter` 一次性吃三个），故任何一处改动都要
  三处同步、且都经 `lib/venv.js` 的 `createVenvReader()` 现读——**不得**在 apply 期拍平成
  闭包常量（宿主对 volatile-only 变更不重跑 apply，拍平即永久陈旧）。R8 的原始登记面在
  `docs/superpowers/specs/2026-10-18-tool-scope-design.md`（§8 表 R8 行，:244；该行的
  「不夹带修」是 scope 那个 PR 的历史结论，**不要改写**；现行状态见该表后的追加注记）。
  仍为注册期快照的是两个合成入口技能（`ppt-master-env` / `ppt-create-template`）的**正文**（宿主技能目录无更新钩子，
  正文自带脚注指向两个实时工具）。venv 设计文档
  （`2026-10-15-ppt-master-venv-config-design.md`）未登记 R8——其 R# 序列（R3–R12）属另一套编号。
- 工具清单**只从 `createTools()` 的产出注册**，不得写第二份名字字面量（`when` 判定不再需要名单）。
- 零 npm 依赖（`package.json` 无 `dependencies`/`devDependencies`），测试与脚本只用
  Node 内置模块。
- `main` 受保护：issue → 分支 → PR → squash merge，严禁直推（实测 `GH006` 拒绝）。

## 2. 入口技能四态路由（ppt-master-env）

任何 `ppt-master` 路由前先读内存合成的 `ppt-master-env`（不落盘，权威源
`lib/skill-provider.js` 合成正文）；个人母版/模板制作走另一个合成入口
`ppt-create-template`（只路由到上游 `SKILL.md` / `workflows/routing.md` / `workflows/create-template.md`，不重述规则；个人模板库的实际状态它不断言，指向 `ppt_master_info` 的 `templates:` 行）。
`ppt-master-env` 四态：

1. **venv 开、已建且就绪**（`<path>/bin/python3` 与 `<path>/bin/pip3` **两者**可用）
   → 上游脚本一律用 `<path>/bin/python3` 替换字面 `python3`（含 `SKILL.md` 第 2 步
   guard 调用），并代入 `SKILL_DIR`；
2. **venv 开但未建** → 先调 `ppt_master_setup_deps`，此前不用系统解释器（`python3`；Windows 上可能只有 `python`）跑业务脚本；
3. **venv 关** → 系统解释器：`python3` 达标时用它；缺失或低于 3.10 时改用达标的 `python`
   （实际命中的命令以 `ppt_master_check_env` 的 `python:` 行为准）；
4. **配置无效** → 按正文修正后走系统模式。

**未就绪子态**（有 `bin/python3` 缺 `bin/pip3` 的半成品）按②处理；恢复＝删除重建
（缺 ensurepip 时先装 `python3-venv`）。三面口径一致原则：`info` / `check_env` /
入口正文对同一形态不得分叉；正文是注册期快照，实时以两个工具的输出为准。

## 3. DSH 宿主机制备忘（改插件前必读）

- **volatile 语义**：cordis-plugin-loader 对只改 volatile 叶子的配置变更走
  `_commitVolatile()`（内部以 `updateVolatile()` 原地换代后直接 `return`）——
  **原地改引用、不重挂插件、不重跑 apply**，随后 emit `loader/volatile-update`。
  （该包版本随宿主走：0.2.1 锁 `~1.0.6`、0.2.2 锁 `~1.1.0`——两版的 `_commitVolatile()` / `updateVolatile()` 语义已逐行对照相同，
  故不钉行号，改版后按方法名检索。）
  插件必须持有引用容器、每轮现读。两处既有实现：`scope` 走 `lib/scope-host.js` 的
  `when()`（宿主每步调用一次，每次现读 `opts.scope`），`venv` 走 `lib/venv.js` 的
  `createVenvReader()`（每次调用现读，`index.js` 传**原始** `opts.venv` 而非装配期快照）。
- **工具 `description` 可以是 getter**：宿主 `register()` 按引用存定义对象，模型侧投影在
  **每次投影**时解构 `definition.description`——0.2.2+ 是 `projectToolSchema()`，0.2.1 及
  更早是 `schemaOf()`，两代均实测；故 `get description()` 能跟上 volatile 换代
  （`ppt_master_info` / `ppt_master_check_env` 即此写法）。
- **工具可见性的两代宿主契约（本插件 scope 的唯一机制，按宿主能力自动择一）**：
  `resolveVisibilityMode()`（`lib/scope-host.js`）在 `apply` 期判定——有 `tools.resolve` 走
  **`when` 世代**，否则有 `tools.include` + `tools.getAll` 走 **`include` 世代**，两者皆无
  即 fail-loud（`engines.dsh >= 0.2.2-rc.1` 是声明的下限，自检是实际的门）。
  - **`when` 世代（0.2.2，实测 alpha.2 起）**：`tools.register(def, { when })` 后，宿主每步
    （`preStep`）调一次 `tools.resolve({agent, modelSelection, signal})`，对每个已注册工具
    `await when(context)`；真才进本步可见集。**同一步所有工具复用同一个 context 对象**
    （故判定器可按 context 记忆本步结论），`toolSet` 在工具批结束后 `dispose()`。执行侧
    `tools.executable(name, scope, toolSet)` 只看本步准入集：**带 `when` 的工具在「步外」
    （无 `toolSet`）一律不可执行**，模型侧调用隐藏工具按 `UNKNOWN_TOOL` 失败。条件抛错则
    包成 `ToolActivationError` ⇒ `when` 必须同步、永不抛、一切不确定收敛成 `false`。
  - **`include` 世代（0.3.0，npm `0.3.0-rc.1` 实测）**：`resolve()` 与 `register` 的 `when`
    第二参**已被删除**（旧自检会在装载期直接失败 ⇒ 整插件不装载）。改为
    `tools.include({ get(name, scope), getAll(scope) })`：宿主每次查询把**查看者 scope**
    （即 agent）传给被包含注册表，改结论即时生效、`include()` 返回 disposer。两条硬约束：
    `include()` 装载时会**同步**读一次 `getAll()`（重名检查），故适配器必须容忍
    `scope === undefined` 且永不抛；`selected` 下「未指明查看者」按不可见处理，与
    `when` 世代「步外不可执行」等价。`ToolStep.capture(tools, agent)` 每步捕获声明集，
    `AgentToolRegistry.set(agent, names)` 可临时改声明集，`agent/created` 事件仍在。
    **fail-closed 的已知代价**：`selected` 下「无查看者」一律返回空，故宿主在**无 scope**
    的通道里看不到这些工具——`ToolLayer.names()` 拿不到名字 ⇒ 按名单校验的
    `tools.restrict({ allow })`（如 `dsh-subagent` 的 toolFilter）会把它们当未知工具，
    `register()` 的重名检查也让位给组装期 `ToolCompositionError`。这是「答不出就不放行」
    的直接后果，不是缺陷；`global` 下无此问题。
  - 两代共用同一判定核：`mountToolScope()` 产出 `when(context)` 与
    `visibleToScope(scope)`（后者委托前者），`createScopeRegistry()` 把它包成
    `include` 注册表；缓存/节流/代际/fail-closed 语义不因世代而异。
  - `when` 里不要 `await`：异步精化（`judgeAgent` + `resolveByPath`）只排到后台，本步按
    不可见处理。
- **宿主 0.4.0 的 workspace 存储域 v3**（实测 `0.4.0-rc.1`）：`Workspace.path` /
  `Workspace.status()` 已移除，工作区持有 `defaultEnvironmentId`，路径在
  `ctx.workspaceRegistry.environments.mainDirectory(id)`（`resolveByPath` 与同步 `list()`
  仍在）。`lib/scope-host.js` 的 `readRegistry()` 在实体无 `path` 时经该接口补出
  （`readWorkspaces(list, pathOf)` 的可选兜底参数）；0.3.x 实体仍直接带 `path`。
  `check-dsh-compat` 手工构造 `SystemPrompt` 须传 `SystemPrompt.Config({})`——0.4.0 起
  config 叶子是 `.volatile()` 包装、构造期调 `.get()`（宿主 loader 会校验 config，
  插件运行期不涉及该服务）。
- **schemastery 受控解析**：`index.js` 在模块加载期**先裸导入**
  `import('@deepseek-ai/schemastery')`——装好的插件由 Node 从 profile 的 `node_modules`
  解析（与官方插件、与 `@wenaixi/dsh-ponytail` 同一条路径），**零环境变量依赖**；未命中才
  落回「定位宿主 node_modules + `createRequire`」的兜底通道（锚点必须是定位到的
  node_modules 内路径，锚在 index.js 本身必 `MODULE_NOT_FOUND`）。**别指望那四个环境变量**：
  `DSH_HOME` / `DSH_PROFILE` / `DSH_PROFILE_DIR` 只由 `dsh-shell-env` 在**每次 shell 调用时
  现造**（宿主 asar 内 `process.env.DSH_PROFILE` 出现 0 次），`dsh-app-boot` 的 `.env` 分层
  又把 `DSH_*` 前缀列为 bootstrap-only 直接拒绝——四级 env 链在正常安装形态下**必然全落空**
  （v6.9.0-r2 之前 Desktop 直启与普通终端起 `dsh` 的装载失败即此，报错签名「无任何级别可
  探测」）。解析失败＝整插件不可加载。**装载期是异步的（顶层 `await`）**：兜底通道在 `require` 之前先 `await import()` 预热
  schemastery 的 ESM-only 依赖 `@deepseek-ai/cosmokit`——宿主 loader 并行创建插件条目，
  不预热则 `require(esm)` 会撞上正在加载的 cosmokit 并抛 `ERR_REQUIRE_ESM_RACE_CONDITION`，
  整个插件不装载（issue #36）。预热的**解析锚点必须是 schemastery 入口**（`cosmokit` 是它的
  依赖，profile 根的副本只是提升布局的巧合；锚在根上则 pnpm 严格布局下静默退化）。预热
  失败被吞、落回原 `require` 路径，真失败仍由同一条点名诊断报出。定位链**两侧不同，勿混**：脚本侧（`scripts/check-dsh-compat.mjs` 的
  `resolveDshModules`）五级——`--dsh-modules` 参数 > `DSH_NODE_MODULES` >
  `DSH_PROFILE_DIR/node_modules` > `DSH_HOME/profiles/$DSH_PROFILE/node_modules` >
  `DSH_HOME/profiles/node_modules`（末级未命中再无序扫描 profiles/*）；**插件装载侧**
  （`index.js` 的 `locateDshModules`）有意收窄为 **env 四级**——无 explicit 参数级、
  无扫描回落，未命中即 fail-loud（§4 的红灯签名「定位链四级均未命中」即出此侧）。
- **客户端卡片**：槽位 `plugins.bundle.config`；`configForms` 等可选服务必须
  `ctx.inject([...], cb)` 回调式接入（硬注入会让 apply 挂起 pending）；CSS 设计令牌是
  `--dsw-*`，一律写 `var(--token, 兜底)`（令牌名写错且无兜底 ⇒ 整条声明被静默丢弃）。
- **`ctx.tools.register` 的 `output.render` 必须返回内容块数组** `[{type:'text',text}]`，
  返回字符串会 `content.some is not a function`。

## 4. 测试与校验地图

| 命令 | 用途 | 基线 |
|---|---|---|
| `node --test tests/*.test.mjs` | 全套（目录参数在 Node 22 失效，必须 glob） | 815 tests / 813 pass / 0 fail / 2 skip（无宿主 SDK、以默认 stub 树补齐依赖时；CI 即此形态——skip 判据是 stub 未导出 assertSupportedJsonSchema）。**本机直接跑（不注入 stub 树）当前红 11 条**（总数降到 739：`apply` / `verify-plugin` 两个文件级失败，其用例未计入），签名是 `@deepseek-ai/schemastery 未能解析：裸导入未命中（ERR_MODULE_NOT_FOUND），宿主 node_modules 定位链四级均未命中`——在 main 的干净 worktree 上同样红，属环境问题，见下方 compat 行。**例外**：本机存在 `~/.ppt-master/.env` 时 `setup_deps` 的 `envFileExists` 用例会额外红一条（与 SDK 无关，CI 无该文件） |
| `node scripts/check-dsh-compat.mjs` | 对照已装 DSH SDK 的契约检查（§7.7 六项 + §7.7⑦ 工具可见范围**双代**契约：`when` 或 `include`，探到哪代验哪代；SystemPrompt 挂载经 `Config({})` 校验，0.4.0+ 必需） | OK、warnings 0。**profile 树缺 peer 依赖时本机会失败**（实测 `dsh-llm` 的 peerDependency `@deepseek-ai/dsh-error` 未提升 ⇒ `SDK 包 @deepseek-ai/dsh-tools 动态导入失败`）；那是环境问题不是回归，改用宿主自带树 `--dsh-modules /npm-global/lib/node_modules/@deepseek-ai/dsh/node_modules`（该树缺 `superpowers-dsh`，故 warnings 1） |
| `node scripts/check-docs.mjs` | 文档表格体检：① 表格体内空行（GitHub/npm 渲染成多张残表）；② 表格行的单元格数多于表头（多出的单元格被静默丢弃）。扫根目录 `*.md` + `docs/**` + `.github/**`。已知漏报：引用块内、表格行省略竖线、列表项内缩进 ≥4 列的真表格；已知边界：HTML 块内、格数不匹配的假表之后的竖线行可能误报 | exit 0（当前干净）；`--root <dir>` 供测试与排障；退出码 0/1/2 |
| `node scripts/verify-plugin.mjs --upstream .upstream/refs/tags/<ref>@<sha>` | 完整性 + provider/工具面校验 | 需显式 `--upstream`（缺省 fail-loud exit 1） |

- **2 条 skip 的原因**：`@deepseek-ai/dsh-tools` 经**包自身**解析不可达（本包零依赖，
  stub 树不经包解析链）——skip 是显式声明，非失败。
- **干净机器（无宿主 SDK / CI）**：`node tests/helpers/stub-sdk.mjs <dir>` 建默认 stub
  node_modules，再以 `DSH_NODE_MODULES=<dir>/node_modules` 跑上表前两条。构造器三层：
  `buildStubSdk(modules, knobs)`（显式目录、幂等 rm+建）/ `makeStubSdk(knobs)`（mkdtemp，
  compat.test.mjs 消费，knob 集见其签名）/ CLI。CI 工作流 `.github/workflows/ci.yml`
  即此两条；`verify-plugin` 不入 CI（第⑥项需真实上游比对树）。
- **schemastery 前置的红灯形态（实测签名）**：`tests/apply.test.mjs`、
  `tests/verify-plugin.test.mjs` 静态 import 入口——干净机器上**文件级**失败；而
  `tests/compat.test.mjs` 的 17 处 in-process `runCompatCheck` 走真实动态 import（封不住
  `process.env`），洁净环境 **42 例中 9 红**，可辨识签名是 `schemastery 定位失败 …
  定位链四级均未命中`；CLI 子进程用例自带 stub 树不受影响。
- 测试文件地图：`sync-*.test.mjs`（同步脚本纯函数/编排，编排用真实临时 git 仓库）、
  `scope*.test.mjs`（工具可见范围纯逻辑/宿主集成；`scope-registry` 是 0.3 世代的 `include` 适配器）、`client-half.test.mjs`（卡片）、
  `compat.test.mjs`（SDK 契约 + stub 保真）、`loader.test.mjs`（装载期宿主包解析：
  裸导入优先 / env 链兜底）、`apply/verify-plugin/venv/tools-*/skill-provider/
  frontmatter/skeleton`（各对应模块）、`docs-tables`（文档表格排版，见 `scripts/check-docs.mjs`）、
  `version-history`（README 双语版本表与版本行 vendor 文件数断言，见 §5）。

## 5. 版本与同步记账

版本规则：`base` 镜像上游 release；包装层自身变更追加 `-rN`（无后缀视为 r0）。
**README 双语的版本表只保留最近 5 个 tag**（按发布时间升序，最新在表底）——本文件下表是完整
历史、也是权威源；`tests/version-history.test.mjs` 守护「README 恰是本表末尾的 5 行」这条规则，
少列或多列都会红，并断言最新版本行的 vendor 文件数与仓库实际一致、相邻行增删吻合。
同步时 `sync-upstream.mjs` 自动联动改写 `lib/client.js` 的 `PLUGIN_VERSION` /
`UPSTREAM_VERSION`（`applyVersionLinkage`，改写进同步 commit）；README 版本表仍是人工。

Release 说明**中英双语各一份**，结构＝「一段严谨口吻的总结 + **每个 PR 一行**的变更列表」；
机制细节归 issue/PR，不塞进 release body。自 `v6.10.0-r2` 起（首个带 `docs/releases/` 的版本），说明文件放
`docs/releases/v<version>.md`，随 release PR 一起评审——它同时是 GitHub Release 的正文。
格式细则见 `docs/agents/maintainer-ops.md` §5。

npm 是**第二条发布渠道**（插件市场据此解析版本与更新）：推 `v<version>` tag 触发
`.github/workflows/release.yml`——门禁（tag 与 manifest 一致、notes 存在、版本记账四处齐、
stub 树全套、`npm pack`）→ `npm publish --provenance`（仓库 secret `NPM_TOKEN`，版本已存在则
跳过）→ 本地打包与 registry 产物**逐文件比对**（一致才建 Release；不按字节比，tar 元数据会随环境变化）→ `gh release create --notes-file`。移除 2FA
人工闸门后，**坏 tag 会立刻进 registry**，门禁是唯一防线。若 `NPM_TOKEN` 受 npm「限制绕过 2FA
的 token」新政影响，兜底是 `publish.yml` 的 `npm stage publish` + 维护者 `npm stage approve`。
`publishConfig.registry` 钉死 npmjs（本机默认 registry 是镜像站；`npm stage list|approve` 不读
publishConfig，须显式 `--registry`）。**上传在 CI 侧做**——本机出口上行 ~23 KB/s，17.7 MB 传不完。
两条硬约束不变：checkout `refs/tags/v<version>` 并断言 manifest 一致、`--provenance` +
`id-token: write`。修订版在 semver 里是**预发布**，故每次必须显式 `--tag latest`，且 `^6.9.0`
不含它。细则见 `docs/agents/maintainer-ops.md` §6。

| 版本（tag） | 详细说明 |
|---|---|
| `v6.7.0` | 首次交付：vendor 上游 v6.7.0（约 78 MiB，逐字节）+ skill provider + 三生命周期工具 + verify/compat/sync 三脚本 |
| `v6.7.0-r1` | 规则③自动 bump 首跑：Gate 3 审查修复——`mapDistToImport` 原型键防护、branch-ref last-sync 可读性、`envFileExists` 三处探测、规则③执行主体修订 |
| `v6.7.0-r2` | UltraReview 两轮修复：规则③自触发锚定排除、push 部分失败 tag 补推、branch sha 缓存、git/tar 工具链缺失归 7、marketplace 版本校验层级修正、`env` 第 4 探测位置、依赖映射 19/19、`${SKILL_DIR}` 独立判据、`.gitignore` 卫生、dry-run 状态写门控 |
| `v6.7.0-r3` | venv 解释器隔离 + 插件页配置卡片（客户端半边）+ GitHub 发布面（双语 README/NOTICE/logo） |
| `v6.7.1` | 上游同步（规则①）：vendor v6.7.1 逐字节 |
| `v6.7.1-r1` | 工具可见范围（`scope.mode`/`scope.workspaceIds`，默认 global）：per-agent `tools.restrict` 装配层移除 + 根 ctx `tools.guard` 兜底；有界复检（额度按 key 记账）+ guard 幂等 + 代际令牌；Gate 3 四轮收敛（F1-F12 / GR2-1..5 / GR3-1..2，裁定表见 design §11）；670/670（r1 时点；现 720） |
| `v6.7.1-r2` | 审查修复波（#12/PR #13）：P0 stub-sdk 所有权标记守卫（原可删 cwd 真实依赖树）；scope 运行时加固（`safeString` 防装载失败 / 注入看门狗 / disposed 清理 / 每轮单次刷新）；卡片勾选框基值缺失禁用 + `.is-readonly` 样式；compat §7.7⑦ 补 `dsh-scope`/`execute`/`guardReason` 三面与 guard 拒绝语义断言；M10 单轮严格判据；M25 覆盖 1000/1500/5000 三类 timer unref。同时含 #8 常量联动 / #9 CI+stub SDK / #11 README+AGENTS 三批工具链与文档变更 |
| `v6.7.1-r3` | venv 配置**现读**（#16/PR #17，设计 R8 由「登记未修」转「已修」）：`lib/venv.js` 新增 `createVenvReader()`（每次现 `.get()`、total、不改「未配置」语义）；`lib/tools.js` 三个 builder 改经 accessor、`info`/`check_env` 的 description 改 getter；`index.js` 传原始 `opts.venv` 并订阅 `loader/volatile-update` 使配置无效保存即报；入口技能正文仍为注册期快照（脚注补明配置变化亦可能陈旧）。测试 711 → **720** |
| `v6.7.3` | 上游同步（规则①）：vendor v6.7.3 逐字节（refs/tags/v6.7.3@622bf0148bca4f697b0184322c7e2aa2a04520a2），`lib/client.js` 两常量随 `applyVersionLinkage` 改写为 `6.7.3`／`6.7.3`；包装层 `v6.7.1-r1..r3` 三次修订按规则①归零。附带包装层修复：`scripts/verify-plugin.mjs` 的 `baseName` 同时切 `/` 与 `\`（旧实现只切 `/`，Windows 绝对路径下 `upstream/skills/<name>` 拼成整条路径，第⑥项误报并以退出码 4 中断同步） |
| `v6.8.0` | 上游同步（规则①）：vendor v6.8.0 逐字节（refs/tags/v6.8.0@5e8856be0da8e6bc85c4aa28acc614478f7b7137），`lib/client.js` 两常量随 `applyVersionLinkage` 改写为 `6.8.0`／`6.8.0`，`package.json.version` 同为 `6.8.0`；结构分类 🔴 0 项、走自动路径。`requirements.txt` 相对 v6.7.3 **无变化**（仍 19 条依赖，本机 venv 无需重建）；上游支持的 Python 上限改为 3.14（本机 venv 3.11.2 在范围内），`ppt_master_check_env` 仍按 vendor 文件现读。测试保持 720/720 |
| `v6.8.0-r1` | 包装层修订（#31，无运行时行为变更）：`check-dsh-compat` 的 guard 探针适配 DSH 0.2.2 的「执行外置」契约——`executionModelOf()` 按 `tools.setExecutor` 存在性分流，batch 侧自挂 `@deepseek-ai/dsh-tool-executor-native` 并按 `{calls:[…]}` 调用、结果经 `firstToolResult()` 取 `results[i].result`；single 侧保持 0.2.1 单调用。stub SDK 新增 `executorModel: 'batch'` 形态（`setExecutor` + executor 替身 + `executorLog`/`batchCalls`），新增 4 例（2 纯函数 + 2 端到端/降级，含批量入参形状自证与降级 warning），测试 720 → **724**。同时清 `schemaOf`/loader 行号等陈旧坐标，并在 §3 登记两代执行契约。真机 0.2.1-rc.5 与 npm 0.2.2-rc.1 树双绿；vendor 树仍 v6.8.0 逐字节 |
| `v6.8.0-r2` | scope 运行时两处收口（#33，运行时行为有变）：① **注入看门狗 5s → 30s**——boot 期 `dsh-workspace` 要开 storageDomain 再扫 session 头，注入回调常在 5s 后才到（本机 33 次启动、跨 0.2.1-rc.5/0.2.2-rc.1 两代），旧值把正常启动写成「判定未生效 ⇒ 工具处处可见」且永不撤回；② **装层前判活**——`cannot create effect on inactive context` 的真含义是「会话已销毁」（cordis `assertActive()` 只在 `fiber.uid === null` 时抛，`uid` 仅 dispose 时置空），mnemon idle review 的短命子会话不再刷 `restrict 安装被宿主拒绝`（本机 701 条 / 670 个 id 中 545 条紧随 mnemon 失败行，属抽样归因、非全量；**重启后真机实测归零**）；`judgeOne` 同时不把已销毁会话的判定写进缓存，且同 id 换代时旧判定作废；③ 新增一条 `scope 已激活（注入等待 Nms）：判定 N 个会话，隐藏 M 个`。`watchdogMs` 选项**仅供测试与排障**覆盖默认值（M25 spy 守护默认 30s）。重启后真机实测：注入等待 **14331ms**（旧 5s 阈值必误报），该次启动 8 条 mnemon idle review 失败对应 **0** 条 `restrict 安装被宿主拒绝`（改前为 1:1）。新增 8 例（M26×3：晚到不告警 / `watchdogMs` 阈值上界 / 轮次中切 global 不得记摘要；M27×5：判定期销毁、restrict 瞬间销毁、存活仍被拒须告警、判活 fallback、同 id 换代旧判定作废），测试 724 → **732**；默认 `global` 仍零新增日志 |
| `v6.8.0-r3` | 装载期竞态修复（#36/PR #38，运行时行为有变）：`schemastery@3.19.0` 的 CJS 构建首行同步 `require()` ESM-only 的 `cosmokit`，而宿主 loader 用 `Promise.all` 并行创建插件条目；同批另有插件正在经 ESM 加载 cosmokit 时，该 require 抛 `ERR_REQUIRE_ESM_RACE_CONDITION`，**整个插件不装载**（三工具 + vendored skill 全不可用，启动只留一行 `did not activate`）。修法（采纳 @knsew 的 #37，PR #38 接管）：`loadSchemastery()` 改 async，在同步 `require` 之前先 `await import()` 预热 cosmokit，随后 require 必命中已加载态；入口模块因此带**顶层 await**。相对 #37 补三处：① 预热解析锚点由 profile 根改为 **schemastery 入口**（cosmokit 是它的依赖，根上副本只是 npm 提升布局的巧合；pnpm 严格布局下根锚点解析失败会被 `catch` 吞掉、预热静默退化）；② 新增 T5⑨ 与 stub knob `schemasteryCosmokit: absent\|hoisted\|nested`（ESM-only cosmokit 替身 + schemastery 替身的顺序守卫，表达「require 前 cosmokit 必须已由 ESM 加载完毕」而不依赖 `require(esm)`；默认 `absent` 下既有用例零变化）；③ AGENTS §3 装载期口径与 §4 基线。红→绿三态实测：`main` 两布局皆红、#37 补丁在 nested 布局红、本版两布局皆绿。**本机复现不出真实竞态**（profile 里 117 个宿主模块在 boot 期已把 cosmokit 加载完；plain `Promise.all`、微任务错峰、fs 队列灌满、pass-through ESM hook、真 cordis loader 并发消费者全部试过，均绿）⇒ 这条用例证明的是「预热先于 require」这条契约，不是「在报告者 profile 上不再复现」，后者由报告者真机验证。测试 732 → **733**；vendor 树仍 v6.8.0 逐字节。**另记**：`engines.node` 原为 `>=20.0.0`，与真实链路不符（需 `require(esm)`，即 Node ≥22.12）——由 #40 处理 |
| `v6.8.0-r4` | 环境声明与仓库约定修订（#41 / #39 / #42，**无运行时行为变更**）：① `engines.node` 由 `>=20.0.0` 校正为 **`>=22.12.0`**——装载链路 `index.js → require(schemastery) → schemastery 的 CJS 构建首行 require(ESM-only cosmokit)` 是 Node 的 `require(esm)`，22.12.0 起才默认开启；取插件自身下限而非宿主 `>=24.9.0`（0.2.1 宿主未声明 engines，照抄会无谓拦住 0.2.1 用户）。② CI 兼容 job `node20-compat` → **`node22-compat`**，`node-version` 钉死 `22.12.0`——上方 `test` job 跑 Node 22 最新版，与声明下限重复则发现不了「用了比 22.12 更新的 API」；原 `node20-compat` 常年绿但跑的是无 cosmokit 的 stub 树，永远走不到 `require(esm)` 一跳，属虚假安全感。job 名变更不影响分支保护（必需检查只有 `test`，已实读确认）。③ release 说明格式固化为「严谨口吻总结 + **每个 PR 一行**的变更列表 + 中英双语」，细则见 `docs/agents/maintainer-ops.md` §5。④ skeleton 用例断言同步 `>=22.12.0`；README 双语表格的 Node 版本要求同步。测试仍 733/733 |
| `v6.9.0` | 上游同步（规则①）：vendor v6.9.0 逐字节（refs/tags/v6.9.0@ce92fb43e4ade9c701f4c869e286f13fce743c72），`lib/client.js` 两常量随 `applyVersionLinkage` 改写为 `6.9.0`／`6.9.0`，`package.json.version` 同为 `6.9.0`；包装层 `v6.8.0-r1..r4` 四次修订按规则①归零。结构变化 1 项经人工确认后走 `--confirm-structural`：`skills/ppt-master/scripts/` 新增 `image_ocr.py`／`image_layers.py`／`image_normalization.py`（三者在上下游 workflows、references、scripts/README 内均有引用），删除 6.8.0 误入 vendor 的 `__pycache__`（`tts_backends/`、`image_backends/` 下的 `.pyc`）。`requirements.txt` 19 条**逐字不变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；`MINIMUM_PYTHON`（硬编码 3.10）与上游声明一致、未动；`SKILL.md` 第 2 步仍是 `python3 "${SKILL_DIR}/scripts/attribution_guard.py"` ⇒ 入口技能正文的 `${SKILL_DIR}` 替换规则仍成立。测试 733 例：732 pass / 1 fail（`tools-setup-deps` 的 `envFileExists`，因本机存在 `~/.ppt-master/.env`；已在 main 的干净 worktree 上复现同一红，与本次同步无关）/ 0 skip；`verify-plugin --upstream .upstream/refs/tags/v6.9.0@ce92…` OK（problems 0、warnings 0）、`check-dsh-compat` warnings 0 |
| `v6.9.0-r1` | npm 发布渠道（#48/#50/#51）：`package.json` 增 `publishConfig{access:public,registry:https://registry.npmjs.org}`；双语 README 安装段把 npm 提为方式一（semver 提示：`6.9.0-r1` 属预发布，`^6.9.0` 不含它）；新增 `.github/workflows/publish.yml` 在 CI 侧 `npm stage publish`（本机出口上行 ~23 KB/s，17.7 MB 传不出；Node 24 因 `npm stage` 需 npm≥11），维护者 2FA `npm stage approve`。workflow 按必填 `version` 检出 `refs/tags/v<version>` 并断言 manifest 版本一致——旧版从触发时的 main 取码，故已发布的 6.9.0 与 tag `v6.9.0` 不同树（出货文件差 README 双语与 package.json）；`id-token: write` + `--provenance` 由 npm 签发绑定 commit/workflow 的证明。另 `execSync` 的 `maxBuffer` 提到 64 MB（13107 文件清单超 1 MB 默认值，首次运行即踩到）。**无运行时行为变更**；npm `6.9.0` 是本规则生效前发布的包，无 provenance、不对应任何 tag |
| `v6.9.0-r2` | 装载期解析回到正路（**运行时行为有变**）：`DSH_HOME` / `DSH_PROFILE` / `DSH_PROFILE_DIR` 在宿主进程里**恒为空**——只由 `dsh-shell-env` 在每次 shell 调用时现造，`dsh-app-boot` 的 `.env` 分层又把 `DSH_*` 前缀列为 bootstrap-only 直接拒绝；原实现只认这几个变量，故 Desktop 直启、或从普通终端起 `dsh` 都在 import 期抛「定位链四级均未命中」，整插件 `did not activate`。改法：`loadSchemastery()` 先**裸导入** `@deepseek-ai/schemastery`（装好的插件由 Node 从 profile 的 `node_modules` 解析，与官方插件、与 `@wenaixi/dsh-ponytail` 同一条路径），未命中才落回 env 四级链 + `createRequire`——那条链现在只服务 `link:` 的符号链接开发形态；返回 `.default` 对 ESM 构建与 CJS 替身都成立，故兜底通道的 cosmokit 预热（#36）原样保留。装载失败文案补「裸导入未命中」与「正常安装下即表示 profile 未提升该包」。新增 `tests/loader.test.mjs` 1 例：把插件按**已安装**形态落进 stub profile、子进程剔除全部 `DSH_*` 后装载必须成功（改前正是截图那句报错）。测试 733 → **734**；vendor 树仍 v6.9.0 逐字节 |
| `v6.9.0-r3` | 工具可见范围迁移到宿主步骤级 `when`（#57 的验收面，PR #58/#59/#60/#61/#62/#63；**运行时行为有变**）：删 per-agent `tools.restrict`、根 ctx `tools.guard`、`agent/created` 订阅、注入看门狗、复检定时器，净删约 2100 行；三个工具 `tools.register(def,{when})`，宿主 `preStep` 每步 `resolve` 一次、同一步复用同一 context。`when` 同步永不抛（抛错会让整步准备失败 `ToolActivationError`）；`global` 零注册表读取、零新增日志；`selected` fail-closed。判定两级：`resolveNow`（成员 + 字符串路径）+ 异步精化（`judgeAgent`/`resolveByPath`，单飞 + 2s 节流 + 代际）。缓存按 **agent 对象** WeakMap：正缓存 `{workspaceId,cwd,basis,fingerprint}`——cwd 必须相同，`member` 依据还要求会话仍在名单、`path` 依据要求注册表指纹不变；负缓存 `no-match` 绑指纹（清单变化才重排）、`unresolved` 最多 3 次；按 context 记忆本步结论（宿主同一步三工具复用同一 context）。`engines.dsh` 抬到 `>=0.2.2-rc.1`（0.2.1 静默忽略 `when` 第二参 ⇒ selected 失效且无报错），`apply` 用 `assertWhenCapable()` 自检 `tools.resolve`。compat §7.7⑦ 改为 when 契约探针（真实 ToolRuntime 上 false 排除 / true 纳入 + context 形状），`verify-plugin` 断言三个工具都带 `when`。宿主侧实读核对：`preStep` → `resolve({agent,modelSelection,signal})`；`executable()` 无 `toolSet` 时对带 `when` 的工具返回 `undefined` ⇒ 隐藏工具调用为 `UNKNOWN_TOOL`。测试 734 → **702**（删旧机制用例、补 when 语义与缓存失效）；真机 `selected` 端到端已于 2026-11-19 在 0.2.2-rc.4 宿主上跑通（装载 r3 后跑一轮；随后升级到 v6.10.0 复跑）：成员工作区可见且可执行，配置外的工作区不可见（调用报 `UNKNOWN_TOOL`），改名单保存后**无需重启**即生效——容器启动时刻未变，仅 `when` 被按新配置重算，说明 volatile 热路径与步骤级重算在真机上成立 |
| `v6.10.0` | 上游同步（规则①）：vendor v6.10.0 逐字节（refs/tags/v6.10.0@d8f704bc8c1552d53a8769b55d1eecd22c782042），`lib/client.js` 两常量随 `applyVersionLinkage` 改写为 `6.10.0`／`6.10.0`，`package.json.version` 同为 `6.10.0`；包装层 `v6.9.0-r1..r3` 三次修订按规则①归零。结构变化 **0 项**（vendor 49 files, +2146 −344；新增 7 个上游测试文件，无删除、无目录增删）；`requirements.txt` **逐字未变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；`SKILL.md` 只改 `metadata.version`，第 2 步 guard 调用未动 ⇒ 入口技能正文的 `${SKILL_DIR}` 替换规则仍成立。**本版引入一个新的 vendor 面外溢路径**：上游把「个人模板库」定在 `skills/ppt-master/templates/local/<kind_dir>/`，并在自家 `.gitignore` 里忽略它（release 里从不出现），`update_repo.py` 承诺它跨更新保留。包装层据此做四处适配：① `scripts/sync-upstream.mjs` 新增导出的 `installSkills()`，替换 vendor 面前把 `templates/local/` 暂存到 `.upstream/` 再还原（原 `rmSync` 全树删除会静默毁掉用户数据），并输出保留条目数；暂存走 `movePath()`（`rename` 优先、`EXDEV` 退化复制），**复制失败也 `finally` 归位**、上次崩溃遗留的暂存**先归位再继续**（不能当缓存删）；`classifyChanges()` 同步排除该路径——否则用户一旦有个人模板，每次同步都会被判成 `templates/` 一级条目被删除的 🔴 结构变化；② `scripts/verify-plugin.mjs` 的第⑥项把 `templates/local/**` 列为**唯一面内豁免**（该路径是运行时用户数据，判成「仅存在于被验树」是误报），其余多出文件仍照旧拦截；豁免判据同时接受 `/` 与 `\`——`node:path` 的 `relative()` 在 Windows 上返回反斜杠，只认 `/` 会让豁免在 Windows 静默失效；③ 根 `.gitignore` 忽略该路径，防止本机生成的个人模板被误提交进 vendor 面；④ `scripts/check-pack.mjs` 作为 `prepack` 哨兵——`.npmignore` **不管用**（实测：`files` 白名单含 `skills` 时 npm 不会用根 `.npmignore` 剔除其中文件，`npm pack --dry-run` 仍列出用户模板），故改为发布前 fail-loud 拦截。新增 13 例（`installSkills` 保留/无库/遗留暂存归位/复制失败仍归位/遗留与现场并存时合并 5 例 + `classifyChanges` 不误报 1 例 + ⑥ 豁免且相邻非豁免路径仍拦 1 例 + 分隔符双形态 1 例 + `check-pack` 目录/保留路径上的普通文件/CLI 放行/CLI 拦截/参数用法 5 例），测试 702 → **715**；README 双语补「升级前备份个人模板」提示（该目录在插件包内，`dsh plugin add` 会随包替换）|
| `v6.10.0-r1` | 系统解释器与个人模板库的收口（**运行时行为有变**）：`check_env` 在 `python3` 缺失/低于 3.10 时回退 `python`（达标优先、低版本只兜底），payload 增顶层 `pythonCommand`，渲染改写命中命令；`setup_deps` 系统模式解析 `pip3` → 解释器 `-m pip` → `pip`，并以「未报 Python 2 + minor 与 `check_env`/guard 解释器一致」为准决定是否采用 `pip3`；`python3` 缺失时也走 `python -m pip`。个人模板库：`installSkills()` 暂存还原（遗留先归位、并存合并）、`verify-plugin` ⑥ 豁免、`check-pack` 作 `prepack` 哨兵（`.npmignore` 实测无效）。README 补 Windows 沙箱宿主 `--daemon` 替代；订正 0.2.1 用户应停留 `v6.9.0-r2`。测试 715 → 733 |
| `v6.10.0-r2` | 发版流程改为 tag 驱动（**无运行时行为变更**）：`release.yml` 在 tag push 时完成门禁 → `npm publish --provenance --tag latest` → 本地打包与 registry 产物逐文件比对（#90；本版发布当时是 shasum 比对）→ `gh release create --notes-file --verify-tag`；门禁含 manifest、notes、README/AGENTS 版本行、`lib/client.js` 的 `PLUGIN_VERSION`、附注 tag 且指向 main、vendor 文件数、stub 树全套与 `npm pack`。`publish.yml` 保留为 2FA 兜底；dry-run 的 `source_ref` 可在 main 上预演。初版流水线里同义反复的 shasum 校验已修正。 |
| `v6.10.0-r3` | 发布流水线三处修正（**无运行时行为变更**）：产物校验改为解包逐文件比对；发布探测加 `--prefer-online`，补跑不再重放 E404 缓存；`on main` 门禁改为比较检出的 tag 提交（此前 dispatch 补跑恒过）。同时订正 README/AGENTS/notes 与冻结产物不一致的表述。 |
| `v6.10.1` | 上游同步（规则①）：vendor v6.10.1 逐字节（refs/tags/v6.10.1@ecc52633e52b010b42cc74264500d5b8aadf170b），`lib/client.js` 两常量与 `package.json.version` 联动为 `6.10.1`；包装层 `v6.10.0-r1..r3` 三次修订按规则①归零。结构变化 **0 项**；`requirements.txt` 逐字未变 ⇒ venv 无需重建。上游要点：并发 source 导入加锁；Windows 预览服务 breakaway 回退只在 `ERROR_ACCESS_DENIED` 时降级并提示改用前台托管（回应 #357）；Pixabay key 日志脱敏；skill-only ZIP 排除开发测试。测试仍 733（CI 等价 733/731）。 |
| `v6.10.1-r1` | 个人母版库外置（#94，**运行时行为有变**）：新 volatile 叶 `templates.localPath`（默认 `~/.ppt-master/templates/local`），`apply` 与 `loader/volatile-update` 经 `lib/templates.js` 把包内 `skills/ppt-master/templates/local` 维护成目录链接——升级替换包目录后重装链接，个人模板仍在。决策序：共享 store 守卫（⇒ `shared-store`、零写入；两个信号——包目录仍是软链，或解析后的路径含 `node_modules/.pnpm/` 段。**`import.meta.url` 会 realpath，故生产形态下软链信号对 `dsh plugin add link:` 不生效**，只有 `.pnpm` 那条可见；软链信号只服务仍传链接路径的调用方，如测试与嵌入）→ `disabled`（无 `templates/` 目录，**或配置路径落在 `skills/ppt-master/` 内或其父目录**——「指回包内」就是关闭开关，必须先拦，否则链接指向自身/自己的父目录，或让个人模板写进 vendor 树；只按 skill 目录判、不按包根判，因为扫描根可能是任意目录（测试/嵌入），包根无法从路径深度推出）→ 路径非法（`degraded/invalid-path`）→ 已是正确链接且**目标确是目录**（`unchanged`，零写入；目标解析成文件则 `degraded/not-a-directory`）→ 清空占位物后建链接 → 非空目录或文件（`degraded/not-empty`，**不删不搬**）→ 任何 fs 异常（`degraded/fs-error`）。`disabled` / `degraded` / `shared-store` 只表示「本次不写、不再维护」，**不**表示链接已移除：此前建过的链接仍在原地（个人模板照旧落在旧目标）。链接身份按 realpath 比较；Windows 用 junction；清占位物只 `unlink`→`rmdir`，绝不递归删。未收到 `templates` 配置（测试/嵌入形态）⇒ `unmanaged`、**零 fs 写**（否则检出树会留链接、被 prepack 哨兵拦发布）。`ppt_master_info` 增 `templates` 小节（`state/configured/effective/reason`，探测不写盘）与 `templates:` 渲染行；卡片增路径字段（`LEAF_SPECS` 第六叶，重置仍只 unset venv 三叶）。新增合成技能 `ppt-create-template`（内存、不落盘；`check-dsh-compat` 的 directory 豁免与 §7.7②/⑤ 改为名字集）。`lib/venv.js` 抽出 `expandHomePath()`，与 `venv.path` 共用 `~` 展开。**链接换位是先暂存后改名**（`<local>.ppt-master-wrapper-tmp` → 清占位 → `renameSync`），建链接失败不会先把包内 `templates/local` 删掉；该暂存名在 `verify-plugin` ⑥ 与 `classifyChanges` 里一并豁免（崩溃遗留不得被当成上游漂移/结构变化）。重叠判定在词法比较之外再按 realpath 比一次（解析最长存在前缀），`..` 与软链别名都折得回技能目录；容器为 `/`（或盘根）时前缀不再拼成 `//`。测试 733 → **783** |
| `v6.10.1-r2` | 文档排版与发布校验收口（**无运行时行为变更**）：发布产物校验窗口放宽到约 19.5 分钟、超时打印最后一次 npm 错误（#104）；双语 README 版本表删除表体内空行，恢复为单张连续表（#106，#105 报告）；新增 `scripts/check-docs.mjs` 文档表格体检——表体内空行、表格行单元格数多于表头（渲染器静默丢弃多余单元格），扫根目录 `*.md` + `docs/**` + `.github/**`（#107/#109/#110/#111/#112/#113/#114，四轮独立复审后改为一次性分类的线性实现，判定以 GitHub 渲染为准）；顺带修掉 `AGENTS.md` 两行表格里未转义的竖线（此前被 GitHub 截断）；删除误提交的 CI 日志缓存并忽略 `.tmp-*/`（#108）。测试仍 792（CI 等价 792/790） |
| `v6.11.0` | 上游同步（规则①）：vendor v6.11.0 逐字节（refs/tags/v6.11.0@f2f03da8f81bea8eec6ab680809fcf106cb20041），`lib/client.js` 两常量与 `package.json.version` 联动为 `6.11.0`；包装层 `v6.10.1-r1..r2` 两次修订按规则①归零。结构变化 **0 项**（skills 面 18 个文件内容变化，0 增 0 删；vendor 仍 13099 files / ~80 MB）；`requirements.txt` 逐字未变 ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；`SKILL.md` 只改 `metadata.version`，第 2 步 guard 调用未动 ⇒ 入口技能正文的 `${SKILL_DIR}` 替换规则仍成立；`.claude-plugin/marketplace.json` 的 `metadata.version` 已是 `6.11.0`，一致性校验通过。上游要点：`image_gen.py --manifest` 支持逐项 `background` / `reference_image`（同 manifest 内生产者按 DAG 分波调度、生产者失败即级联）与 `gif_frames` / `gif_frame_ms`（OpenAI GPT Image 2.6+），并新增 CLI `--background`；`slice_images.py` 对原生透明 contact sheet 不再采样隐藏边框 RGB、内部分格线在 ±25% 一格内吸附到 ≥2 px 透明沟槽；`svg_to_pptx/native_objects/table.py` 的 `_native_table_fill_warnings` 与导出器共用 `_resolved_table_cell_fill`，`style.body_fill` / `style.band_fill` 不再报假告警；`text_measure` 保留显式 NBSP；Windows 管道 stdin 按严格 UTF-8 解码；删除过期赞助条目与 `plan-core.md` 的仓库外 ownership 链接。`verify-plugin --upstream .upstream/refs/tags/v6.11.0@f2f03da8…` OK（problems 0、warnings 0）；测试仍 793（CI 等价 793/791）。 |
| `v6.11.0-r1` | 适配 DSH 0.3.0 的工具可见性契约（#120，**运行时行为有变**）：0.3.0 删除了 `tools.resolve` 与 `register(def,{when})` 的 `when` 第二参，改用 `tools.include(registry)` + 带查看者 `scope` 的 `getAll(scope)`/`get(name, scope)`——旧版在 0.3.0 上会因装载期自检 fail-loud 而**整插件不装载**（三工具与 vendored 技能全不可用）。本版由 `resolveVisibilityMode()` 按宿主能力择一：`tools.resolve` 在则走步骤级 `when`（0.2.2 路径逐字不变），否则走 `include` 注册表按查看者过滤；两代共用同一判定核（`mountToolScope` 的缓存/节流/代际/fail-closed 语义），`selected` 下未指明查看者一律不可见（与 0.2 世代「步外不可执行」等价），`include()` 装载期的同步 `getAll()` 也不抛。`check-dsh-compat` §7.7⑦ 改为双契约探针（真实 `ToolRuntime` 上验 `when` 或 `include`，两代皆无才报 problem），stub SDK 增 `toolsApi: 'include'` 形态（`include/getAll(scope)/setRoot` + `./pipeline` 的 `NativeToolRegistry` 替身），`verify-plugin` 断言放宽为「`register` 与 `include` 恰一种生效」。已对 npm `0.3.0-rc.1` 全树实测：`verify-plugin` problems 0 / warnings 0、`check-dsh-compat` 仅因该树缺 `superpowers-dsh` 报 warnings 1。测试 793 → **806**（CI 等价 806/804）；vendor 树仍 v6.11.0 逐字节。**真机 `selected` 端到端未在本版复验**：本机 profile 仍是 0.2.2-rc.5，装 0.3.0 宿主需重启容器（会断 GUI 与在跑会话），故 0.3.0 侧的结论来自真实 `ToolsService` 探针与 compat，不含人工验收 |
| `v6.11.0-r2` | 0.3 可见性适配的两处收口 + 文档真值校正（#123/#124，**对实际宿主无运行时行为变更**）：`visibleToScope` 不再复用按步缓存（带 `agent` 字段的查看者对象不再被钉死结论；真实宿主的查看者不带该字段），`createScopeRegistry` 对重名定义在构造期 fail-loud；补三条用例（定义对象身份、`{agent}` 形 scope、重名）+ 一条 CLI 用例（`--dsh-modules` 须补进装载期 env），测试 806 → 810。文档侧校正 `AGENTS` §8 行号（:239→:244、:260→:271）与 §3/§4 措辞、README 技能计数（2→3）、`CONTRIBUTING` 的 warnings 口径、`ci.yml` 注释基线、`v6.11.0-r1` 说明中的 PR 号（#120→#121）；`v6.11.0-r1` 的发布说明同时按格式规则去掉实测数据。 |
| `v7.0.0` | 上游同步（规则①）：vendor v7.0.0 逐字节（`refs/tags/v7.0.0@cedaf60449a91a16e14a530d124cd9e230f8ad1a`），`lib/client.js` 两常量与 `package.json.version` 联动为 `7.0.0`；包装层 `v6.11.0-r1..r2` 两次修订按规则①归零。结构变化 **1 项**经人工确认：`scripts/pptx_sounds.py` 新增（被 `pptx_animations.py` / `pptx_transitions.py` / `svg_to_pptx/animation_config.py` 引用，纯标准库，无新依赖）；vendor 13117 files（+18 增、0 删）。`requirements.txt` 的 `google-genai` 拆为带 Python 版本标记的两行（≥3.11 用 `>=3.8.0`，<3.11 用 `>=1.0.0`），去重后仍 19 个发行版 ⇒ `DIST_TO_IMPORT` 19/19 不变，装包仍由 pip 解析 marker；升级后需重跑 `ppt_master_setup_deps` 才会装上 `google-genai>=3.8.0` 并启用 Nano Banana 3 透明背景（该特性要求 Python 3.11+，包装层最低 Python 仍 3.10）。`attribution_guard.py` 逐字未变、`SKILL.md` 正文重写但第 2 步的 guard 命令未变、`templates/local/` 约定未变。上游要点：提示词架构重构（第二刀 −5.29 万 token，20 个通用 PowerPoint 能力参考改为 always-read）、Gemini 后端升级 Nano Banana 3（原生透明）、38 项 DrawingML/图表/表格/动画硬化、8 个社区修复。测试仍 810/808（CI 等价 810/808/0/2） |
| `v7.0.0-r1` | 文档修订（#128/#130，**无运行时行为变更**）：修正 `v7.0.0` 发布物中的两处不准确表述——README 双语与 `AGENTS` 的版本行误称「`SKILL.md` 仅 `metadata.version`」（实际正文重写 +37/−68，仅第 2 步的 guard 命令未变），`CONTRIBUTING` 的测试基线仍是 806/804（已改 810/808）；发布说明改为 `maintainer-ops` §5 的四段结构并去掉实测数字。插件代码、vendor 树与依赖声明与 `7.0.0` 一致；升级只为让 npm 页面与 Release 正文与仓库一致。测试仍 810/808（CI 等价 810/808/0/2） |
| `v7.1.0` | 上游同步（规则①）：vendor v7.1.0 逐字节（`refs/tags/v7.1.0@ed319aafd559e41cf7980ef70ab84ec24f68c059`），`lib/client.js` 两常量与 `package.json.version` 联动为 `7.1.0`；包装层 `v7.0.0-r1` 一次修订按规则①归零。结构变化 **0 项**；skills 面 53 个文件（51 改 + 2 增，`+2118/−329`），新增者仅为上游自带测试 `test_beautify_verify.py` / `test_quick_notes_default.py`，vendor 13119 files。`requirements.txt` **逐字未变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；新引入的 import 全是标准库（`decimal` / `heapq` / `itertools`）。`SKILL.md` 只改 `metadata.version`，第 2 步的 guard 命令未动；`attribution_guard.py` 与 `templates/local/` 约定均未变。上游要点：Default 与 Quick 产线默认生成 Speaker Notes 与 `animations.json` 自定义动画（旁白音频仍默认关闭），`svg_to_pptx --quick-generate` 自动嵌入 `notes/`（`--no-notes` 可关），非默认路由与 prompt 治理对齐 v7.0.0 架构，Beautify 1:1 读回与 canonical bounds 导出闸门硬化，`import-sources` 同源去重，MBB 风格细化。测试仍 810/808（CI 等价 810/808/0/2） |
| `v7.2.0` | 上游同步（规则①）：vendor v7.2.0 逐字节（`refs/tags/v7.2.0@5d146fca59fa812de134feaf4e3d8c60a4b9c0f1`），`lib/client.js` 两常量与 `package.json.version` 联动为 `7.2.0`。结构变化 **1 项**经人工确认：`scripts/` 一级条目新增 `formula_functions.py` / `svg_write_guard.py` / `svg_xml.py`（分别被 3/4/9 个非测试模块导入，纯标准库）；skills 面 55 个文件变化（48 改 + 7 增，0 删，`+4624/−781`），新增另含 `pptx_to_svg/preset_shorthand.py`、`svg_finalize/icon_contract.py` 与 2 个上游测试，vendor 13126 files。`requirements.txt` **逐字未变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；新引入的 import 全是标准库（`fcntl` / `msvcrt` / `secrets` / `struct` / `xml.parsers.expat`），Python 下限仍 3.10。`SKILL.md` 只改 `metadata.version`，第 2 步的 guard 命令未动；`attribution_guard.py` 与 `templates/local/` 约定均未变。上游要点：内联 `data-pptx-preset` 简写与 `preset_shape_svg.py expand` 幂等展开、Live Preview 并发硬化（`source_digest` 409、跨进程文件锁、symlink/junction 守卫）、质量闸门拒绝未展开简写、Strategist/Executor 规划与工艺调整、`svg_quality_checker` 的 `[CARRIERS]` 回执、OMML 未知函数名按运算符输出（#376）、`image_gen` 接受 UTF-8 BOM manifest。测试仍 810/808（CI 等价 810/808/0/2） |
| `v7.3.0` | 上游同步（规则①）：vendor v7.3.0 逐字节（`refs/tags/v7.3.0@d0e59595730b7b8897734c86659694530b3d56bd`），`lib/client.js` 两常量与 `package.json.version` 联动为 `7.3.0`。结构变化 **1 项**经人工确认：`scripts/` 一级条目新增 `data_visual_svg.py` / `diagram_fragment_svg.py` / `diagram_layout/` / `geo_data/` / `geo_map.py` / `recall_matching.py` / `visualization_layout/` / `visualization_matching.py`；skills 面 +80 / −15 / 改 111（净 +65，`+24838/−6723`），删除 15 个静态图表/表格 SVG 模板（被参数化生成器取代），vendor 13191 files。`requirements.txt` **逐字未变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；新引入第三方 import 仅 `matplotlib`（`geo_map.py` PNG 输出的惰性导入，上游未写入 requirements），Python 下限仍 3.10。`SKILL.md` 只改 `metadata.version`，第 2 步的 guard 命令未动；`attribution_guard.py` 与 `templates/local/` 约定均未变。上游要点：`diagram_fragment_svg.py` 原生结构信息图引擎（39 布局、11 结构家族）、`data_visual_svg.py` 参数化图表/表格与声明式 `expand`、双语语义召回、东亚字体与 `hmtx` 度量精度、`geo_map.py` 离线世界地图、DashScope 新模型与国际端点、OOXML 硬化。测试仍 810/808（CI 等价 810/808/0/2） |
| `v7.4.0` | 上游同步（规则①）：vendor v7.4.0 逐字节（`refs/tags/v7.4.0@54e7cf09fe9ce31d82360ab84c9e54a20865c460`），`lib/client.js` 两常量与 `package.json.version` 联动为 `7.4.0`。结构变化 **1 项**经人工确认：`scripts/` 一级条目新增 `contact_sheet.py` / `fragment_batch.py` / `geo_map_sources.py` / `mermaid_to_svg.py` / `pptx_delivery/` / `pptx_preview.py` / `public_http.py` / `svg_components.py` / `svg_draft.py`；skills 面 +34 文件 / −0 / 改 185（`+18582/−3736`），vendor 13225 files。`requirements.txt` 仅注释行变更（PyMuPDF 说明补 `pptx_delivery_check.py --pdf`），19 发行版逐字不变 ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；新第三方 import 全部可选（`cairosvg` / `playwright`，上游未写入 requirements），`pymupdf`/`fitz` 已在清单，Python 下限仍 3.10。`SKILL.md` **正文再次重写**（删路线表、压缩能力清单、新增第 6 条 Tool contracts & references），仅第 2 步的 guard 命令未变；`attribution_guard.py` 与 `templates/local/` 约定均未变。上游要点：`svg_draft.py` 程序化矢量草稿与布尔运算、`mermaid_to_svg.py` 纯 Python Mermaid 编译器、`geo_map.py` 行政区划地图、`pptx_preview.py`/`contact_sheet.py` 隔离预览、`pptx_delivery_check.py` 交付校验强化、`public_http.py` 抓取加固。测试仍 810/808（CI 等价 810/808/0/2） |
| `v8.0.0` | 上游同步（规则①）：vendor v8.0.0 逐字节（`refs/tags/v8.0.0@d643acb3e500deafd46ad53f05a6b540fc96c725`，轻量 tag 直指 commit），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.0.0`。结构变化 **2 项**经人工确认：`scripts/` 一级条目新增 `delivery_artifacts.py` / `svg_slide.py` / `typography_summary.py`；`references/` 一级删除 `ai-image-comparison`（55 文件）与 `image-palettes`（15 文件）。另有嵌套删除 `scripts/confirm_ui/static/style_previews/`（18 文件）。skills 面 +26 文件 / −88 文件 / 改 166（`+20569/−11886`），vendor 13163 files。`requirements.txt` **逐字未变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；无新增第三方 import 或依赖（新增 import 的 `numpy` / `PIL` / `pptx` / `pathops` 均已在清单），Python 下限仍 3.10。`SKILL.md` 改 6 行（+6/−5：版本号、Quick Mode / Guided Mode 措辞、形状清单加 `svg_slide.py` 与 presets 表述、mode 表删 `generation_mode`、Serial execution 措辞、新增第 7 条 Source authority），第 2 步 guard 命令未变；`attribution_guard.py` 与 `templates/local/` 约定均未变。上游要点：Quick Mode 成默认单遍流（取消独立规划产物）、Guided Mode 重构为约束优先（未指定默认 Unrestricted，Confirm UI 重设计，`generation_mode` 退役）、`svg_slide.py` 紧凑 Python 幻灯片合成与自动派生 `theme1.xml`、`project_manager.py quick-verify` 一键校验、`svg_to_pptx.py --draft`/`--publish-draft` 两阶段交付、`inspect-reference` 一次性参考 PPTX 工作流、自动图片 staging、`prompt_audit` 扩展与 vendor 树内 88 个画廊/预览资产退役（上游仓库共 106 个，另 18 个在 `docs/assets/` 未 vendor）。测试仍 811/809（CI 等价 811/809/0/2） |
| `v8.0.1` | 上游同步（规则①）：vendor v8.0.1 逐字节（`refs/tags/v8.0.1@9b53ddce7a1ddbe30048522488bb605718b216f2`，轻量 tag），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.0.1`。结构变化 **0 项**；skills 面 +54 文件 / −0 / 改 108（`+11022/−1498`），新增含 18 个恢复的 `scripts/confirm_ui/static/style_previews/*.svg`（v8.0.0 删除、原样恢复，与 v7.4.0 逐字节一致）、20 个 `scripts/confirm_ui/static/rendering_previews/*.webp`（约 1.5 MB）、3 个 `svg_quality/` 模块（`line_geometry.py` / `panel_spacing.py` / `text_containers.py`）、5 个 `visualization_layout/` 图表模块（`advanced_charts.py` / `comparison_charts.py` / `flow_charts.py` / `radar.py` / `treemap.py`）与 8 个上游测试，vendor 13217 files。`requirements.txt` **逐字未变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；无新增第三方 import；Python 下限仍 3.10。`SKILL.md` 只改 `metadata.version`，第 2 步 guard 命令未动；`attribution_guard.py`、`workflows/routing.md`、`workflows/create-template.md` 与 `templates/local/` 约定均未变。上游要点：默认排版与间距基线恢复（1280×720 五角色字号、CJK/拉丁字体配对、对比度下限）、≥6 页模块化幻灯片脚本（`deck_common.py` + `slides_01_05.py`…）、8 项新布局/视觉检查器（`text_container_overflow` / `crowded_sibling_panels` / `near_axis_slanted_line` / `rule_crosses_text` / `cjk_orphan_wrap` / `deck_table_overuse` / `deck_flat_visual_craft` / `opaque_pattern_occludes_background`）、`svg_slide.py` API 扩展与 22 种内置图表、Confirm UI 预设目录恢复（43 presets + 38 previews）、原生导出保真修复（`.svg` 嵌入加 PNG fallback、ChartEx 系列名、公式/动画/路径等）。测试仍 811/809（CI 等价 811/809/0/2） |
| `v8.0.2` | 上游同步（规则①）：vendor v8.0.2 逐字节（`refs/tags/v8.0.2@55c6df11c0f2655093904960d2f6692027ae124f`，附注 tag `da087273812b67fdc2ad29c1b4e20533c11904aa`），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.0.2`。结构变化 **0 项**；skills 面 +1 文件 / −0 / 改 28（`+1333/−309`），新增 `scripts/svg_quality/vertical_alignment.py`（`dangling_accent_bar` / `top_heavy_box_content` 两项非阻塞警告），vendor 13218 files。`requirements.txt` **逐字未变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；无新增第三方 import；Python 下限仍 3.10。`SKILL.md` 只改 `metadata.version`，第 2 步 guard 命令未动；`attribution_guard.py`、`workflows/create-template.md` 与 `templates/local/` 约定均未变；`workflows/routing.md` 改 1 行（Guided Mode Stage 2 措辞）。上游要点：Quick Mode 在 P01 前做内部 `design_spec` 规划（不落盘），`preset-shape-vocabulary.md` / `chart-vocabulary.md` / `table-vocabulary.md` / `icons/README.md` 作为常驻能力菜单，≥6 页改为每页一个 Python 模块（`slide_01.py`…`slide_NN.py` + 薄 `build_slides.py`），排版尺度统一（`text` 16–20/18 px、`balanced` 18–22/20 px、`presentation` 24–28/26 px）并新增 body-only 阻塞项 `readability_body_too_small`，`svg_slide.py` 加 `valign` / `box_h` 光学垂直居中，新增两项布局平衡警告。测试仍 811/809（CI 等价 811/809/0/2） |
| `v8.1.0` | 上游同步（规则①）：vendor v8.1.0 逐字节（`refs/tags/v8.1.0@11f13e3fc85c9367130f9bb0d48e72d5509a1a02`，轻量 tag），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.1.0`。结构变化 **3 项**经人工确认（全为新增）：`scripts/` 一级条目新增 `composition_recall.py` / `layout_bank.py` / `photo_layout.py` / `photo_layout_demo.py`；`templates/` 一级条目新增 `compositions/`；`references/` 一级条目新增 `visual-intent.md`。skills 面 +13 文件 / −0 / 改 36（`+8257/−196`），vendor 13231 files。`requirements.txt` **逐字未变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；无新增第三方 import（新模块纯标准库）；Python 下限仍 3.10。`SKILL.md` 只改 `metadata.version`，第 2 步 guard 命令未动；`attribution_guard.py`、`workflows/routing.md`、`workflows/create-template.md` 与 `templates/local/` 约定均未变。上游要点：`visual-intent.md` 视觉意图规划契约、内置 753 页构图研究库（business 540 + creative 213）与 `Slide.study()` / `study.photos()`、`layout_bank.py learn` 从 PPTX 学习布局（低价值页过滤、原子写与源保护）、`photo_layout.py` + `g.photos()` / `s.photo_groups()` 13 种多图几何（strip/fan/bow/wave/slant/fold/seam/focus/steps/album/gallery/poster/mosaic）与 `keep=`/`avoid=` 主体保护、`g.photo_view()` + `view.detail()` / `view.variant()`、原生 DrawingML 图片效果（camera 62 预设、bevel、reflection、shadow、inner_shadow、soft_edge、亮度修饰）与弧形标题 `warp`、`quick-verify` 的 `unpreviewed_effects` 回执、多语言字体配对、`image_occlusion.py` 遮挡检查与 PDF 交付校验增强。测试仍 811/809（CI 等价 811/809/0/2） |
| `v8.2.0` | 上游同步（规则①）：vendor v8.2.0 逐字节（`refs/tags/v8.2.0@bd7643d51b0cdfdc5e9e66297d5b896ce3b6b0dd`，轻量 tag），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.2.0`。结构变化 **2 项**经人工确认：`scripts/` 一级条目新增 `pptx_patterns.py`；`workflows/` 一级条目删除 `edit-native-pptx.md`（迁移为 `workflows/profiles/edit-native-pptx.md`）。skills 面 +13 文件 / −1 文件 / 改 118（`+11318/−2209`），vendor 13243 files。`requirements.txt` **逐字未变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；无新增第三方 import（`pptx_patterns.py` 仅 `math` / `xml.etree` / `svg_draft`）；Python 下限仍 3.10。`SKILL.md` 只改 `metadata.version`，第 2 步 guard 命令未动；`attribution_guard.py`、`workflows/create-template.md` 与 `templates/local/` 约定均未变；`workflows/routing.md` 改为两顶层路线 + profiles（`edit-native-pptx` 降为 Quick-first profile）。上游要点：两顶层路线精简、grant defense 模板、编辑克制与 anti-boxification、Quick Mode 结构化模板保护、PPTX→SVG 往返保真（3D 图片、文本涂色/发光、54 种 DrawingML pattern、阴影/虚线/动画、`clrMapOvr`）、OMML 数学导入与 `\xleftrightarrow`、`svg_slide.py` 接口扩展（`Slide(bg=None)`、`preset(adjust=...)`、`Group.text(italic=...)`、`Group.boolean(filter=...)`）、文本断行与多语言宽度校准、原生图表/表格保真、布局与几何检查、`pptx_delivery_check.py` 交付校验加固（阿拉伯语 RTL PDF、ODP、`quick-verify` 截断标记贯通）。测试仍 811/809（CI 等价 811/809/0/2） |
| `v8.2.0-r1` | 适配 DSH 0.4.0-rc.1（#154）：`lib/scope.js` 的 `readWorkspaces` 增可选 `pathOf` 兜底参数、`lib/scope-host.js` 的 `readRegistry()` 在 `Workspace.path` 移除后经 `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)` 补出路径（0.3.x 实体仍读 `path`）；`scripts/check-dsh-compat.mjs` 的 SystemPrompt 挂载探针改传 `SystemPrompt.Config({})`（0.4.0 起 config 叶子为 volatile，裸 `{}` 构造抛 `.get` 错）；stub SDK 增 `systemPromptConfig: 'volatile'` 形态与 1 条 compat 用例，scope/scope-host 各补路径兜底用例；测试 811 → **815**（CI 等价 815/813）。其余契约面核对无变化（dsh-tools / dsh-skill / cordis-plugin-loader / cordis / schemastery / 客户端 configForms·slots·locale·`WorkspaceView.path` / `engines.dsh`）；vendor 13243 files（不变）、skills 面 +0 文件 / −0，vendor 树仍 v8.2.0 逐字节 |
| `v8.3.0` | 上游同步（规则①）：vendor v8.3.0 逐字节（`refs/tags/v8.3.0@5dbe3a2cd13697d61d062cc7f2fe8850e4fb3444`，轻量 tag），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.3.0`；包装层 `v8.2.0-r1` 一次修订按规则①归零。结构变化 **1 项**经人工确认：`scripts/` 一级条目新增 `deck_rhythm.py` / `edit_native_ops.py` / `image_text_metrics.py` / `powerpoint_diff.py` / `visual_diagnostics.py`。skills 面 +16 文件 / −0 / 改 149（`+12341/−1116`），vendor 13259 files。`requirements.txt` **逐字未变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；无新增第三方 import；Python 下限仍 3.10。`SKILL.md` 只改 `metadata.version`，第 2 步 guard 命令未动；`attribution_guard.py`、`workflows/create-template.md` 与 `templates/local/` 约定均未变；`workflows/routing.md` 改 1 行（Guided Mode 的 `design_spec.md` 描述）。上游要点：Generate 改回默认串行手写原生 SVG（`svg_slide.py` 保留为可选助手）、完整 10 维 `design_spec` 规划与可变 `(Reference)` 锁定语义、`[CARRIERS]` 取景遥测与 `fill=none` 无边框图表、源数据→OOXML 三方对账（`pptx_delivery/source_reconcile.py`）、`visual_diagnostics.py` 本地对比度/溢出/像素密度/PNG 差异诊断、`deck_rhythm.py` 跨页节奏审查、选区级 live-preview 守卫（`svg_editor/scope.py` + `/api/scope/*`）、`edit_native_ops.py` 安全字节拼接文本编辑、`image_text_metrics.py` 墨迹高度 OCR 字体校准、Gemini 图片后端 Vertex AI 支持（#411）、DOCX `mammoth 1.13.1` 适配（#408/#406）、Windows 测试兼容修复（#409/#407）。测试仍 815/813（CI 等价 815/813/0/2） |
| `v8.4.0` | 上游同步（规则①）：vendor v8.4.0 逐字节（`refs/tags/v8.4.0@837ebe1c9a9eb1c317df19e81a0e7bc0b64b0f77`，轻量 tag），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.4.0`；包装层 `v8.2.0-r1` 已在 `v8.3.0` 按规则①归零，本次无包装层修订。结构变化 **1 项**经人工确认：`scripts/` 一级条目新增 `cli_args.py` / `composition_methods.py` / `image_cutout.py`。skills 面 +7 文件 / −0 / 改 100（`+8472/−647`），vendor 13266 files。`requirements.txt` **逐字未变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；Python 下限仍 3.10。新增第三方 import：`image_cutout.py` 顶层 `from scipy import ndimage`（上游未列入 `requirements.txt`，仅 `image_treat.py --cutout` 惰性导入时才触发）与可选 `rembg`（`--cutout auto` 时探测）；`SKILL.md` 改 3 行（`metadata.version`、第 2 步 guard 说明句、第 6 条工具契约句），第 2 步 guard 命令 `python3 "${SKILL_DIR}/scripts/attribution_guard.py"` 并未改动；`attribution_guard.py`、`workflows/routing.md`、`workflows/create-template.md` 与 `templates/local/` 约定均未变。上游要点：构图召回重做（`--role` / `--tone` 角色与语调感知剪影采样、`pathops` 取景遥测、`1..W` 多窗绑定、扩展的封面/章节轮廓池（新增 `C014` / `B450` / `B506` / `B527` / `C022` / `C063` / `B201`）与反垄断采样、125 个 featured study 组）、`image_treat.py --cutout studio` 抠图、图表标注与可绑定连接线、`g.device_frame`、Morph 候选/staging 指引、统一矩形参数解析（`cli_args.py`）与 CLI 诊断收口、图片搜索下载强制仅公网 URL、社区修复（macOS symlink、Mermaid `rgb()` 与引号边标签、Excel 空白行与空格前缀百分比、DOCX OMML 管道转义，#413/#415/#417/#419）。测试仍 815/813（CI 等价 815/813/0/2） |
| `v8.4.0-r1` | 文档修订（#160，**无运行时行为变更**）：修正 `v8.4.0` 发布物中的两处不准确表述——README 双语与 `AGENTS` 版本行把扩展的封面/章节轮廓池误写为「142 封面/章节轮廓池」（已按上游原文列举 7 个新增轮廓 ID：`C014` / `B450` / `B506` / `B527` / `C022` / `C063` / `B201`），README 双语本地校验段与 PR 模板的测试基线仍是 811/809（已改 815/813）；插件代码、vendor 13266 files（不变）、依赖声明与 `8.4.0` 一致；skills 面 +0 文件 / −0；升级只为让 npm 包内 README 与仓库一致。测试仍 815/813（CI 等价 815/813/0/2） |
| `v8.4.1` | 上游同步（规则①）：vendor v8.4.1 逐字节（`refs/tags/v8.4.1@d30c0e26ee7ed401d98bbecef55eb79b927a72f3`，轻量 tag），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.4.1`；包装层 `v8.4.0-r1` 一次修订按规则①归零。结构变化 **1 项**经人工确认：`scripts/` 一级条目新增 `preflight.py`。skills 面 +6 文件 / −0 / 改 46（`+3718/−291`），vendor 13272 files。`requirements.txt` 的非注释行逐字未变（仅改注释）⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；新增第三方 import 仅 `preflight.py` 惰性导入的 `packaging`（ImportError 时回退内置 PEP 440 比较）；`lxml` 为 `python-pptx` 传递依赖、非新增；Python 下限仍 3.10。`SKILL.md` `+6/−3`：新增「Reference — not a constraint」句与第 4 步强制 `preflight.py` 依赖门（原第 4 步顺延为 5），第 7 条补非公网 URL 处理要求；第 2 步 guard 命令 `python3 "${SKILL_DIR}/scripts/attribution_guard.py"` 未动；`attribution_guard.py`、`workflows/create-template.md` 与 `templates/local/` 约定均未变；`workflows/routing.md` 改 2 行（Live Preview 自动启动与浏览器直接编辑回流）。上游要点：分层 `preflight.py` 启动依赖门（`--profile`/`--require`、解释器路径保留、真实版本/API 探针、Windows 引号修复）、Live Preview 与本地 UI 加固（P01 前自动启动、路由修订门、loopback 绕过代理、PID 锁回收）、HTML/网页摄取与图片校验安全（非公网目标、微信反爬误报、有界流、XML ENTITY 守卫）、默认构图召回采样 3→9（3×3）、角色分层可复用画布底纹与透明插图 sheet、复合背景对比度校验（`svg_quality/backdrop_contrast.py`）、AI 生成/切图资产自动记录溯源（`images/image_sources.json`）。测试仍 815/813（CI 等价 815/813/0/2） |
| `v8.5.0` | 上游同步（规则①）：vendor v8.5.0 逐字节（`refs/tags/v8.5.0@9da5fb9e16524010dd74be36a1b4dd0eccc662ea`，轻量 tag），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.5.0`。结构变化 **1 项**经人工确认：`references/` 一级条目新增 `surface-archetypes.md`。skills 面 +4 文件 / −0 / 改 73（`+4770/−746`），vendor 13276 files。`requirements.txt` 的非注释行逐字未变（仅改注释）⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；无新增第三方 import（新模块仅用标准库与已有 `PIL`/`contact_sheet`/`pptx_delivery.pdf`/`preflight`）；Python 下限仍 3.10。`SKILL.md` `+2/−2`（`metadata.version`；第 4 步 preflight 补 `--require pdf-reference` 与 `--source` 用法说明），步骤编号与第 2 步 guard 命令未动；`attribution_guard.py` 与 `templates/local/` 约定未变；`workflows/routing.md` `+8/−5`（视觉参考扩至 PDF/静态图、`inspect-reference` 默认全页扫描 + 分页 4×4 接触表、新增 Reference inspection 段）；`workflows/create-template.md` `+3/−3`（边界改引 `routing.md` §4、视觉 PDF 改走 `inspect-reference`）。`preflight.py` 新增 `pdf-reference` 能力（要求 PyMuPDF，缺失时可回退 Poppler 的 `pdfinfo`+`pdftoppm`）；本机 venv 实测 `--profile quick` / `--profile quick --require pdf-reference` / `--all` 均 OK。上游要点：25 个预设多面画布系统（演示/印刷/社交/封面/超宽/易拉宝/卡片/电商，含预设边距与安全区、别名归一化、Confirm UI 目录与校验）、`surface-archetypes.md` 与观看距离字体规范（非幻灯片默认静态：notes/动画默认关）、感知画布类型的质量检查器、`inspect-reference` 扩展至 PDF/静态图并默认全页扫描 + 分页 4×4 接触表、高密度 deck 默认仅转场、Beautify VI 配色锚定、ChartEx 瀑布图与 `svg_to_pptx` 结构化占位符槽宽修复、`pdf_to_md` 表格重建与图片搜索方向下限修复。测试仍 815/813（CI 等价 815/813/0/2） |
| `v8.5.2` | 上游同步（规则①）：vendor v8.5.2 逐字节（`refs/tags/v8.5.2@a75f83209f125be8fc57b213def55fb6bdff04d0`，轻量 tag），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.5.2`；跨过 v8.5.1 与 v8.5.2 两个上游版本。结构变化 **0 项**（自动路径）。skills 面 +3 文件 / −0 / 改 60（`+2554/−862`），新增者全为上游自带测试 `test_pptx_clone_jumps.py` / `test_pptx_image_cache.py` / `test_roundtrip_slide_parts.py`，vendor 13279 files。`requirements.txt`、`attribution_guard.py`、`preflight.py`、`workflows/routing.md`、`workflows/create-template.md` 均未变；`SKILL.md` 只改 `metadata.version`（1 行），第 2 步 guard 与第 4 步 preflight 命令未动；无新增第三方 import（36 个第三方模块集合不变）；Python 下限仍 3.10，本机 venv 无需重建。上游要点：v8.5.1——单次导出的媒体优化缓存（图片复用 deck 原生导出最高约 5.9×、媒体/XML 逐字节一致）、无损 150 DPI 预览 PNG（Poppler PPM + Pillow `compress_level=1`，约 8×、RGB 像素一致，无 Poppler 回退 PyMuPDF）、项目级背景对比度缓存与告警归组、`--publish-draft` 发布后清理一次性草稿（`validation/` 约减 94–95%）、三态动画语义与按需 ODP、切片网格转置诊断、Wikimedia 限流错误分类、`svg_slide.py describe study` 反射、底纹/插图 sheet 审美自检与 Quick Mode 说明对齐；v8.5.2——Python 3.10–3.13 兼容修复（`svg_quality/checker.py` 补 `Optional` 导入，修 v8.5.0 在 Python 3.11 上的 import 期 `NameError`；`slide_to_svg.py` 补 `Any`；新增 `typing.get_type_hints()` 回归测试）、OOXML 幻灯片 part 按 `presentation.xml` 关系顺序解析（`parse_slide_refs` / `PptxStructureContext.slide_refs`，覆盖 preserve 导出、超链接、备注、转场、动画、交付与 OPC 校验，修复非连续文件名崩溃与乱序文件名导致的静默错页）、页计划克隆先重映射跳页超链接再克隆私有依赖、`ppt_to_md.py` 按原始 ZIP 关系解析 SmartArt part。测试仍 815/813（CI 等价 815/813/0/2） |
| `v8.6.0` | 上游同步（规则①）：vendor v8.6.0 逐字节（`refs/tags/v8.6.0@10418bdd618ac3258cf21e7986b2564490aec17e`，轻量 tag），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.6.0`；包装层适配：`lib/tools.js` 的 `DIST_TO_IMPORT` 补 `fonttools: 'fontTools'`（覆盖率 19/19 → 20/20），`tests/tools-check-env.test.mjs` fixture 22 行 / 20 发行版。结构变化 **2 项**经人工确认：`scripts/` 一级条目新增 `font_assets.py` / `font_catalog.json` / `font_resolver.py` / `font_subsetting.py`；`references/` 一级条目新增 `typography.md`。skills 面 +17 文件 / −0 / 改 105（`+17027/−1032`），新增另含 12 个上游测试，vendor 13296 files。`requirements.txt` 新增 2 行 `fonttools`（`>=4.66.0; python_version >= "3.11"` 与 `>=4.61.1,<4.66; python_version < "3.11"`，去重后 20 个发行版）⇒ 本机 venv 已有 `fontTools 4.69.1` 无需重建，升级后重跑 `ppt_master_setup_deps` 可补装。`SKILL.md` 只改 `metadata.version`，第 2 步 guard 命令未动；`attribution_guard.py`、`workflows/routing.md`、`workflows/create-template.md` 与 `templates/local/` 约定均未变；新第三方 import 仅 `fontTools`（`font_subsetting.py` 惰性导入）；Python 下限仍 3.10。上游要点：18 族/23 源 OFL-1.1 开放字体目录（5 级可用性，不再静默降级为 Microsoft YaHei）、PowerPoint EOT v2.1 子集自动嵌入（`--font-embed subset` 默认，另有 `editable`/`full`/`none`）、`font_assets.py install/uninstall/sync` 跨平台用户级字体安装、preflight 新增 `font-embed` / `fonts` 能力与 curated 字体就绪探针（quick 仅 WARN 不阻塞；`--require fonts` 缺失时 BLOCKED）、`references/typography.md` 与 HarfBuzz 度量校准；UTF-32 BOM 解码、HTML `data:` URI 解析、XML/图片后端加固。字体缓存 `~/.cache/ppt-master/fonts`（`PPT_MASTER_FONT_CACHE_DIR` 可覆盖，**须在 git 仓库外**）与用户字体目录 `~/.local/share/fonts/ppt-master` 位于 workspace 外，DSH `workspace-write` 沙箱下安装可能被拒；离线用 `PPT_MASTER_FONT_OFFLINE=1`。测试仍 815/813（CI 等价 815/813/0/2） |

同步退出码：`0` 成功/最新；`1` 用法；`2` 结构变化待人工（🔴 含 skill 目录增删、改名、
`metadata.version` 缺失）；`3` 完整性门失败；`4` verify 失败（vendor 未触碰）；`5` 网络/
来源失败；`6` 推送失败/tag 冲突；`7` 工具链缺失。

## 6. 删除安全实现判据（改 `lib/venv.js` 前须知）

自动删除只对**带所有权标记**（`<venv>/.ppt-master-wrapper.json`）且四条件全满足的目录
生效：路径≠当前、新旧路径互不**段感知**前缀包含（`/a/venv` 不包含 `/a/venv-older`）、
`pyvenv.cfg` 存在、带标记。①②按 **canonical 路径**判定（`realpath` 化到内核语义后比
较；`dev+ino` 相等作额外正判据，`st_ino`/`st_dev` 为 0 的退化 FS 上自动停用）。删除原语
收到的是配置**原值**。限定：canonical 折不掉的别名（bind mount）不在保护面内。孤儿两类
（未标记 / 有标记无登记）均**永不自动删**；登记位置 `<HOME>/.ppt-master/wrapper-state.json`
与 venv 常居持久卷存在层级错配（容器重建后登记丢失 ⇒ 有标记孤儿），取舍为保持单一登记。

## 7. 兼容面负向确认（改动后须保持的"零"）

- 两个合成入口（`ppt-master-env` / `ppt-create-template`）**不落盘**——`verify-plugin.mjs`
  字节比对面零变化；
- `sync-upstream.mjs` 不读取本插件产物（scope/venv 与同步零交互面）；
- 默认 `scope.mode=global` 下**零新增日志**（`apply.test.mjs`「能力齐全时不得输出降级
  日志」用例守护）；在具备可见性契约的宿主上（0.2.2 的 `when` 或 0.3.0 的 `include`），
  默认配置行为与"没有该特性"逐字一致（两代皆无则在装载期 fail-loud，这是有意的兼容门，
  不是降级）。
- 默认 `venv` 配置（`enabled=false` + 合法默认路径）下同样**零日志**：`loader/volatile-update`
  订阅只在 `invalidReason` **变化且非 null** 时报一条（同一原因重放不刷）——由
  `apply.test.mjs`「配置改成非法路径 → 保存后立即 warn；同一原因不重复刷」用例守护。
- `createTools()` **无参**时 `venv` 仍是"未配置"（判定落 `invalid`、`path=null`），不得被
  `createVenvReader` 补成默认三字段——那是 `apply` 装配面才有的"空袋→off 行"语义。

## 8. 设计文档索引

`docs/superpowers/specs|plans|clarifications/` 按特性归档（OpenSpec CLI 缺席，Phase 1 走
跳过路径，`.superpowers/.phase1-skipped` 为证）。

工具可见范围机制在 2026-11-18 改为步骤级 `when`，2026-12-12 起兼容宿主 0.3.0 的 `include` 世代（两代判定核共用，见 §3）：`when` 世代的设计见
`docs/superpowers/specs/2026-11-18-tool-scope-when-design.md`；`2026-10-18-tool-scope-design.md`
只保留「为什么当初那样做」的历史，其 §5/§6 的 restrict/guard 实现描述已过时。

§11 审查裁定表**只有一篇 design 有**——`2026-10-18-tool-scope-design.md` §11「审查裁决记录」
（:271 起），内含 Gate 3 三轮分节裁决；实测 `grep -c '^## 11' docs/superpowers/specs/*.md`
对其余三篇均为 0，且 `2026-10-16-ppt-master-config-ui-design.md`、venv、base wrapper 三篇
design 都没有 §11 节。其余三篇的审查记录分散在这些位置，没有统一编号：

- **`2026-10-14-dsh-ppt-master-wrapper`**：`.superpowers/sdd/2026-10-14-dsh-ppt-master-wrapper/`
  下 `ultra-merged-table.md`（R1）、`ultra-r2-merged-table.md`（R2）是合并判断表，
  `ultra-raw-findings.md` / `ultra-r2-raw-findings.md` 是原始条目，`progress.md` 是单行小结；
  其中没有「§11」命名，也没有统一裁定表。
- **`2026-10-15-ppt-master-venv-config`**：裁定散在
  `.superpowers/sdd/2026-10-15-ppt-master-venv-config/progress.md`（Gate 3 round=1/2、
  `Ruling:` 行、`[GATE_PASSED]`）与 `docs/superpowers/plans/2026-10-15-ppt-master-venv-config.md`
  「spec 偏差登记」（:214 起，标 Gate 3 编号 G3-*）；同目录还有 `gate3-fix-report.md`、
  `gate3r2-fix-report.md`、`gate3-step1-digest.md`、`gate3r2-digest.md`。没有集中裁定表。
- **`2026-10-16-ppt-master-config-ui`**：`.superpowers/sdd/2026-10-16-ppt-master-config-ui/progress.md`
  里有一行 Gate 3 结论（`Gate 3: PASS —`，含 P2/P3 处置），
  `docs/superpowers/plans/2026-10-16-ppt-master-config-ui.md` 有「存疑点与裁决记录」节
  （:339，Gate 2 输入），`clarifications/2026-10-16-ppt-master-config-ui.md` 有 1 处终裁。
  没有集中裁定表。

## Agent skills

### Issue tracker

GitHub Issues（`gh` CLI）。See `docs/agents/issue-tracker.md`.

### Triage labels

默认五角色：`needs-triage`、`needs-info`、`ready-for-agent`、`ready-for-human`、`wontfix`。See `docs/agents/triage-labels.md`.

### Domain docs

single-context：根目录一份 `GLOSSARY.md`、`docs/adr/`，均按需创建。See `docs/agents/domain.md`.

### Maintainer ops

外部贡献者 PR 的 CI 批准（fork run 停在 `action_required`，需手动批准一次）、
`.upstream/<ref>@<sha>` 比对树构建、宿主 SDK 跨版本 tarball diff、合并收尾清单。
See `docs/agents/maintainer-ops.md`.
