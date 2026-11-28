# Vibe Learning

> 本仓库基于上游 [Tasihi89/vibe-learning](https://github.com/Tasihi89/vibe-learning) 进行二次适配，重点新增了 **Windows 完整支持** 与 **Antigravity（`agy`）命令行 AI 后端适配**。

想学什么，写一句话。AI 回答你的时候，会一边讲一边把背后的道理画成一张图：有哪几样东西、它们怎么连、背后是哪条规律。看懂了图，你就能自己往下推。

它在你自己的电脑上运行（Mac 或 Windows），用你自己的 Claude Code 或 Antigravity。

![首页：写一句想学的](docs/images/home.png)

![一步步翻的图：每页出一个变化，讲它的话就画在旁边](docs/images/step.png)

![翻到最后，整张图连起来](docs/images/answer.png)

## 与上游仓库的区别与适配说明

相比上游原版（仅支持 Mac + Claude Code），当前版本做了以下适配与增强：

1. **新增 Antigravity（`agy`）AI 后端支持**
   - `serve.mjs` 抽离多 AI 启动逻辑（`startAgy()` 与 `startClaude()`），按「环境变量 `VIBE_LEARNING_AGENT` → `settings.json` 的 `agent` → 本机已安装的命令行（Windows 优先 `agy`）」自动选择。
   - `agy` 提示词统一通过 `stdin` 传入，并用 `--settings` 权限规则限制只读当前项目目录与 `sources`、只写项目 `files/`、禁止执行命令。
   - `agy` 默认思考力度调整为 `medium`（避免 `high` 模式下前两分钟无输出看起来像卡住；在 `settings.json` 里可通过 `model`、`effort` 自行覆盖），并将每一步的耗时记录到数据目录下的 `agent.log`，方便排查慢响应。
   - 页面报错提示能准确区分当前使用的是 `agy` 还是 `claude`。
2. **新增网页端切换模型与思考力度**
   - `serve.mjs` 新增 `GET /api/settings` 与 `PUT /api/settings` 接口，自动拉取并缓存本机可用模型，按模型族合并纯模型名与各自支持的思考力度档位（切换后直接写入 `settings.json`，下一次提问即生效；`claude` 后端同样支持）。
   - 首页输入框下方与学习页顶栏右侧均新增联动的「模型」与「思考力度」下拉框：右边只显示当前所选模型实际支持的思考力度档位，不支持思考力度的模型自动隐藏该下拉框。
3. **新增 Windows 完整支持与一键安装**
   - 新增 Windows 安装脚本 [`install.ps1`](install.ps1)：自动检查 `agy` 或 `claude`、下载仓库到 Antigravity 插件目录、在缺少 Node 18+ 时自动下载独立版 Node（放在数据目录 `_node\` 下，不改动系统环境），全程无需管理员权限。
   - `setup.mjs` 支持 Windows 安装流程：通过 [`win/make-shortcut.mjs`](win/make-shortcut.mjs) 生成 `launch.vbs` 及桌面 / 开始菜单的「Vibe Learning」快捷方式（双击启动不弹黑框），通过 [`win/make-icon.mjs`](win/make-icon.mjs) 生成 `win/icon.ico` 和 `win/logo.png`。
   - 程序位于 Antigravity 插件目录时，自动写入 [`win/plugin.json`](win/plugin.json) 并在 `~\.gemini\config\config.json` 中登记为插件，重启 Antigravity 后即可直接用 `/vibe-learning` 或自然语言打开与提问。
   - `serve.mjs` 兼容 Windows 进程树终止、文件锁等待、通过 `rundll32` 打开浏览器以及识别 `.cmd` 可执行文件；`check.mjs`、`e2e.mjs` 自动识别 Windows 下的 Chrome / Edge 并固定浅色主题。
4. **本机自定义数据目录支持**
   - 支持通过环境变量 `VIBE_LEARNING_HOME` 将学习记录迁到任意目录（例如项目内的 `vibe-LearningData/`，已在 `.gitignore` 中忽略，不会随代码提交）。

## 能做什么

- **每个回答一张 AI 自己画的图**。图上写真名字（术语），每个跟一句大白话。讲的是有先后的事，图会一页一页翻：每页出一个变化，讲它的那句话就画在旁边，像老师在白板上边讲边画。
- **哪段没看懂，选中它接着问**。问答挂在旁边的备注里，备注还能展开成一整页，里面再选中再问。
- **记着你一路是怎么问下来的**。左边的目录、顶上的地图，重点的页可以标颜色。
- **复述**：想看看自己是不是真懂了，用自己的话讲一遍。AI 把你讲的画出来，和正确的对比，改掉想错的地方。改好的图可以收进首页的「思维模型」。
- **都在你自己的电脑上**：学习记录存在本机，提问用的是你自己的 Claude Code 或 Antigravity 登录和额度。

## 安装

### Windows

需要 Windows 10 或 11，装好并登录了 Antigravity 的命令行 `agy`（在 PowerShell 里运行 `irm https://antigravity.google/cli/install.ps1 | iex`，再运行一次 `agy` 登录），或者 Claude Code。

**方法一（推荐）**：打开 Antigravity，把这句话发给它：

```
帮我安装 Vibe Learning：https://github.com/kykouuz/vibe-learning ，Windows 上照 README 里的 install.ps1 装
```

**方法二（一键脚本）**：打开 PowerShell，粘贴这一行，按回车：

```powershell
irm https://raw.githubusercontent.com/kykouuz/vibe-learning/main/install.ps1 | iex
```

**方法三（从本地克隆的仓库安装）**：如果你已经把仓库 clone 到了本地，在仓库目录的 PowerShell 里运行：

```powershell
$env:VIBE_LEARNING_SOURCE = (Get-Location).Path
Get-Content -Raw -Encoding UTF8 install.ps1 | iex
```

> 注意：请使用 `Get-Content -Raw -Encoding UTF8 install.ps1 | iex`，不要用 `powershell -File install.ps1`（Windows PowerShell 5.1 下 `-File` 会把无 BOM 的 UTF-8 中文读成乱码）。

它会自动确认已安装 `agy` 或 `claude`，把程序放到 `~\.gemini\config\plugins\vibe-learning\skills\vibe-learning\`，登记成 Antigravity 插件（重新打开 Antigravity 后，直接打 `/vibe-learning` 或说「打开 Vibe Learning」「我想学 X」就行）；没有 18 版以上的 Node 会自动下载一份只给它用的（放在 `~\.vibe-learning\_node\`）；再在桌面和开始菜单放「Vibe Learning」快捷方式并打开首页。点快捷方式不会弹黑框，不需要管理员权限。

### Mac

需要装好并登录了 [Claude Code](https://claude.com/claude-code)。

**方法一（推荐）**：打开 Claude Code，把这句话发给它：

```
帮我安装 Vibe Learning：https://github.com/kykouuz/vibe-learning
```

一两分钟就装好。装好后浏览器会自己打开首页，桌面上多一个「Vibe Learning」图标，Claude 会告诉你怎么用。

**方法二**：打开「终端」，粘贴这一行，按回车：

```bash
curl -fsSL https://raw.githubusercontent.com/kykouuz/vibe-learning/main/install.sh | bash
```

### 给 Claude 看：帮用户安装时照这个做

1. 在终端运行 `curl -fsSL https://raw.githubusercontent.com/kykouuz/vibe-learning/main/install.sh | bash`。它会确认装了 Claude Code，把程序放到 `~/.claude/skills/vibe-learning/`（同时是一个 skill，以后用户打 `/vibe-learning` 就能用），没有 18 版以上的 Node 就下载一份只给它用的（放在 `~/.vibe-learning/_node/`），再在「应用程序」里做图标、桌面放快捷方式、打开首页。不需要管理员密码。
2. 中途出错，照报错的话处理。多半是网络：上 GitHub 或 nodejs.org 要开代理的，请用户打开代理再运行一次。
3. 跑完，把最后「装好了」那一段原样转告用户。

## 怎么用

- **打开**：点桌面上的「Vibe Learning」（Mac 上「应用程序」里也有，可以拖到程序坞；Windows 上开始菜单里也有），或者在 Claude Code / Antigravity 里打 `/vibe-learning`、说「打开 Vibe Learning」。
- **学**：在首页写一句想学的东西，按回车。有先后的事，图会分几页，点「下一步」往下翻。
- **追问**：哪一段没看懂，用鼠标选中它，点「问 AI」。
- **复述**：鼠标移到回答上，点右上角的复述图标，用自己的话讲一遍。

## 要知道的

- **花的是你 Claude Code 或 Antigravity 的额度**。Claude Code 每个回答都用 Opus 认真想；Antigravity 用它默认的模型、思考力度 `medium`。一个回答一般要一两分钟，比平时聊天花得多。Windows 上装了 `agy` 就用它，Mac 上用 Claude Code；想换，在数据目录的 `settings.json` 里写 `"agent": "claude"` 或 `"agent": "agy"`。
- **学习记录**：默认存在 `~/.vibe-learning/`（Windows 上是 `%USERPROFILE%\.vibe-learning\`），只在你的电脑上。想换目录（例如存到自定义文件夹），设置环境变量 `VIBE_LEARNING_HOME` 指向目标路径后重启服务即可。
- **AI 能碰什么**：能上网查资料；只读得到每个学习项目自己的文件夹；只能往项目的 `files/` 里存东西；不能运行命令。想让它讲你电脑上的代码、软件，在 Claude Code 或 Antigravity 里说「让 Vibe Learning 能读我电脑上的文件」（会先跟你说清楚风险）。
- 支持 Mac 和 Windows，页面和回答都是中文。

## 更新和卸载

- **更新**：在 Claude Code 或 Antigravity 里说「更新 Vibe Learning」，或者再运行一次上面那行安装命令。学习记录不动。
- **卸载**：在 Claude Code 或 Antigravity 里说「卸载 Vibe Learning」。

## 想用 Codex 或别的 AI

现在支持 Claude Code 和 Antigravity（`agy`）。调用 AI 的地方都在 `serve.mjs` 的 `startAgent()` 那一块。想再加 Codex 或别的命令行 AI，把这个仓库交给你的 AI，让它先读 `AGENTS.md` 的「换成别的 AI」，照着加一个函数就行。

## 它是怎么运转的

```
浏览器里的页面  ⇄  serve.mjs（本机的小服务，127.0.0.1:4178）  ⇄  agy 或 claude -p（你自己的 Antigravity / Claude Code）
                         │
                  ~/.vibe-learning/<项目>/：问答、资料
```

页面把问题和这一页的来龙去脉发给本机的小服务，小服务调用你电脑上的 Antigravity 或 Claude Code，回答边写边传回页面，页面边收边画。回答的格式和画图的规矩在 `answer-spec.md`，设计为什么是现在这样在 `docs/design.md`，改它之前先读 `AGENTS.md`。

## 协议

[MIT](LICENSE)。页面用到的开源库（marked、DOMPurify、KaTeX）和它们的协议见 [`vendor/`](vendor/README.md)。
