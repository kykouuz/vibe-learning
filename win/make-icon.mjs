#!/usr/bin/env node
// 从 mac/icon.svg 做 Windows 的图标：win/icon.ico（16 到 256 的几个尺寸，透明背景）和 win/logo.png（Antigravity 插件的图标，256）。
// 用无头 Chrome 截图，不用装别的东西。改了 mac/icon.svg 就运行一次：node win/make-icon.mjs
// Mac 的图标四周按系统要求留了白；Windows 不留，所以把四周裁掉一些
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const chrome = process.env.CHROME || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ...[process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA].filter(Boolean).flatMap((d) => [
    path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ]),
].find((p) => fs.existsSync(p));
if (!chrome) { console.error('找不到 Chrome。用环境变量 CHROME 指定路径。'); process.exit(1); }

const svg = fs.readFileSync(path.join(HERE, '..', 'mac', 'icon.svg'), 'utf8').replace('viewBox="0 0 1024 1024"', 'viewBox="84 84 856 856"');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-icon-'));
function png(size) {
  const page = path.join(tmp, size + '.html');
  const out = path.join(tmp, size + '.png');
  fs.writeFileSync(page, `<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  execFileSync(chrome, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--default-background-color=00000000', `--window-size=${size},${size}`, `--screenshot=${out}`, pathToFileURL(page).href], { stdio: 'ignore' });
  return fs.readFileSync(out);
}
// ico：一个目录，后面跟着每个尺寸的 PNG（Windows Vista 起都认）
const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = sizes.map(png);
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(0, 0); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let offset = head.length;
sizes.forEach((s, i) => {
  const e = 6 + 16 * i;
  head.writeUInt8(s === 256 ? 0 : s, e); head.writeUInt8(s === 256 ? 0 : s, e + 1);
  head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(pngs[i].length, e + 8); head.writeUInt32LE(offset, e + 12);
  offset += pngs[i].length;
});
fs.writeFileSync(path.join(HERE, 'icon.ico'), Buffer.concat([head, ...pngs]));
fs.writeFileSync(path.join(HERE, 'logo.png'), pngs[sizes.indexOf(256)]);
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log('做好了：win/icon.ico、win/logo.png');
