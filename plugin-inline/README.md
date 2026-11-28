# Vibe Learning Inline（Antigravity 对话内交互式学习插件）

把 Vibe Learning 的核心学习体验做成 Antigravity 的 **MCP App 插件**，直接在对话流内部渲染交互卡片，不打开外部网页，也不依赖侧边栏浏览器。

## 核心能力（MVP）

- **边讲边画步进图（`steps`）与静态图（`draw`）**：支持 `data-step` 逐步亮出、`data-say` 翻页变淡、键盘左右键翻页，以及 `compare` / `formula` / `instance`。
- **选词标黄落盘**：在卡片正文或 SVG 图文字中划选任意片段，点击「标黄」即时持久化到 `~/.vibe-learning/<slug>/data/qa/<id>.json`，与原网页版完全互通。
- **选词一键追问 / 附到下条消息**：通过 MCP Apps SDK 的 `sendMessage` 和 `updateModelContext`，直接驱动当前对话里的 Antigravity 主 AI 继续追问。
- **闭卷复述 + 思维模型收藏**：点卡片右上角「复述」盖住原回答凭记忆复述，AI 画出「你讲的模型」和「改对的模型」对照图，支持一键收藏进思维模型库。
- **知识地图与总览**：在对话里随时查看当前主题的探索树、学过的主题与已收藏的思维模型。

## 构建与本机安装

```bash
cd plugin-inline
npm install
npm run build
npm test # 或 node test-mcp.mjs
npm run install:local
```

安装完成后插件位于 `~/.gemini/config/plugins/vibe-learning-inline/`，Antigravity 会自动发现；新开一轮对话（或从下一轮消息开始）即可直接调用其 MCP 工具与 Skill。
