#!/usr/bin/env node
// 无头 Chrome 视觉与交互自动化回归测试：
// dist/ui/card.html?demo=1（浅色 & 深色）
// 验证安静顶栏、步进翻页/看全图、灯箱正图放大与防裁切、追问就地抽屉、闭卷复述、折叠与源码胶囊。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cardFile = path.join(__dirname, 'dist', 'ui', 'card.html');
assert.ok(fs.existsSync(cardFile), '请先运行 npm run build');

const screenshotDir = process.env.VL_SCREENSHOT_DIR || '';
if (screenshotDir) fs.mkdirSync(screenshotDir, { recursive: true });

function findChrome() {
  const candidates = [
    process.env.CHROME,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('找不到 Chrome 或 Edge，请通过环境变量 CHROME 指定路径。');
}

async function launchChrome() {
  const chromePath = findChrome();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vl-chrome-ui-'));
  const proc = spawn(
    chromePath,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('等待 Chrome DevTools 超时')), 10000);
    proc.stderr.on('data', (chunk) => {
      buf += chunk.toString();
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome 提前退出 (code=${code}): ${buf}`));
    });
  });

  return {
    wsUrl,
    close: () => {
      try {
        proc.kill();
      } catch {
        /* ignore */
      }
      setTimeout(() => {
        try {
          fs.rmSync(userDataDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }, 300);
    },
  };
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 1;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) || []) fn(msg.params);
      }
    });
  }
  send(method, params = {}, sessionId) {
    const id = this.id++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
      this.ws.send(JSON.stringify(payload));
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
}

async function openTab(cdp, url, width, height) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const errors = [];
  cdp.on('Runtime.exceptionThrown', (p) => {
    errors.push(p.exceptionDetails?.text || 'exception');
  });
  cdp.on('Console.messageAdded', (p) => {
    if (p.message?.level === 'error') errors.push(p.message.text);
  });

  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Console.enable', {}, sessionId);
  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    { width, height, deviceScaleFactor: 2, mobile: false },
    sessionId,
  );
  await cdp.send('Page.navigate', { url }, sessionId);
  await new Promise((r) => setTimeout(r, 700));

  const evalJs = async (expression) => {
    const res = await cdp.send(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    if (res.exceptionDetails) {
      throw new Error('JS 执行异常: ' + JSON.stringify(res.exceptionDetails));
    }
    return res.result?.value;
  };

  const snap = async (filename) => {
    if (!screenshotDir) return;
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
    fs.writeFileSync(path.join(screenshotDir, filename), Buffer.from(data, 'base64'));
  };

  const close = async () => {
    await cdp.send('Target.closeTarget', { targetId });
  };

  return { evalJs, snap, errors, close };
}

const chrome = await launchChrome();
const ws = new WebSocket(chrome.wsUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener('open', resolve);
  ws.addEventListener('error', reject);
});
const cdp = new CDP(ws);

try {
  for (const theme of ['light', 'dark']) {
    const url = `${pathToFileURL(cardFile).href}?demo=1&theme=${theme}`;
    const tab = await openTab(cdp, url, 820, 760);
    try {
      // 1a. 顶栏无说明文案、无思维模型收藏按钮、无横向溢出
      const initCheck = await tab.evalJs(`(() => {
        const headText = document.querySelector('.vl-head')?.textContent || '';
        const overflow = document.documentElement.scrollWidth > document.documentElement.clientWidth + 2;
        return {
          hasQuietHead: !headText.includes('划选文字可标黄'),
          hasNoModelBtn: !document.querySelector('[data-model-btn]'),
          hasNoMapBtn: !document.querySelector('[data-act="open-map"]'),
          overflow,
          counter: document.querySelector('.st-counter')?.textContent?.trim(),
          hasCodePill: !!document.querySelector('.vl-code-pill'),
          hasDataFileSvg: !!document.querySelector('.dw > svg [data-file]'),
          hasChip: !!document.querySelector('.vl-chip[data-thread][data-qa-id]'),
        };
      })()`);
      assert.equal(initCheck.hasQuietHead, true, '卡片顶栏不应有操作说明文案');
      assert.equal(initCheck.hasNoModelBtn, true, '已移除思维模型保存按钮');
      assert.equal(initCheck.hasNoMapBtn, true, '已移除地图按钮');
      assert.equal(initCheck.overflow, false, `card(${theme}) 不应横向溢出`);
      assert.equal(initCheck.counter, '1/3');
      assert.equal(initCheck.hasCodePill, true);
      assert.equal(initCheck.hasDataFileSvg, true);
      assert.equal(initCheck.hasChip, true);

      // 1b. 步进翻页 + 「看全图」切换
      const stepCheck = await tab.evalJs(`(() => {
        document.querySelector('[data-stmove="1"]').click();
        const afterNext = document.querySelector('.st-counter')?.textContent?.trim();
        document.querySelector('[data-stall]').click();
        const st = document.querySelector('.st');
        const allAttr = st.getAttribute('data-all');
        const allCounter = document.querySelector('.st-counter')?.textContent?.trim();
        const step3Op = getComputedStyle(st.querySelector('[data-step="3"]')).opacity;
        const say1Op = getComputedStyle(st.querySelector('[data-say="1"]')).opacity;
        document.querySelector('[data-stall]').click();
        const backCounter = document.querySelector('.st-counter')?.textContent?.trim();
        return { afterNext, allAttr, allCounter, step3Op, say1Op, backCounter };
      })()`);
      assert.equal(stepCheck.afterNext, '2/3');
      assert.equal(stepCheck.allAttr, '1');
      assert.equal(stepCheck.allCounter, '全图');
      assert.equal(Number(stepCheck.step3Op), 1);
      assert.equal(Number(stepCheck.say1Op), 1);
      assert.equal(stepCheck.backCounter, '2/3');

      // 1c. 点击放大灯箱（验证放大的必须是正图而非放大图标 24x24，且单步/全图切换有效）
      const lbCheck = await tab.evalJs(`(() => {
        document.querySelector('[data-zoom-svg]').click();
        const svg = document.querySelector('.vl-lightbox-stage > svg');
        const box = document.querySelector('.vl-lightbox-box')?.getBoundingClientRect();
        const step3HiddenInitially = getComputedStyle(svg.querySelector('[data-step="3"]')).opacity === '0';
        document.querySelector('[data-lb-all]').click();
        const step3VisibleAfterToggle = getComputedStyle(svg.querySelector('[data-step="3"]')).opacity === '1';
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return {
          opened: !!svg,
          viewBox: svg?.getAttribute('viewBox') || '',
          fitsViewport: !!box && box.top >= 0 && box.bottom <= window.innerHeight + 1,
          step3HiddenInitially,
          step3VisibleAfterToggle,
          closed: !document.querySelector('.vl-lightbox'),
        };
      })()`);
      assert.equal(lbCheck.opened, true);
      assert.equal(lbCheck.viewBox, '0 0 600 250');
      assert.equal(lbCheck.fitsViewport, true);
      assert.equal(lbCheck.step3HiddenInitially, true, '灯箱初始应保留当前步状态');
      assert.equal(lbCheck.step3VisibleAfterToggle, true, '灯箱点看全图应显示全部步骤');
      assert.equal(lbCheck.closed, true);

      // 1d. 点击底部追问芯片 → 原卡片底部抽屉就地渲染
      const drawerCheck = await tab.evalJs(`(() => {
        document.querySelector('.vl-chip[data-thread]').click();
        const drawer = document.querySelector('.vl-note-drawer');
        const hasChildStep = !!drawer?.querySelector('.st');
        const noteQ = drawer?.querySelector('.vl-note-q')?.textContent || '';
        document.querySelector('[data-act="close-note-drawer"]').click();
        return { opened: !!drawer, hasChildStep, noteQ };
      })()`);
      assert.equal(drawerCheck.opened, true);
      assert.equal(drawerCheck.hasChildStep, true);
      assert.ok(drawerCheck.noteQ.includes('半连接队列'));

      // 1e. 闭卷复述遮罩 + 折叠成一行再展开
      const retellAndCollapse = await tab.evalJs(`(() => {
        document.querySelector('[data-act="toggle-retell"]').click();
        const blind = !!document.querySelector('.vl-blindfold');
        const hasInput = !!document.querySelector('#vl-drawer-input');
        document.querySelector('[data-act="close-drawer"]').click();
        document.querySelector('[data-act="toggle-collapse"]').click();
        const collapsed = document.querySelector('.vl-shell').classList.contains('collapsed');
        const h = document.querySelector('.vl-shell').getBoundingClientRect().height;
        document.querySelector('[data-act="toggle-collapse"]').click();
        const expanded = !document.querySelector('.vl-shell').classList.contains('collapsed');
        const keptStep = document.querySelector('.st-counter')?.textContent?.trim();
        return { blind, hasInput, collapsed, h, expanded, keptStep };
      })()`);
      assert.equal(retellAndCollapse.blind, true);
      assert.equal(retellAndCollapse.hasInput, true);
      assert.equal(retellAndCollapse.collapsed, true);
      assert.ok(retellAndCollapse.h < 68);
      assert.equal(retellAndCollapse.expanded, true);
      assert.equal(retellAndCollapse.keptStep, '2/3');

      assert.deepEqual(tab.errors, [], `card(${theme}) 出现控制台错误: ${tab.errors.join('; ')}`);
    } finally {
      await tab.close();
    }
  }

  console.log('✅ 无头 Chrome 精简版卡片（浅/深色）视觉与全部交互回归测试通过！');
} finally {
  ws.close();
  chrome.close();
}
