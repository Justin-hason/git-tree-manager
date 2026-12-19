<div align="center">

<img src="docs/assets/readme-banner.svg" alt="GitTree — 把版本演进，画成看得懂的树" width="100%" />

# GitTree

**把版本演进，画成看得懂的树。**

一款 Local-first 的 Windows 桌面 Git 工具：用一张可交互的版本演进图理解 GitHub 项目，同时管理本地仓库与 Worktree。

<table>
  <tr>
    <td align="center"><img src="docs/assets/yaya.png" alt="芽芽 · 白天版" width="150" /></td>
    <td align="center"><img src="docs/assets/yaya-night.png" alt="芽芽 · 夜间版" width="150" /></td>
  </tr>
  <tr>
    <td align="center"><sub>芽芽 · 白天版</sub></td>
    <td align="center"><sub>芽芽 · 夜间版（深色主题自动切换）</sub></td>
  </tr>
</table>

当前版本：**v1.9.0** · 面向非专业用户的“看得懂”版本管理。

[![Release](https://img.shields.io/github/v/release/Justin-hason/git-tree-manager?style=for-the-badge&color=e45b88&labelColor=2a2026)](https://github.com/Justin-hason/git-tree-manager/releases/latest)
![Platform](https://img.shields.io/badge/Windows-x64-2fae8f?style=for-the-badge&logo=windows&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-Desktop-e45b88?style=for-the-badge&logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-19-2fae8f?style=for-the-badge&logo=react&logoColor=white)
![Tests](https://img.shields.io/badge/tests-76%20passing-e45b88?style=for-the-badge)
![License](https://img.shields.io/badge/license-MIT-2fae8f?style=for-the-badge)

</div>

---

## 我们为什么做 GitTree

Git 很强，但“理解一个项目正在发生什么”往往很费力。

想回答这些问题，通常要在 GitHub Release、提交列表、分支图和本地终端之间来回跳转：

- 这个项目经历了哪些重要版本？每个版本增加了什么？
- 某个功能由哪些 Commit 组成？它们如何通过 PR / Merge 进入主干？
- 本地分支比远程多了什么？哪些提交还没有推送？
- 同一个 GitHub 仓库有多个本地克隆、多个 Worktree 时，它们分别处于什么状态？
- 当前应该 Pull、Push，还是先 Merge？会不会覆盖未提交的修改？

传统的 Git GUI 往往把重点放在“执行命令”，项目历史仍然是一长串难以整体理解的列表。**GitTree 的出发点是：先让人看懂，再让人操作。**

> 打开项目，首先看到的是一张清晰、漂亮的版本演进图。
> 点击节点了解变化，沿着关系继续探索，需要时再执行安全、明确的操作。

### 我们的优势

| 关注点 | GitTree 的做法 |
| --- | --- |
| **图形先行** | 以版本演进图作为 GitHub 工作区的中心，而不是提交列表的另一种皮肤。 |
| **三级理解** | Release / Tag → Branch / PR / Merge → Commit / 文件变更，从项目里程碑一路追踪到具体改动。 |
| **本地不是附属** | 本地仓库、多个克隆和多个 Worktree 与 GitHub 历史融合在同一张图中；相同 Commit 只显示一次。 |
| **来源透明** | 明确区分远程提交、本地独有提交、双方共有提交，并支持按来源筛选。 |
| **本地优先** | 不依赖开发方服务器；GitHub 请求由你的电脑直接发往官方 API，缓存和凭据都留在本机。 |
| **安全同步** | 同步前先预览命令、影响和风险，再执行一次性确认；默认绝不自动 Pull / Push / Merge。 |
| **低噪声界面** | 图形符号优先，长文本按需展开；节点标签自动避让；浅色和深色都有克制、清晰的层次。 |
| **一点点二次元** | 粉色 + 薄荷绿视觉体系，以及原创的Q版向导“芽芽”——可爱，但不会抢走工作区的注意力。 |

> 不是“换皮的 Git 命令管理器”，而是**通过图形理解项目发展**的本地桌面工具。

## 一张图看懂 GitTree

```mermaid
flowchart LR
    subgraph Cloud["GitHub 官方 API（用户本机直连）"]
        API["Release · Tag · Branch · PR · Commit"]
    end

    subgraph App["GitTree · 本机"]
        PAT["PAT 安全存储<br/>safeStorage"]
        Cache["增量缓存 / 图构建"]
        Graph["版本演进图<br/>节点详情 · 文件 Diff"]
        Local["本地仓库<br/>多 Worktree"]
        Sync["手动同步<br/>预览 → 确认"]
    end

    API <--> Cache
    PAT --> Cache
    Cache --> Graph
    Local -->|"SHA 去重与来源融合"| Graph
    Graph --> Sync
    Sync -->|"仅在你确认后执行"| Local

    classDef pink fill:#fde9f1,stroke:#e45b88,color:#2a2026;
    classDef mint fill:#e7f8f2,stroke:#2fae8f,color:#2a2026;
    classDef soft fill:#f5f1fb,stroke:#7c6ce0,color:#2a2026;
    class PAT,Cache,Graph pink;
    class Local,Sync mint;
    class API soft;
```

**数据只在本机流转：**

```text
用户界面 → 本机主进程 → 你的网络 → GitHub 官方 API
                     ↘ 本地 JSON 缓存 / Git CLI / 本地仓库
```

## v1.9.0 新变化

| 竖向版本图 | 芽芽向导 | 窄图标导航 | 轻动效 & 性能 |
| --- | --- | --- | --- |
| 旧版本在上、新版本在下；Release / Tag / Merge 与当前选中节点变成 44–52px 的Q版芽芽，普通改动使用清晰的大号符号。 | 粉发猫耳 + 薄荷蝴蝶结的原创主角“芽芽”加入开始页、欢迎页和空状态；鼠标移到开始页卡片上，芽芽会换表情并说话。 | 78px 图标栏 + 顶部本机项目切换；六个原创双色 SVG 图标，让工作区更宽、更安静。 | 视口裁剪只挂载屏幕附近的节点；2,000 个提交的布局基准约 8.5ms；连线生长、粒子反馈和抽屉动效支持“减少动态效果”。 |

## 核心体验

### 0. 开始页：先看懂，再动手

打开 GitTree 时，默认进入“开始”页，而不是一屏技术术语：

- 三张小卡片说明整个流程：**打开项目 → 看懂变化 → 安全行动**。
- 三个大按钮对应最开始会做的三件事：**打开本机项目**、**查看云端项目**、**继续上次的工作**。
- 窄图标导航栏使用原创双色 SVG 图标；本机项目在顶部切换，侧边栏只保留“开始 / 云端项目 / 我的项目 / 并行工作 / 操作记录 / 设置”这些大入口。
- 把鼠标移到操作卡片或项目卡片上，芽芽会换表情、气泡会换成对应提示。

### 1. 版本演进图：从里程碑到提交

<img src="docs/assets/version-graph-preview.svg" alt="版本演进图示意" width="100%" />

- 竖向时间轴：旧版本在上、新版本在下；默认展示最近 **2 个月**，可渐进加载到 6 / 12 / 24 / 60 个月。
- Release / Tag、Branch / PR / Merge、Commit / 文件变更分层展示。
- 平滑连线表达父子提交、Release → Tag → Commit、Branch → Commit、PR → Merge 关系。
- 支持缩放、拖动、回到最新、分支筛选、来源筛选。
- 标签自动避让；Release、Tag、Merge 和当前选中节点使用Q版“芽芽”形象，普通改动使用大号几何符号。
- 图形使用视口裁剪，只在屏幕附近挂载节点和连线；选中关键节点时会出现连线生长、芽芽弹跳和发布/合并粒子反馈（支持“减少动态效果”）。
- 缩放后逐步增加信息密度；大型仓库的布局计算使用 memo 缓存。

### 2. 节点详情：点一下，就知道它是什么

- **基础信息**：版本号、标题、作者、时间、SHA、父提交、上游、来源等按类型动态展示。
- **变更详情**：
  - Release 说明与 Commit Message 分为独立标题区块，带明确边框；
  - 长文本默认折叠，点击“展开全文”；
  - Commit 文件列表与 patch 按需从 GitHub 获取，文件默认折叠，支持离线缓存回退。
- **开发溯源**：关联 Branch、PR、父/子 Commit、Merge 关系；点击相邻节点可以继续跳转。

### 3. 本地 / 远程融合

- 自动识别 GitHub HTTPS / SSH / git Remote URL。
- 一个 GitHub 仓库可以关联多个本地克隆；每个本地仓库可以拥有多个 Worktree。
- 同一 SHA 只显示一个节点，并保留所有本地来源关系。
- 提交来源分为：
  - 远程提交
  - 本地独有提交
  - 远程 + 本地共有提交
- 支持手动覆盖关联；手动选择“无关联”不会删除本地仓库或文件。
- 刷新时会补充最多 10 个活动非默认远程分支的历史，避免把远程 feature 提交误判成本地独有。

### 4. 同步管理：每一步都看得清楚

- 按 Worktree 分析：当前分支、上游、领先/落后数量、未提交修改、冲突文件、是否正在合并。
- 每个动作先显示**预览计划**：命令、影响、可恢复性、警告和阻止原因。
- 执行需要一次性确认令牌；执行前再次校验仓库状态，状态变化后确认失效。
- Pull 仅提供 `--ff-only`；存在分叉时建议使用 Merge。
- Push 在远程领先时阻止普通推送；`force-with-lease` 作为独立的高风险操作，需要明确勾选确认。
- 支持检查冲突文件、直接列出冲突文件路径，以及独立的“中止合并”。
- **默认完全不自动同步**。可选开启“后台自动 Fetch”，每 5 分钟只执行 `git fetch --prune`，不会自动 Pull、Push 或 Merge。

## 界面预览

<table>
  <tr>
    <td width="50%"><img src="screenshots/03-worktrees-light.png" alt="本地 Worktree 管理" /></td>
    <td width="50%"><img src="screenshots/05-worktree-detail-dark.png" alt="深色主题 Worktree 详情" /></td>
  </tr>
  <tr>
    <td><sub>本地仓库与多个 Worktree，浅色主题</sub></td>
    <td><sub>Worktree 状态与分支详情，深色主题</sub></td>
  </tr>
  <tr>
    <td><img src="screenshots/16-github-connect.png" alt="GitHub 项目连接页" /></td>
    <td><img src="screenshots/01-welcome-light.png" alt="GitTree 开始页与芽芽" /></td>
  </tr>
  <tr>
    <td><sub>GitHub 项目：PAT 安全接入与芽芽</sub></td>
    <td><sub>开始页：先看懂，再动手</sub></td>
  </tr>
</table>

> 截图来自当前主题下的自动化 E2E 流程；更多界面位于 [`screenshots/`](screenshots/)。

## 功能地图

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>GitHub 项目管理</h3>
      <ul>
        <li>PAT 授权与加密存储</li>
        <li>可访问仓库列表 / 搜索 / 手动添加 / 移除</li>
        <li>仓库概要：Owner、描述、默认分支、Star、Fork、语言</li>
        <li>Release、Tag、Branch、PR、Commit 缓存</li>
        <li>增量刷新、错误重试、Rate Limit 提示、离线回退</li>
      </ul>
    </td>
    <td width="50%" valign="top">
      <h3>本地 Git 工作区</h3>
      <ul>
        <li>仓库添加、重新定位、移除</li>
        <li>Worktree 创建、删除、锁定与清理</li>
        <li>分支管理与远程分支跟踪</li>
        <li>任务面板、持久化清理队列</li>
        <li>操作日志、设置、浅深主题</li>
      </ul>
    </td>
  </tr>
  <tr>
    <td valign="top">
      <h3>版本演进与详情</h3>
      <ul>
        <li>三级节点体系与真实提交拓扑</li>
        <li>节点详情与关联跳转</li>
        <li>按需 Commit 文件列表 / patch</li>
        <li>远程 / 本地 / 共有来源筛选</li>
      </ul>
    </td>
    <td valign="top">
      <h3>同步与安全</h3>
      <ul>
        <li>Worktree 级同步分析与建议</li>
        <li>Pull / Push / Merge / Fetch / 中止合并</li>
        <li>一次性确认与状态过期校验</li>
        <li>冲突文件展示、高风险操作确认</li>
      </ul>
    </td>
  </tr>
</table>

## 视觉风格

GitTree 希望像一款“可以每天打开的桌面应用”，而不是企业后台：

- **配色**：暖白 + 粉色 `#e45b88` + 薄荷绿 `#2fae8f`；深色主题降低饱和度，避免荧光感。
- **品牌形象**：原创Q版向导“芽芽”——粉发猫耳、薄荷蝴蝶结，出现在开始页、GitHub 连接页、空状态和版本图关键节点。
- **低噪声**：默认只展示必要信息；次要功能进入菜单或按需展开；避免大量边框、图标和徽章。
- **动效**：页面切换、卡片进入、抽屉展开使用轻盈动效；支持 `prefers-reduced-motion`。
- **响应式**：窄窗口下版本图与详情抽屉自动上下排列；图形仍保持清晰层次。

## 快速开始

### 1. 下载

前往 [最新 Release](https://github.com/Justin-hason/git-tree-manager/releases/latest)，任选：

- **单文件便携版**：`GitTree-<版本号>-win32-x64-portable.exe`
- **目录压缩版**：`GitTree-<版本号>-win32-x64.zip`

两个附件都提供对应的 `.sha256` 文件。

当前版本示例：

```text
GitTree-1.9.0-win32-x64-portable.exe
GitTree-1.9.0-win32-x64.zip
```

### 2. 环境要求

- **系统**：Windows x64
- **Git**：2.36.0 或更高版本（GitTree 使用 `git worktree list --porcelain -z`）
- **GitHub 接入**：可选。使用自己的 Personal Access Token；公开仓库仅需读取，私有仓库需要相应 repo 读取权限

首次运行前在终端执行：

```powershell
git --version
```

### 3. 启动

- 便携 EXE：放到当前用户可写目录，直接双击；首次运行在 exe 同级创建 `data/`。
- zip：解压后保留完整目录，双击其中的 `GitTree.exe`。

数据目录与配置：

```text
GitTree-win32-x64/
├─ GitTree.exe
└─ data/
   ├─ state.json                 # 仓库、Worktree 任务、设置、日志（schema v3）
   ├─ github-cache.json          # GitHub 仓库、图、Commit 详情、关联与同步偏好
   ├─ github-token.bin           # safeStorage 加密的 PAT，不是明文
   └─ worktrees/                 # 默认 Worktree 根目录
```

- `GIT_TREE_DATA_DIR`：覆盖数据目录。
- `GIT_TREE_GIT`：指定 `git.exe` 完整路径。
- 你可以随时删除 `data/` 来重置本机数据；GitHub 上的仓库和本地 Git 仓库不会被修改。

<details>
<summary><strong>校验下载文件的 SHA256</strong></summary>

在 PowerShell 中进入下载目录：

```powershell
$file = "GitTree-1.9.0-win32-x64-portable.exe"
$actual = (Get-FileHash -Path $file -Algorithm SHA256).Hash.ToLowerInvariant()
$expected = ((Get-Content "$file.sha256" -Raw).Trim() -split '\s+')[0].ToLowerInvariant()
"下载文件: $actual"
"发布校验: $expected"
if ($actual -eq $expected) { "SHA256 校验通过" } else { "SHA256 不匹配，请重新下载" }
```

</details>

### 4. 第一次使用

1. **添加本地仓库**：选择已有 Git 仓库目录；或先跳过。
2. **连接 GitHub（可选）**：在“GitHub 项目”页输入 Personal Access Token。
3. **添加 GitHub 仓库**：从可访问仓库中选择，或输入 `owner/repo`。
4. **打开版本演进图**：点击节点查看详情；在“本地仓库”区域管理本地关联和 Worktree。
5. **需要同步时**：打开“同步管理”，先检查预览，再确认执行。

## 安全与可靠性

- **无开发方服务器**：没有云端账号系统、云数据库、云端缓存或自建 API。
- **Token**：仅在主进程中使用；由 Electron `safeStorage` 加密保存，不写入 `state.json`、日志或渲染层。
- **网络**：GitHub 请求由主进程直接访问官方 API；渲染层不接触任意网络或文件系统。
- **本地 Git**：所有 Git 操作仍由你的本机 Git CLI 完成。
- **离线**：已有缓存可浏览；网络失败时保留旧数据并显示警告。
- **同步安全**：Pull / Push / Merge 必须由用户明确发起并二次确认；`force-with-lease` 需要额外勾选确认。
- **数据保护**：缓存写入使用临时文件原子替换；损坏的缓存/状态文件不会被静默覆盖。
- **不修改用户 Remote**：本地关联只读取 Remote URL 与 Worktree 信息；手动关联覆盖仅保存在 GitHub 缓存中。

## 开发与测试

依赖和缓存均隔离在项目目录内：

```powershell
npm install
npm run dev        # Vite + Electron 开发模式
npm run start      # 运行已构建应用
```

| 命令 | 说明 |
| --- | --- |
| `npm run typecheck` | TypeScript 严格检查 |
| `npm test` | 76 项后端 / GitHub / 同步 / 安全测试 |
| `npm run build` | 构建渲染层与 Electron 主进程 |
| `npm run test:e2e` | Playwright 驱动真实 Electron 的端到端测试与截图 |
| `npm run package` | 生成目录便携版到 `release/` |
| `npm run test:packaged` | 文件夹版启动冒烟测试 |
| `npm run package:exe` | electron-builder 单文件便携 EXE |
| `npm run test:portable` | 便携 EXE 启动与数据目录冒烟测试 |

CI 与 Release 工作流都会执行类型检查、测试、构建、Electron E2E、目录版和单文件版打包。Release 附件由 GitHub Actions 自动生成并上传。

<details>
<summary><strong>项目结构</strong></summary>

```text
electron/
  main.ts                 # 主进程、窗口、IPC 注册与安全边界
  preload.ts              # contextBridge 暴露受限 API
  backend/
    service.ts            # 本地 Git / Worktree 业务
    store.ts              # state.json 持久化与迁移
    github-client.ts      # GitHub REST API 客户端（分页 / ETag / 重试）
    github-service.ts     # 仓库缓存、增量更新、关联、Commit 详情
    github-graph.ts       # 版本演进图数据构建
    github-local.ts       # 本地 Remote / Worktree / 提交读取
    github-sync.ts        # 同步分析、预览、确认与执行
    github-vault.ts       # safeStorage 凭据存储
src/
  App.tsx                 # 页面外壳与导航
  components/
    StartView.tsx         # 开始页与芽芽互动引导
    GitHubView.tsx        # GitHub 项目工作区
    GitHubGraphView.tsx   # 版本演进图与节点详情
    GitHubSyncModal.tsx   # 同步预览与确认
    YayaAvatar.tsx        # 芽芽原创Q版形象
    NavGlyph.tsx          # 原创双色导航图标
    WorktreesView.tsx     # 本地 Worktree 管理
  styles.css              # 粉色 + 薄荷绿视觉体系
  lib/
    graph-layout.ts       # 无 DOM 依赖的竖向图布局与性能基准
tests/
  backend.test.ts         # 本地 Git / 任务 / 迁移测试
  github.test.ts          # GitHub API / 缓存 / 图 / 融合测试
  github-sync.test.ts     # 同步安全测试
```

</details>

## 设计范围与后续

GitTree 当前聚焦 Windows x64 桌面端的“版本理解 + 本地 Worktree + 安全同步”：

- **已知边界**：
  - Pull 仅支持 fast-forward；分叉时使用 Merge 或外部 Git。
  - 合并冲突提供冲突文件列表和“中止合并”，冲突编辑在外部编辑器完成。
  - 自动同步只支持显式开启的后台 Fetch；不会自动 Pull / Push / Merge。
  - 大型仓库目前使用 memo 布局、缩放标签密度和节点裁剪；进一步视口虚拟化仍是后续方向。
  - 当前构建未使用商业代码签名证书，首次运行可能出现 Windows SmartScreen 提示；请核对 SHA256 后运行。

<details>
<summary><strong>常见问题</strong></summary>

**Q：没有 GitHub Token，可以用 GitTree 吗？**

可以。本地仓库、Worktree、分支、日志和任务管理不需要登录，也不需要联网。GitHub 项目页只在你主动连接并添加仓库时使用网络。

**Q：GitTree 会自动把我的代码或仓库信息上传吗？**

不会。GitTree 没有开发方服务器；GitHub 请求只从你的本机主进程发往 GitHub 官方 API。Token、缓存和关联关系保存在本机数据目录。

**Q：为什么必须安装 Git 2.36.0 以上？**

GitTree 使用 `git worktree list --porcelain -z` 读取工作区，`-z` 参数从 Git 2.36.0 开始提供。版本过低时应用会明确提示并阻止相关 Git 操作。

**Q：可以同时打开多个本地克隆吗？**

可以。一个 GitHub 仓库可以关联多个本地仓库，每个本地仓库可以拥有多个 Worktree；它们在图中按独立来源展示，应用不会合并它们的本地状态。

**Q：为什么有两个外观不同的同版本下载文件？**

`portable.exe` 是单文件便携版，启动时解压到临时目录运行，数据保存在原 exe 同级；zip 是目录版，保留完整解压目录。两者的功能相同。

</details>

## 许可

[MIT](LICENSE) © Justin-hason
