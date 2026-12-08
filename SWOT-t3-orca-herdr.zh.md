# T3 Code、Orca 与 Herdr 的 SWOT 分析及优势聚合方案

本文对 T3 Code（`t3code_pure`，基于 `fea/remove-telemetry` 分支 `8e6cea17fa` 实测源码）、Orca（`stablyai/orca`）与 Herdr（`herdrdev/herdr` 及 `herdr-core`）进行对比分析，并记录将 Orca 与 Herdr 的核心优势聚合进 `t3code_pure` 的落地实现与取舍理由。

关于 T3 Code 的所有事实均来自对当前仓库源码的直接检查；关于 Orca 与 Herdr 的事实来自其公开仓库、官方文档与社区 Issue 记录。

## 一、三者核心能力全景对比

许多第三方评测基于旧版 T3 Code，误以为 T3 Code 缺少内置浏览器、视觉元素拾取、资源监控或工作流能力。实测源码表明，T3 Code 当前已具备双引擎内置浏览器（Electron `<webview>` + 服务端 Playwright 推流）、`react-grab` 元素拾取与 CSS 样式变更捕获、Rust 资源监控（`native/resource-monitor`）、多模型并行扇出、持久化 TypeScript 工作流及 16 套 MCP 工具集。

| 维度                  | T3 Code（`t3code_pure`）                                                                                                                                              | Orca（`stablyai/orca`）                                                                                             | Herdr（`herdrdev/herdr`）                                                                  |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 核心定位              | 环境本地 Node + Effect WebSocket 控制平面，搭配薄多端客户端                                                                                                           | 全能桌面端 Agent 开发环境（Electron ADE）                                                                           | Rust 持久 PTY 守护进程（`herdr-core`）+ GPUI / TUI 多路复用器                              |
| 客户端形态            | 本地 Web、托管 `app.t3.codes`、Electron 桌面端、原生 iOS / iPadOS / Android（`apps/web`、`apps/desktop`、`apps/mobile`）                                              | Electron 桌面端（macOS / Windows / Linux）+ React Native 伴侣应用                                                   | 原生 GPUI 桌面端（macOS 优先，支持 Linux / Windows）、TUI、原生移动端                      |
| 远程访问与多机协同    | 本地、LAN、Tailscale HTTPS、桌面 SSH、WSL、T3 Connect 中继、Peer Links 跨机直连、Guest Links 访客分享（`docs/internals/05_remote.md`、`06_t3-connect.md`）            | 云端中继与 WebSocket 远程运行时                                                                                     | 直接 SSH 连接远端 `herdr-core` 守护进程，零账号登录门槛                                    |
| Agent / Provider 适配 | 10 个官方结构化驱动（Codex、Claude Code、Cursor、Grok、fx、OpenCode、Antigravity、Kiro、Muse、Pi）+ 通用 ACP Registry 与本地 ACP 命令（`packages/provider-*`）        | 在 PTY 中包装本地 CLI Agent（Claude Code、Codex、Cursor CLI、Grok、OpenCode、Pi）                                   | 在 PTY 中包装任意 CLI Agent（Claude Code、Codex、Cursor、OpenCode、Copilot CLI）           |
| Git Worktree 隔离     | 每线程自动独立 worktree、多仓 `TaskFolders`、APFS CoW 缓存、sparse checkout、`t3.json` `worktreeLayout`；本次已补齐 `.worktreeinclude` 与 `worktreeSharedDirectories` | 每任务自动独立 worktree，内置 `.worktreeinclude` 复制 gitignore 本地文件与 `orca.yaml` `sharedDirectories` 目录共享 | `herdr worktree create` 与插件自动布局钩子；默认 pane 共享目录                             |
| 终端引擎              | 服务端 `node-pty` 会话 + `libghostty-vt`（Web/桌面 WASM、移动端原生），持久化 5000 行 / 8 MiB 回滚历史（`apps/server/src/terminal/Manager.ts`）                       | `xterm.js` 分屏终端 + `orca-terminal-daemon`；社区反馈多终端下存在输入延迟与内存增长                                | 原生 Rust PTY 守护进程（`herdr-core`）；客户端退出、合盖或 SSH 断连后进程不断              |
| 终端编排 API          | 本次已补齐 6 个 `t3_terminal_*` MCP 工具与 `t3 terminal` CLI（此前仅 UI WebSocket 可操作）                                                                            | `orca terminal send` CLI，支持 Agent 自主控制终端与 worktree                                                        | 本地 Socket API 与 CLI（`herdr pane`、`herdr agent wait --until blocked`）                 |
| 浏览器与视觉反馈      | 桌面原生 `<webview>` + 服务端 Playwright 推流，`react-grab` 元素拾取、标注、CSS `styleChanges`、iOS/Android Device Panel、系统级 SnapShots                            | 内置 Chromium 窗格 + Design Mode（点击元素抓取 HTML/CSS/源码映射/截图）+ `orca snapshot/click/fill` CLI             | 无内置浏览器或视觉工具                                                                     |
| Diff 审查与代码编辑   | `@pierre/diffs`、`@pierre/diffs/edit` 内联编辑、行级评论、AI Review Guides、8 个 Git 平台驱动、Linear、20 个外部 IDE 跳转                                             | 内联 Diff 行级评论 + 内置 Monaco 编辑器                                                                             | 无内置图形化 Diff 与编辑器，依赖外部 CLI 工具                                              |
| 多 Agent 编排         | Shift 多模型扇出（`useMultipleModelSend.ts`）、子 Agent、Peer Link 跨机委派、`/side` 侧栏对话、持久化 TypeScript Workflows、HMAC Webhook + 24 小时离线缓存            | 协调者拆任务、多 Agent 竞速对比 Diff、看板视图、持久化 Orca Bots（原生 Slack / Linear / GitHub）                    | 基于 Socket API 的 Agent 间脚本编排、语义状态跟踪、JSON/TOML 社区布局（如 `herdr-t3`）     |
| 注意力管理与等待原语  | 折叠运行中线程、Settle/Snooze/Undo、`watch_pull_request`；本次已补齐 `stopOnBlocked` 事件驱动秒级唤醒与 `t3 thread wait`                                              | 看板分列与资源用量面板                                                                                              | 原生 `working` / `blocked` / `done` / `idle` 语义状态与 `herdr agent wait --until blocked` |
| 工作区布局            | 三区壳层（侧栏、主线程、右侧多标签面板 + 底部可分屏终端）；本次已支持任意顶层线程侧栏右键「Open beside」并排对照                                                      | 多面板桌面 IDE（终端、Monaco、浏览器、看板）                                                                        | 自由平铺多窗格、多标签、多工作区及社区布局配方                                             |

## 二、T3 Code（`t3code_pure`）SWOT 分析

### 优势（Strengths）

1. **全平台多端一致性最强**。本地 Web、托管 `app.t3.codes`、Electron 桌面端与原生 Expo 移动端共用同一套 `packages/client-runtime` 状态模型与 `packages/contracts` 强类型协议层，且 `apps/web/src` 实现 100% React Compiler 覆盖。
2. **结构化 Provider 与 ACP 协议最深**。10 个一等驱动加通用 ACP Registry 支持会话中途切换模型与 Provider（带上下文交接）、回合级 Git 检查点与文件回滚、结构化审批卡片及多账号实例。
3. **代码审查与视觉调试闭环完整**。`@pierre/diffs`、行级评论、AI Review Guides、8 个代码托管平台、Linear、双引擎浏览器与 `react-grab`、移动端真机/模拟器 Device Panel 与 OS 级 SnapShots 全部统一在同一服务端之下。
4. **生产级基础设施与运维可靠性**。事件溯源 SQLite 存储（`statev2.sqlite`）、带回滚能力的原子化服务端自更新（`docs/internals/07_server-updates.md`）、细粒度 DPoP RPC 鉴权、带 24 小时离线暂存的 HMAC Webhook、以及原生 Rust 资源监控（`native/resource-monitor`）。
5. **克制的注意力模型**。运行中线程自动折叠进 Working 栏，需要人类审批或完成时自动浮起，配合 Settle、Snooze、Undo 与 PR 自动看护（`watch_pull_request`），显著降低多任务噪音。

### 劣势（Weaknesses）

1. **Worktree 声明式文件准备缺失（本次已修复）**。此前仓库必须手写 `t3.json` 的 `runOnWorktreeCreate` Shell 脚本才能复制 `.env` 等被 gitignore 的本地文件或共享缓存目录。
2. **缺少 Agent 原生终端编排通道（本次已修复）**。`TerminalManager` 虽已管理 PTY、回滚日志与子进程探测，但 MCP 工具集与 `t3` CLI 均未暴露终端控制能力。
3. **阻塞等待存在轮询延迟（本次已修复）**。`ThreadManagementService.waitForThread` 此前仅在终端状态结束时返回，导致 `t3 thread --wait` 需以 15 秒切片轮询才能发现 Agent 正在等待人类审批或输入，且缺少独立的 `t3 thread wait` 子命令。
4. **主舞台单线程视角限制（本次已修复）**。`SideThreadPane` 虽已能在右侧面板渲染完整对话，但此前仅限子 Agent 与 `/side` 对话，无法将任意顶层线程并排打开进行竞速结果对比或双线程同屏监控。
5. **服务端重启会终止活跃 PTY 子进程**。终端回滚历史虽可持久化（5000 行 / 8 MiB），但 Shell 子进程随 `t3` 服务端进程生命周期结束，暂未拆出独立于更新周期的持久化 PTY 守护进程。
6. **核心文件体积与依赖维护负担较高**。部分核心文件达到 3700 至 4800 行（如 `ChatView.tsx`、`TerminalManager`、`ws.ts`、`orchestrationV2.ts`），`pnpm-workspace.yaml` 维护着 33 个 `patchedDependencies`，且部分视觉增强功能目前仍仅限桌面端。

### 机会（Opportunities）

1. 兼容 `.worktreeinclude` 行业惯例并在 `t3.json` 中提供声明式 `worktreeSharedDirectories`，免去每个项目重复编写初始化脚本，且无需执行不安全的 Shell 命令。
2. 将已有 `TerminalManager` 直接开放为 `t3_terminal_*` MCP 工具集与 `t3 terminal` CLI，让人与 Agent 共享同一套可见终端。
3. 基于已有事件流将 `waitForThread` 升级为事件驱动阻塞唤醒，补齐 Herdr 风格的零轮询多 Agent 协同原语。
4. 复用已有 `SideThreadPane` 与 `RightPanelSurface` 基础设施，以极小改动实现任意顶层线程的并排对照。

### 威胁（Threats）

1. Herdr 等 Rust 终端多路复用器在纯 CLI 极客群体中具备极低内存占用、零账号 SSH 直连与跨更新进程不中断的吸引力。
2. Orca 等全能桌面 ADE 通过开箱即用的 `.env` 自动复制、多模型竞速对比与看板视图降低上手门槛。
3. 跨越 Electron 44、Expo 58、React Native 0.88 与 Effect 4 的 33 个补丁依赖，若再盲目引入大型编辑器或重型依赖，会进一步放大升级与性能维护成本。

## 三、Orca（`stablyai/orca`）SWOT 分析

### 优势（Strengths）

1. **零脚本 Worktree 供给体验极佳**。`.worktreeinclude` 自动将被 gitignore 的本地配置文件（如 `.env`、`.env.local`、`.vscode/settings.json`）复制到新 worktree，`orca.yaml` 的 `worktree.sharedDirectories` 直接共享缓存与大目录，省去繁琐初始化脚本。
2. **视觉反馈闭环直观**。内置 Chromium 的 Design Mode 允许点击页面元素直接附带 HTML、计算样式、源码映射与裁剪截图发给 Agent，并配齐 `orca snapshot` / `click` / `fill` CLI。
3. **竞速对比与看板管理直观**。原生强调多 Agent 并行拆解与竞速（Compete），配套可视化看板跟踪并行工作树与任务状态。
4. **外部协作机器人开箱即用**。Orca Bots 具名、带记忆，可直接对接 Slack、Linear、GitHub 自动接单并提交 PR。
5. **Agent 可自控的 CLI**。通过 `orca worktree create` 与 `orca terminal send`，Agent 可以脚本化管理自身工作区与终端。

### 劣势（Weaknesses）

1. **Electron 架构资源开销与性能瓶颈明显**。同时承载多个 `xterm.js` 终端、Monaco 编辑器、内置 Chromium 与 `orca-terminal-daemon`，社区 Issue 报告高负载下出现输入延迟、IME 错位以及会话关闭后私有内存仍膨胀至 300 至 400 MiB 以上的问题。
2. **界面密度高、学习曲线较陡**。将完整 IDE、看板、终端、浏览器与机器人配置全部塞入单一窗口，认知负担高于专注对话与审查的轻量界面。
3. **浅层 PTY 包装导致结构化能力受限**。直接包裹 CLI 终端输出难以提供回合级 Git 检查点回滚、跨 Provider 会话无缝切换与强类型审批交互。
4. **`orca.yaml` 团队共享与个人环境冲突**。将依赖个人环境的远程主机、Docker 配置写进提交到仓库的 `orca.yaml` 容易引发团队配置冲突与反复的脚本信任弹窗。

### 机会（Opportunities）

1. 推动 `.worktreeinclude` 成为多 Agent Worktree 工具间的事实标准配置。
2. 深化协调者对多个竞速工作树的自动化评测与择优合并流程。

### 威胁（Threats）

1. T3 Code 这类轻量化多端控制平面已补齐浏览器、视觉拾取、Diff 审查与 `.worktreeinclude` 能力，同时无 Electron 单端锁定与 Monaco 内存负担。
2. Herdr 等 Rust 原生工具在多终端吞吐和低内存占用方面明显领先。

## 四、Herdr（`herdrdev/herdr` / `herdr-core`）SWOT 分析

### 优势（Strengths）

1. **高韧性 Rust 后台守护进程（`herdr-core`）**。解耦客户端与 PTY 生命周期，关闭桌面窗口、合上笔记本或 SSH 断连后，所有 Agent 会话、开发服务器与测试进程照常运行，重连即恢复。
2. **业内领先的语义终端编排原语**。实时识别每个窗格处于 `working`、`blocked`、`done` 或 `idle`，并通过本地 Socket API 与 CLI（`herdr agent wait --until blocked`、`herdr pane report-agent`）供上层 Agent 或脚本零轮询编排。
3. **零账号 SSH 多机统一管理**。同一窗口同时挂载本机与多台远端 SSH 主机的 `herdr-core`，不依赖云端中继账号或设备数配额。
4. **原生 GPU 渲染与高度可编程布局**。Rust + GPUI 带来流畅的原生分屏体验，JSON / TOML 布局配方催生了像 `herdr-t3` 这样融合 T3 收件箱理念的社区生态。

### 劣势（Weaknesses）

1. **缺少原生代码审查与视觉调试能力**。没有内置图形化 Diff 查看器、行级 PR 评论、AI Review Guide 或内置浏览器 / 移动设备预览。
2. **无内置隔离或安全沙箱**。默认所有窗格共享用户权限与同一工作目录，任何能访问本地 Socket API 的进程均继承完整宿主权限。
3. **Web 端非一等公民，且绑定 GPUI 上游演进风险**。缺少原生托管 Web 应用形态；GPUI 依赖硬件 GPU 加速，且上游 Zed API 变动频繁、Windows 边缘场景适配成本较高。
4. **原始 PTY 天花板**。缺乏 ACP 或结构化 Provider 协议层，无法提供回合级文件检查点回滚、结构化工具卡片或会话中途切换模型。

### 机会（Opportunities）

1. 成为上层 Agent IDE 或工作区的通用持久化 PTY 底座。
2. 借助社区插件与布局配方扩展外部消息桥接与个性化工作流。

### 威胁（Threats）

1. T3 Code 补齐终端 MCP / CLI 编排与事件驱动 `blocked` 等待后，已大幅缩小 Herdr 在多 Agent 脚本编排上的独有优势，同时保有完整的 Diff、浏览器、移动端与结构化 Provider 护城河。
2. GPUI 上游破坏性变更与跨平台软件渲染短板可能拉高长期维护成本。

## 五、优势聚合落地结果（已集成至 `t3code_pure`）

遵循「最小改动解决真实约束、不引入竞品劣势」的原则，我们将 Orca 与 Herdr 最具价值的 4 项优势直接融进了 `t3code_pure` 现有架构，并明确拒绝了会破坏 T3 Code 轻量与性能优势的重型特性。

### 1. 已落地的 4 项核心能力

| 单元   | 来源优势                                                                 | 在 `t3code_pure` 中的落地设计                                                                                                                                                                                                                                                                                                                                                                                                                                            | 涉及文件                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------ | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 单元 1 | Orca：`.worktreeinclude` 自动复制本地文件 + `sharedDirectories` 目录共享 | 在 `T3ProjectFile` 新增 `worktreeSharedDirectories` 字段（最多 64 项）；新增纯 Effect 模块 `WorktreeProvisioning.ts`，复用项目现有 NFA 匹配器 `IgnorePatterns.ts` 与路径边界检查 `isWithinRoot`，在 `GitVcsDriverCore.createWorktree` 末尾自动复制 `.worktreeinclude` 匹配文件并软链共享目录。严格拒绝路径越界、软链逃逸与 `.git`，绝不覆盖已跟踪文件，无需执行任何 Shell 脚本。                                                                                         | `packages/contracts/src/t3ProjectFile.ts`、`apps/server/src/vcs/WorktreeProvisioning.ts`、`apps/server/src/vcs/WorktreeProvisioning.test.ts`、`apps/server/src/vcs/GitVcsDriverCore.ts`                                                                                                                                                                                                                                 |
| 单元 2 | Herdr：`herdr agent wait --until blocked` 事件驱动阻塞唤醒               | 在 `ThreadManagementService.waitForThread`、`OrchestratorMcpThreadWaitInput/Result` 与 `t3_thread_wait` 新增可选 `stopOnBlocked` 与 `blocked` 字段，直接订阅 `runtime-request.updated` 与 `run.updated` 事件流实现零轮询秒级唤醒；升级 `t3 thread start/send --wait` 消除 15 秒盲等切片；新增独立子命令 `t3 thread wait <thread> [--until terminal\|blocked\|any] [--timeout <ms>] [--json]`。                                                                           | `packages/contracts/src/orchestratorMcp.ts`、`apps/server/src/orchestration-v2/ThreadManagementService.ts`、`apps/server/src/orchestration-v2/ThreadManagementService.test.ts`、`apps/server/src/mcp/OrchestratorMcpService.ts`、`apps/server/src/cli/thread.ts`、`apps/server/src/cli/thread.test.ts`                                                                                                                  |
| 单元 3 | Herdr + Orca：Agent 原生终端编排 API 与 CLI                              | 在 `TerminalManager` 暴露只读 `listForThread` 与 `getSnapshot`；新增 `TerminalToolkit` 6 个 MCP 工具（`t3_terminal_list`、`t3_terminal_open`、`t3_terminal_write`、`t3_terminal_read`、`t3_terminal_wait`、`t3_terminal_close`），受 `McpToolAccess.reads` 与 `writesThreads` 权限边界保护，`t3_terminal_wait` 事件驱动零轮询；新增 `t3 terminal list\|open\|write\|read\|wait\|close` CLI 并注册进 `binCli.ts`，同步更新 `agentContextBudget.json`（仅增 1,957 字节）。 | `packages/contracts/src/terminalMcp.ts`、`packages/contracts/src/index.ts`、`apps/server/src/terminal/Manager.ts`、`apps/server/src/mcp/toolkits/terminal/*`、`apps/server/src/mcp/McpHttpServer.ts`、`apps/server/src/cli/terminal.ts`、`apps/server/src/cli/terminal.test.ts`、`apps/server/src/binCli.ts`、`apps/server/src/provider/AgentContextBudget.test.ts`、`apps/server/src/provider/agentContextBudget.json` |
| 单元 4 | Herdr + Orca：任意线程并排对照（多窗格分屏 / 竞速对比）                  | 复用现有 `rightPanelStore.openThread` 与 `SideThreadPane`：在侧栏线程右键菜单新增「Open beside」（只读客户端亦可用）；`SideThreadPane` 区分侧栏对话、子 Agent 与普通并排线程，为并排顶层线程提供紧凑标题栏（含标题、「Open full」切回主舞台、关闭按钮）；修复右侧标签标题与切页自动聚焦输入框，使多模型扇出的竞速线程或任意并行线程可直接同屏并排对照。                                                                                                                  | `apps/web/src/components/threadActionMenu.logic.ts`、`apps/web/src/components/threadActionMenu.logic.test.ts`、`apps/web/src/components/Sidebar.tsx`、`apps/web/src/components/chat/SideThreadPane.tsx`、`apps/web/src/components/RightPanelTabs.tsx`、`apps/web/src/components/chat/useRightPanelActions.ts`、`apps/web/src/components/CommandPaletteThreadActions.tsx`、`apps/web/src/contextMenuFallback.ts`         |

### 2. 明确拒绝引入的 4 项特性（避免引入竞品劣势）

1. **不以 Monaco 替换 `@pierre/diffs/edit`（来自 Orca）**。Monaco 会直接带入 Orca 自身的体积与内存膨胀问题；T3 Code 已有轻量内联编辑与 20 个外部 IDE 跳转，保持边界清晰更符合性能原则。
2. **不在 `apps/server` 内硬编码 Slack / Discord / Teams / Jira 机器人（来自 Orca）**。T3 Code 已有带 24 小时离线缓存的 HMAC Webhook、OAuth MCP 与 MCP Events 推送作为标准边界，外部机器人应作为外置适配层接入，避免把轻量本地服务端做重。
3. **不用 Rust + GPUI 重写前端（来自 Herdr）**。这会直接摧毁 T3 Code 最大的护城河（`app.t3.codes` 托管 Web、100% React Compiler 覆盖的 React 19 UI、桌面 `<webview>` + `react-grab`、原生 Expo 移动端）。T3 Code 已在真正需要原生性能的位置使用 Rust（`native/resource-monitor` 与 `libghostty-vt`）。
4. **本次不硬塞独立脱离服务端重启的 PTY 守护进程（来自 Herdr `herdr-core`）**。跨 POSIX 进程组与 Windows ConPTY 的脱管守护、孤儿回收、IPC 帧协议与权限隔离属于高风险底层架构改造，建议作为下一阶段的独立专项 RFC 推进，而非在单次需求中草率落地。

## 六、后续演进建议（二期路线图）

1. **脱离服务端更新周期的独立 PTY Sidecar（借鉴 `herdr-core`）**。将 `node-pty` 会话托管迁移到独立轻量守护进程，使 `t3 update` 或 `t3 service restart` 期间正在运行的开发服务器与长耗时命令保持存活。
2. **多模型扇出竞速分组与一键择优（借鉴 Orca Compete）**。在 `useMultipleModelSend.ts` 派发时为同批次线程打上轻量 `fanoutGroupId`，在界面中一键并排打开同组竞速线程，并支持「选定胜者并一键 Settle 其余线程」。
3. **跨环境线程看板总览（借鉴 Orca Workspace Board）**。直接复用 `packages/client-runtime/src/state/threadInbox.ts` 已算好的注意力分桶（需处理 / 运行中 / 已完成 / 延迟 / 已结案），提供一个零服务端开销的只读多机舰队看板路由。

## 七、验证记录

| 检查项                                      | 状态           | 实测结果                                                                                                                                                                                                                                                        |
| ------------------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 基线测试                                    | 通过           | `T3ProjectFileLoader.test.ts` 1/1 通过                                                                                                                                                                                                                          |
| 单元 1：Worktree 声明式供给                 | 通过           | `WorktreeProvisioning.test.ts` 3/3 通过（含真实 `GitVcsDriver.createWorktree` 端到端测试）                                                                                                                                                                      |
| 单元 2：阻塞等待与 `t3 thread wait`         | 通过           | `ThreadManagementService.test.ts` 40/40 通过，`cli/thread.test.ts` 21/21 通过                                                                                                                                                                                   |
| 单元 3：终端 MCP 工具集与 `t3 terminal` CLI | 通过           | `mcp/toolkits/terminal/handlers.test.ts` 1/1、`cli/terminal.test.ts` 1/1、`AgentContextBudget.test.ts` 2/2 通过（`mcpToolListJsonBytes`: 60849 -> 62806）                                                                                                       |
| 单元 4：任意线程并排对照与多语言同步        | 通过           | `rightPanelStore.test.ts` 74/74、`threadActionMenu.logic.test.ts` 7/7 通过；全部 10 份 Web 语言包同步完成（每份 10227 键）                                                                                                                                      |
| 全量类型检查与 Lint                         | 受容器环境限制 | `packages/contracts` 通过 `effect-tsgo tsc --noEmit`（退出码 0）。当前容器因 glibc 低于 2.29 无法运行 `tsrs`，且 2 GiB 内存上限无法完成全量 `apps/server` `tsc` 及 `vp lint` 线程池分配，建议在常规开发机推送前执行 `vp run check:changed` 并做一次浏览器实测。 |
