// 把对话区内联卡片脚本、样式与本地开源库（marked、DOMPurify、KaTeX）打包成单文件 dist/ui/card.html，
// 满足 MCP Apps 严格 CSP（不依赖外网 CDN）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(pluginRoot, '..');
const vendorDir = path.join(repoRoot, 'vendor');
const srcDir = path.join(__dirname, 'src');
const outDir = path.join(pluginRoot, 'dist', 'ui');
fs.mkdirSync(outDir, { recursive: true });

const markedJs = fs.readFileSync(path.join(vendorDir, 'marked.min.js'), 'utf8');
const purifyJs = fs.readFileSync(path.join(vendorDir, 'purify.min.js'), 'utf8');
const katexJs = fs.readFileSync(path.join(vendorDir, 'katex', 'katex.min.js'), 'utf8');
const katexCss = fs
  .readFileSync(path.join(vendorDir, 'katex', 'katex.min.css'), 'utf8')
  .replace(/@font-face\s*\{[^}]*\}/g, '');
const themeCss = fs.readFileSync(path.join(srcDir, 'shared', 'theme.css'), 'utf8');
const blocksCss = fs.readFileSync(path.join(srcDir, 'shared', 'blocks.css'), 'utf8');
const cardCss = fs.readFileSync(path.join(srcDir, 'card.css'), 'utf8');

const safeScript = (code) => code.replace(/<\/script/gi, '<\\/script');

const bundled = await esbuild.build({
  entryPoints: [path.join(srcDir, 'card.js')],
  bundle: true,
  format: 'iife',
  target: ['chrome115', 'safari16'],
  minify: true,
  write: false,
});
const appJs = bundled.outputFiles[0].text;

const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Vibe Learning Inline</title>
<style>${katexCss}\n${themeCss}\n${blocksCss}\n${cardCss}</style>
</head>
<body>
<div id="root"></div>
<div class="selbar" id="vl-selbar" role="toolbar" aria-label="选中的文字" hidden></div>
<div class="vl-toast" id="vl-toast" role="status" hidden></div>
<script>${safeScript(markedJs)}</script>
<script>${safeScript(purifyJs)}</script>
<script>${safeScript(katexJs)}</script>
<script>${safeScript(appJs)}</script>
</body>
</html>
`;

const outFile = path.join(outDir, 'card.html');
fs.writeFileSync(outFile, html, 'utf8');
const kb = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
console.log(`Built card -> ${outFile} (${kb} KB)`);
