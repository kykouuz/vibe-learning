#!/usr/bin/env node
// 把打包好的 Vibe Learning Inline 插件安装到当前用户的 Antigravity 插件目录：
// ~/.gemini/config/plugins/vibe-learning-inline/
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const targetDir =
  process.env.VL_INLINE_PLUGIN_DIR ||
  path.join(os.homedir(), '.gemini', 'config', 'plugins', 'vibe-learning-inline');

const serverSrc = path.join(__dirname, 'dist', 'server', 'server.mjs');
const uiSrc = path.join(__dirname, 'dist', 'ui', 'card.html');
if (!fs.existsSync(serverSrc) || !fs.existsSync(uiSrc)) {
  console.error('请先在 plugin-inline 目录下运行 npm run build。');
  process.exit(1);
}

const copy = (from, to) => {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
};

copy(path.join(__dirname, 'plugin.json'), path.join(targetDir, 'plugin.json'));
copy(path.join(__dirname, 'mcp_config.json'), path.join(targetDir, 'mcp_config.json'));
copy(serverSrc, path.join(targetDir, 'server', 'server.mjs'));
copy(uiSrc, path.join(targetDir, 'ui', 'card.html'));
copy(
  path.join(__dirname, 'skills', 'vibe-learning-inline', 'SKILL.md'),
  path.join(targetDir, 'skills', 'vibe-learning-inline', 'SKILL.md'),
);

const logoSrc = path.join(repoRoot, 'win', 'logo.png');
if (fs.existsSync(logoSrc)) {
  copy(logoSrc, path.join(targetDir, 'assets', 'logo.png'));
}

console.log(`已安装 Vibe Learning Inline 插件到：${targetDir}`);
