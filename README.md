# GitTree — Git Worktree 图形化管理工具

GitTree 是一款本地优先的 Windows 桌面应用，把 Git Worktree 的常用操作变成清晰、可预测的可视化步骤。每个分支可以拥有独立的工作目录，同时开发、互不打扰；所有版本控制操作仍然由本机 Git 完成，GitTree 只负责参数组织、状态展示、交互体验与安全检查。

当前版本：**v1.7.1**（变更见 [CHANGELOG.md](CHANGELOG.md)）。v1.7.1 优化 GitHub 工作区：顶部仓库切换替代左侧空白栏，版本图标签自动避让、默认突出图形符号，节点详情分块显示并折叠长文本。v1.7.0 完善 GitHub 项目管理的核心链路：PAT 安全接入、仓库缓存与增量更新、版本演进图、Commit 文件级 Diff、本地/远程提交融合与分支来源精确归类、手动同步与安全确认、可选的后台自动 Fetch，以及粉色 + 薄荷绿视觉体系与原创树芽灵形象。

> v1.7.1 已包含 GitHub 工作区界面优化；`main` 分支继续保留安全的手动同步与可选自动 Fetch 能力。

![工作区总览](screenshots/03-worktrees-light.png)

## 下载与安装

**最新版本下载地址：** [GitHub Releases](https://github.com/Justin-hason/git-tree-manager/releases/latest)（全部版本见 [Releases 列表](https://github.com/Justin-hason/git-tree-manager/releases)）

每个正式版本的 Release 页面提供两个附件：

- `GitTree-<版本号>-win32-x64.zip`：Windows x64 便携版压缩包
- `GitTree-<版本号>-win32-x64.zip.sha256`：压缩包的 SHA256 校验值

如果 Release 页面暂时没有可用版本，可以按下方“从源码运行”在本地构建；`npm run package` 会在 `release/GitTree-win32-x64` 生成本地便携版（该目录不提交到仓库）。

### 系统要求

- Windows 10 或 Windows 11，x64
- **Git for Windows 2.36.0 或更高版本**，并且 `git` 已加入 PATH（找不到时 GitTree 也会探测常见的 Git 安装目录）
- 解压目录需要当前用户有写入权限

> 为什么最低版本是 2.36.0？GitTree 使用 `git worktree list --porcelain -z` 读取工作区，`-z` 参数从 Git 2.36.0 才开始提供。检测到更低版本时，应用会显示当前版本与最低要求，并阻止仓库扫描和 Worktree 操作，而不会执行后给出笼统的 Git 报错。

### 安装和启动

1. 从 [Releases](https://github.com/Justin-hason/git-tree-manager/releases/latest) 任选一种下载：
   - 单文件便携版：`GitTree-<版本号>-win32-x64-portable.exe` 和对应的 `.sha256`；
   - 目录压缩版：`GitTree-<版本号>-win32-x64.zip` 和对应的 `.sha256`。
2. 使用便携 EXE 时，把 exe 放到当前用户有写入权限的目录（例如 `D:\Tools\GitTree\`），直接双击运行即可；首次运行会在 exe 同级创建 `data` 文件夹。使用 zip 时解压到有写入权限的目录，并保留整个文件夹。
3. 在终端执行 `git --version`，确认版本不低于 `2.36.0`。
4. 双击 `GitTree.exe` 或便携 exe。
5. 首次使用点击“添加本地仓库”，选择已有 Git 仓库目录，然后即可创建工作区。

### 数据存储位置

首次启动后，设置、日志、默认 Worktree 与 Electron 配置都保存在 **`GitTree.exe`（或便携 exe）同级的 `data` 文件夹**：

```text
GitTree-win32-x64/
├─ GitTree.exe
└─ data/
   ├─ state.json            # 仓库列表、设置、操作日志、Worktree 任务（带 schemaVersion）
   ├─ worktrees/            # 默认的 Worktree 存储目录（可在设置中修改）
   ├─ electron-profile/     # Electron/Chromium 界面配置与缓存
   ├─ state.backup-v*.json  # 旧格式数据迁移前自动保留的备份
   └─ state.corrupt-*.json  # 无法解析的数据文件（原样保留）
```

可以用环境变量 `GIT_TREE_DATA_DIR` 指定其他数据目录；`GIT_TREE_GIT` 可指定 `git.exe` 的完整路径。应用不需要账号、服务器、联网或任何外部服务；远程分支信息完全来自仓库中已有的远程跟踪引用（例如最近一次 `git fetch` 的结果），GitTree 本身不会自动访问远程仓库。

便携 EXE 由 electron-builder 生成，运行时通过 `PORTABLE_EXECUTABLE_DIR` 将数据目录定位到原始 exe 所在目录，因此不会把状态留在临时解压目录。

### 校验 SHA256

在 PowerShell 中进入下载目录后执行：

```powershell
$zip = "GitTree-1.7.1-win32-x64.zip"
$actual = (Get-FileHash -Path $zip -Algorithm SHA256).Hash.ToLowerInvariant()
$expected = ((Get-Content "$zip.sha256" -Raw).Trim() -split '\s+')[0].ToLowerInvariant()
"下载文件: $actual"
"发布校验: $expected"
if ($actual -eq $expected) { "SHA256 校验通过" } else { "SHA256 不匹配，请重新下载" }
```

便携 EXE 同样提供独立 `.sha256` 文件，把 `$zip` 换成 `GitTree-1.7.1-win32-x64-portable.exe` 后按相同方式校验。

### 常见问题

**Q：启动后提示“检测到 Git 2.x，但 GitTree 至少需要 Git 2.36.0”？**
升级 Git for Windows 到 2.36.0 或更高版本，重新打开终端（或注销后重新登录）使 PATH 生效，然后在应用里点击“重新检测”。版本不足期间无法扫描仓库或执行 Worktree 操作，这是预期行为。

**Q：Windows 首次运行出现 SmartScreen 提示？**
当前构建未使用商业代码签名证书。确认文件来源和 SHA256 无误后，点击“更多信息 → 仍要运行”。如果你不能确认来源，请不要运行。

**Q：提示“找不到编辑器程序 code”或终端没有打开？**
进入“设置 → 编辑器与终端”，把编辑器命令改成 `Code.exe` 的完整路径（通常在 `%LOCALAPPDATA%\Programs\Microsoft VS Code\Code.exe`），或改用 Windows Terminal / PowerShell / cmd / Git Bash。使用自定义终端或编辑器时，请确认路径指向实际存在的可执行文件。

**Q：为什么某些操作被禁止？**
有未提交修改的工作区不能直接删除或切换分支；被 Worktree 使用的分支不能删除；已合并状态未确认的分支需要使用高级强制删除；主工作区不能删除。这些限制用于避免不可恢复的数据丢失，具体原因会显示在对话框里。

**Q：为什么远程分支列表不是最新的？**
GitTree 不执行 fetch/pull/push。请先在终端或 IDE 中运行 `git fetch`，再回到分支管理页面点击“刷新”。

**Q：提示“只读保护模式”或出现数据警告？**
这表示 `data\state.json` 来自更新版本的 GitTree，或无法自动迁移/校验。应用**不会覆盖原始文件**，而是以只读保护模式启动；请保留该文件并升级到对应版本，或手动备份后再处理。无法解析的 JSON 会被原样重命名为 `state.corrupt-<时间>.json`。

**Q：为什么仓库里明明有分支，却看不到附属工作区？**
该分支可能尚未创建 Worktree；只有主工作区时，页面会显示“还没有附属工作区”的引导，点击“创建工作区”即可。

**Q：是否支持 Linux 或 macOS？**
当前只提供 Windows x64 便携构建。代码中有基础的跨平台路径与终端分支，但尚未在 macOS/Linux 上验证或发布。

### 从源码运行

```powershell
# 依赖与缓存均隔离在项目目录内（.npmrc 将 npm 缓存指向 .deps/npm-cache）
npm install
npm run build
npm start
```

开发模式（Vite 开发服务器 + Electron）：

```powershell
npm run dev
```

> 本机环境若设置了 `ELECTRON_RUN_AS_NODE=1`，请使用 `npm start` / `npm run dev`（脚本会自动清除该变量）。直接运行 `npx electron .` 时请先移除它。

本地生成便携版：`npm run package` → 输出到 `release/GitTree-win32-x64`。

## 界面预览

| 首次使用 | 工作区详情 |
| --- | --- |
| ![欢迎页](screenshots/01-welcome-light.png) | ![工作区详情](screenshots/04-worktree-detail-light.png) |

| 创建工作区 | 删除前安全检查 |
| --- | --- |
| ![创建 Worktree](screenshots/08-create-worktree-dialog.png) | ![未提交修改警告](screenshots/09-delete-worktree-dirty-warning.png) |

| 分支管理 | 操作日志 |
| --- | --- |
| ![分支管理](screenshots/12-branches-local.png) | ![操作日志](screenshots/15-operation-logs.png) |

| 深色主题 | 设置（自动保存） |
| --- | --- |
| ![深色主题](screenshots/05-worktree-detail-dark.png) | ![设置](screenshots/18-settings-dark.png) |

更多截图（卡片视图、紧凑窗口布局、强制删除二次确认、远程分支、失效记录清理等）位于 [screenshots](screenshots) 目录。

## 功能概览

### 仓库与 Worktree

- 通过系统文件夹选择器导入本地 Git 仓库；自动检测目录是否为有效 Git 工作仓库并解析仓库根目录，支持一次管理多个仓库。
- 侧边栏显示仓库名称、当前分支、Worktree 数量与本地路径，支持搜索、切换和右键菜单（刷新、打开目录、复制路径、移除仓库）。
- 移除仓库只删除应用记录，不会删除磁盘文件；仓库备份恢复后可通过“重新选择目录”重新定位，不丢失 Worktree 与分支。
- 自动发现仓库下所有 Worktree，区分主工作区与附属工作区，展示路径、分支、锁定状态、目录缺失、干净/有修改等状态。
- 状态监控包括：已修改、新增、删除的文件数量，已暂存/未暂存文件列表，未跟踪文件，合并冲突，与上游的领先/落后提交数，最近一次提交的哈希、作者、时间与摘要。
- 能识别：正常、有修改、已锁定、目录缺失、状态异常、分离 HEAD、关联本地分支已被外部删除（“分支缺失”）。
- 一键打开文件夹、在终端中打开、使用 VS Code（或自定义编辑器）打开；复制绝对路径、分支名称与常用 Git 命令。
- 列表视图 / 卡片视图切换；按名称、分支、路径搜索；按状态、分支类型筛选。
- 没有附属 Worktree 时显示引导式空状态；失效目录单独提示，不会在未确认的情况下自动清理。

### 创建 Worktree

- 三种创建方式：已有本地分支、远程分支（自动创建本地跟踪分支）、从起点新建分支。
- 目录选择器 + 文件夹名校验；自动生成工作区目录名并可手动修改；实时展示即将创建的工作区名称、检出分支和完整路径。
- 提交前自动检查（防抖）：目标目录是否存在、本地/远程分支是否存在、分支是否已被其他 Worktree 占用、新分支是否重名、起点是否存在、目录名是否合法。
- 创建失败时保留全部输入并展示可理解的原因、Git 原始输出与解决建议。
- 创建成功后自动关闭对话框、刷新列表并写入操作日志。

### 删除 Worktree 与清理

- 删除前显示目标工作区名称、分支、完整路径，并明确说明“删除 Worktree 不等于删除分支”。
- 打开删除对话框时会**重新读取一次最新状态**；存在未提交修改时默认禁止普通删除，显示 `已暂存/未暂存/未跟踪` 数量，并可直接“前往工作区处理修改”。
- 已锁定、状态异常、存在未提交修改的工作区只能通过高级强制删除处理。
- 强制删除需要完成两步：打开“高级：强制删除”→ 勾选风险确认 → 输入完整的工作区目录名；确认按钮才会可用。
- 强制删除会传递 `--force --force`，但绝不会删除关联分支，也不会触碰主工作区。
- 目录已不存在但 Git 仍保留元数据的 Worktree 会标记为“目录缺失”；通过单独的“清理失效记录”确认对话框调用 `git worktree prune --expire now -v`。

### 分支管理

- 本地分支与远程分支分开展示，显示当前检出（所属 Worktree）、已合并/未合并状态、最新提交以及上游领先/落后数量。
- 合并状态以主工作区的分支为基准（主工作区为分离 HEAD 时使用 HEAD），并在界面中明确标注基准。
- 支持创建本地分支（可选择任意本地分支、远程分支或 HEAD 作为起点）、重命名本地分支、删除本地分支、创建远程分支的本地跟踪分支。
- 被任何 Worktree 使用的分支禁止删除（即使请求强制删除也会被后端拦截）；存在未合并提交的分支需要高级强制删除（再次输入分支名称确认）。
- 在工作区详情中可切换该 Worktree 检出的分支；有未提交修改时禁止切换，已被其他 Worktree 使用的分支在候选列表中不会出现。
- 点击分支名称或右键菜单可查看完整引用、提交哈希、作者、时间、合并状态与关联 Worktree。

### 操作日志

- 所有写操作（仓库添加/移除/重新定位、Worktree 创建/删除/清理/切换分支、分支创建/删除/重命名/创建跟踪）——无论成功还是失败——都会记录：时间、操作类型、目标、所属仓库、耗时、完整 Git 命令、输出、错误信息。
- 日志按天分组、时间倒序，可按关键词与执行结果筛选；详情面板可分别复制完整日志、Git 命令、输出或错误信息。
- 清空日志前有确认提示；日志保留最近 400 条，只保存在本地。

### 设置

- 默认 Worktree 存储目录、默认分支前缀（例如 `feature/`）、编辑器命令或完整路径、终端程序（Windows Terminal / PowerShell / cmd / Git Bash / 自定义程序）。
- 主题：跟随系统 / 浅色 / 深色；非设置页顶部还提供快速主题切换按钮。
- 启动时刷新所有仓库状态、当前仓库每 20 秒自动刷新、启动时恢复上次使用的仓库。
- 所有更改自动保存（约 0.55 秒防抖），保存状态实时显示；可一键恢复默认设置（不影响仓库与日志）。

### Worktree 任务管理（v1.3.0 起）

- 采用一对多关系：一个 Worktree 可以关联多个 `WorktreeTask`，每个任务只能属于一个 Worktree（通过 `worktreeId` 关联）。任务只保存在 GitTree 自己的 `data/state.json` 的 `tasks` 字段中，不会写入 Git 仓库、`.git` 元数据或 Worktree 目录；`schemaVersion` 保持为 `2`。
- 任务结构保持 v1.1.0 定义：`id`、`worktreeId`、`title`、`description`、`status`、`createdAt`、`updatedAt`、`lastOpenedAt`；状态固定为 `todo`、`in-progress`、`review`、`completed`。
- **Store**：提供按 Worktree 获取任务、按 ID 获取任务、新增、更新、删除以及批量删除某个 Worktree 的全部任务；所有修改都经过现有原子/串行 `persist()` 机制，禁止重复任务 ID；内部任务对象保持私有，读取只返回副本；只读保护模式下所有任务修改返回明确的 `STATE_READ_ONLY` 错误且不写盘。
- **AppService**：提供 `listTasks`、`createTask`、`updateTask`、`updateTaskStatus`、`deleteTask`、`markTaskOpened`。
  - 创建任务要求对应 Worktree 在当前仓库中真实存在（执行一次轻量 `git worktree list` 与目录检查，拒绝不存在或目录缺失的 Worktree）。
  - 标题去除首尾空白后长度 1～100；描述不超过 2000 字符；默认状态 `todo`；非法状态被拒绝。
  - `createdAt`、`updatedAt` 自动生成；修改标题/描述/状态会更新 `updatedAt`；`lastOpenedAt` 仅在调用 `markTaskOpened` 时更新，且不改变 `updatedAt`。
  - 更新接口禁止修改任务 ID、Worktree ID、创建时间与最后打开时间；未知字段和空更新会被拒绝。
- **生命周期清理**：
  - Worktree 删除只有在 Git 删除成功后才会清理关联任务；Git 删除失败（如未提交修改、锁定）会保留任务。
  - Prune 只清理已经确认被删除的失效 Worktree 的任务；扫描失败或仓库不可访问时不会误删任务，仍被 Git 保留的记录（例如锁定项）不会被清理。
  - 移除仓库前必须成功读取该仓库的完整 Worktree 列表；仓库不可访问或扫描失败时返回 `REPOSITORY_SCAN_FAILED`，拒绝移除，仓库记录、`lastRepoId` 和主/关联 Worktree 的全部任务保持不变。正常访问时，在同一个持久化事务中删除仓库记录与其全部 Worktree 任务；重新定位仓库不会丢失任何任务数据。
- **任务管理界面**：打开 Worktree 详情后，可在“任务”面板新增任务（标题、描述、初始状态）、展开查看并记录 `lastOpenedAt`、切换状态、编辑标题与描述、删除任务。所有操作经受控 `tasks:*` IPC/Preload 通道调用 AppService，参数通过 Zod 校验。
- **任务关联**：v1.4.0 起通过持久化 Worktree 绑定表在每次成功刷新时自动检查；主 Worktree 按角色、关联 Worktree 在同仓库同分支唯一匹配时自动迁移任务。无法唯一匹配的进入全局“未关联任务”面板，可人工重新关联或删除。

### 持久化、并发与性能（v1.2.1）

- 读取 `state.json` 时只有“文件不存在”会被视为首次启动；权限、占用或路径异常会进入只读保护，避免用默认数据覆盖原文件。
- 任务修改串行执行并在写盘失败时回滚内存快照；设置、仓库添加/重新定位、`lastRepoId` 和仓库移除失败时同样恢复原值。退出前等待串行写入链完成（最多等待 3 秒）。
- 只读保护模式覆盖全部会修改状态的 Service 入口；任务、设置、仓库、Worktree、分支与日志操作均返回 `STATE_READ_ONLY`。
- Prune 按 Git prune 前后 Worktree 列表的差集清理任务，并返回实际移除数；刷新取消后可立即重启；并发工具等待在途任务结束再抛出首个错误。
- 子进程强制使用英文 Git 诊断信息，避免系统语言导致错误类型误判。
- **任务创建性能**：每次创建任务只执行一次 `git worktree list` 与目标目录检查，不再刷新整仓。七 Worktree 夹具实测中位耗时由 708.9 ms 降至 116.8 ms（约 6.1 倍）。
- **安全与启动**：打包后的应用忽略开发服务器地址；IPC 额外校验主 Frame URL；主窗口阻止不受信任的 `will-redirect`；`.cmd/.bat` 启动前验证目标存在；数据目录初始化失败会进入应用错误提示流程。
- **界面细节**：设置页离开时刷新防抖保存；危险/警告确认默认不聚焦确认按钮；恢复默认时取消待执行自动保存；启动刷新使用受控并发且不重复扫描当前仓库；日志筛选、锁定但干净的 Worktree 统计、未知合并状态与减少动态效果模式均已修正。

### 交互与发布质量（v1.3.0）

- **任务面板 E2E**：端到端测试覆盖新增任务、展开详情、状态切换、编辑标题/描述与删除任务。
- **键盘与焦点**：全局 `Ctrl+K`/`Ctrl+N` 信号不再在页面重新挂载时重放；标签页与分段单选组支持方向键/Home/End；Toast live region 常驻；关闭右键菜单后恢复触发元素焦点；工作区行改用独立名称按钮，避免嵌套交互语义；仓库列表按钮恢复 button 语义。
- **细节修正**：快速连续点击主题按钮增加并发保护；远程分支创建工作区时，程序推导的本地分支名不再被视为用户已编辑；分支标签、搜索框与创建工作区字段补充标签；浅色/深色辅助文字对比度提高。
- **工程与发布**：打包冒烟测试自建夹具，可独立执行；CI 增加便携版打包与冒烟；Release 拆分为只读构建 Job 与单独的写入发布 Job，标签值通过环境变量传递，降低工作流注入面。

### 任务数据完整性与自动修复（v1.4.0）

- **schemaVersion 3**：`state.json` 新增持久化 `worktreeBindings` 与 `taskCleanupQueue`；v2 → v3 迁移在覆盖前备份原文件，原仓库、设置、日志与任务完整保留。旧版本打开 v3 数据会进入只读保护。
- **自动关联检查**：每次仓库刷新成功后更新绑定；主 Worktree 按 `isMain`、关联 Worktree 按同仓库同分支唯一匹配自动迁移任务；歧义、detached 或缺少归属信息的任务保留在全局未关联面板。仓库扫描失败时不修改已有绑定，也不误判任务。
- **全局任务维护面板**：顶部工具栏“任务维护”入口展示未关联任务与待清理队列；未关联任务可选择目标仓库/Worktree 重新关联或删除；队列支持“立即重试”。
- **持久化清理队列**：Git 删除/Prune 成功后若任务清理写盘失败，操作返回成功并给出非阻塞警告，同时把待清理项持久化入队；应用启动、仓库刷新成功与手动按钮都会幂等重试。清理队列保存尝试次数与最近错误。

## GitHub 项目与版本演进图（v1.7.1）

- **本地优先接入**：Personal Access Token 由主进程校验后使用 Electron `safeStorage` 加密保存；GitHub 请求直接由本机主进程访问官方 API，不经过开发方服务器；Token 不进入渲染层、日志或普通 JSON 文件。
- **仓库与缓存**：可浏览/搜索可访问仓库、手动添加 `owner/repo`、查看仓库概要；Release、Tag、Branch、近 60 天 Commit 和 Pull Request 缓存在本机，支持增量更新与离线回退。
- **版本演进图**：横向时间轴按真实提交父子关系组织，默认最近 2 个月；Release/Tag、Branch/PR/Merge、Commit 分层展示；支持分支筛选、缩放、拖动、回到最新，以及按 3/6/12/24 个月渐进加载更早历史。
- **节点详情**：点击节点在右侧抽屉查看基础信息、版本说明/提交说明与关联节点，可沿 Release ↔ Tag ↔ Commit、Branch → Commit、PR → Merge 继续跳转。
- **存储**：GitHub 缓存位于 `data/github-cache.json`；凭据位于系统安全存储加密的 `data/github-token.bin`；现有 `state.json` schema 不变。
- **本地融合与同步**：按 Remote 自动关联多个本地克隆和 Worktree；同一 SHA 去重并区分远程/本地/共有来源；同步管理按 Worktree 分析领先、落后、未提交与冲突，Pull/Push/Merge/Fetch 均先预览、再次确认，高风险操作需要额外勾选。
- **视觉体系**：浅色与深色主题使用暖白、粉色、薄荷绿体系；欢迎页、GitHub 连接页和空状态使用原创树芽灵形象；支持减弱动效与窄窗口下图形/详情抽屉堆叠。
- **后台自动 Fetch**：默认关闭；用户显式开启后每 5 分钟只执行 `git fetch --prune`，不会自动 Pull、Push 或 Merge。可在“同步管理”中切换。
- **可选后续增强**：应用内冲突解决编辑器和更大规模仓库的图形虚拟化。

## 安全与可靠性设计

GitTree 的目标是“让 Worktree 操作可视化，但不重新实现 Git 本身”。在原有保护之上，应用提供以下主进程边界、数据可靠性与任务数据措施：

1. **不经过 shell**：所有 Git 命令通过 `execFile` 以参数数组方式直接调用，仓库路径、分支名等不会拼接进 shell 命令，从根源上避免命令注入。
2. **参数校验**：对象 ID、路径、分支名称在进入 Git 前都会验证；分支名用 `git check-ref-format --branch` 校验，已存在/被占用的分支在预览阶段就会提示。
3. **IPC 来源校验**：`electron/main.ts` 的单一 `handle()` 入口验证每次调用的发送者必须是 GitTree 主窗口的主 Frame；其它 WebContents 或子 Frame 的请求一律被拒绝（`UNTRUSTED_IPC`）。
4. **IPC 运行时参数校验**：所有带参数的通道都在统一入口通过 Zod 校验参数个数、类型、必填字段与对象键集合；未知通道、`force: "true"`、数字型 ID、多传参数等都会在进入业务代码前返回 `INVALID_IPC_ARGS`，不做隐式字符串转换。
5. **生产环境 CSP**：构建产物注入 `default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'` 等内容安全策略；开发模式单独允许本地 Vite HMR WebSocket 与 React Refresh 前导脚本，开发放宽项不会进入生产包。
6. **主窗口导航白名单**：生产环境只允许加载打包后的 `dist/index.html` 本身；开发环境解析 URL 后比较协议、主机与端口，不再使用可被绕过的字符串前缀判断。新窗口与 `<webview>` 均被禁止。
7. **受控并发**：单仓库刷新时最多同时构建 4 个 Worktree 的状态；`refreshAll()` 最多同时刷新 2 个仓库；单个 Worktree 内的 `status` 与 `log` 仍并行执行。同一仓库的并发刷新复用现有任务，变更后的刷新会先取消旧扫描。
8. **服务端二次检查**：渲染进程的检查只用于即时反馈；真正执行写操作时，后端（主进程）会重新检查未提交修改、分支占用、主工作区、锁定状态、目标目录等条件。
9. **分支与工作区解耦**：删除 Worktree 的代码路径永远不会调用 `git branch -d/-D`；删除分支是单独的操作，且被 Worktree 使用的分支始终不可删除。
10. **高风险操作双层确认**：强制删除 Worktree、强制删除未合并分支均需选择高级入口、勾选风险确认并输入对象名称；没有为危险操作设置快捷键。
11. **进程隔离**：渲染进程启用 `contextIsolation`、`sandbox`，关闭 `nodeIntegration`；仅通过受限的 preload API 与主进程通信。
12. **数据文件迁移与只读保护**：`state.json` 使用 `schemaVersion`；旧格式先备份再迁移，未知的未来版本或迁移失败时保持原始文件不变并进入只读保护模式；损坏数据原样保留；默认设置只补齐缺失字段，不覆盖已有有效值。
13. **错误可读化**：Git 的英文报错会映射为中文原因 + 解决建议，同时保留原始输出到日志详情；超时、Git 缺失、版本过低、权限不足、外部程序启动失败均有单独提示。

## 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl + 1` / `2` / `3` / `4` | 切换到 工作区 / 分支管理 / 操作日志 / 设置 |
| `Ctrl + K` | 聚焦当前页面的搜索框 |
| `F5` | 刷新当前上下文（仓库状态、分支列表或日志） |
| `Ctrl + N` | 在工作区页打开“创建工作区”，在分支页打开“创建分支” |
| `Esc` | 关闭对话框、右键菜单（有未完成操作时对话框会保持打开） |
| `F12` | 打开/关闭开发者工具（仅用于排查问题） |

单击工作区行可打开详情；双击工作区行可直接打开所在文件夹。危险操作（删除、强制删除、清空日志、移除仓库）没有快捷键。

## 本地数据与版本迁移

- 数据格式当前为 `schemaVersion: 3`。在 v2 基础上新增 `worktreeBindings: []`（Worktree 路径/分支绑定）与 `taskCleanupQueue: []`（待清理任务队列）；任务主体结构保持不变，仍只写入 GitTree 自己的 `data/state.json`。
- 首次启动时会识别旧版 `schemaVersion: 1`/`2`（以及更早的 `{ "version": 1 }`）数据，逐级迁移前把原文件复制为 `state.backup-v<旧版本>-<时间戳>.json`；仓库、设置、操作日志、`lastRepoId` 与已有任务都会保留，新增集合初始化为空数组。
- 任务状态固定为 `todo`、`in-progress`、`review`、`completed`；加载时只保留字段完整、ID 唯一且状态合法的任务。缺少 `tasks` 字段不会影响仓库和 Worktree 功能。
- **未来版本保护**：如果 `state.json` 的 `schemaVersion` 高于当前应用支持的版本，应用不会将其当作空数据覆盖，也不会改写它；原文件保持不动，本次会话进入只读保护模式，并在界面顶部显示提示。
- **迁移失败保护**：结构不合法、迁移步骤缺失等情况同样不会改写原始文件；应用以默认内存状态启动、禁止写回磁盘，并显示警告。
- **损坏文件**：无法解析为 JSON 的文件会被重命名为 `state.corrupt-<时间戳>.json` 保留，之后才以默认状态启动。
- 由于存在只读保护模式，遇到顶部“本地数据文件需要注意”提示时，请先保留现场（不要手动删除或覆盖 `state.json`），再升级/修复或手动备份。

开发模式默认数据目录为 `<项目根>/.runtime`；测试使用 `<项目根>/.runtime/e2e`。后端测试夹具创建在项目目录之外的临时同级目录中，并在结束后清理，避免被项目自身的 `.git` 识别为仓库。

## 项目结构

```text
electron/
  main.ts                 主进程：窗口、原生对话框、IPC 统一入口/来源校验、导航白名单
  preload.ts              contextBridge 暴露的受限 API
  backend/
    service.ts            AppService：组合 Git 操作、日志、设置与安全校验
    worktree-parser.ts    porcelain v2 状态与 worktree 记录解析（纯函数）
    branch-parser.ts      分支引用、合并与占用信息解析（纯函数）
    git-capabilities.ts   Git 版本解析与最低版本判断（2.36.0）
    path-utils.ts         路径规范化与目录名校验
    concurrency.ts        mapWithConcurrency 固定上限并发执行器
    ipc-schemas.ts        每个 IPC 通道的 Zod 参数校验与统一解析
    ipc-security.ts       IPC Frame 校验、导航白名单判断
    migrations.ts         state.json 的 schemaVersion 检测、迁移与校验
    store.ts              本地 JSON 持久化（原子写入、备份、只读保护、日志上限）
    errors.ts             结构化错误
    git-runner.ts         shell-free 的 Git 执行器（超时、取消、输出捕获）
    launcher.ts           外部编辑器与终端的启动
src/
  App.tsx                 应用状态、侧边栏、顶栏、状态栏、快捷键与弹窗编排
  components/             工作区、详情、创建/删除/切换分支、分支管理、日志、设置等界面
  lib/                    类型安全的 IPC 封装、格式化工具
  shared/types.ts         主进程 / preload / 渲染进程共享的类型（含 MIN_GIT_VERSION）
  styles.css              浅色 / 深色主题、响应式布局与减少动效支持
tests/
  backend.test.ts         后端/安全/迁移集成测试（真实 Git 仓库 + 纯函数测试）
  e2e.mjs                 Playwright 驱动真实 Electron 的端到端测试与截图
  e2e-fixture.mjs         两个仓库、六个 Worktree 的演示夹具
  packaged-smoke.mjs      打包后 exe 的冒烟验证
scripts/
  build-electron.mjs      esbuild 打包主进程与 preload
  dev.mjs / start.mjs     开发与启动脚本
  package.mjs             @electron/packager 便携版打包
  render-icon.cjs         用 Electron 渲染多尺寸 icon.ico
.github/workflows/
  ci.yml                  每次 Push / PR 的 Windows 验证
  release.yml             v* 标签触发的 zip + SHA256 + GitHub Release 发布
```

## 测试与构建

```powershell
npm run typecheck      # TypeScript 严格检查
npm test               # 75 项后端/任务/GitHub/安全/迁移测试
npm run build          # 构建渲染层与主进程（生产 HTML 会注入 CSP）
npm run test:e2e       # 重新构建并用 Playwright 驱动真实 Electron + 截图
npm run package        # 生成 release/GitTree-win32-x64 便携版
npm run test:packaged  # 冒烟测试打包后的 exe（自建最小夹具，可独立执行）
npm run package:exe    # 打包单文件便携 EXE（electron-builder portable）
npm run test:portable  # 冒烟测试单文件便携 EXE（校验数据落在 exe 同级）
```

当前验证结果：

- 后端、任务与 GitHub 测试：**75 项全部通过**
  - 环境检测、Git 2.36.0 最低版本判断及 `GIT_VERSION` 阻止逻辑
  - 仓库导入、重定位、移除不删除文件
  - 预览冲突、三类 Worktree 创建、状态解析、分支列表/合并/占用/跟踪、查询取消、分支切换
  - 未提交修改保护、强制删除、锁定、目录缺失与 prune、分支创建/重命名/跟踪/删除保护、外部删除分支检测
  - 同仓库并发刷新复用、30 个任务的 4 并发上限、`refreshAll` 的 2 仓库并发上限
  - IPC 参数校验（类型、参数个数、多余字段、未转换的布尔值/数字）、未知通道拒绝
  - 导航白名单（生产入口精确匹配、开发同源匹配、前缀欺骗与非法 URL）
  - porcelain 解析、旧版 JSON 迁移与备份、当前版本不改写、未来版本/迁移失败只读保护、损坏 JSON 保留
  - Worktree 任务数据层：v1.0.1（schemaVersion 1）→ v2 迁移并完整保留仓库/设置/日志、新安装任务为空、v2 任务保存与重载、四种固定状态与非法任务过滤、任务字段迁移失败时原文件不被覆盖
  - Worktree 多任务后端：同一 Worktree 多任务、不同 Worktree 隔离、创建参数校验与 Worktree 存在性验证、标题/描述更新、四种状态切换与非法状态拒绝、`markTaskOpened` 语义、删除/不存在任务错误、重启持久化、并发更新与删除、只读保护、Worktree 删除失败保留/成功后清理、Prune 仅清理确认失效项（含锁定项与不可访问仓库）、仓库重新定位保留任务、仓库移除原子清理及跨仓库隔离、仓库不可访问时拒绝移除并保留记录/任务直到恢复访问
  - 任务 IPC 参数校验（`tasks:list/create/update/status/remove/open` 合法与非法参数、未知字段、状态枚举）
  - 持久化与并发加固：状态读取错误进入只读、写盘失败回滚任务增改删、只读模式覆盖设置/仓库/日志入口、刷新取消后立即重启、并发工具等待在途任务、Windows 保留设备名校验、任务创建仅执行一次轻量 Git 查询
  - v3 数据完整性：v2 → v3 迁移与备份、Worktree 绑定自动迁移（真实 Git 路径移动与 `worktree repair`）、全局未关联任务查询/人工重新关联/删除、任务清理队列持久化、Git 失败路径警告、手动/刷新/启动重试
  - 设置持久化与恢复默认
- 端到端测试：覆盖首次欢迎页、工作区列表与统计、右键菜单、详情面板、任务面板新增/展开/状态切换/编辑/删除、复制到剪贴板、深浅主题、列表/卡片视图、紧凑窗口（≈1120×760）无横向溢出、创建 Worktree 及目录冲突、未提交修改删除拦截与强制删除二次确认、失效记录清理、安全工作区分支切换、Notes API 空附属状态、分支创建/重命名/删除/未合并保护、远程分支、日志、设置自动保存、重启后恢复与恢复默认；所有截图位于 `screenshots/`。
- 打包与冒烟：本地及 CI 均使用同一份打包脚本；`GitTree-1.7.1-win32-x64.zip`、SHA256 与 GitHub Release 由 Release 工作流自动生成并上传。
- 便携 EXE：`GitTree-1.7.1-win32-x64-portable.exe` 与同名 `.sha256` 同样由 Release 工作流生成、校验并上传；本地已通过单文件启动与数据落盘冒烟测试。

### 单文件便携 EXE

- `electron-builder` 的 `portable` 目标生成 `GitTree-<版本>-win32-x64-portable.exe`，作为独立下载附件发布；便携运行时数据保存在原始 exe 同级的 `data` 目录。
- `npm run package` 继续生成目录版 zip 内容，`npm run package:exe` 生成单文件便携 EXE；`npm run test:packaged` 与 `npm run test:portable` 分别验证文件夹版与单文件版。CI 与 Release 都会执行两条打包链路。

## CI 与发布流程

- **CI（`.github/workflows/ci.yml`）**：每次推送到 `main` 或创建 Pull Request 时，在 `windows-latest` 上执行 `npm ci → npm run typecheck → npm test → npm run build → npm run test:e2e → npm run package → npm run test:packaged → npm run package:exe → npm run test:portable`，并上传 E2E 截图作为构建产物。CI 使用 Node.js 22（npm 10），以便 Electron 与 esbuild 的安装脚本在全新 Runner 上正常执行。
- **Release（`.github/workflows/release.yml`）**：推送形如 `v1.7.1` 的标签时触发：
  1. 校验标签版本与 `package.json` 的 `version` 一致；
  2. 执行类型检查、后端测试、构建与 Electron E2E；
  3. 打出 Windows x64 目录便携版与单文件便携 EXE，并分别运行冒烟测试；
  4. 压缩为 `GitTree-<version>-win32-x64.zip` 并生成单文件 `GitTree-<version>-win32-x64-portable.exe`，分别为两者生成 `.sha256`；
  5. 构建 Job 只读上传 zip/EXE 与校验工件；独立的发布 Job 仅持有 `contents: write`，下载工件后用内置 `GITHUB_TOKEN` 创建 GitHub Release。

发布新版本时只需：更新 `package.json` 版本号和 `CHANGELOG.md` → 提交 → 推送标签（例如 `git tag v1.7.1 && git push origin v1.7.1`）。不需要手动上传构建产物。工作流不会在普通 `main` 提交上创建 Release。

> 维护提示：推送或修改 `.github/workflows` 下的文件需要 GitHub 凭据具备 `workflow` scope。如果 `git push` 提示缺少该权限，请先执行 `gh auth refresh -h github.com -s workflow`（或使用具有 `workflow` 权限的凭据），再推送工作流文件。

## 设计范围与已知边界

- **不重新实现 Git 的日常开发操作**：阶段暂存、提交、合并、变基、推送、拉取、stash 等仍由终端、VS Code 或其它 Git 客户端完成；GitTree 专注 Worktree 与分支引用管理。这保证了第一版的行为可预测，也避免与用户的编辑器/终端工作流冲突。
- **不主动联网**：应用不执行 fetch/pull/push；远程分支列表来自本地已有的远程跟踪引用。需要更新时先在终端或 IDE 中执行 `git fetch`，再点击刷新。
- **删除 Worktree 使用 `git worktree remove`**，不会自行递归删除不认识的目录；失效目录的元数据清理使用 `git worktree prune`。强制删除丢弃的未提交修改无法由本应用恢复，因此入口与确认流程都经过刻意加长。
- **UI 限制**：为使状态安全可预测，已被 Worktree 使用的分支在界面上不提供重命名/直接删除入口；切换分支与切换 Worktree 分支都要求工作区干净。
- **分阶段拆分服务**：v1.0.1 已抽出纯解析器、路径工具、Git 能力检测、并发执行器、IPC 参数校验与迁移模块，`AppService` 对外接口保持不变；仓库/Worktree/分支业务服务的进一步拆分留待后续版本，避免一次性大重构引入回归。
- **跨平台**：当前只提供 Windows x64 便携构建；代码中对 macOS/Linux 的终端启动与路径处理做了基础分支，但尚未在对应平台验证或打包。
- **日志上限**：保留最近 400 条操作记录，超出后最旧记录自动移出。
- **只读保护模式**：遇到未来版本或迁移失败的数据文件时，应用不会自动“修复”或覆盖原文件；需用户保留现场后手动处理或升级版本。

## 许可

[MIT](LICENSE)
