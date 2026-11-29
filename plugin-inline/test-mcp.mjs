#!/usr/bin/env node
// MCP 协议、独立存储与全业务流端到端自测（使用临时 --data_dir，绝不碰用户真实数据）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverBundle = path.join(__dirname, 'dist', 'server', 'server.mjs');
assert.ok(fs.existsSync(serverBundle), '缺少打包后的 server.mjs，请先运行 npm run build');

const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-inline-mcp-test-'));
const legacyWebDir = path.join(os.homedir(), '.vibe-learning');
const legacyBefore = fs.existsSync(legacyWebDir) ? fs.readdirSync(legacyWebDir).sort() : null;

const child = spawn(process.execPath, [serverBundle, `--data_dir=${tmpDataDir}`], {
  env: { ...process.env },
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
    clientInfo: { name: 'vl-test', version: '0.3.0' },
  });
  assert.equal(init.serverInfo.name, 'vibe-learning-inline');
  assert.equal(init.serverInfo.version, '0.3.0');
  notify('notifications/initialized');

  // 2. 校验精简后的工具列表与元数据（无左侧学习馆、无地图总览、无思维模型保存工具）
  const { tools } = await rpc('tools/list');
  const byName = new Map(tools.map((t) => [t.name, t]));
  assert.equal(tools.length, 5, '只应保留 5 个核心工具');
  for (const removed of ['vl_open_hub', 'vl_render_overview', 'vl_app_get_overview', 'vl_app_set_model_state']) {
    assert.equal(byName.has(removed), false, `不应再注册 ${removed}`);
  }

  for (const name of ['vl_render_card', 'vl_render_retell']) {
    const t = byName.get(name);
    assert.ok(t, `缺少模型工具 ${name}`);
    assert.equal(t._meta?.ui?.resourceUri, 'ui://vibe-learning-inline/card.html');
    assert.equal(t._meta?.['com.google.antigravity/ui'], undefined, `${name} 严禁声明 aux_pane 或 global`);
  }

  for (const name of ['vl_app_get_qa', 'vl_app_save_marks']) {
    const t = byName.get(name);
    assert.ok(t, `缺少 App-only 工具 ${name}`);
    assert.deepEqual(t._meta?.ui?.visibility, ['app']);
  }

  assert.ok(byName.get('vl_read_topic'), '缺少只读工具 vl_read_topic');

  // 3. 校验唯一 UI 资源 card.html
  const { resources } = await rpc('resources/list');
  assert.equal(resources.length, 1);
  assert.equal(resources[0].uri, 'ui://vibe-learning-inline/card.html');
  const res = await rpc('resources/read', { uri: 'ui://vibe-learning-inline/card.html' });
  const item = res.contents[0];
  assert.equal(item.mimeType, 'text/html;profile=mcp-app');
  const bytes = Buffer.byteLength(item.text, 'utf8');
  assert.ok(item.text.includes('<!DOCTYPE html>') && bytes > 1024 && bytes < 10 * 1024 * 1024);

  // 4. 渲染带 steps + codeRefs 的卡片，确认写入独立 --data_dir
  const cardRes = await rpc('tools/call', {
    name: 'vl_render_card',
    arguments: {
      topicTitle: '登录鉴权流转',
      topicScope: '弄懂请求如何经过 JWT 中间件与权限校验',
      topicBrief: '涉及 authMiddleware.ts 与 roleGuard.ts',
      question: '请求经过登录鉴权中间件是怎么一步步放行的？',
      codeRefs: [{ label: 'authMiddleware.ts', path: 'd:/demo/src/auth.ts', line: 42 }],
      blocks: [
        { t: 'text', md: '**鉴权中间件**依次校验令牌格式、签名有效性与角色权限，通过后才交给路由处理器。' },
        {
          t: 'view',
          kind: 'steps',
          title: '鉴权中间件 3 步流转',
          alt: '解析 Token、验签、检查角色权限的三步过程',
          steps: [{ say: '提取 Header Token' }, { say: '校验 JWT 签名' }, { say: '校验角色权限' }],
          svg: '<svg viewBox="0 0 600 220"><g data-step="1" data-file="d:/demo/src/auth.ts"><text x="20" y="40">提取 Token</text></g><g data-step="2"><text x="20" y="90">校验签名</text></g><g data-step="3"><text x="20" y="140">权限放行</text></g></svg>',
        },
      ],
    },
  });
  assert.ok(!cardRes.isError);
  const { slug, qa } = cardRes.structuredContent;
  assert.ok(slug && qa?.id);
  assert.equal(qa.codeRefs.length, 1);
  assert.ok(fs.existsSync(path.join(tmpDataDir, slug, 'topic.json')));

  // 5. 划词标黄落盘与回读
  const markRes = await rpc('tools/call', {
    name: 'vl_app_save_marks',
    arguments: {
      slug,
      qaId: qa.id,
      marks: [{ start: 0, end: 5, text: '鉴权中间件' }],
    },
  });
  assert.ok(!markRes.isError);
  const reloaded = await rpc('tools/call', {
    name: 'vl_app_get_qa',
    arguments: { slug, qaId: qa.id },
  });
  assert.equal(reloaded.structuredContent.qa.marks.length, 1);
  assert.equal(reloaded.structuredContent.qa.marks[0].text, '鉴权中间件');

  // 6. 追问卡片（带 anchor）+ 通过 vl_app_get_qa({ slug, qaId: childQaId }) 读取整条追问分支
  const childRes = await rpc('tools/call', {
    name: 'vl_render_card',
    arguments: {
      slug,
      question: 'JWT 签名具体是怎么防止被篡改的？',
      anchor: { qa: qa.id, start: 12, end: 17, text: '签名有效性' },
      blocks: [
        { t: 'text', md: '服务端用私钥对 Header+Payload 做摘要，改一个字节验签就会失败。' },
        {
          t: 'view',
          kind: 'draw',
          title: 'JWT 签名校验示意',
          svg: '<svg viewBox="0 0 500 180"><rect x="10" y="10" width="180" height="50"/></svg>',
        },
      ],
    },
  });
  assert.ok(!childRes.isError);
  const childQaId = childRes.structuredContent.qa.id;
  const childThread = childRes.structuredContent.qa.thread;
  assert.ok(childQaId && childThread);

  const parentAfterChild = await rpc('tools/call', {
    name: 'vl_app_get_qa',
    arguments: { slug, qaId: qa.id },
  });
  assert.equal(parentAfterChild.structuredContent.childNotes.length, 1);
  assert.equal(parentAfterChild.structuredContent.childNotes[0].qaId, childQaId);

  const childRead = await rpc('tools/call', {
    name: 'vl_app_get_qa',
    arguments: { slug, qaId: childQaId },
  });
  assert.ok(!childRead.isError);
  assert.equal(childRead.structuredContent.threadQAs.length, 1);
  assert.ok(childRead.structuredContent.threadQAs[0].blocks[1].svg.includes('<svg'));

  // 7. 闭卷复述对比卡片
  const retellRes = await rpc('tools/call', {
    name: 'vl_render_retell',
    arguments: {
      slug,
      sourceQaId: qa.id,
      learnerRetell: '先从请求头取 Token，再验 JWT 签名，最后检查角色有没有接口权限。',
      blocks: [
        { t: 'text', md: '三步顺序完全正确，关键门禁都讲到了。' },
        {
          t: 'view',
          kind: 'draw',
          title: 'JWT 鉴权三道门禁模型',
          alt: '提取令牌、验签、鉴权三道门禁',
          svg: '<svg viewBox="0 0 560 180"><rect x="10" y="20" width="150" height="50"/></svg>',
        },
      ],
    },
  });
  assert.ok(!retellRes.isError);
  assert.equal(retellRes.structuredContent.mode, 'retell');

  // 8. 确认完全没有触碰原网页版 ~/.vibe-learning/
  const legacyAfter = fs.existsSync(legacyWebDir) ? fs.readdirSync(legacyWebDir).sort() : null;
  assert.deepEqual(legacyAfter, legacyBefore, '绝不能触碰原网页版 ~/.vibe-learning/');

  console.log('✅ 精简版 MCP 协议、独立数据隔离、追问抽屉（vl_app_get_qa）与复述测试全部通过！');
} finally {
  child.kill();
  fs.rmSync(tmpDataDir, { recursive: true, force: true });
  if (stderr.trim()) console.error('server stderr:', stderr.trim());
}
