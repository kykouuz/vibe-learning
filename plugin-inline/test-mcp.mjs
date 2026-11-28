#!/usr/bin/env node
// 端到端自测：用临时数据目录拉起打包后的 MCP 服务，验证协议握手、UI 资源、
// 卡片渲染、选词标黄落盘、复述与收藏思维模型、以及与原版 render.mjs 的数据兼容性。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkTopic, listModels, listTopics } from '../render.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverBundle = path.join(__dirname, 'dist', 'server', 'server.mjs');
assert.ok(fs.existsSync(serverBundle), '缺少打包后的 server.mjs，请先运行 npm run build');

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-inline-test-'));

const child = spawn(process.execPath, [serverBundle], {
  env: { ...process.env, VIBE_LEARNING_HOME: tmpHome },
  stdio: ['pipe', 'pipe', 'pipe'],
});

let stderr = '';
child.stderr.on('data', (d) => {
  stderr += d.toString();
});

const pending = new Map();
let nextId = 1;

readline.createInterface({ input: child.stdout }).on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id != null && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(JSON.stringify(msg.error)));
    else resolve(msg.result);
  }
});

function rpc(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error(`RPC 超时：${method}`));
      }
    }, 8000);
  });
}

function notify(method, params = {}) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
}

try {
  // 1. MCP 握手
  const init = await rpc('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } },
    clientInfo: { name: 'vl-test', version: '0.1.0' },
  });
  assert.equal(init.serverInfo.name, 'vibe-learning-inline');
  notify('notifications/initialized');

  // 2. 检查工具列表与 MCP App 元数据
  const { tools } = await rpc('tools/list');
  const byName = new Map(tools.map((t) => [t.name, t]));
  for (const name of ['vl_render_card', 'vl_render_retell', 'vl_render_overview']) {
    const t = byName.get(name);
    assert.ok(t, `缺少工具 ${name}`);
    assert.equal(t._meta?.ui?.resourceUri, 'ui://vibe-learning-inline/card.html');
    assert.equal(t._meta?.['com.google.antigravity/ui'], undefined, `${name} 不应设 aux_pane，应始终内联渲染`);
  }
  for (const name of ['vl_app_get_qa', 'vl_app_save_marks', 'vl_app_toggle_keep', 'vl_app_get_overview']) {
    const t = byName.get(name);
    assert.ok(t, `缺少界面专用工具 ${name}`);
    assert.deepEqual(t._meta?.ui?.visibility, ['app']);
  }

  // 3. 检查 UI 资源（MIME 类型与大小）
  const { resources } = await rpc('resources/list');
  assert.ok(resources.some((r) => r.uri === 'ui://vibe-learning-inline/card.html'));
  const res = await rpc('resources/read', { uri: 'ui://vibe-learning-inline/card.html' });
  const item = res.contents[0];
  assert.equal(item.mimeType, 'text/html;profile=mcp-app');
  assert.ok(item.text.includes('<!DOCTYPE html>') && item.text.length < 10 * 1024 * 1024);

  // 4. 调用 vl_render_card（步进 SVG）
  const cardRes = await rpc('tools/call', {
    name: 'vl_render_card',
    arguments: {
      topicTitle: 'TCP 三次握手',
      topicScope: '弄懂为什么建立连接要握手三次',
      question: 'TCP 为什么必须握手三次？',
      blocks: [
        { t: 'text', md: '**三次握手**确认通信双方都能发也能收。' },
        {
          t: 'view',
          kind: 'steps',
          title: '三次握手过程',
          alt: 'SYN、SYN-ACK、ACK 三步过程',
          steps: [{ say: '第一步发 SYN' }, { say: '第二步回 SYN-ACK' }, { say: '第三步回 ACK' }],
          svg: '<svg viewBox="0 0 600 240"><g data-step="1"><text x="20" y="40">SYN</text></g><g data-step="2"><text x="20" y="90">SYN-ACK</text></g><g data-step="3"><text x="20" y="140">ACK</text></g></svg>',
        },
      ],
    },
  });
  assert.ok(!cardRes.isError);
  const { slug, qa } = cardRes.structuredContent;
  assert.ok(slug && qa?.id);

  // 5. 选词标黄落盘 + 回读验证
  const markRes = await rpc('tools/call', {
    name: 'vl_app_save_marks',
    arguments: {
      slug,
      qaId: qa.id,
      marks: [{ start: 0, end: 4, text: '三次握手' }],
    },
  });
  assert.ok(!markRes.isError);
  const reloaded = await rpc('tools/call', {
    name: 'vl_app_get_qa',
    arguments: { slug, qaId: qa.id },
  });
  assert.equal(reloaded.structuredContent.qa.marks.length, 1);
  assert.equal(reloaded.structuredContent.qa.marks[0].text, '三次握手');

  // 6. 复述对比卡片 + 收藏思维模型
  const retellRes = await rpc('tools/call', {
    name: 'vl_render_retell',
    arguments: {
      slug,
      sourceQaId: qa.id,
      learnerRetell: '客户端发 SYN，服务端回 SYN-ACK，客户端再回 ACK 确认双向通道可用。',
      blocks: [
        { t: 'text', md: '讲得很准，把核心原因抓住了。' },
        {
          t: 'view',
          kind: 'draw',
          title: 'TCP 双向确认模型',
          alt: '确认双方收发能力的三步模型',
          svg: '<svg viewBox="0 0 600 220"><rect x="10" y="10" width="200" height="60"/></svg>',
        },
      ],
    },
  });
  assert.ok(!retellRes.isError);
  const retellQaId = retellRes.structuredContent.qa.id;

  const keepRes = await rpc('tools/call', {
    name: 'vl_app_toggle_keep',
    arguments: { slug, qaId: retellQaId, blockIndex: 1 },
  });
  assert.ok(keepRes.structuredContent.kept);

  // 7. 知识地图总览 + 与原版 render.mjs 兼容性验证
  const ovRes = await rpc('tools/call', {
    name: 'vl_render_overview',
    arguments: { slug },
  });
  assert.equal(ovRes.structuredContent.mode, 'overview');
  assert.equal(ovRes.structuredContent.models.length, 1);

  const check = checkTopic(path.join(tmpHome, slug));
  assert.deepEqual(check.errors, [], `原版 checkTopic 发现格式错误：${check.errors.join('; ')}`);
  assert.equal(listTopics(tmpHome).length, 1);
  assert.equal(listModels(tmpHome).length, 1);

  console.log('✅ 所有 MCP App 协议、持久化、交互数据流与原版 schema 兼容性测试全部通过！');
} finally {
  child.kill();
  fs.rmSync(tmpHome, { recursive: true, force: true });
  if (stderr.trim()) console.error('server stderr:', stderr.trim());
}
