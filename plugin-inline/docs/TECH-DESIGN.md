# Vibe Learning Inline — 技术设计文档（Tech Design）

> 文档状态：定稿（配套 [PRD.md](./PRD.md)）
> 所属分支：`feat/antigravity-inline-plugin`
> 运行环境要求：Node.js >= 20、Antigravity Desktop / CLI（支持 MCP Apps SEP-1865）

---

## 1. 现状基线（已有 MVP 盘点）

分支 `feat/antigravity-inline-plugin` 下已完成第一版最小可运行原型（提交 `6bf3790`），位于 `d:\vibe-learning\plugin-inline\`：

| 现有文件 | 当前状态 | 下一阶段演进方向 |
|---|---|---|
| `plugin-inline/plugin.json` | 已就绪（`vibe-learning-inline`） | 升级版本号到 `0.2.0`，微调描述与推荐提示词 |
| `plugin-inline/mcp_config.json` | 目前未传 `--data_dir` | 增加 `--data_dir=${PLUGIN_DATA}` 启动参数，实现独立存储 |
| `plugin-inline/server/storage.mjs` | 目前读写 `~/.vibe-learning/` | 改为读写 `--data_dir`；新增 `modelState`、`codeRefs`、线程问答读取、主题改名与软删除 |
| `plugin-inline/server/index.mjs` | 已注册 3 个内联工具 + 4 个 App 工具 + 1 个只读工具 | 新增 `vl_open_hub`（`global` 入口）及全屏馆与追问抽屉所需的 App-only 工具；注册双 UI 资源 `card.html` 与 `hub.html` |
| `plugin-inline/ui/src/app.js` & `style.css` | 单文件 `card.html` | 拆出共享模块 `ui/src/shared/*`，拆分 `card.js`（轻量内联卡片）和 `hub.js`（全屏学习馆）双入口构建 |
| `plugin-inline/ui/build.mjs` | 打包 `dist/ui/card.html` | 同时构建 `dist/ui/card.html` 和 `dist/ui/hub.html` |
| `plugin-inline/skills/vibe-learning-inline/SKILL.md` | 基础教学与追问/复述指引 | 补充源码 `codeRefs`/`data-file` 约定、明确触发边界与新追问格式 |
| `plugin-inline/install-local.mjs` | 复制单 HTML + 单 `server.mjs` | 同步复制 `dist/ui/hub.html` 到本机插件目录 |
| `plugin-inline/test-mcp.mjs` | 已覆盖基础协议与读写 | 扩展覆盖独立数据目录、两段式状态流转、追问线程读取、主题删改、`vl_open_hub` 空参调用 |

---

## 2. 系统架构与 Antigravity 平台约束

### 2.1 整体架构图

```mermaid
flowchart LR
  subgraph Host["Antigravity 宿主"]
    Chat["对话区 (Chat Canvas)"]
    Agent["主对话 AI (读取 Skill 与工作区代码)"]
    FilePane["原生代码视图 (fileView)"]
    Sidebar["左侧主导航栏 (Global Entry)"]

    subgraph InlineFrame["内联卡片 iframe (ui://.../card.html)"]
      CardUI["步进图 / 全图 / 放大 / 划词 / 追问抽屉 / 复述"]
    end

    subgraph GlobalFrame["全屏学习馆 iframe (ui://.../hub.html)"]
      HubUI["我的学习 / 横向知识地图 / 思维模型双筛选画廊"]
    end
  end

  subgraph Plugin["vibe-learning-inline 插件 (本地 stdio MCP Server)"]
    Server["dist/server/server.mjs"]
    Store["storage.mjs"]
    Data["${PLUGIN_DATA}/*.json"]
  end

  Chat <--> Agent
  Agent -- "vl_render_card / vl_render_retell / vl_read_topic" --> Server
  Server -- "structuredContent + ui://card.html" --> InlineFrame
  CardUI -- "sendMessage / updateModelContext" --> Chat
  CardUI -- "toggle-aux-pane (fileView)" --> FilePane
  CardUI -- "app.callServerTool (visibility: app)" --> Server

  Sidebar -- "vl_open_hub({})" --> Server
  Server -- "ui://hub.html" --> GlobalFrame
  HubUI -- "app.callServerTool (visibility: app)" --> Server

  Server <--> Store
  Store <--> Data
```

### 2.2 必须严格遵守的 Antigravity MCP Apps 约束
（以下约束均核实自 Antigravity 内置技能 `mcp-app-development/SKILL.md`）

1. **内联渲染保证（严禁 `aux_pane`）**：
   - `vl_render_card`、`vl_render_retell`、`vl_render_overview` 只设 `_meta.ui.resourceUri`，**绝不加 `com.google.antigravity/ui.entrypoints` 的 `aux_pane`**，否则会被宿主自动拉到侧边栏。
2. **全屏学习馆入口规范（`global`）**：
   - `vl_open_hub` 声明：
     ```js
     _meta: {
       ui: { resourceUri: HUB_URI },
       'com.google.antigravity/ui': {
         entrypoints: [{ type: 'global', title: 'Vibe Learning' }],
       },
     }
     ```
   - 宿主通过左侧主栏打开 `global` 入口时，**传参固定为空对象 `{}`**，因此 `vl_open_hub` 的全部输入字段必须可选且无参返回可用默认视图。
   - `global` 视图没有所属对话，**`app.getHostCapabilities()` 中不含 `message` 与 `updateModelContext`**，UI 必须按能力开关隐藏对话相关按钮，并提供「复制到剪贴板」作为复述衔接。
3. **高度与尺寸（Auto-resize）**：
   - 对话区内联 iframe 自动撑高，**上限 800px**（初始 150px）。**严禁**在 `card.html` 顶层使用 `100vh`、`min-h-screen` 或 `height: 100%`，否则会与自动测高形成反馈循环导致塌陷。
   - `hub.html` 运行在 `global` 全屏容器时，宿主会填满外框并忽略上报高度，因此 `hub.html` 内部可用 `height: 100vh` + `overflow: hidden` 做左右分栏与可平移画布。
4. **严格 CSP 与单文件打包**：
   - 默认 CSP 为 `default-src 'none'`，仅允许内联脚本/样式与 `data:`/`blob:`。所有 JS/CSS（`@modelcontextprotocol/ext-apps/app-with-deps`、`marked`、`DOMPurify`、`KaTeX`）必须内联打包进单个 HTML 文件，单个资源不超过 10 MiB（目标控制在 ~1 MiB 以内）。
5. **无本地存储 & 无卸载钩子**：
   - 沙盒 iframe 重载即丢失 `localStorage`/`IndexedDB`，且宿主不发送 `ui/resource-teardown`。所有用户修改（标黄、两段式书签、改名、删除）必须**即时通过 `app.callServerTool` 落盘**。
   - 单个 App 实例同时在飞的 `callServerTool` 最多 4 路，前端做简单串行或防抖即可。
6. **轨迹 1 MiB 上限**：
   - 保存在对话轨迹里的单次 `CallToolResult` 上限 1 MiB。因此 `vl_render_card` 只返回当前 QA 及其子追问**摘要列表**；完整追问内容（含 SVG）和全屏学习馆的大数据全部通过 `visibility: ["app"]` 工具按需拉取。
7. **原生代码文件打开扩展（`toggle-aux-pane`）**：
   - 该方法不在 `hostCapabilities` 广告列表中，必须用 SDK 通用 `app.request()` 调用并兜底 `-32601` 错误与 `{ isError: true }` 返回值：
     ```js
     import { z } from 'zod'; // 或自定义最小 schema 对象
     await app.request(
       {
         method: 'com.google.antigravity/toggle-aux-pane',
         params: { tabType: 'fileView', uri: toFileUri(absPath) },
       },
       PassthroughSchema,
     );
     ```

---

## 3. 数据目录与 Schema 设计（独立存储）

### 3.1 数据目录解析优先级
在 `mcp_config.json` 中显式注入 `${PLUGIN_DATA}`：
```json
{
  "mcpServers": {
    "vibe-learning-inline": {
      "command": "node",
      "args": ["${PLUGIN_ROOT}/server/server.mjs", "--data_dir=${PLUGIN_DATA}"]
    }
  }
}
```
服务端解析顺序：
1. CLI 参数 `--data_dir=<path>`；
2. 环境变量 `VL_INLINE_DATA_DIR`（供自动化测试与本地调试使用）；
3. 兜底路径 `path.join(os.homedir(), '.vibe-learning-inline')`。

### 3.2 目录布局
```text
<DATA_DIR>/
├── <slug>/
│   ├── topic.json              # 主题元信息与底稿
│   └── data/
│       └── qa/
│           └── <qaId>.json     # 单条问答（含步进图、标黄、源码关联、模型状态）
└── _deleted/
    └── <YYYY-MM-DD-HHmmss>-<slug>/   # 软删除回收站（移回即可恢复）
```

### 3.3 文件 Schema

#### `topic.json`
```jsonc
{
  "schema": 3,
  "slug": "m9k2p8abc",            // ^[a-z0-9][a-z0-9-]*$
  "title": "登录鉴权流转",         // 6~40 字
  "scope": "弄清本仓库请求如何经过 JWT 校验与权限拦截",
  "brief": "整理好的关键背景、核心术语与涉及模块",
  "createdAt": "2026-11-29T03:00:00.000Z",
  "updatedAt": "2026-11-29T03:15:00.000Z"
}
```

#### `data/qa/<id>.json`
```jsonc
{
  "id": "q1a2b3c4d5",             // ^[A-Za-z0-9_-]{1,80}$，与文件名一致
  "at": "2026-11-29T03:05:00.000Z",
  "q": "登录鉴权中间件是怎么一步步校验请求的？",
  "thread": "t9x8y7",             // 可选：追问分支或复述分支 id；主线为空
  "anchor": {                     // 可选：追问分支第一条问答必填
    "qa": "<原问答 id>",
    "start": 12,
    "end": 18,
    "text": "半连接队列"
  },
  "retell": {                     // 可选：复述分支第一条问答必填
    "qa": "<被复述的原问答 id>"
  },
  "codeRefs": [                   // 可选：与当前工作区源码的关联
    { "label": "authMiddleware.ts", "path": "d:/my-app/src/middleware/auth.ts", "line": 42 }
  ],
  "blocks": [
    { "t": "text", "md": "核心规律……" },
    {
      "t": "view",
      "kind": "steps",            // draw | steps | compare | formula | instance
      "title": "请求经过鉴权中间件的 4 个阶段",
      "alt": "一句话描述图与比喻",
      "steps": [{ "say": "第 1 步……" }, { "say": "第 2 步……" }],
      "svg": "<svg viewBox=\"0 0 600 320\">…</svg>",
      // 温和两段式思维模型字段：
      "modelState": "pending_retell", // 可选：'pending_retell' | 'internalized'（无值表示未标记）
      "modelAt": "2026-11-29T03:06:00.000Z"
    }
  ],
  "marks": [                      // 荧光笔标黄（正文与 SVG 文本统一按 textContent 偏移记录）
    { "start": 0, "end": 4, "text": "核心规律" }
  ]
}
```

> **兼容旧 MVP 数据**：若读取到旧的 `kept: ISOString` 字段，统一在内存中视为 `modelState: 'internalized'`、`modelAt: kept`。

### 3.4 原子写盘
延续现有 `storage.mjs` 的 `tmp + renameSync` 策略，针对 Windows 杀软或短暂文件锁对 `EPERM`/`EBUSY`/`EACCES` 重试最多 4 次（间隔 50ms）。

---

## 4. MCP Server 资源与工具契约

### 4.1 注册资源（`resources`）
| URI | MIME Type | `_meta` | 文件来源（支持环境变量热覆盖） |
|---|---|---|---|
| `ui://vibe-learning-inline/card.html` | `text/html;profile=mcp-app` | `{ ui: { prefersBorder: false } }` | `VL_INLINE_CARD_HTML` > `../ui/card.html` > `../dist/ui/card.html` |
| `ui://vibe-learning-inline/hub.html` | `text/html;profile=mcp-app` | `{ ui: { prefersBorder: false } }` | `VL_INLINE_HUB_HTML` > `../ui/hub.html` > `../dist/ui/hub.html` |

每次 `resources/read` 实时从磁盘读取 HTML，开发调试时改完重新构建即可立即可见，无需重启 MCP Server。

### 4.2 模型可见工具（Model-visible）

| 工具名 | 渲染目标 | 输入参数 | 返回说明 |
|---|---|---|---|
| `vl_render_card` | 内联 `card.html` | `slug?`, `topicTitle?`, `topicScope?`, `topicBrief?`, `question`, `blocks`, `thread?`, `anchor?`, `codeRefs?` | 落盘新 QA，更新 `topic.updatedAt`。`content` 返回简短确认（含 `slug`、`qaId`、`thread`）；`structuredContent` 返回 `{ mode: 'qa', slug, topicTitle, qa, childNotes, retells }`。 |
| `vl_render_retell` | 内联 `card.html` | `slug`, `sourceQaId`, `learnerRetell`, `blocks`, `thread?` | 落盘复述 QA（带 `retell: { qa: sourceQaId }`）。`structuredContent` 返回 `{ mode: 'retell', slug, topicTitle, sourceQuestion, sourceQaId, qa }`。 |
| `vl_render_overview` | 内联 `card.html` | `slug?`, `tab?` | 对话区内快速查看当前主题地图/思维模型（保留作为对话内快捷入口）。 |
| `vl_open_hub` | 全局 `hub.html`（`entrypoints: [{ type: 'global', title: 'Vibe Learning' }]`） | `slug?`, `section?`（全部可选，空参 `{}` 安全） | 返回轻量总览摘要（主题列表、已内化/待复述统计），大体积地图与画廊数据由 `hub.html` 调 App-only 工具按需拉取。 |
| `vl_read_topic` | 无 UI（纯文本） | `slug?`, `qaId?` | 供 AI 在追问、复述批改、续学时读取主题底稿与原 QA 完整文字/SVG。 |

### 4.3 仅界面可见工具（App-only，`_meta: { ui: { visibility: ["app"] } }`）

| 工具名 | 调用方 | 输入参数 | 行为与返回 |
|---|---|---|---|
| `vl_app_get_qa` | `card.html` / `hub.html` | `{ slug, qaId }` | 返回最新 `{ slug, topicTitle, qa, childNotes, retells, sourceQuestion }`。 |
| `vl_app_get_thread_qas` | `card.html` | `{ slug, thread }` | **追问就地抽屉预览专用**：返回该分支下按时间排序的全部完整 QA（含 `blocks`、`marks`、`codeRefs`）。 |
| `vl_app_save_marks` | `card.html` / `hub.html` | `{ slug, qaId, marks }` | 即时持久化荧光笔标黄，返回最新 `marks`。 |
| `vl_app_set_model_state` | `card.html` / `hub.html` | `{ slug, qaId, blockIndex, state }`（`none` / `pending_retell` / `internalized`） | 更新 `blocks[blockIndex].modelState` 与 `modelAt`。**联动逻辑**：若当前 QA 是复述记录（有 `qa.retell.qa`）且设为 `internalized`，自动检查原 QA（`qa.retell.qa`）中处于 `pending_retell` 的图块并同步升级为 `internalized`，返回 `{ modelState, upgradedSourceQaId }`。 |
| `vl_app_get_hub_data` | `hub.html` | `{ query?, filter? }` | 返回匹配搜索词的 `topics` 列表（含问题数、复述数、待复述数）与 `models` 列表（含 `internalized` 与 `pending_retell` 两组，含 SVG、原问题、所属主题）。 |
| `vl_app_get_topic_detail` | `hub.html` | `{ slug }` | 返回主题元信息与该主题全部 QA（用于绘制横向连线知识地图及右侧阅读面板）。 |
| `vl_app_rename_topic` | `hub.html` | `{ slug, title }` | 校验非空并截断至 40 字，写回 `topic.json`，返回更新后的 `topic`。 |
| `vl_app_delete_topic` | `hub.html` | `{ slug }` | 将 `<DATA_DIR>/<slug>` 原子移动至 `<DATA_DIR>/_deleted/<timestamp>-<slug>`（软删除），返回 `{ ok: true }`。 |

---

## 5. 前端 UI 架构与关键实现细节

### 5.1 模块拆分（`plugin-inline/ui/src/`）

```text
plugin-inline/ui/
├── build.mjs                  # 同时构建 dist/ui/card.html 与 dist/ui/hub.html
└── src/
    ├── shared/
    │   ├── theme.css          # 宿主 CSS 变量映射到 Vibe Learning 语义色（浅/深色）
    │   ├── blocks.css         # Markdown、SVG、steps、compare、formula、instance、灯箱、高亮共用样式
    │   ├── dom.js             # esc / md / DOMPurify 钩子（保留 data-step / data-say / data-file，拦截外部链接）
    │   ├── render-blocks.js   # 图块渲染、SVG ID 防冲突前缀、steps 翻页 & 「看全图」逻辑
    │   ├── marks.js           # 正文 + SVG <tspan> 偏移计算、高亮包装、划词定位
    │   ├── lightbox.js        # 点击 SVG 弹出居中放大查看层（防与划词冲突）
    │   └── file-opener.js     # 封装 com.google.antigravity/toggle-aux-pane 打开工作区源码
    ├── card.css               # 内联卡片专用样式（折叠态、追问抽屉、闭卷复述、划词浮条）
    ├── card.js                # 内联卡片入口（连接 App SDK、支持 ?demo=1 独立预览）
    ├── hub.css                # 全屏学习馆样式（双区顶栏、主题网格、横向知识地图、画廊）
    ├── hub-map.js             # 横向连线知识地图布局引擎（借鉴原版 template.html + 右键平移）
    └── hub.js                 # 全屏学习馆入口（连接 App SDK、支持 ?demo=1 独立预览）
```

### 5.2 关键技术实现点

#### A. SVG 安全清理与 `data-file` 保留
- 在 `DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, ADD_ATTR: ['data-step', 'data-say', 'data-file'], FORBID_TAGS: ['style', 'image', 'foreignObject', 'a', 'script'] })` 中显式放行 `data-step`、`data-say`、`data-file`。
- 继续保留 `uponSanitizeAttribute` 钩子：禁止非 `#id` 的 `href`/`xlink:href` 和 `url(...)`。
- 带 `data-file` 的 SVG 元素自动添加样式提示（`cursor: pointer`，hover 高亮描边），点击且选区为空（`window.getSelection().isCollapsed`）时触发 `openWorkspaceFile()`。

#### B. 步进图「看全图」切换
- 在步进栏（`.st-bar`）增加一个切换按钮「看全图」/「单步翻页」；
- 在 `.st` 上维护 `data-all="1"` 状态：
  ```css
  .st[data-all="1"] .st-pic .st-off { opacity: 1; visibility: visible; }
  .st[data-all="1"] .st-pic .st-said { opacity: 1; }
  ```
- 切到全图态时隐藏/禁用「上一步/下一步」按钮，再次点击切回之前记住的 `stepAt[idx]`。

#### C. 卡片内「点击放大查看」与划词不冲突
- 监听 `.dw svg` 点击时，先判断：
  1. `window.getSelection()?.isCollapsed`（刚拖选完文字绝不触发放大）；
  2. 点击目标不是 `[data-file]` 或 `.hl` 或 `.cm`；
- 满足后将当前 SVG 克隆（或序列化）放进卡片内居中灯箱层（`.vl-lightbox`，在步进图模式下保留当前步的可见性或默认全图显示），支持点击背景或 `Esc` 关闭。

#### D. 追问芯片「就地抽屉预览」
- 状态 `state.notePreview = { thread, loading, qas, stepAt: {} }`。
- 点击卡片底部 `.vl-chip[data-thread]`：
  - 若再次点击同一个已打开的 `thread` → 收起抽屉；
  - 否则先显示加载态，调用 `app.callServerTool({ name: 'vl_app_get_thread_qas', arguments: { slug, thread } })`，拿到完整问答数组后在原卡片底部抽屉中用同一套 `renderBlocks` 渲染（使用独立 `stepAt` 命名空间，互不干扰主卡片步进页码）。
- 抽屉标题栏显示「追问自：『选中原文』」与关闭按钮，以及「继续追问这一支」快捷按钮（有 `message` 能力时可用，将 `thread` 附入上下文或直接发问）。

#### E. 源码路径规范化与 `toggle-aux-pane`
```js
export function toFileUri(rawPath) {
  if (!rawPath) return '';
  if (/^file:\/\//i.test(rawPath)) return rawPath;
  const normalized = String(rawPath).replace(/\\/g, '/');
  // Windows 盘符路径 d:/foo -> file:///d:/foo；POSIX /foo -> file:///foo
  return normalized.startsWith('/') ? 'file://' + normalized : 'file:///' + normalized;
}
```
调用 `app.request({ method: 'com.google.antigravity/toggle-aux-pane', params: { tabType: 'fileView', uri } }, ...)`：
- 返回 `{ isError: true }` 或抛 `-32601` 时，弹出轻提示「当前视图无法直接打开工作区文件（路径：…）」。

#### F. 沙盒中「复制复述开场白」的降级处理
全屏学习馆（`global` 视图）位于隔离 iframe，部分宿主策略下 `navigator.clipboard.writeText()` 可能被权限拒绝：
1. 优先尝试 `await navigator.clipboard.writeText(promptText)`；
2. 若失败，退回到临时 `<textarea>` + `select()` + `document.execCommand('copy')`；
3. 若仍失败，弹出一个小浮层展示只读选中文本框让用户 `Ctrl+C` 一键复制。

#### G. 横向连线知识地图（`hub-map.js`）
直接借鉴原版 [template.html](file:///d:/vibe-learning/template.html#L1615-L1729) 的经典横向树算法：
- 第 0 列放主线问答块（顶栏主题名 + 每行一个主线问题）；
- 每个问题行右侧按文中出现顺序引出子节点：黄色标黄条 + 追问分支块（递归向右排到第 `d+1` 列），用单根竖干 + 圆角折线 `<path>` 连接；
- 复述记录在地图底部或右侧以绿色徽标块列出；
- 画布支持鼠标右键按住平移（禁用右键菜单），点击任意问题块/分支块在右侧面板加载详情。

---

## 6. 教学 Skill（`SKILL.md`）升级要点

更新 `plugin-inline/skills/vibe-learning-inline/SKILL.md` 时需同步调整：

1. **明确触发边界**：
   - 只有在用户显式调用 `/vibe-learning-inline`、明确要求画图学习/讲透某概念或某段代码、或点击卡片交互发回 `[Vibe Learning ...]` 消息时才激活；日常编码、改 Bug、普通问答不调用学习卡片工具。
2. **工作区源码轻联动约定**：
   - 当学习内容涉及当前工作区代码时，在 `vl_render_card` 中填入 `codeRefs: [{ label, path, line }]`（`path` 必须是绝对路径）；
   - 如适合，可在 SVG 关键模块 `<g>` 上增加 `data-file="绝对路径"`，学习者点击即可直接用 Antigravity 打开对应文件。
3. **新划词消息格式**：
   - `一键讲讲` 发回：`[Vibe Learning 追问 | slug=... | sourceQaId=... | start=... | end=...]\n我在上面的回答里选中了：「...」\n请针对这一段展开画图讲讲。`
   - `附到输入框` 通过 `updateModelContext` 注入相同锚点元数据，AI 收到用户随后输入的问题时自动沿用 `slug` 与 `anchor`。
4. **复述指令格式（兼容全屏馆复制的开场白）**：
   - `[Vibe Learning 复述 | slug=... | sourceQaId=...]`：先调 `vl_read_topic(slug, sourceQaId)`，再调 `vl_render_retell`。如果用户从全屏学习馆复制了「准备闭卷复述某题」的开场白但还没写自己的理解，AI 先提示用户用自己的话讲一遍，等用户讲完后再批改画图。

---

## 7. 构建、安装与本地迭代流程

### 7.1 构建脚本（`plugin-inline/package.json`）
- `npm run build:ui` → `node ui/build.mjs`：同时产出 `dist/ui/card.html` 与 `dist/ui/hub.html`；
- `npm run build:server` → `esbuild` 产出零运行时依赖的 `dist/server/server.mjs`；
- `npm run build` → 依次执行 `build:ui` 与 `build:server`；
- `npm run install:local` → `node install-local.mjs` 将 `plugin.json`、`mcp_config.json`、`assets/logo.png`、`server/server.mjs`、`ui/card.html`、`ui/hub.html`、`skills/vibe-learning-inline/SKILL.md` 同步到 `~/.gemini/config/plugins/vibe-learning-inline/`。

### 7.2 本地热更新与重启 MCP Server
- **只改 UI**：运行 `npm run build:ui && npm run install:local`，重新展开卡片或重新打开全屏学习馆即可生效（服务端每次 `resources/read` 实时读盘）。
- **改了服务端代码或 `mcp_config.json`**：运行 `npm run build && npm run install:local`，然后向 Antigravity Language Server 刷新该 MCP Server：
  ```powershell
  $addr = if ($env:ANTIGRAVITY_LS_ADDRESS) { $env:ANTIGRAVITY_LS_ADDRESS } else { 'localhost:5387' }
  Invoke-RestMethod -Method Post `
    -Uri "http://$addr/exa.language_server_pb.LanguageServerService/RefreshMcpServers" `
    -Headers @{ 'Content-Type' = 'application/json'; 'x-codeium-csrf-token' = $env:ANTIGRAVITY_CSRF_TOKEN } `
    -Body '{"serverName":"vibe-learning-inline_vibe-learning-inline"}'
  ```

---

## 8. 测试与验收方案

### 8.1 自动化协议与存储测试（`plugin-inline/test-mcp.mjs`）
使用临时目录（通过 `--data_dir=<tmp>` 注入，绝不碰用户真实数据），断言以下全部场景：
1. `initialize` → `tools/list`：
   - `vl_render_card`、`vl_render_retell`、`vl_render_overview` 均指向 `ui://vibe-learning-inline/card.html`，且**无** `aux_pane`；
   - `vl_open_hub` 指向 `ui://vibe-learning-inline/hub.html`，且声明 `entrypoints: [{ type: 'global', title: 'Vibe Learning' }]`；
   - 全部 `vl_app_*` 工具均为 `visibility: ['app']`。
2. `resources/read`：分别读取 `card.html` 和 `hub.html`，验证 MIME 为 `text/html;profile=mcp-app`、非空且均小于 10 MiB。
3. 独立数据隔离：确认写入文件全部落在 `--data_dir` 下，未触碰 `~/.vibe-learning/`。
4. 完整业务流：
   - `vl_render_card`（带 `steps` + `codeRefs`）→ `vl_app_save_marks` → `vl_app_get_qa` 回读一致；
   - 追问卡片（带 `anchor`）→ `vl_app_get_thread_qas` 返回完整追问问答与 SVG；
   - 普通图 `vl_app_set_model_state('pending_retell')` → `vl_render_retell` → 复述图 `vl_app_set_model_state('internalized')` → 断言原图自动升级为 `internalized`；
   - `vl_open_hub({})` 空参调用成功 → `vl_app_get_hub_data`（搜索、双筛选统计）→ `vl_app_get_topic_detail` → `vl_app_rename_topic` → `vl_app_delete_topic`（确认移入 `_deleted/` 且不再出现在主题列表）。

### 8.2 无头 Chrome 视觉与交互验收
分别为以下 4 个视图截图并用 DOM 脚本校验交互无报错、无溢出：
1. `dist/ui/card.html?demo=1`（浅色 & 深色）：验证步进翻页、「看全图」切换、折叠成一行、点击放大灯箱、追问芯片就地抽屉、闭卷复述遮罩、源码标签展示；
2. `dist/ui/hub.html?demo=1`（浅色 & 深色）：验证「我的学习」主题网格、进入主题后的横向连线知识地图与右侧详情面板、「思维模型」双筛选（「已内化」/「待复述」）与复制开场白按钮。

### 8.3 Antigravity 实机验收 Checklist
1. 新开对话确认普通问句不会误触发卡片；
2. 明确唤起后，验证「先流式出核心规律 → 紧接着渲染内联步进图卡片」的节奏；
3. 实测卡片内划词「一键讲讲」「附到输入框」「标黄」，及重开对话后标黄持久保留；
4. 实测在卡片内点击已派生追问芯片，就地抽屉秒开且不触发 AI 调用；
5. 实测代码问答中点击源码标签 / SVG 节点，成功在 Antigravity 打开对应工作区源码文件；
6. 点击左侧主栏「Vibe Learning」进入全屏学习馆，实测横向知识地图平移点击、主题改名/删除、以及「待复述 → 复制开场白 → 闭卷复述 → 升级已内化」完整闭环。
