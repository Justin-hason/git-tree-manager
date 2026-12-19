<div align="center">

<img src="docs/assets/readme-banner.svg" alt="GitTree — 把版本演进，画成看得懂的树" width="100%" />

# GitTree

**把版本演进，画成看得懂的树。**

一款 Local-first 的 Windows 桌面工具：用可交互的版本演进图理解 GitHub 项目，同时管理本机仓库与工作区。

[![Release](https://img.shields.io/github/v/release/Justin-hason/git-tree-manager?style=for-the-badge&color=e45b88&labelColor=2a2026)](https://github.com/Justin-hason/git-tree-manager/releases/latest)
![Version](https://img.shields.io/badge/version-1.10.0-e45b88?style=for-the-badge&labelColor=2a2026)
![Tests](https://img.shields.io/badge/tests-76%20passing-2fae8f?style=for-the-badge)
![Platform](https://img.shields.io/badge/Windows-x64-2fae8f?style=for-the-badge&logo=windows&logoColor=white)
![Electron](https://img.shields.io/badge/Electron-Desktop-e45b88?style=for-the-badge&logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-19-2fae8f?style=for-the-badge&logo=react&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-7c6ce0?style=for-the-badge)

</div>

<img src="docs/assets/yaya-3d.png" alt="芽芽 · 裸眼 3D 视觉封面" width="100%" />

> **芽芽对你说：** 不用背命令，先看懂项目走过的路，再决定下一步。

---

## v1.10.0 新变化

| 🌸 角色新视觉 | 🌙 夜间版 | 🧩 UI 组件图鉴 | 📖 README 重写 |
| --- | --- | --- | --- |
| 用你提供的二次元立绘替换旧形象；头部特征裁剪成 512×512 小头像，44–52px 依然清楚。 | 白天与夜间两套立绘随主题自动切换；深色界面使用月光版芽芽。 | 新增按钮、筛选芯片、卡片、导航图标、状态标签、版本节点等组件展示。 | 更轻的结构、更少的术语、更多的图画和可折叠细节。 |

## 芽芽 · 你的版本向导

<table>
  <tr>
    <td align="center"><img src="docs/assets/yaya.png" alt="芽芽 · 白天版" width="190" /></td>
    <td align="center"><img src="docs/assets/yaya-night.png" alt="芽芽 · 夜间版" width="190" /></td>
  </tr>
  <tr>
    <td align="center"><sub>白天版 · 轻甜粉 + 薄荷蝴蝶结</sub></td>
    <td align="center"><sub>夜间版 · 深色主题自动切换</sub></td>
  </tr>
</table>

从角色立绘提取的设计色板，也用于导航图标和界面强调色：

![Hair](https://img.shields.io/badge/HAIR-%23F3A6BA-F3A6BA?style=flat-square&labelColor=2a2026)
![Bow](https://img.shields.io/badge/BOW-%238FDCC9-8FDCC9?style=flat-square&labelColor=2a2026)
![Eyes](https://img.shields.io/badge/EYES-%2369C9BE-69C9BE?style=flat-square&labelColor=2a2026)
![Bell](https://img.shields.io/badge/BELL-%23E6B95C-E6B95C?style=flat-square&labelColor=2a2026)
![Night](https://img.shields.io/badge/NIGHT-%23C99BD8-C99BD8?style=flat-square&labelColor=2a2026)

## 我们为什么做 GitTree

Git 很强，但理解一个项目正在发生什么，往往比执行一条命令更难。

想回答“这个版本改了什么？”“这个功能由哪些提交组成？”“本地和云端差在哪里？”时，通常要在 Release、提交列表、分支图和终端之间来回跳转。**GitTree 的出发点是：先让人看懂，再让人操作。**

- 打开项目，先看到一条从上到下的版本故事。
- 点一个节点，就知道它是什么、改了什么、和谁有关。
- 本地和云端的改动在同一张图里，不再猜“我到底推没推”。
- 需要同步时先看预览，再确认；默认不自动改你的仓库。

> 不是“换皮的 Git 命令管理器”，而是**通过图形理解项目发展**的本地桌面工具。

## 我们的设计优势

| 方向 | 我们怎么做 |
| --- | --- |
| **图形先行** | 版本演进图是主工作区中心；普通 Commit 用大号符号，关键节点用芽芽头像。 |
| **三层理解** | 版本 / 版本标签 → 开发线 / 协作请求 / 合并点 → 一次改动 / 文件变化。 |
| **本地优先** | 没有开发方服务器；GitHub 请求由你的电脑直连官方 API，缓存和凭据留在本机。 |
| **来源透明** | 远程、只在本机、两边都有：通过颜色、徽章和筛选共同区分。 |
| **安全同步** | 先预览命令、影响和风险，再执行一次性确认；默认不自动 Pull / Push / Merge。 |
| **低噪声** | 图标和留白负责层次，长文本折叠；不堆满卡片和徽章。 |
| **年轻化** | 粉色 + 薄荷绿、芽芽向导、轻量动效和原创导航图标。 |

## UI 组件图鉴

<img src="docs/assets/ui-kit.svg" alt="GitTree UI 组件图鉴" width="100%" />

当前界面中的按钮、筛选芯片、卡片、导航图标、状态标签、版本节点与浅深主题：

<table>
  <tr>
    <td width="50%"><img src="screenshots/03-worktrees-light.png" alt="本地项目与工作区" /></td>
    <td width="50%"><img src="screenshots/05-worktree-detail-dark.png" alt="深色主题工作区详情" /></td>
  </tr>
  <tr>
    <td><sub>本地项目 · 浅色主题</sub></td>
    <td><sub>工作区详情 · 深色主题</sub></td>
  </tr>
  <tr>
    <td><img src="screenshots/16-github-connect.png" alt="GitHub 项目连接页" /></td>
    <td><img src="screenshots/01-welcome-light.png" alt="GitTree 开始页与芽芽" /></td>
  </tr>
  <tr>
    <td><sub>云端项目 · 安全连接与芽芽向导</sub></td>
    <td><sub>开始页 · 先看懂，再动手</sub></td>
  </tr>
</table>

## 项目变化图

<img src="docs/assets/version-graph-preview.svg" alt="竖向版本演进图示意" width="100%" />

- **竖向时间轴**：旧版本在上，新版本在下；默认最近 2 个月，可渐进扩展到 6 / 12 / 24 / 60 个月。
- **开发线轨道**：主线居中，其他路线在左右展开；连线表达父子提交、合并与关联。
- **关键节点**：Release / Tag / Merge / 当前选中节点使用 44–52px 的芽芽头像。
- **普通节点**：Commit 使用 22px 大号符号，Branch / PR 使用清晰形状。
- **来源标记**：节点上有来源徽章；顶部可以只看云端、只在本机或两边都有。
- **性能**：视口裁剪只挂载屏幕附近的节点；2,000 个提交的布局基准约 8.5ms。
- **动效**：连线生长、选中弹跳、发布/合并粒子；支持系统“减少动态效果”。

## 核心体验

### 1. 开始页：三张卡片就上手

- **打开本机项目**：选择一个电脑上的项目文件夹。
- **查看云端项目**：连接 GitHub，看看项目从第一个版本走到现在。
- **继续上次的工作**：直接回到最近的项目。
- 鼠标移到卡片上，芽芽会换表情并说出对应提示。

### 2. 节点详情：点一下就知道

- **这是什么**：版本、作者、时间、编号、来源。
- **改了什么**：Release 说明 / 改动说明同屏分区；长文本默认折叠。
- **改了哪些文件**：点击 Commit 按需读取文件列表与 patch，离线可回退缓存。
- **它和谁有关**：父/子提交、开发线、协作请求、合并点，点击即可继续跳转。

### 3. 本机与云端融合

- 自动识别 GitHub HTTPS / SSH / git Remote。
- 一个云端项目可以对应多个本机项目；每个本机项目可以有多个工作区。
- 相同的改动按 SHA 去重，因此不会在图中重复出现。
- 支持手动选择本机关联；清空关联不会删除本机文件。
- 刷新时会补充活跃的非默认开发线历史，减少误判“只在本机”。

### 4. 安全的手动同步

- **默认不自动同步**；只有你点击并确认后才执行。
- **获取更新**：仅快进；分叉时会阻止并提示先合并。
- **上传改动**：云端领先时阻止普通推送；强制覆盖需要额外勾选高风险确认。
- **合并 / 检查云端 / 取消合并**：每一步先生成预览。
- 可选开启“后台自动检查云端更新”，每 5 分钟只执行 `git fetch --prune`。
- 冲突文件会直接列在工作区卡片中；合并冲突可安全取消。

## 一张图看懂架构

```mermaid
flowchart LR
    subgraph Cloud["GitHub 官方 API（用户本机直连）"]
        API["Release · Tag · Branch · PR · Commit"]
    end

    subgraph App["GitTree · 本机"]
        PAT["访问口令<br/>safeStorage"]
        Cache["增量缓存 / 图构建"]
        Graph["项目变化图<br/>节点详情 · 文件 Diff"]
        Local["本机项目<br/>多个工作区"]
        Sync["手动同步<br/>预览 → 确认"]
    end

    API <--> Cache
    PAT --> Cache
    Cache --> Graph
    Local -->|"SHA 去重与来源融合"| Graph
    Graph --> Sync
    Sync -->|"只在你确认后执行"| Local

    classDef pink fill:#fde9f1,stroke:#e45b88,color:#2a2026;
    classDef mint fill:#e7f8f2,stroke:#2fae8f,color:#2a2026;
    classDef soft fill:#f5f1fb,stroke:#7c6ce0,color:#2a2026;
    class PAT,Cache,Graph pink;
    class Local,Sync mint;
    class API soft;
```

**数据只在本机流转：**

```text
界面 → 本机主进程 → 你的网络 → GitHub 官方 API
                 ↘ 本地 JSON 缓存 / 本机 Git / 本机项目
```

## 快速开始

### 下载

前往 [最新 Release](https://github.com/Justin-hason/git-tree-manager/releases/latest)：

```text
GitTree-1.10.0-win32-x64-portable.exe   # 单文件便携版
GitTree-1.10.0-win32-x64.zip            # 目录压缩版
```

两者都附带对应的 `.sha256` 文件。

### 环境

- Windows x64
- Git 2.36.0 或更高版本（`worktree list --porcelain -z` 需要）
- GitHub 接入可选；公开仓库仅需读取，私有仓库需要相应 repo 读取权限

```powershell
git --version
```

### 第一次使用

1. 双击便携 EXE，或解压 zip 后运行 `GitTree.exe`。
2. 在开始页点击“打开本机项目”。
3. 想查看云端历史时，进入“云端项目”，用 GitHub 访问口令连接。
4. 点击图中的节点查看变化；需要同步时进入“获取 / 上传更新”，先看预览再确认。

<details>
<summary><strong>数据位置与 SHA256 校验</strong></summary>

首次启动后，数据保存在 exe 同级的 `data/`：

```text
data/
├─ state.json                 # 项目、工作区任务、设置、日志（schema v3）
├─ github-cache.json          # GitHub 缓存、关联与同步偏好
├─ github-token.bin           # safeStorage 加密的访问口令
└─ worktrees/                 # 默认工作区根目录
```

可用 `GIT_TREE_DATA_DIR` 指定其他数据目录；`GIT_TREE_GIT` 可指定 `git.exe`。

```powershell
$file = "GitTree-1.10.0-win32-x64-portable.exe"
$actual = (Get-FileHash $file -Algorithm SHA256).Hash.ToLowerInvariant()
$expected = ((Get-Content "$file.sha256" -Raw).Trim() -split '\s+')[0].ToLowerInvariant()
if ($actual -eq $expected) { "SHA256 校验通过" } else { "SHA256 不匹配，请重新下载" }
```

</details>

## 安全与隐私

- **没有开发方服务器**：没有账号系统、云数据库、云端缓存或自建 API。
- **访问口令**：只在主进程使用，Electron `safeStorage` 加密；不进入普通 JSON、日志或渲染层。
- **离线可用**：已有缓存可浏览；刷新失败时保留旧数据。
- **默认不自动同步**：Pull / Push / Merge 都需要明确确认；高风险操作有单独勾选确认。
- **缓存安全**：临时文件原子替换；损坏的状态和缓存不会被静默覆盖。
- **数据所有权**：所有缓存、凭据与偏好都在本机；删除 `data/` 即可重置本机状态。

## 开发与测试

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
| `npm run test:e2e` | Playwright 驱动真实 Electron 的端到端测试 |
| `npm run package` | 生成目录便携版到 `release/` |
| `npm run test:packaged` | 文件夹版启动冒烟测试 |
| `npm run package:exe` | 生成单文件便携 EXE |
| `npm run test:portable` | 便携 EXE 启动与数据目录冒烟测试 |

<details>
<summary><strong>项目结构</strong></summary>

```text
electron/
  main.ts                 # 主进程、窗口、IPC 与安全边界
  preload.ts              # contextBridge 受限 API
  backend/
    service.ts            # 本地 Git / 工作区业务
    store.ts              # state.json 持久化与迁移
    github-client.ts      # GitHub REST 客户端（分页 / ETag / 重试）
    github-service.ts     # 缓存、增量、关联、Commit 详情
    github-graph.ts       # 版本图数据构建
    github-local.ts       # 本机 Remote / 工作区 / 提交读取
    github-sync.ts        # 同步分析、预览、确认与执行
    github-vault.ts       # safeStorage 凭据存储
src/
  App.tsx                 # 外壳、导航与页面切换
  components/
    StartView.tsx         # 开始页与芽芽互动引导
    GitHubView.tsx        # 云端项目工作区
    GitHubGraphView.tsx   # 项目变化图与节点详情
    GitHubSyncModal.tsx   # 同步预览与确认
    YayaAvatar.tsx        # 白天/夜间芽芽头像与立绘
    NavGlyph.tsx          # 原创双色导航图标
    WorktreesView.tsx     # 本机工作区管理
  lib/
    graph-layout.ts       # 无 DOM 的竖向图布局与性能基准
  assets/                 # 芽芽白天/夜间立绘与头像裁剪
  styles.css              # 粉色 + 薄荷绿视觉体系
docs/assets/              # README 横幅、3D 封面、UI 组件图鉴
tests/
  backend.test.ts         # 本地 Git / 任务 / 迁移
  github.test.ts          # GitHub API / 缓存 / 图 / 融合
  github-sync.test.ts     # 同步安全
```

</details>

## 已知边界

- 获取更新目前只支持快进；分叉时使用“合并云端”或外部 Git。
- 冲突文件与取消合并已支持；冲突编辑在外部编辑器完成。
- 自动同步只包含显式开启的后台 Fetch；不会自动获取、上传或合并。
- 大型仓库已做视口裁剪与布局基准；更进一步的虚拟化仍是后续方向。
- 当前构建未使用商业代码签名，首次运行可能出现 SmartScreen 提示；请核对 SHA256。

## 许可

[MIT](LICENSE) © Justin-hason
