<div align="center">

[English](README.en.md) | **简体中文**

</div>

<div align="center">

<img src="static/logo.svg" alt="dsh-ppt-master-wrapper" width="880">

</div>

# dsh-ppt-master-wrapper

**把上游 [ppt-master](https://github.com/hugohe3/ppt-master) 技能集忠实封装为 [DeepSeek Harness](https://github.com/deepseek-ai) (DSH) 插件** —— 逐字节 vendor、零改写、零运行时依赖、可一键同步上游。

上游技能集本身是一个完整的 AI 演示文稿工作流（生成 / 重构 / 美化 PPTX、Brand·Style·Layout·Deck 工作区、原生模板填充）。本包装层不做任何内容改写，只负责**把它可靠地装进 DSH**：注册技能、暴露生命周期工具、提供 venv 解释器隔离、图形化配置卡片与工具可见范围控制。

- **零改写**：vendor 的 `skills/ppt-master/` 与上游 release **逐字节一致**，天然通过上游 `attribution_guard.py` 完整性门；
- **零运行时 npm 依赖**：纯 Node 内置模块实现；技能的 Python 依赖由生命周期工具按需安装；
- **可更新**：`scripts/sync-upstream.mjs` 一键同步上游新版本（下载 → 完整性门 → 校验 → 替换 → commit/tag/push）；
- **解释器可隔离**：可选 venv 模式，为上游脚本提供独立解释器，容器场景可落到持久卷；
- **配置图形化**：自带客户端半边，DSH「插件」页直接出配置卡片（中英双语），保存**免重启生效**。

## 架构

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 320}}}%%
flowchart TB
    UP["上游 ppt-master<br/>GitHub · MIT"]:::up
    SYNC["scripts/sync-upstream.mjs<br/>下载 → 完整性门 → 替换"]:::tool
    VENDOR["skills/ppt-master/<br/>逐字节 vendor（零改写）"]:::artifact
    HOST["index.js<br/>ctx.skills · ctx.tools.register"]:::code
    CARD["lib/client.js<br/>插件页配置卡片"]:::code
    DSH["DeepSeek Harness<br/>3 个技能 · 3 个工具<br/>+ 插件页配置卡片"]:::host

    UP --> SYNC --> VENDOR --> HOST --> DSH
    CARD --> DSH

    classDef up fill:#d9a52122,stroke:#b8860b,stroke-width:1.5px,rx:6,ry:6
    classDef tool fill:#4f6ef722,stroke:#4f6ef7,stroke-width:1.5px,rx:6,ry:6
    classDef artifact fill:#2f9e7822,stroke:#2f9e78,stroke-width:1.5px,rx:6,ry:6
    classDef code fill:#4f6ef722,stroke:#4f6ef7,stroke-width:1.5px,rx:6,ry:6
    classDef host fill:#8c959f22,stroke:#8c959f,stroke-width:1.5px,rx:6,ry:6
```

技能面由 `index.js` 经 `ctx.skills` 注册：vendor 的 `ppt-master` 技能＋两个**内存合成、不落盘**的入口技能——`ppt-master-env`（解释器路由入口）与 `ppt-create-template`（个人母版/模板制作入口，只把请求路由到上游 `SKILL.md` / `workflows/routing.md` / `workflows/create-template.md`）。DSH 通过 `resourceBase` 注入技能目录绝对路径，由执行 agent 代入上游约定的 `${SKILL_DIR}`——机制等价满足上游 `SKILL.md` 的硬规则。

## 安装

### 前置依赖

| 依赖 | 用途 | 备注 |
|---|---|---|
| **DeepSeek Harness** | 运行宿主 | 插件本体需 **DSH ≥ 0.2.2-rc.1**（`engines.dsh` + 装载期能力自检双重把关）：0.2.2 用步骤级 `when`，0.3.0 起用 `tools.include` + `getAll(scope)`，两代自动适配；0.4.0 起工作区路径改经 `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)` 解析（`Workspace.path` 已移除），`scope` 已适配。更早宿主会**整插件拒绝装载**（三个工具与 vendored 技能都不可用），因为范围隔离会静默失效；仍在使用 0.2.1 的用户请停留在 `v6.9.0-r2`（该版是本仓库最后一个不依赖宿主可见性契约的发布） |
| **Node.js ≥ 22.12** | 插件与工具运行时 | 纯内置模块，无 npm 依赖；22.12 是装载链路的下限（`require(esm)`） |
| **python3 ≥ 3.10**（Windows 上 `python` ≥ 3.10 亦可） | 上游脚本套件与完整性门 | 建议 `python3-venv` 可用（venv 模式依赖其 ensurepip；仅 POSIX 布局） |
| **pip3**（或 `python -m pip` / `pip`） | 安装上游 Python 依赖 | 系统模式按 `pip3` → 命中的解释器 `-m pip` → `pip` 自动解析；venv 模式下改用 `<venv>/bin/pip3`，不受 PEP 668 拦截 |
| **git** / **tar** | 同步脚本 | 仅同步上游时需要 |

### 安装到 DSH

```bash
# 方式一：npm（推荐，插件市场同源）
dsh plugin --profile <name> add dsh-ppt-master-wrapper

# 方式二：GitHub 直接安装
dsh plugin --profile <name> add https://github.com/SAXEM1997/dsh-ppt-master-wrapper.git

# 方式三：本地路径 link（开发机）
dsh plugin --profile <name> add link:/path/to/dsh-ppt-master-wrapper
```

方式四——内网镜像（可选，与 GitHub 同源）：把上面的 URL 换成内网 GitLab 上本仓库的地址即可。安装后重启会话，`ppt-master` 技能即对 agent 可见；客户端半边（配置卡片）须宿主**重启一次**才首次装载——之后保存配置即**免重启生效**。

> **npm 版本号提示**：包装层修订版形如 `6.9.0-r1`，在 semver 里属**预发布**（`6.9.0-r1 < 6.9.0`）。npm 侧始终把最新版发到 `latest` 标签，所以 `dsh plugin add dsh-ppt-master-wrapper` 拿到的是最新版；但 `^6.9.0` 这类范围**不会**包含 `6.9.0-r1`，需要锁定时请写全版本号。

> **升级前请备份个人模板（仅当外置未生效时）**：上游 v6.10.0 起，通过 Create Template 注册的个人模板落在
> `skills/ppt-master/templates/local/`（上游自家 `.gitignore` 该路径，属运行时数据而非发布内容）。
> 自 v6.10.1-r1 起本插件默认把它外置到 `templates.localPath`（见下文「个人母版库」），升级不丢；
> 仅当该目录仍是包内**非空真目录**（从 ≤v6.10.0 直升，或状态为 `disabled` / `degraded`）时，
> 升级前请把它复制到包外。本仓库的 `sync-upstream.mjs` 只保证**仓库内**同步时保留它；
> 发布侧另有 `prepack` 哨兵（`scripts/check-pack.mjs`）确保用户模板不会被带进包体。

### 首次使用

1. **环境自检**：调用 `ppt_master_check_env`，确认 Python 就绪（`python3`，Windows 上可能是 `python`）、完整性门通过、Python 依赖已安装。
2. **安装 Python 依赖**：调用 `ppt_master_setup_deps`（幂等），或手动 `pip3 install -r skills/ppt-master/requirements.txt`（Windows 上 `python -m pip install -r …`）。
3. **配置 `.env`（按需）**：上游图像生成脚本需要图像后端配置。在**会话工作目录**（上游 `.env` 查找顺序第 1 位；插件根目录为第 3 顺位兜底）执行
   `cp skills/ppt-master/.env.example .env`，按文件内注释填写 `IMAGE_BACKEND` 与对应 key/model
   （也可用进程环境变量提供同样配置）。`.env` 已列入 `.gitignore`；插件工具不读取、不回显其内容。

## 生命周期工具

| 工具 | 参数 | 行为 |
|---|---|---|
| `ppt_master_info` | 无 | 插件版本、上游版本、`SKILL_DIR` 绝对路径、上游 repo 链接与个人母版库状态（`templates:` 一行）。纯读，不写盘。 |
| `ppt_master_check_env` | 无 | 环境自检：Python 就绪度（`python3`，缺失或低于 3.10 时回退达标的 `python`，并写明实际命中的命令）；运行 `attribution_guard.py`；探测 Python 依赖安装状态；提示 `.env` 是否存在。只读。 |
| `ppt_master_setup_deps` | `user?`、`breakSystemPackages?` | 幂等安装 `requirements.txt`（系统模式自动解析安装器），完成后自动复跑自检。**唯一有副作用的工具**；venv 的创建/删除只发生在它。 |

三个工具均 **venv 感知**（payload 带 `venv` 小节；`venv.enabled=true` 时工具描述追加解释器提示）。`user` / `breakSystemPackages` **仅系统模式生效**，venv 模式下被忽略并在返回中注明。

## 配置

插件声明原生 cordis Config，三组键、全部叶子 `.volatile()`——经**插件页卡片**保存后走宿主 volatile 快路径，**免重启生效**（三个工具每轮现读配置，`venv.*` 与 `scope.*` 同等；例外是两个合成入口技能（`ppt-master-env` / `ppt-create-template`）的正文，它们是注册期快照，正文自带脚注指向两个实时工具）；经 profile `cordis.patch.yml` 手工编辑则**需重启 DSH**。两通道等价、先写者为准。

### 插件页卡片（首选入口）

GUI 侧边栏 **插件页 → 已安装 → `dsh-ppt-master-wrapper`** → 包详情页配置卡片：venv 三字段（`enabled` / `path` / `oldPathPolicy`）＋个人母版库路径（`templates.localPath`）＋「工具可见范围」一节＋版本信息块，文案中英双语跟随界面语言。memory 模式会话中卡片显式提示"本次不会写入宿主配置"。

### venv 隔离

| 键 | 取值 | 默认 |
|---|---|---|
| `venv.enabled` | 是否启用 venv 解释器隔离 | `false` |
| `venv.path` | venv 目录（绝对路径或 `~` 前缀；相对路径判无效） | `~/.ppt-master/venv` |
| `venv.oldPathPolicy` | 改路径后旧 venv 处置：`keep` / `delete` | `keep` |

- **懒创建**：改配置零副作用；创建/删除只发生在 `ppt_master_setup_deps`。
- **平台**：venv 隔离只支持 POSIX 布局（`bin/python3`、`bin/pip3`）；Windows 请用系统模式（`python` 回退已支持，见上）。
- **容器建议**：把 `venv.path` 显式配置到持久卷（如 `/dsh-home/.ppt-master/venv`）——venv 内符号链接指向容器内绝对路径，跨镜像重建是否可用依赖镜像不变。
- **损坏恢复**：删除重建（`rm -rf <venv.path>` 后重跑 `setup_deps`）；半成品（缺 `bin/pip3`）同样删除重建，系统缺 ensurepip 时先装 `python3-venv`。
- **删除安全**：自动删除只碰**带所有权标记**且满足安全条件的旧 venv；`enabled=false` 不删除任何东西；**不要往 venv 目录里放用户数据**。两类孤儿目录（无标记 / 有标记无登记）均需手动 `rm -rf`。
- **配置热更新**：三个工具每轮现读 `venv.*`，卡片保存即生效（无需重启）；两个合成入口技能（`ppt-master-env` / `ppt-create-template`）的正文是**注册期快照**，改了 `venv.*` 后它仍显示旧的路由指引——以其脚注指向的 `ppt_master_info` / `ppt_master_check_env` 输出为准（重启 DSH 可让正文也刷新）。
- 完整判定条件与实现细节见 [AGENTS.md](AGENTS.md) §6。

### 个人母版库（`templates/local`）

上游把用户自己的模板放在 `skills/ppt-master/templates/local/<kind_dir>/`，并承诺它跨**仓库**更新保留；但插件更新会整体替换安装目录，放在包里的个人模板会随之丢失。本插件在装载时把该目录维护成**指向用户目录的链接**：

| 键 | 取值 | 默认 |
|---|---|---|
| `templates.localPath` | 个人母版库目录（绝对路径或 `~` 前缀） | `~/.ppt-master/templates/local` |

- **时机**：只在插件装载（`apply`）与配置热更新时维护；改路径保存后链接当场重指，**旧目录内容原地不动**。
- **升级不丢**：`dsh plugin add` 替换包目录后，下次装载会把链接重新建好，个人模板仍在。
- **只清占位物**：包内是空目录时才删除并建链接；**非空目录或文件一律不动**（不删、不搬），此时 `ppt_master_info` 报 `degraded (not-empty)`，告警提示先备份再清空——否则个人模板仍会随包更新丢失。目标路径若指向一个文件，报 `degraded (not-a-directory)` 且同样零写入。
- **关闭方式**：把 `templates.localPath` 指回 `skills/ppt-master/` 之内或它的父目录（如 `skills/ppt-master/templates/local`、`skills/ppt-master/templates/brands`）即判 `disabled`、零写入——既不会产生指向自身的链接，也不会让个人模板写进 vendor 树。判定按**技能目录**（`skills/ppt-master`）而非整个包：扫描根可能是任意目录（测试、嵌入形态），包根无法从路径深度推出；指向包内其它位置（如 `<pkg>/docs`）仍会被接受，但那同样随升级丢失。
- **`disabled` / `degraded` / `shared-store` 的含义**：这几种状态是「本次不写、也不再维护链接」，**不是**「链接已被移除」——此前建过的链接会原样留在 `templates/local`（个人模板照旧落在旧目标），直到配置修正或你手工删除它。
- **共享 store 拒绝**：安装器把插件放在 pnpm 的 `node_modules/.pnpm`（每项目的虚拟 store，安装/升级时会清理）时报 `shared-store` 并**零写入**；调用方若仍传入一条软链路径（测试、嵌入形态），也按同一状态拒绝。注意 `import.meta.url` 会把安装路径 realpath 化，因此 `dsh plugin add link:<检出目录>` 在生产路径上看不到那层软链，**不会**被判成 `shared-store`——这种形态写入的是你自己的检出目录。
- **状态可查**：`ppt_master_info` 的 `templates:` 行给出 `linked` / `pending` / `degraded (原因)` / `disabled` / `shared-store`，探测本身不写盘（`unmanaged` 只出现在未经宿主装载的嵌入形态）。
- 本插件**不**搬运、合并或删除任何个人模板文件；`templates.localPath` 指向哪，哪就是唯一真相源。

### 工具可见范围（全局 / 指定工作区）

3 个 `ppt_master_*` 工具默认注册为**全局工具**。工作区很多且多数与 PPT 无关时，可把它们从无关工作区的工具表里**真正移除**——走宿主的**可见性契约**，不是前端过滤。宿主有两代契约，插件按宿主能力自动择一：0.2.2 是**步骤级 `when`**（`tools.register(def, { when })`，宿主每个模型步骤调一次 `tools.resolve()` 逐工具判定），0.3.0 起是 **`include` 注册表**（`tools.include({ getAll(scope) })`，宿主每次查询把查看者传进来）。两代都只影响本步/本次查询，配置保存即生效。

| 键 | 取值 | 默认 |
|---|---|---|
| `scope.mode` | `global`（所有工作区可见） / `selected`（仅名单内可见） | `global` |
| `scope.workspaceIds` | 工作区 id 字符串数组 | `[]` |

`selected` 下：会话按「工作区 `sessionIds` 成员 → 会话 `cwd` 规范路径」两级判定归属，命中且 id 在名单里才可见——**不属于任何工作区的会话也看不到**。失败口径（明示收窄意图，答不出来时不静默放宽）：注册表未就绪或读取失败、无 `cwd`、路径未命中、名单为空、判定尚未完成 ⇒ 本步一律不可见（fail-closed），注册表未就绪只 `console.warn` 一次；配置保存后下一步生效。

宿主下限：`scope` 依赖宿主的**可见性契约**，两代都支持——0.2.2 的步骤级 `when`（`tools.register(def, { when })` + `tools.resolve`），以及 0.3.0 起取代它的 `tools.include(registry)` + 带查看者 `scope` 的 `getAll(scope)`/`get(name, scope)`。宿主若两代都没有（如 0.2.1 会静默忽略 `when`），本版本 `engines.dsh` 声明下限并在装载期 fail-loud，不会出现"配了 selected 却全可见"的静默失效。0.4.0 起 `Workspace.path` 被移除（工作区持有 `defaultEnvironmentId`），路径经 `workspaceRegistry.environments.mainDirectory(id)` 补出；0.3.x 的实体仍直接带 `path`。

已知限制：只收窄**工具**不收窄技能条目；判定使用会话的 `cwd`（宿主在创建时写入，之后一般不变）；符号链接的 `cwd` 首步可能不可见，异步规范化后下一步恢复；隐藏工具的调用会以宿主 `UNKNOWN_TOOL` 失败（不再有自定义拒绝文案）；已删除工作区的 id 被忽略；0.3.0 宿主上的 `selected` 端到端尚未做真机验收（结论来自宿主契约检查）；`selected` 下未指明查看者时一律不可见，故宿主在**没有查看者**的通道里看不到这些工具（例如按名单校验的 `tools.restrict({ allow })` 会把它们当未知工具、重名检查推迟到组装期）——这是 fail-closed 的代价，不是缺陷；市场截图 `assets/screenshot-1-config-card.png` 待重制（卡片新增了可见范围节）。

### profile patch（等价通道）

编辑 profile 的 `cordis.patch.yml` 追加（**字段写全**——patch 的 `config` 是整体替换语义；**保存后须重启 DSH**）：

```yaml
- id: dsh-ppt-master-wrapper
  config:
    venv:
      enabled: true
      path: /dsh-home/.ppt-master/venv
      oldPathPolicy: keep
    scope:
      mode: selected
      workspaceIds:
        - b6ef89f7-74a6-4e4f-84eb-07581e390020
```

插件升级新增配置字段后，已存在的 patch 条目需比对补全（或直接在卡片上重新保存一次），否则新字段回落默认值。

## 重启边界与诊断

**哪些改动需要重启**：

- 卡片保存配置——**不需要**（volatile 快路径；工具侧立即生效，含 `venv.*` 与 `templates.localPath`）。两个合成入口技能（`ppt-master-env` / `ppt-create-template`）的**正文**是注册期快照，保存后不会自己改写——正文自带脚注，实时状态以 `ppt_master_info` / `ppt_master_check_env` 为准；
- 只改 `lib/client.js`——**不需要**（宿主 stat 轮询热更新，约 500ms）；
- 改 `package.json` 的 `dsh.client` / `exports["./client"]` 声明面、或手工编辑 profile patch——**需要**。

**卡片没出现 / 不可用**，按序排查：① 刚改过 `package.json` 声明面？→ 重启 DSH（最常见）；② 宿主「插件」页是否提供 `plugins.bundle.config` 槽位；③ 卡片显示「配置通道未接入」＝宿主缺 `configForms` 服务（可选拼装，功能面不受影响）；④ 宿主低于 0.2.2-rc.1（既无 `tools.resolve` 也无 `tools.include`）→ 整插件不装载（不是只丢卡片），升级宿主；仅缺 `dsh.client` 声明面时才是"无卡片、其余照常"。

**其他**：插件装载失败并连带技能面消失，通常是 `@deepseek-ai/schemastery` 解析失败——装好的插件靠**裸导入**从 profile 的 `node_modules` 取它（与官方插件同一条路径），故先确认 profile 里确实提升了该包；`DSH_NODE_MODULES` / `DSH_PROFILE_DIR` / `DSH_HOME` 只是 `link:` 开发形态的兜底，宿主进程里通常为空，不要指望它们（详见 [AGENTS.md](AGENTS.md) §3）。**入口技能缺失**：宿主拒绝不带 `resourceBase` 的合成候选时仅入口技能缺席，vendor 技能与工具不受影响。

**Windows 沙箱宿主：预览服务的 `--daemon` 可能被回收（上游 #357 已关闭）**：这类宿主把命令放进不允许进程 breakaway 的 Job Object（含 DSH），`confirm_ui` / `svg_editor` / `spec_review` 的 `--daemon` 会先打印 `pid=…`、随后与启动命令一起被回收（锁文件残留，`--wait-only` 会再起一个）。临时做法是在**宿主后台任务**里跑前台服务（不加 `--daemon`，`--timeout 0` 保持存活）：

```bash
python <skill>/scripts/confirm_ui/server.py <project> --timeout 0
```

页面与 `--wait-only` / `--shutdown` 照常工作。上游 [#357](https://github.com/hugohe3/ppt-master/issues/357) 已于 2026-11-20 关闭，v6.10.1 起 `--daemon` 在 breakaway 被拒（`ERROR_ACCESS_DENIED`）时降级重试并打印警告、建议改用宿主后台任务前台托管；禁止 breakaway 的 Job Object 宿主上仍可能被回收，vendor 树逐字节，本仓库不能就地修。

## 同步上游更新

```bash
node scripts/sync-upstream.mjs [选项]
```

| 选项 | 语义 |
|---|---|
| `--ref <tag\|branch\|commit>` | 指定上游 ref（默认：最新语义版本 release tag） |
| `--repo <url>` | 上游仓库 URL（默认 `https://github.com/hugohe3/ppt-master.git`） |
| `--refresh` | 忽略 `.upstream/` 缓存重新下载 |
| `--confirm-structural` | 结构变化已人工确认，强制走自动路径 |
| `--skip-guard` | 跳过 `attribution_guard.py` 执行（须与 `--no-push` 或 `--dry-run` 联用） |
| `--no-push` | 只本地 commit + tag，不推送 |
| `--dry-run` | 只输出将发生的变化 |

流程：解析最新 tag → 下载（或缓存）→ 完整性门 → 结构变化检测 → 自动路径：校验前置于替换 → 替换 `skills/` → bump 版本（自动联动改写 `lib/client.js` 版本常量）→ commit + tag `v<version>` → push。**结构变化 🔴**（skill 目录增删、重命名、`metadata.version` 缺失等）时停下报告（退出码 2，报告写仓库根 `sync-report.txt`），人工评估后以 `--confirm-structural` 重跑。

**推送凭据**：设 `DSH_PPT_GITLAB_PAT`（GitLab 镜像）或配置 git credential helper；缺失时推送环节以退出码 6 失败并给出指引。

**版本策略**：`package.json` version 镜像上游版本（如 `6.7.1`）；仅包装层自身变更追加 `-rN` 后缀。

退出码：`0` 成功/最新 · `1` 用法 · `2` 结构变化待人工 · `3` 完整性门失败 · `4` 校验失败 · `5` 网络/来源失败 · `6` 推送失败/tag 冲突 · `7` 工具链缺失。

## 目录结构

```
dsh-ppt-master-wrapper/
├── package.json / cordis.patch.yml   # DSH 插件清单与 bundle 层补丁
├── index.js                          # 插件入口
├── lib/                              # 客户端半边 / 工具 / venv / skill provider / scope
├── skills/ppt-master/                # ★ 上游 vendor 树（逐字节，零改写）
├── scripts/                          # sync-upstream / verify-plugin / check-dsh-compat
├── tests/                            # node:test 全套（815 用例）
├── docs/superpowers/                 # 设计与计划文档（开发史）
├── .github/                          # CI 与 issue/PR 模板
└── README / AGENTS.md / CONTRIBUTING.md / NOTICE / LICENSE
```

## 开发流程（GitHub Flow）

`main` 受保护，**不直接推送**。每次改动走 **Issue → 分支 → PR → Squash merge**；提交信息用约定式前缀。细节见 [CONTRIBUTING.md](CONTRIBUTING.md)；面向 agent 的机制备忘、测试地图与版本记账见 [AGENTS.md](AGENTS.md)。

## 本地校验（开发）

```bash
node scripts/check-dsh-compat.mjs     # 契约检查：spec §7.7 六项（+⑦）设计成立性前置
node --test tests/*.test.mjs          # 全套测试（CI 等价 815/813（2 条 skip）；本机真实 SDK 环境另有 11 条环境红，签名见 AGENTS §4；若存在 `~/.ppt-master/.env` 再加 1 条 `envFileExists`）
node scripts/verify-plugin.mjs --upstream .upstream/refs/tags/<ref>@<sha>   # 完整性校验（需缓存目录）
```

无宿主 SDK 的机器（含 CI）：`node tests/helpers/stub-sdk.mjs .ci-stub` 建默认 stub 树，以 `DSH_NODE_MODULES=$PWD/.ci-stub/node_modules` 跑前两条（预期 815/813，2 条 skip，skip 为显式声明）；机制与红灯形态见 [AGENTS.md](AGENTS.md) §4，CI 见 `.github/workflows/ci.yml`。

## 版本历史

| 版本（tag） | 说明 |
|------|------|
| `v8.4.0-r1` | 文档修订（#160，**无运行时行为变更**）：修正 `v8.4.0` 发布物中的两处不准确表述——README 双语与 `AGENTS` 版本行把扩展的封面/章节轮廓池误写为「142 封面/章节轮廓池」（已按上游原文列举 7 个新增轮廓 ID：`C014` / `B450` / `B506` / `B527` / `C022` / `C063` / `B201`），README 双语本地校验段与 PR 模板的测试基线仍是 811/809（已改 815/813）；插件代码、vendor 13266 files（不变）、依赖声明与 `8.4.0` 一致；skills 面 +0 文件 / −0；升级只为让 npm 包内 README 与仓库一致。测试仍 815/813（CI 等价 815/813/0/2） |
| `v8.4.1` | 上游同步（规则①）：vendor v8.4.1 逐字节（`refs/tags/v8.4.1@d30c0e26ee7ed401d98bbecef55eb79b927a72f3`，轻量 tag），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.4.1`；包装层 `v8.4.0-r1` 一次修订按规则①归零。结构变化 **1 项**经人工确认：`scripts/` 一级条目新增 `preflight.py`。skills 面 +6 文件 / −0 / 改 46（`+3718/−291`），vendor 13272 files。`requirements.txt` 的非注释行逐字未变（仅改注释）⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；新增第三方 import 仅 `preflight.py` 惰性导入的 `packaging`（ImportError 时回退内置 PEP 440 比较）；`lxml` 为 `python-pptx` 传递依赖、非新增；Python 下限仍 3.10。`SKILL.md` `+6/−3`：新增「Reference — not a constraint」句与第 4 步强制 `preflight.py` 依赖门（原第 4 步顺延为 5），第 7 条补非公网 URL 处理要求；第 2 步 guard 命令 `python3 "${SKILL_DIR}/scripts/attribution_guard.py"` 未动；`attribution_guard.py`、`workflows/create-template.md` 与 `templates/local/` 约定均未变；`workflows/routing.md` 改 2 行（Live Preview 自动启动与浏览器直接编辑回流）。上游要点：分层 `preflight.py` 启动依赖门（`--profile`/`--require`、解释器路径保留、真实版本/API 探针、Windows 引号修复）、Live Preview 与本地 UI 加固（P01 前自动启动、路由修订门、loopback 绕过代理、PID 锁回收）、HTML/网页摄取与图片校验安全（非公网目标、微信反爬误报、有界流、XML ENTITY 守卫）、默认构图召回采样 3→9（3×3）、角色分层可复用画布底纹与透明插图 sheet、复合背景对比度校验（`svg_quality/backdrop_contrast.py`）、AI 生成/切图资产自动记录溯源（`images/image_sources.json`）。测试仍 815/813（CI 等价 815/813/0/2） |
| `v8.5.0` | 上游同步（规则①）：vendor v8.5.0 逐字节（`refs/tags/v8.5.0@9da5fb9e16524010dd74be36a1b4dd0eccc662ea`，轻量 tag），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.5.0`。结构变化 **1 项**经人工确认：`references/` 一级条目新增 `surface-archetypes.md`。skills 面 +4 文件 / −0 / 改 73（`+4770/−746`），vendor 13276 files。`requirements.txt` 的非注释行逐字未变（仅改注释）⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；无新增第三方 import（新模块仅用标准库与已有 `PIL`/`contact_sheet`/`pptx_delivery.pdf`/`preflight`）；Python 下限仍 3.10。`SKILL.md` `+2/−2`（`metadata.version`；第 4 步 preflight 补 `--require pdf-reference` 与 `--source` 用法说明），步骤编号与第 2 步 guard 命令未动；`attribution_guard.py` 与 `templates/local/` 约定未变；`workflows/routing.md` `+8/−5`（视觉参考扩至 PDF/静态图、`inspect-reference` 默认全页扫描 + 分页 4×4 接触表、新增 Reference inspection 段）；`workflows/create-template.md` `+3/−3`（边界改引 `routing.md` §4、视觉 PDF 改走 `inspect-reference`）。`preflight.py` 新增 `pdf-reference` 能力（要求 PyMuPDF，缺失时可回退 Poppler 的 `pdfinfo`+`pdftoppm`）；本机 venv 实测 `--profile quick` / `--profile quick --require pdf-reference` / `--all` 均 OK。上游要点：25 个预设多面画布系统（演示/印刷/社交/封面/超宽/易拉宝/卡片/电商，含预设边距与安全区、别名归一化、Confirm UI 目录与校验）、`surface-archetypes.md` 与观看距离字体规范（非幻灯片默认静态：notes/动画默认关）、感知画布类型的质量检查器、`inspect-reference` 扩展至 PDF/静态图并默认全页扫描 + 分页 4×4 接触表、高密度 deck 默认仅转场、Beautify VI 配色锚定、ChartEx 瀑布图与 `svg_to_pptx` 结构化占位符槽宽修复、`pdf_to_md` 表格重建与图片搜索方向下限修复。测试仍 815/813（CI 等价 815/813/0/2） |
| `v8.5.2` | 上游同步（规则①）：vendor v8.5.2 逐字节（`refs/tags/v8.5.2@a75f83209f125be8fc57b213def55fb6bdff04d0`，轻量 tag），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.5.2`；跨过 v8.5.1 与 v8.5.2 两个上游版本。结构变化 **0 项**（自动路径）。skills 面 +3 文件 / −0 / 改 60（`+2554/−862`），新增者全为上游自带测试 `test_pptx_clone_jumps.py` / `test_pptx_image_cache.py` / `test_roundtrip_slide_parts.py`，vendor 13279 files。`requirements.txt`、`attribution_guard.py`、`preflight.py`、`workflows/routing.md`、`workflows/create-template.md` 均未变；`SKILL.md` 只改 `metadata.version`（1 行），第 2 步 guard 与第 4 步 preflight 命令未动；无新增第三方 import（36 个第三方模块集合不变）；Python 下限仍 3.10，本机 venv 无需重建。上游要点：v8.5.1——单次导出的媒体优化缓存（图片复用 deck 原生导出最高约 5.9×、媒体/XML 逐字节一致）、无损 150 DPI 预览 PNG（Poppler PPM + Pillow `compress_level=1`，约 8×、RGB 像素一致，无 Poppler 回退 PyMuPDF）、项目级背景对比度缓存与告警归组、`--publish-draft` 发布后清理一次性草稿（`validation/` 约减 94–95%）、三态动画语义与按需 ODP、切片网格转置诊断、Wikimedia 限流错误分类、`svg_slide.py describe study` 反射、底纹/插图 sheet 审美自检与 Quick Mode 说明对齐；v8.5.2——Python 3.10–3.13 兼容修复（`svg_quality/checker.py` 补 `Optional` 导入，修 v8.5.0 在 Python 3.11 上的 import 期 `NameError`；`slide_to_svg.py` 补 `Any`；新增 `typing.get_type_hints()` 回归测试）、OOXML 幻灯片 part 按 `presentation.xml` 关系顺序解析（`parse_slide_refs` / `PptxStructureContext.slide_refs`，覆盖 preserve 导出、超链接、备注、转场、动画、交付与 OPC 校验，修复非连续文件名崩溃与乱序文件名导致的静默错页）、页计划克隆先重映射跳页超链接再克隆私有依赖、`ppt_to_md.py` 按原始 ZIP 关系解析 SmartArt part。测试仍 815/813（CI 等价 815/813/0/2） |
| `v8.6.0` | 上游同步（规则①）：vendor v8.6.0 逐字节（`refs/tags/v8.6.0@10418bdd618ac3258cf21e7986b2564490aec17e`，轻量 tag），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.6.0`；包装层适配 `DIST_TO_IMPORT` 补 `fonttools: 'fontTools'`（覆盖率 19/19 → 20/20）。结构变化 **2 项**经人工确认：`scripts/` 一级条目新增 `font_assets.py` / `font_catalog.json` / `font_resolver.py` / `font_subsetting.py`；`references/` 一级条目新增 `typography.md`。skills 面 +17 文件 / −0 / 改 105（`+17027/−1032`），新增另含 12 个上游测试，vendor 13296 files。`requirements.txt` 新增 2 行 `fonttools`（按 `python_version` 标记，去重后 20 个发行版）⇒ 本机 venv 已有 `fontTools 4.69.1` 无需重建，升级后重跑 `ppt_master_setup_deps` 可补装；`SKILL.md` 只改 `metadata.version`，第 2 步 guard 命令未动；`attribution_guard.py`、`workflows/routing.md`、`workflows/create-template.md` 与 `templates/local/` 约定均未变；新第三方 import 仅 `fontTools`（`font_subsetting.py` 惰性导入）；Python 下限仍 3.10。上游要点：18 族/23 源 OFL-1.1 开放字体目录（5 级可用性，不再静默降级为 Microsoft YaHei）、PowerPoint EOT v2.1 子集自动嵌入（`--font-embed subset` 默认，另有 `editable`/`full`/`none`）、`font_assets.py install/uninstall/sync` 跨平台用户级字体安装、preflight 新增 `font-embed` / `fonts` 能力与 curated 字体就绪探针（quick 仅 WARN 不阻塞；`--require fonts` 缺失时 BLOCKED）、`references/typography.md` 与 HarfBuzz 度量校准；UTF-32 BOM 解码、HTML `data:` URI 解析、XML/图片后端加固。字体缓存 `~/.cache/ppt-master/fonts`（`PPT_MASTER_FONT_CACHE_DIR` 可覆盖，须在 git 仓库外）与用户字体目录位于 workspace 外，DSH `workspace-write` 沙箱下安装可能被拒；离线用 `PPT_MASTER_FONT_OFFLINE=1`。测试仍 815/813（CI 等价 815/813/0/2） |

> 版本规则：`base` 镜像上游 release，包装层修订追加 `-rN`。本表只保留**最近 5 个 tag**（按发布顺序），完整历史见 [AGENTS.md](AGENTS.md) §5 与本仓库 Releases。

## 致谢与许可

- 上游项目：[hugohe3/ppt-master](https://github.com/hugohe3/ppt-master)（MIT，© 2025-2026 Hugo He）——本包装层的全部能力来自上游技能集，感谢作者的杰出工作。
- **双 LICENSE 归属**：插件根 [`LICENSE`](LICENSE) 为本项目自身的 MIT 许可；vendor `skills/ppt-master/LICENSE` 为**上游原文，逐字节保留**（受完整性门校验，不得改动）。完整上游版权声明见 [`NOTICE`](NOTICE)；vendor 内 `SPONSORS*.md` 同样逐字节保留，欢迎按上游指引赞助原作者。

MIT，见 [LICENSE](LICENSE)。
