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
| **DeepSeek Harness** | 运行宿主 | 插件本体需 **DSH ≥ 0.2.2-rc.1**（`engines.dsh` + 装载期能力自检双重把关）：0.2.2 用步骤级 `when`，0.3.0 起用 `tools.include` + `getAll(scope)`，两代自动适配。更早宿主会**整插件拒绝装载**（三个工具与 vendored 技能都不可用），因为范围隔离会静默失效；仍在使用 0.2.1 的用户请停留在 `v6.9.0-r2`（该版是本仓库最后一个不依赖宿主可见性契约的发布） |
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

宿主下限：`scope` 依赖宿主的**可见性契约**，两代都支持——0.2.2 的步骤级 `when`（`tools.register(def, { when })` + `tools.resolve`），以及 0.3.0 起取代它的 `tools.include(registry)` + 带查看者 `scope` 的 `getAll(scope)`/`get(name, scope)`。宿主若两代都没有（如 0.2.1 会静默忽略 `when`），本版本 `engines.dsh` 声明下限并在装载期 fail-loud，不会出现"配了 selected 却全可见"的静默失效。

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
├── tests/                            # node:test 全套（811 用例）
├── docs/superpowers/                 # 设计与计划文档（开发史）
├── .github/                          # CI 与 issue/PR 模板
└── README / AGENTS.md / CONTRIBUTING.md / NOTICE / LICENSE
```

## 开发流程（GitHub Flow）

`main` 受保护，**不直接推送**。每次改动走 **Issue → 分支 → PR → Squash merge**；提交信息用约定式前缀。细节见 [CONTRIBUTING.md](CONTRIBUTING.md)；面向 agent 的机制备忘、测试地图与版本记账见 [AGENTS.md](AGENTS.md)。

## 本地校验（开发）

```bash
node scripts/check-dsh-compat.mjs     # 契约检查：spec §7.7 六项（+⑦）设计成立性前置
node --test tests/*.test.mjs          # 全套测试（CI 等价 811/809（2 条 skip）；本机真实 SDK 环境另有 11 条环境红，签名见 AGENTS §4；若存在 `~/.ppt-master/.env` 再加 1 条 `envFileExists`）
node scripts/verify-plugin.mjs --upstream .upstream/refs/tags/<ref>@<sha>   # 完整性校验（需缓存目录）
```

无宿主 SDK 的机器（含 CI）：`node tests/helpers/stub-sdk.mjs .ci-stub` 建默认 stub 树，以 `DSH_NODE_MODULES=$PWD/.ci-stub/node_modules` 跑前两条（预期 811/809/2 skip，skip 为显式声明）；机制与红灯形态见 [AGENTS.md](AGENTS.md) §4，CI 见 `.github/workflows/ci.yml`。

## 版本历史

| 版本（tag） | 说明 |
|------|------|
| `v8.0.0` | 上游同步（规则①）：vendor v8.0.0 逐字节（`refs/tags/v8.0.0@d643acb3e500deafd46ad53f05a6b540fc96c725`，轻量 tag 直指 commit），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.0.0`。结构变化 **2 项**经人工确认：`scripts/` 一级条目新增 `delivery_artifacts.py` / `svg_slide.py` / `typography_summary.py`；`references/` 一级删除 `ai-image-comparison`（55 文件）与 `image-palettes`（15 文件）。另有嵌套删除 `scripts/confirm_ui/static/style_previews/`（18 文件）。skills 面 +26 文件 / −88 文件 / 改 166（`+20569/−11886`），vendor 13163 files。`requirements.txt` **逐字未变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；无新增第三方 import 或依赖（新增 import 的 `numpy` / `PIL` / `pptx` / `pathops` 均已在清单），Python 下限仍 3.10。`SKILL.md` 改 6 行（+6/−5：版本号、Quick Mode / Guided Mode 措辞、形状清单加 `svg_slide.py` 与 presets 表述、mode 表删 `generation_mode`、Serial execution 措辞、新增第 7 条 Source authority），第 2 步 guard 命令未变；`attribution_guard.py` 与 `templates/local/` 约定均未变。上游要点：Quick Mode 成默认单遍流（取消独立规划产物）、Guided Mode 重构为约束优先（未指定默认 Unrestricted，Confirm UI 重设计，`generation_mode` 退役）、`svg_slide.py` 紧凑 Python 幻灯片合成与自动派生 `theme1.xml`、`project_manager.py quick-verify` 一键校验、`svg_to_pptx.py --draft`/`--publish-draft` 两阶段交付、`inspect-reference` 一次性参考 PPTX 工作流、自动图片 staging、`prompt_audit` 扩展与 vendor 树内 88 个画廊/预览资产退役（上游仓库共 106 个，另 18 个在 `docs/assets/` 未 vendor）。测试仍 811/809（CI 等价 811/809/0/2） |
| `v8.0.1` | 上游同步（规则①）：vendor v8.0.1 逐字节（`refs/tags/v8.0.1@9b53ddce7a1ddbe30048522488bb605718b216f2`，轻量 tag），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.0.1`。结构变化 **0 项**；skills 面 +54 文件 / −0 / 改 108（`+11022/−1498`），新增含 18 个恢复的 `scripts/confirm_ui/static/style_previews/*.svg`（v8.0.0 删除、原样恢复，与 v7.4.0 逐字节一致）、20 个 `scripts/confirm_ui/static/rendering_previews/*.webp`（约 1.5 MB）、3 个 `svg_quality/` 模块（`line_geometry.py` / `panel_spacing.py` / `text_containers.py`）、5 个 `visualization_layout/` 图表模块（`advanced_charts.py` / `comparison_charts.py` / `flow_charts.py` / `radar.py` / `treemap.py`）与 8 个上游测试，vendor 13217 files。`requirements.txt` **逐字未变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；无新增第三方 import；Python 下限仍 3.10。`SKILL.md` 只改 `metadata.version`，第 2 步 guard 命令未动；`attribution_guard.py`、`workflows/routing.md`、`workflows/create-template.md` 与 `templates/local/` 约定均未变。上游要点：默认排版与间距基线恢复（1280×720 五角色字号、CJK/拉丁字体配对、对比度下限）、≥6 页模块化幻灯片脚本（`deck_common.py` + `slides_01_05.py`…）、8 项新布局/视觉检查器（`text_container_overflow` / `crowded_sibling_panels` / `near_axis_slanted_line` / `rule_crosses_text` / `cjk_orphan_wrap` / `deck_table_overuse` / `deck_flat_visual_craft` / `opaque_pattern_occludes_background`）、`svg_slide.py` API 扩展与 22 种内置图表、Confirm UI 预设目录恢复（43 presets + 38 previews）、原生导出保真修复（`.svg` 嵌入加 PNG fallback、ChartEx 系列名、公式/动画/路径等）。测试仍 811/809（CI 等价 811/809/0/2） |
| `v8.0.2` | 上游同步（规则①）：vendor v8.0.2 逐字节（`refs/tags/v8.0.2@55c6df11c0f2655093904960d2f6692027ae124f`，附注 tag `da087273812b67fdc2ad29c1b4e20533c11904aa`），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.0.2`。结构变化 **0 项**；skills 面 +1 文件 / −0 / 改 28（`+1333/−309`），新增 `scripts/svg_quality/vertical_alignment.py`（`dangling_accent_bar` / `top_heavy_box_content` 两项非阻塞警告），vendor 13218 files。`requirements.txt` **逐字未变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；无新增第三方 import；Python 下限仍 3.10。`SKILL.md` 只改 `metadata.version`，第 2 步 guard 命令未动；`attribution_guard.py`、`workflows/create-template.md` 与 `templates/local/` 约定均未变；`workflows/routing.md` 改 1 行（Guided Mode Stage 2 措辞）。上游要点：Quick Mode 在 P01 前做内部 `design_spec` 规划（不落盘），`preset-shape-vocabulary.md` / `chart-vocabulary.md` / `table-vocabulary.md` / `icons/README.md` 作为常驻能力菜单，≥6 页改为每页一个 Python 模块（`slide_01.py`…`slide_NN.py` + 薄 `build_slides.py`），排版尺度统一（`text` 16–20/18 px、`balanced` 18–22/20 px、`presentation` 24–28/26 px）并新增 body-only 阻塞项 `readability_body_too_small`，`svg_slide.py` 加 `valign` / `box_h` 光学垂直居中，新增两项布局平衡警告。测试仍 811/809（CI 等价 811/809/0/2） |
| `v8.1.0` | 上游同步（规则①）：vendor v8.1.0 逐字节（`refs/tags/v8.1.0@11f13e3fc85c9367130f9bb0d48e72d5509a1a02`，轻量 tag），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.1.0`。结构变化 **3 项**经人工确认（全为新增）：`scripts/` 一级条目新增 `composition_recall.py` / `layout_bank.py` / `photo_layout.py` / `photo_layout_demo.py`；`templates/` 一级条目新增 `compositions/`；`references/` 一级条目新增 `visual-intent.md`。skills 面 +13 文件 / −0 / 改 36（`+8257/−196`），vendor 13231 files。`requirements.txt` **逐字未变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；无新增第三方 import（新模块纯标准库）；Python 下限仍 3.10。`SKILL.md` 只改 `metadata.version`，第 2 步 guard 命令未动；`attribution_guard.py`、`workflows/routing.md`、`workflows/create-template.md` 与 `templates/local/` 约定均未变。上游要点：`visual-intent.md` 视觉意图规划契约、内置 753 页构图研究库（business 540 + creative 213）与 `Slide.study()` / `study.photos()`、`layout_bank.py learn` 从 PPTX 学习布局（低价值页过滤、原子写与源保护）、`photo_layout.py` + `g.photos()` / `s.photo_groups()` 13 种多图几何（strip/fan/bow/wave/slant/fold/seam/focus/steps/album/gallery/poster/mosaic）与 `keep=`/`avoid=` 主体保护、`g.photo_view()` + `view.detail()` / `view.variant()`、原生 DrawingML 图片效果（camera 62 预设、bevel、reflection、shadow、inner_shadow、soft_edge、亮度修饰）与弧形标题 `warp`、`quick-verify` 的 `unpreviewed_effects` 回执、多语言字体配对、`image_occlusion.py` 遮挡检查与 PDF 交付校验增强。测试仍 811/809（CI 等价 811/809/0/2） |
| `v8.2.0` | 上游同步（规则①）：vendor v8.2.0 逐字节（`refs/tags/v8.2.0@bd7643d51b0cdfdc5e9e66297d5b896ce3b6b0dd`，轻量 tag），`lib/client.js` 两常量与 `package.json.version` 联动为 `8.2.0`。结构变化 **2 项**经人工确认：`scripts/` 一级条目新增 `pptx_patterns.py`；`workflows/` 一级条目删除 `edit-native-pptx.md`（迁移为 `workflows/profiles/edit-native-pptx.md`）。skills 面 +13 文件 / −1 文件 / 改 118（`+11318/−2209`），vendor 13243 files。`requirements.txt` **逐字未变** ⇒ `DIST_TO_IMPORT` 19/19 仍成立、本机 venv 无需重建；无新增第三方 import（`pptx_patterns.py` 仅 `math` / `xml.etree` / `svg_draft`）；Python 下限仍 3.10。`SKILL.md` 只改 `metadata.version`，第 2 步 guard 命令未动；`attribution_guard.py`、`workflows/create-template.md` 与 `templates/local/` 约定均未变；`workflows/routing.md` 改为两顶层路线 + profiles（`edit-native-pptx` 降为 Quick-first profile）。上游要点：两顶层路线精简、grant defense 模板、编辑克制与 anti-boxification、Quick Mode 结构化模板保护、PPTX→SVG 往返保真（3D 图片、文本涂色/发光、54 种 DrawingML pattern、阴影/虚线/动画、`clrMapOvr`）、OMML 数学导入与 `\xleftrightarrow`、`svg_slide.py` 接口扩展（`Slide(bg=None)`、`preset(adjust=...)`、`Group.text(italic=...)`、`Group.boolean(filter=...)`）、文本断行与多语言宽度校准、原生图表/表格保真、布局与几何检查、`pptx_delivery_check.py` 交付校验加固（阿拉伯语 RTL PDF、ODP、`quick-verify` 截断标记贯通）。测试仍 811/809（CI 等价 811/809/0/2） |

> 版本规则：`base` 镜像上游 release，包装层修订追加 `-rN`。本表只保留**最近 5 个 tag**（按发布顺序），完整历史见 [AGENTS.md](AGENTS.md) §5 与本仓库 Releases。

## 致谢与许可

- 上游项目：[hugohe3/ppt-master](https://github.com/hugohe3/ppt-master)（MIT，© 2025-2026 Hugo He）——本包装层的全部能力来自上游技能集，感谢作者的杰出工作。
- **双 LICENSE 归属**：插件根 [`LICENSE`](LICENSE) 为本项目自身的 MIT 许可；vendor `skills/ppt-master/LICENSE` 为**上游原文，逐字节保留**（受完整性门校验，不得改动）。完整上游版权声明见 [`NOTICE`](NOTICE)；vendor 内 `SPONSORS*.md` 同样逐字节保留，欢迎按上游指引赞助原作者。

MIT，见 [LICENSE](LICENSE)。
