# Vibe Learning Inline（Antigravity 原生插件）

基于 Antigravity MCP Apps（SEP-1865）打造的对话区内联交互式图解学习插件，专注轻量无干扰的对话内学习体验：

- **边讲边画步进 SVG 图**：支持单步翻页、「看全图」切换、点击放大灯箱
- **极简顶栏与一键折叠**：随时将卡片收成一行，长对话保持清爽
- **工作区源码轻联动**：结合代码学习时，点击源码胶囊或 SVG `data-file` 节点直接用 Antigravity `fileView` 打开对应文件
- **划词标黄与就地追问**：划选正文或 SVG 文字弹出「一键讲讲」「附到输入框」「标黄/取消标黄」；点击卡片底部追问芯片，在原卡片底部抽屉就地展开历史追问与步进图（零 AI 额度）
- **闭卷复述对比纠错**：盖住原回答用自己的话讲一遍，AI 对比画出「你讲的模型」与「改对的模型」

数据保存在插件专属目录 `${PLUGIN_DATA}`（可通过 `--data_dir` 或 `VL_INLINE_DATA_DIR` 指定），与原网页版 `~/.vibe-learning/` 彻底隔离。

## 构建、测试与本机安装

```bash
cd plugin-inline
npm install
npm run build
npm test                 # 运行 MCP 协议与存储端到端测试（使用临时目录）
npm run test:ui          # 运行无头 Chrome 浅/深色视觉与交互回归测试
npm run install:local    # 安装到 ~/.gemini/config/plugins/vibe-learning-inline/
```
