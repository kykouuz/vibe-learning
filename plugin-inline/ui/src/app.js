import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps/app-with-deps';

const SVG_NS = 'http://www.w3.org/2000/svg';
const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => typeof v === 'string' && v.trim().length > 0;
const plain = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();

// SVG 安全清理：禁止外部脚本、外部图片链接与外部 url()
if (window.DOMPurify) {
  window.DOMPurify.addHook('afterSanitizeAttributes', (el) => {
    if (el.tagName === 'A' && /^https?:/i.test(el.getAttribute('href') || '')) {
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noopener');
    }
  });
  window.DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
    if (node.namespaceURI !== SVG_NS) return;
    const v = String(data.attrValue || '');
    if ((data.attrName === 'href' || data.attrName === 'xlink:href') && !v.startsWith('#')) {
      data.keepAttr = false;
    } else if (/url\(\s*['"]?(?!#)/i.test(v)) {
      data.keepAttr = false;
    }
  });
}

function renderMd(src) {
  const text = String(src == null ? '' : src);
  if (window.marked && window.DOMPurify) {
    try {
      return window.DOMPurify.sanitize(window.marked.parse(text, { breaks: true, gfm: true }));
    } catch {
      /* 退回纯文本 */
    }
  }
  return text
    .split(/\n{2,}/)
    .map((p) => '<p>' + esc(p).replace(/\n/g, '<br>') + '</p>')
    .join('');
}

const ICON_RETELL =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4.5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7.5L7 21v-3.5H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z"/><path d="M14.9 11.3a2.9 2.9 0 1 1-1-2.4M14.3 7.1l-.4 1.8 1.8.4"/></svg>';
const ICON_MAP =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6.5 9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20z"/><path d="M9 4v13.5M15 6.5V20"/></svg>';
const iconBookmark = (on) =>
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.5h10a1 1 0 0 1 1 1V20.5l-6-4-6 4V4.5a1 1 0 0 1 1-1z"' +
  (on ? ' fill="currentColor"' : '') +
  '/></svg>';

// ---------- 状态 ----------
const state = {
  mode: 'loading', // 'loading' | 'qa' | 'retell' | 'overview' | 'error'
  slug: '',
  topicTitle: '',
  sourceQuestion: '',
  qa: null,
  childNotes: [],
  retells: [],
  overview: null,
  tab: 'map',
  stepAt: {}, // blockIndex -> step index
  drawer: null, // null | { kind: 'followup', anchor } | { kind: 'retell', peek: boolean }
  caps: { serverTools: false, message: false, updateModelContext: false },
  connected: false,
  loadingText: '正在准备交互式学习卡片…',
  errorText: '',
};

let toastTimer = 0;
function toast(msg) {
  const el = $('vl-toast');
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 2800);
}

// ---------- SVG 清理与 ID 防冲突 ----------
let idSeq = 0;
function drawSvgHtml(svgSrc) {
  const src = String(svgSrc || '');
  if (!window.DOMPurify || !/^\s*<svg[\s>]/i.test(src)) return '';
  const clean = window.DOMPurify.sanitize(src, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ['style', 'image', 'foreignObject', 'a', 'script'],
  });
  return '<div class="dw">' + clean + '</div>';
}

function fixDrawings(root) {
  root.querySelectorAll('.dw svg').forEach((svg) => {
    if (svg.dataset.fixed) return;
    svg.dataset.fixed = '1';
    const vb = (svg.getAttribute('viewBox') || '')
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (vb.length === 4 && vb[2] > 0) svg.style.maxWidth = vb[2] + 'px';
    svg.removeAttribute('width');
    svg.removeAttribute('height');
    const pre = 'vl' + ++idSeq + '-';
    const map = {};
    svg.querySelectorAll('[id]').forEach((el) => {
      map[el.id] = pre + el.id;
      el.id = pre + el.id;
    });
    if (!Object.keys(map).length) return;
    const fix = (v) =>
      v
        .replace(/url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/g, (m, id) =>
          map[id] ? 'url(#' + map[id] + ')' : m,
        )
        .replace(/^#(.+)$/, (m, id) => (map[id] ? '#' + map[id] : m));
    svg.querySelectorAll('*').forEach((el) => {
      for (const a of [...el.attributes]) {
        const v = fix(a.value);
        if (v !== a.value) el.setAttribute(a.name, v);
      }
    });
  });
}

// ---------- 各种内容块渲染 ----------
function renderSteps(v, blockIdx) {
  const ss = arr(v.steps).filter((x) => x && (str(x.say) || str(x.md))).slice(0, 16);
  if (!ss.length) return drawSvgHtml(v.svg);
  const cur = Math.max(0, Math.min(ss.length - 1, state.stepAt[blockIdx] || 0));
  state.stepAt[blockIdx] = cur;
  const hasMd = ss.some((x) => str(x.md));
  const cap = hasMd && ss[cur]?.md ? '<div class="md st-cap">' + renderMd(ss[cur].md) + '</div>' : '';
  const dots = ss
    .map(
      (_, i) =>
        '<button type="button" class="st-dot' +
        (i === cur ? ' on' : '') +
        '" data-stblock="' +
        blockIdx +
        '" data-stgo="' +
        i +
        '" aria-label="第 ' +
        (i + 1) +
        ' 步"></button>',
    )
    .join('');
  return (
    '<div class="st" data-stblock="' +
    blockIdx +
    '" data-stcount="' +
    ss.length +
    '">' +
    cap +
    '<div class="st-pic">' +
    drawSvgHtml(v.svg) +
    '</div>' +
    '<div class="st-bar">' +
    '<button type="button" class="btn" data-stblock="' +
    blockIdx +
    '" data-stmove="-1"' +
    (cur === 0 ? ' disabled' : '') +
    '>上一步</button>' +
    '<span class="st-dots">' +
    dots +
    '</span>' +
    '<span class="st-counter">' +
    (cur + 1) +
    '/' +
    ss.length +
    '</span>' +
    '<button type="button" class="btn primary" data-stblock="' +
    blockIdx +
    '" data-stmove="1"' +
    (cur === ss.length - 1 ? ' disabled' : '') +
    '>下一步</button>' +
    '</div></div>'
  );
}

function applySteps(root) {
  root.querySelectorAll('.st[data-stblock]').forEach((st) => {
    const idx = Number(st.dataset.stblock);
    const total = Number(st.dataset.stcount || 1);
    const k = Math.max(0, Math.min(total - 1, state.stepAt[idx] || 0));
    st.querySelectorAll('.st-pic [data-step]').forEach((el) => {
      const m = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(el.getAttribute('data-step') || '');
      if (m) el.classList.toggle('st-off', k + 1 < +m[1] || (m[2] != null && k + 1 > +m[2]));
    });
    st.querySelectorAll('.st-pic [data-say]').forEach((el) => {
      const n = parseInt(el.getAttribute('data-say') || '', 10);
      if (!n) return;
      el.classList.toggle('st-off', k + 1 < n);
      el.classList.toggle('st-said', k + 1 > n);
    });
  });
}

function renderCompare(v) {
  const items = arr(v.items).slice(0, 4);
  const rows = arr(v.rows).slice(0, 8);
  const val = (r, j) => esc(arr(r.values)[j] == null ? '' : arr(r.values)[j]);
  const grid =
    '<div class="cv-grid" style="grid-template-columns:minmax(72px,.8fr) repeat(' +
    items.length +
    ',minmax(0,1fr))"><div class="cv-h"></div>' +
    items.map((it) => '<div class="cv-h">' + esc(it.name) + '</div>').join('') +
    rows
      .map(
        (r) =>
          '<div class="cv-a">' +
          esc(r.aspect) +
          '</div>' +
          items.map((_, j) => '<div>' + val(r, j) + '</div>').join(''),
      )
      .join('') +
    '</div>';
  return grid + (v.bottom ? '<p class="v-bottom">' + esc(v.bottom) + '</p>' : '');
}

function renderFormula(v) {
  let tex = '<code>' + esc(v.tex) + '</code>';
  if (window.katex) {
    try {
      tex = window.katex.renderToString(String(v.tex || ''), {
        throwOnError: false,
        displayMode: true,
      });
    } catch {
      /* 退回原文 */
    }
  }
  return (
    '<div class="fm">' +
    tex +
    '</div>' +
    (arr(v.parts).length
      ? '<dl class="fm-parts">' +
        arr(v.parts)
          .map((p) => '<div><dt>' + esc(p.sym) + '</dt><dd>' + esc(p.means) + '</dd></div>')
          .join('') +
        '</dl>'
      : '') +
    (v.read ? '<p class="v-bottom">' + esc(v.read) + '</p>' : '')
  );
}

function renderInstance(v) {
  if (str(v.code)) {
    const lines = String(v.code).replace(/\n$/, '').split('\n').slice(0, 30);
    const marks = arr(v.marks).filter((m) => Number.isInteger(m.line));
    const at = new Map(marks.map((m, i) => [m.line, i + 1]));
    return (
      '<div class="in-code"><pre>' +
      lines
        .map(
          (ln, i) =>
            '<span class="in-l' +
            (at.has(i + 1) ? ' mk' : '') +
            '"><i>' +
            (i + 1) +
            '</i>' +
            esc(ln) +
            (at.has(i + 1) ? '<em>' + at.get(i + 1) + '</em>' : '') +
            '</span>',
        )
        .join('') +
      '</pre></div>' +
      (marks.length
        ? '<ol class="in-notes">' +
          marks.map((m) => '<li>第 ' + m.line + ' 行：' + esc(m.note) + '</li>').join('') +
          '</ol>'
        : '')
    );
  }
  return (
    '<dl class="in-rows">' +
    arr(v.rows)
      .slice(0, 12)
      .map((r) => '<div><dt>' + esc(r.label) + '</dt><dd>' + esc(r.value) + '</dd></div>')
      .join('') +
    '</dl>'
  );
}

function renderBlock(b, idx, keepable) {
  if (!b) return '';
  if (b.t === 'text') return '<div class="md a-text">' + renderMd(b.md) + '</div>';
  if (b.t !== 'view') return '';
  let inner = '';
  if (b.kind === 'draw') inner = drawSvgHtml(b.svg);
  else if (b.kind === 'steps') inner = renderSteps(b, idx);
  else if (b.kind === 'compare') inner = renderCompare(b);
  else if (b.kind === 'formula') inner = renderFormula(b);
  else if (b.kind === 'instance') inner = renderInstance(b);
  if (!inner) return '';

  const showKeep = keepable && b.kind === 'draw' && state.caps.serverTools;
  const kept = !!b.kept;
  const head =
    b.title || showKeep
      ? '<div class="vt-row">' +
        '<figcaption class="vt">' +
        esc(b.title || '') +
        '</figcaption>' +
        (showKeep
          ? '<button type="button" class="btn' +
            (kept ? ' on' : '') +
            '" data-keep="' +
            idx +
            '">' +
            iconBookmark(kept) +
            (kept ? '已收进思维模型' : '收进思维模型') +
            '</button>'
          : '') +
        '</div>'
      : '';

  return '<figure class="view-fig" aria-label="' + esc(b.alt || b.title || b.kind) + '">' + head + inner + '</figure>';
}

// ---------- 文本高亮与锚点包装（同时支持正文和 SVG 文字） ----------
function textOffset(root, node, off) {
  const r = document.createRange();
  r.setStart(root, 0);
  r.setEnd(node, off);
  return r.toString().length;
}

function locateRange(full, m) {
  let a = m.start;
  let b = m.end;
  if (plain(full.slice(a, b)) !== plain(m.text)) {
    a = full.indexOf(m.text);
    if (a < 0) return null;
    b = a + m.text.length;
  }
  return [a, b];
}

function wrapRange(root, start, end, make) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
  let pos = 0;
  for (const n of nodes) {
    const len = n.data.length;
    const a = Math.max(start, pos) - pos;
    const b = Math.min(end, pos + len) - pos;
    pos += len;
    if (b <= a || !n.data.slice(a, b).trim()) continue;
    let t = n;
    if (a > 0) t = t.splitText(a);
    if (b - a < t.data.length) t.splitText(b - a);
    const el = make(t.parentNode && t.parentNode.namespaceURI === SVG_NS);
    t.parentNode.insertBefore(el, t);
    el.appendChild(t);
  }
}

function applyMarksAndAnchors(root, qa, childNotes) {
  if (!root || !qa) return;
  const full = root.textContent || '';
  arr(qa.marks).forEach((m, i) => {
    const r = locateRange(full, m);
    if (!r) return;
    wrapRange(root, r[0], r[1], (isSvg) => {
      const el = isSvg ? document.createElementNS(SVG_NS, 'tspan') : document.createElement('mark');
      el.setAttribute('class', 'hl');
      el.dataset.m = String(i);
      return el;
    });
  });
  arr(childNotes).forEach((n) => {
    if (!n.quote) return;
    const r = locateRange(full, { start: n.start || 0, end: n.end || 0, text: n.quote });
    if (!r) return;
    wrapRange(root, r[0], r[1], (isSvg) => {
      const el = isSvg ? document.createElementNS(SVG_NS, 'tspan') : document.createElement('span');
      el.setAttribute('class', 'cm');
      el.dataset.thread = n.thread;
      return el;
    });
  });
}

// ---------- 选词浮条 ----------
let selInfo = null;

function hideSelbar() {
  const bar = $('vl-selbar');
  if (bar) bar.hidden = true;
  selInfo = null;
}

function trimRange(full, start, end) {
  let a = Math.min(start, end);
  let b = Math.max(start, end);
  while (a < b && /\s/.test(full[a])) a++;
  while (b > a && /\s/.test(full[b - 1])) b--;
  return [a, b];
}

function showSelbar(info, rect) {
  const bar = $('vl-selbar');
  if (!bar) return;
  selInfo = info;
  const btns = [];
  if (state.caps.message) {
    btns.push('<button type="button" data-sb="ask">追问</button>');
  }
  if (state.caps.updateModelContext) {
    btns.push('<button type="button" data-sb="ctx">附到下条消息</button>');
  }
  if (info.markIndex != null) {
    btns.push('<button type="button" data-sb="unmark">取消标黄</button>');
  } else {
    btns.push('<button type="button" data-sb="mark">标黄</button>');
  }
  bar.innerHTML = btns.join('');
  bar.hidden = false;
  const w = bar.offsetWidth;
  const h = bar.offsetHeight;
  const top = rect.top - h - 8 < 8 ? rect.bottom + 8 : rect.top - h - 8;
  bar.style.top = Math.max(6, Math.min(window.innerHeight - h - 6, top)) + 'px';
  bar.style.left = Math.max(6, Math.min(window.innerWidth - w - 6, rect.left + rect.width / 2 - w / 2)) + 'px';
}

function checkSelection() {
  if (!state.qa || (state.drawer && state.drawer.kind === 'retell' && !state.drawer.peek)) {
    hideSelbar();
    return;
  }
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) {
    hideSelbar();
    return;
  }
  const range = sel.getRangeAt(0);
  const root = $('vl-answer-body');
  if (!root || !root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    hideSelbar();
    return;
  }
  const text = sel.toString().trim();
  if (!text) {
    hideSelbar();
    return;
  }
  const full = root.textContent || '';
  const start = textOffset(root, range.startContainer, range.startOffset);
  const end = textOffset(root, range.endContainer, range.endOffset);
  const [a, b] = trimRange(full, start, end);
  if (b <= a) {
    hideSelbar();
    return;
  }
  showSelbar(
    { start: a, end: b, text: full.slice(a, b) },
    range.getBoundingClientRect(),
  );
}

// ---------- 持久化与宿主通信 ----------
async function persistMarks(nextMarks) {
  if (!state.qa) return;
  state.qa.marks = nextMarks.length ? nextMarks : undefined;
  render();
  if (!state.caps.serverTools) {
    toast('已标黄（预览模式未写盘）');
    return;
  }
  try {
    const res = await app.callServerTool({
      name: 'vl_app_save_marks',
      arguments: { slug: state.slug, qaId: state.qa.id, marks: nextMarks },
    });
    if (res?.isError) throw new Error('save_failed');
    toast(nextMarks.length ? '已标黄并保存' : '已取消标黄');
  } catch {
    toast('保存标记失败，请重试');
  }
}

async function handleToggleKeep(blockIndex) {
  if (!state.qa || !state.caps.serverTools) return;
  try {
    const res = await app.callServerTool({
      name: 'vl_app_toggle_keep',
      arguments: { slug: state.slug, qaId: state.qa.id, blockIndex },
    });
    if (res?.isError) throw new Error('keep_failed');
    const kept = res?.structuredContent?.kept || null;
    if (state.qa.blocks[blockIndex]) {
      if (kept) state.qa.blocks[blockIndex].kept = kept;
      else delete state.qa.blocks[blockIndex].kept;
    }
    render();
    toast(kept ? '已收进思维模型' : '已移出思维模型');
  } catch {
    toast('操作失败，请重试');
  }
}

async function sendFollowUp(anchor, questionText) {
  const q = questionText.trim() || '这段没太懂，能展开画图讲讲吗？';
  if (!state.caps.message) {
    toast('当前视图不支持直接发消息');
    return;
  }
  const msg =
    `[Vibe Learning 追问 | slug=${state.slug} | sourceQaId=${state.qa.id} | start=${anchor.start} | end=${anchor.end}]\n` +
    `我在上面的回答里选中了：「${anchor.text}」\n` +
    `我想问：${q}`;
  try {
    const r = await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text: msg }],
    });
    if (r?.isError) {
      toast('宿主拒绝了发送消息');
      return;
    }
    state.drawer = null;
    render();
    toast('已发出追问');
  } catch {
    toast('发送追问失败');
  }
}

async function sendRetell(retellText) {
  const text = retellText.trim();
  if (!text) {
    toast('先用自己的话写几句再提交');
    return;
  }
  if (!state.caps.message) {
    toast('当前视图不支持直接发消息');
    return;
  }
  const msg =
    `[Vibe Learning 复述 | slug=${state.slug} | sourceQaId=${state.qa.id}]\n` +
    `我想复述「${state.qa.q}」，检验自己是不是真懂了：\n${text}`;
  try {
    const r = await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text: msg }],
    });
    if (r?.isError) {
      toast('宿主拒绝了发送消息');
      return;
    }
    state.drawer = null;
    render();
    toast('已提交复述，等待纠错对比图');
  } catch {
    toast('提交复述失败');
  }
}

async function attachSnippetToContext(info) {
  if (!state.caps.updateModelContext) {
    toast('当前视图不支持附加上下文');
    return;
  }
  const ctxText =
    `用户正在看 Vibe Learning 卡片（主题「${state.topicTitle}」，slug=${state.slug}，qaId=${state.qa.id}），` +
    `并选中了片段「${info.text}」（偏移 ${info.start}-${info.end}）。如果下一条消息围绕这段提问，请沿用 slug="${state.slug}" 并带上该 anchor 调用 vl_render_card。`;
  try {
    await app.updateModelContext({
      content: [{ type: 'text', text: ctxText }],
    });
    toast('已附到你的下一条消息，直接在下方打字即可');
  } catch {
    toast('附加上下文失败');
  }
}

async function refreshQAFromServer() {
  if (!state.caps.serverTools || !state.slug || !state.qa?.id) return;
  try {
    const res = await app.callServerTool({
      name: 'vl_app_get_qa',
      arguments: { slug: state.slug, qaId: state.qa.id },
    });
    if (!res?.isError && res?.structuredContent?.qa) {
      state.qa = res.structuredContent.qa;
      state.childNotes = res.structuredContent.childNotes || [];
      state.retells = res.structuredContent.retells || [];
      state.topicTitle = res.structuredContent.topicTitle || state.topicTitle;
      render();
    }
  } catch {
    /* 使用工具结果自带的数据兜底 */
  }
}

async function switchOverviewTopic(slug) {
  if (!state.caps.serverTools) return;
  try {
    const res = await app.callServerTool({
      name: 'vl_app_get_overview',
      arguments: { slug },
    });
    if (!res?.isError && res?.structuredContent) {
      state.slug = slug;
      state.overview = res.structuredContent;
      state.tab = 'map';
      render();
    }
  } catch {
    toast('加载主题地图失败');
  }
}

// ---------- 界面渲染 ----------
function renderQAView() {
  const qa = state.qa;
  const isRetell = state.mode === 'retell' || !!qa.retell;
  const blind = state.drawer && state.drawer.kind === 'retell' && !state.drawer.peek;

  const badge = isRetell
    ? '<span class="vl-badge retell">复述对比 · ' + esc(state.topicTitle) + '</span>'
    : '<span class="vl-badge">' + esc(state.topicTitle || 'Vibe Learning') + '</span>';

  const actions = [];
  if (!isRetell && state.caps.message) {
    const on = state.drawer && state.drawer.kind === 'retell';
    actions.push(
      '<button type="button" class="btn' +
        (on ? ' on' : '') +
        '" data-act="toggle-retell" title="盖住原回答，用自己的话讲一遍">' +
        ICON_RETELL +
        '复述' +
        (state.retells.length ? ' (' + state.retells.length + ')' : '') +
        '</button>',
    );
  }
  if (state.caps.message) {
    actions.push(
      '<button type="button" class="btn" data-act="open-map" title="查看本主题知识地图">' +
        ICON_MAP +
        '地图</button>',
    );
  }

  const anchorHtml =
    qa.anchor && qa.anchor.text
      ? '<blockquote class="vl-anchor-quote">追问自：「' + esc(qa.anchor.text) + '」</blockquote>'
      : '';
  const sourceHtml =
    isRetell && state.sourceQuestion
      ? '<blockquote class="vl-anchor-quote">复述原题：「' + esc(state.sourceQuestion) + '」</blockquote>'
      : '';

  let bodyInner = '';
  if (blind) {
    bodyInner =
      '<div class="vl-blindfold">' +
      '<p>原回答与图已暂时盖住——凭记忆用自己的话讲一遍，AI 会把你脑子里的模型画出来对比纠错。</p>' +
      '<button type="button" class="btn" data-act="peek-retell">偷看原回答</button>' +
      '</div>';
  } else {
    bodyInner =
      '<div class="vl-content" id="vl-answer-body">' +
      arr(qa.blocks)
        .map((b, i) => renderBlock(b, i, isRetell))
        .join('') +
      '</div>';
  }

  let childrenHtml = '';
  if (state.childNotes.length) {
    childrenHtml =
      '<div class="vl-children"><span>已派生追问：</span>' +
      state.childNotes
        .map(
          (n) =>
            '<button type="button" class="vl-chip" data-revisit-note="' +
            esc(n.qaId) +
            '" data-note-quote="' +
            esc(n.quote) +
            '" title="' +
            esc(n.firstQuestion) +
            '">「' +
            esc(n.quote.slice(0, 14)) +
            '」· ' +
            n.count +
            ' 条</button>',
        )
        .join('') +
      '</div>';
  }

  let drawerHtml = '';
  if (state.drawer && state.drawer.kind === 'followup') {
    const an = state.drawer.anchor;
    drawerHtml =
      '<div class="vl-drawer">' +
      '<div class="vl-drawer-head"><span>追问选中片段：「' +
      esc(an.text.slice(0, 48)) +
      (an.text.length > 48 ? '…' : '') +
      '」</span><button type="button" class="btn" data-act="close-drawer">取消</button></div>' +
      '<textarea id="vl-drawer-input" placeholder="针对这一段，你想问什么？（留空直接发送默认展开讲）"></textarea>' +
      '<div class="vl-drawer-foot"><span style="font-size:12px;color:var(--ink-3)">Enter 发送 · Shift+Enter 换行</span><button type="button" class="btn primary" data-act="submit-followup">发送追问</button></div>' +
      '</div>';
  } else if (state.drawer && state.drawer.kind === 'retell') {
    drawerHtml =
      '<div class="vl-drawer">' +
      '<div class="vl-drawer-head"><span>闭卷复述：用自己的话讲讲这个模型</span>' +
      '<div style="display:flex;gap:6px">' +
      (state.drawer.peek
        ? '<button type="button" class="btn" data-act="hide-retell">重新盖住</button>'
        : '') +
      '<button type="button" class="btn" data-act="close-drawer">取消</button>' +
      '</div></div>' +
      '<textarea id="vl-drawer-input" placeholder="不用背原文，说说有哪几样东西、它们怎么连、背后的规律是什么…"></textarea>' +
      '<div class="vl-drawer-foot"><span style="font-size:12px;color:var(--ink-3)">提交后 AI 会对比画出「你讲的」和「改对的」两张图</span><button type="button" class="btn primary" data-act="submit-retell">提交复述</button></div>' +
      '</div>';
  }

  return (
    '<div class="vl-shell">' +
    '<header class="vl-head">' +
    badge +
    '<span class="vl-head-meta">' +
    (arr(qa.marks).length ? '已标黄 ' + arr(qa.marks).length + ' 处' : '划选文字可标黄或追问') +
    '</span>' +
    '<div class="vl-actions">' +
    actions.join('') +
    '</div>' +
    '</header>' +
    '<div class="vl-body">' +
    anchorHtml +
    sourceHtml +
    '<h2 class="vl-q">' +
    esc(qa.q) +
    '</h2>' +
    bodyInner +
    '</div>' +
    childrenHtml +
    drawerHtml +
    '</div>'
  );
}

function renderOverviewView() {
  const ov = state.overview || { topics: [], models: [], activeTopic: null, qas: [] };
  const tab = state.tab || (ov.activeTopic ? 'map' : 'topics');

  const tabsHtml =
    '<div class="vl-tabs">' +
    (ov.activeTopic
      ? '<button type="button" class="vl-tab' +
        (tab === 'map' ? ' on' : '') +
        '" data-tab="map">知识地图（' +
        esc(ov.activeTopic.title) +
        '）</button>'
      : '') +
    '<button type="button" class="vl-tab' +
    (tab === 'models' ? ' on' : '') +
    '" data-tab="models">思维模型（' +
    arr(ov.models).length +
    '）</button>' +
    '<button type="button" class="vl-tab' +
    (tab === 'topics' ? ' on' : '') +
    '" data-tab="topics">学过的主题（' +
    arr(ov.topics).length +
    '）</button>' +
    '</div>';

  let content = '';
  if (tab === 'map' && ov.activeTopic) {
    const qas = arr(ov.qas);
    if (!qas.length) {
      content = '<p class="vl-empty">这个主题还没有问答记录。</p>';
    } else {
      content =
        '<ul class="vl-tree">' +
        qas
          .map((item) => {
            const cls = item.retell ? 'retell' : item.anchor ? 'branch' : '';
            const sub = item.retell
              ? '复述检验'
              : item.anchor
                ? '追问自：「' + item.anchor.text.slice(0, 30) + '」'
                : '主线问题';
            const badges = [
              item.hasSteps ? '步进图' : '',
              item.markCount ? item.markCount + ' 处标黄' : '',
            ]
              .filter(Boolean)
              .join(' · ');
            return (
              '<li class="vl-tree-item ' +
              cls +
              '">' +
              '<div class="vl-tree-main"><div class="vl-tree-q">' +
              esc(item.q) +
              '</div><div class="vl-tree-sub">' +
              esc(sub + (badges ? ' · ' + badges : '')) +
              '</div></div>' +
              (state.caps.message
                ? '<button type="button" class="btn" data-continue-qa="' +
                  esc(item.id) +
                  '" data-continue-q="' +
                  esc(item.q) +
                  '">接着问</button>'
                : '') +
              '</li>'
            );
          })
          .join('') +
        '</ul>';
    }
  } else if (tab === 'models') {
    const models = arr(ov.models);
    if (!models.length) {
      content = '<p class="vl-empty">还没有收进思维模型的图。在任意回答卡片右上角点「复述」，纠错后的图可以一键收藏。</p>';
    } else {
      content =
        '<div class="vl-grid">' +
        models
          .map(
            (m) =>
              '<div class="vl-model-card">' +
              drawSvgHtml(m.svg) +
              '<b>' +
              esc(m.title) +
              '</b>' +
              '<span style="font-size:11.5px;color:var(--ink-3)">' +
              esc(m.project) +
              '</span></div>',
          )
          .join('') +
        '</div>';
    }
  } else {
    const topics = arr(ov.topics);
    if (!topics.length) {
      content = '<p class="vl-empty">还没有学习项目，在对话里直接说「想学什么」就开始吧。</p>';
    } else {
      content =
        '<div class="vl-grid">' +
        topics
          .map(
            (t) =>
              '<button type="button" class="vl-card-mini" data-pick-topic="' +
              esc(t.slug) +
              '"><b>' +
              esc(t.title) +
              '</b><p>' +
              esc(t.last || t.scope || '点击查看这个主题的知识地图') +
              '</p><span>' +
              t.count +
              ' 个问题' +
              (t.retellCount ? ' · ' + t.retellCount + ' 次复述' : '') +
              '</span></button>',
          )
          .join('') +
        '</div>';
    }
  }

  return '<div class="vl-shell">' + tabsHtml + '<div class="vl-body">' + content + '</div></div>';
}

function render() {
  const root = $('root');
  if (!root) return;
  hideSelbar();

  if (state.mode === 'loading') {
    root.innerHTML =
      '<div class="vl-shell"><div class="vl-loading"><span class="vl-dot"></span><span>' +
      esc(state.loadingText) +
      '</span></div></div>';
    return;
  }
  if (state.mode === 'error') {
    root.innerHTML =
      '<div class="vl-shell"><div class="vl-loading"><span>' +
      esc(state.errorText || '卡片加载出错。') +
      '</span></div></div>';
    return;
  }
  if (state.mode === 'overview') {
    root.innerHTML = renderOverviewView();
    fixDrawings(root);
    return;
  }

  root.innerHTML = renderQAView();
  fixDrawings(root);
  applySteps(root);
  const ansRoot = $('vl-answer-body');
  if (ansRoot && state.qa) {
    applyMarksAndAnchors(ansRoot, state.qa, state.childNotes);
  }
  const input = $('vl-drawer-input');
  if (input) input.focus({ preventScroll: true });
}

// ---------- 事件委托 ----------
document.addEventListener('click', (e) => {
  const target = e.target;
  if (!(target instanceof Element)) return;

  // 选词浮条按钮
  const sb = target.closest('[data-sb]');
  if (sb) {
    const info = selInfo;
    hideSelbar();
    window.getSelection()?.removeAllRanges();
    if (!info || !state.qa) return;
    const act = sb.dataset.sb;
    if (act === 'mark') {
      let a = info.start;
      let b = info.end;
      const keep = [];
      for (const m of arr(state.qa.marks)) {
        if (m.end < a || m.start > b) keep.push(m);
        else {
          a = Math.min(a, m.start);
          b = Math.max(b, m.end);
        }
      }
      const full = ($('vl-answer-body')?.textContent) || '';
      const next = keep
        .concat([{ start: a, end: b, text: full.slice(a, b) || info.text }])
        .sort((x, y) => x.start - y.start);
      persistMarks(next);
    } else if (act === 'unmark') {
      const next = arr(state.qa.marks).filter((_, i) => i !== info.markIndex);
      persistMarks(next);
    } else if (act === 'ask') {
      state.drawer = { kind: 'followup', anchor: { start: info.start, end: info.end, text: info.text } };
      render();
    } else if (act === 'ctx') {
      attachSnippetToContext(info);
    }
    return;
  }

  // 步进翻页
  const stBtn = target.closest('[data-stmove], [data-stgo]');
  if (stBtn) {
    const idx = Number(stBtn.dataset.stblock);
    const stEl = stBtn.closest('.st');
    const total = Number(stEl?.dataset.stcount || 1);
    const cur = state.stepAt[idx] || 0;
    const next =
      stBtn.dataset.stgo != null
        ? Number(stBtn.dataset.stgo)
        : Math.max(0, Math.min(total - 1, cur + Number(stBtn.dataset.stmove)));
    state.stepAt[idx] = next;
    render();
    return;
  }

  // 收进思维模型
  const keepBtn = target.closest('[data-keep]');
  if (keepBtn) {
    handleToggleKeep(Number(keepBtn.dataset.keep));
    return;
  }

  // 顶栏与抽屉操作
  const actBtn = target.closest('[data-act]');
  if (actBtn) {
    const act = actBtn.dataset.act;
    if (act === 'toggle-retell') {
      state.drawer = state.drawer?.kind === 'retell' ? null : { kind: 'retell', peek: false };
      render();
    } else if (act === 'peek-retell') {
      if (state.drawer?.kind === 'retell') {
        state.drawer.peek = true;
        render();
      }
    } else if (act === 'hide-retell') {
      if (state.drawer?.kind === 'retell') {
        state.drawer.peek = false;
        render();
      }
    } else if (act === 'close-drawer') {
      state.drawer = null;
      render();
    } else if (act === 'submit-followup') {
      const val = $('vl-drawer-input')?.value || '';
      if (state.drawer?.anchor) sendFollowUp(state.drawer.anchor, val);
    } else if (act === 'submit-retell') {
      const val = $('vl-drawer-input')?.value || '';
      sendRetell(val);
    } else if (act === 'open-map') {
      if (state.caps.message) {
        app.sendMessage({
          role: 'user',
          content: [
            {
              type: 'text',
              text: `[Vibe Learning 地图 | slug=${state.slug}] 帮我展示当前主题「${state.topicTitle}」的知识地图和已收藏的思维模型。`,
            },
          ],
        });
      }
    }
    return;
  }

  // 总览标签切换
  const tabBtn = target.closest('[data-tab]');
  if (tabBtn) {
    state.tab = tabBtn.dataset.tab;
    render();
    return;
  }

  // 总览选择主题
  const topicBtn = target.closest('[data-pick-topic]');
  if (topicBtn) {
    switchOverviewTopic(topicBtn.dataset.pickTopic);
    return;
  }

  // 总览节点「接着问」
  const contBtn = target.closest('[data-continue-qa]');
  if (contBtn && state.caps.message) {
    app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `[Vibe Learning 续学 | slug=${state.slug} | sourceQaId=${contBtn.dataset.continueQa}] 我想回到「${contBtn.dataset.continueQ}」这里继续深入学，帮我回顾要点并给 2 个可以接着深挖的问题。`,
        },
      ],
    });
    return;
  }

  // 点击已派生的追问芯片
  const chip = target.closest('[data-revisit-note]');
  if (chip && state.caps.message) {
    app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `[Vibe Learning 回看追问 | slug=${state.slug} | qaId=${chip.dataset.revisitNote}] 帮我调出关于「${chip.dataset.noteQuote}」的那条追问卡片。`,
        },
      ],
    });
    return;
  }

  // 点击已标黄文字弹出取消标黄
  const hl = target.closest('#vl-answer-body .hl');
  if (hl && window.getSelection()?.isCollapsed && state.qa) {
    const i = Number(hl.dataset.m);
    const m = arr(state.qa.marks)[i];
    if (m) {
      showSelbar(
        { start: m.start, end: m.end, text: m.text, markIndex: i },
        hl.getBoundingClientRect(),
      );
      return;
    }
  }

  if (!target.closest('#vl-selbar')) {
    hideSelbar();
  }
});

$('vl-selbar')?.addEventListener('mousedown', (e) => e.preventDefault());

document.addEventListener('mouseup', (e) => {
  const target = e.target;
  if (target instanceof Element) {
    if (target.closest('#vl-selbar')) return;
    if (target.closest('#vl-answer-body .hl') && window.getSelection()?.isCollapsed) return;
  }
  setTimeout(checkSelection, 0);
});

document.addEventListener('keydown', (e) => {
  const el = e.target;
  if (el instanceof HTMLTextAreaElement && el.id === 'vl-drawer-input') {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      if (state.drawer?.kind === 'followup') sendFollowUp(state.drawer.anchor, el.value);
      else if (state.drawer?.kind === 'retell') sendRetell(el.value);
    } else if (e.key === 'Escape') {
      state.drawer = null;
      render();
    }
    return;
  }
  // 键盘左右键翻步进图
  if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && state.qa && !state.drawer) {
    const stEl = document.querySelector('.st[data-stblock]');
    if (!stEl) return;
    const idx = Number(stEl.dataset.stblock);
    const total = Number(stEl.dataset.stcount || 1);
    const cur = state.stepAt[idx] || 0;
    const next = Math.max(0, Math.min(total - 1, cur + (e.key === 'ArrowRight' ? 1 : -1)));
    if (next !== cur) {
      state.stepAt[idx] = next;
      render();
    }
  }
});

// ---------- 接入 MCP Apps SDK ----------
function applyTheme(ctx) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

function hydrateStructured(sc) {
  if (!sc || typeof sc !== 'object') return;
  if (sc.mode === 'overview') {
    state.mode = 'overview';
    state.slug = sc.slug || '';
    state.tab = sc.tab || (sc.activeTopic ? 'map' : 'topics');
    state.overview = sc;
    render();
    return;
  }
  state.mode = sc.mode === 'retell' ? 'retell' : 'qa';
  state.slug = sc.slug || '';
  state.topicTitle = sc.topicTitle || '';
  state.sourceQuestion = sc.sourceQuestion || '';
  state.qa = sc.qa || null;
  state.childNotes = sc.childNotes || [];
  state.retells = sc.retells || [];
  state.drawer = null;
  render();
}

const app = new App({ name: 'Vibe Learning Inline', version: '0.1.0' }, {});

app.ontoolinput = ({ arguments: args }) => {
  if (args && typeof args === 'object') {
    if (str(args.question)) {
      state.loadingText = '正在为「' + args.question.slice(0, 30) + '」绘制交互卡片…';
    } else if (str(args.learnerRetell)) {
      state.loadingText = '正在对比你的复述并绘制纠错图…';
    }
  }
  state.mode = 'loading';
  render();
};

app.ontoolinputpartial = ({ arguments: args }) => {
  if (args && typeof args === 'object' && str(args.question)) {
    state.loadingText = '正在边讲边画：「' + args.question.slice(0, 30) + '」…';
    render();
  }
};

app.ontoolresult = (result) => {
  if (result?.isError) {
    state.mode = 'error';
    state.errorText = '生成卡片失败，请再试一次。';
    render();
    return;
  }
  if (result?.structuredContent) {
    hydrateStructured(result.structuredContent);
    // 重新打开历史对话时，拉取最新持久化的标黄、收藏与追问计数
    if (state.mode === 'qa' || state.mode === 'retell') {
      refreshQAFromServer();
    }
  }
};

app.ontoolcancelled = () => {
  state.mode = 'error';
  state.errorText = '已取消生成。';
  render();
};

app.onhostcontextchanged = (ctx) => {
  applyTheme(ctx);
};

// 独立预览模式（仅在无宿主的本地 Chrome 调试时生效）
function runStandaloneDemo() {
  state.caps = { serverTools: false, message: true, updateModelContext: true };
  hydrateStructured({
    mode: 'qa',
    slug: 'demo-tcp',
    topicTitle: 'TCP 三次握手',
    qa: {
      id: 'demo1',
      at: new Date().toISOString(),
      q: 'TCP 为什么必须握手三次，两次不行吗？',
      blocks: [
        {
          t: 'text',
          md: '核心规律：**三次握手是为了让通信双方都确认「自己发得出去、对方收得到，且对方发得回来」**，防止早就失效的旧连接请求突然复活。',
        },
        {
          t: 'view',
          kind: 'steps',
          title: '三次握手如何一步步确认双向通信能力',
          alt: '客户端与服务器交换 SYN、SYN-ACK、ACK 三个报文的过程',
          steps: [
            { say: '客户端先发 SYN，试探服务器能不能收到消息。' },
            { say: '服务器回 SYN-ACK，证明它既收得到又能发回来。' },
            { say: '客户端再回 ACK，服务器才知道自己发出去的话对方真的收到了。' },
          ],
          svg: `<svg viewBox="0 0 600 260" xmlns="http://www.w3.org/2000/svg">
            <defs><marker id="arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,1 L10,5 L0,9 z" style="fill:var(--accent)"/></marker></defs>
            <rect x="24" y="16" width="110" height="36" rx="8" style="fill:var(--accent-soft);stroke:var(--accent);stroke-width:1.5"/>
            <text x="79" y="39" text-anchor="middle" font-size="14" font-weight="bold">客户端</text>
            <line x1="79" y1="52" x2="79" y2="244" style="stroke:var(--rule);stroke-width:1.5;stroke-dasharray:4 4"/>
            <rect x="210" y="16" width="110" height="36" rx="8" style="fill:var(--accent-soft);stroke:var(--accent);stroke-width:1.5"/>
            <text x="265" y="39" text-anchor="middle" font-size="14" font-weight="bold">服务器</text>
            <line x1="265" y1="52" x2="265" y2="244" style="stroke:var(--rule);stroke-width:1.5;stroke-dasharray:4 4"/>

            <g data-step="1">
              <rect x="115" y="72" width="114" height="24" rx="12" data-step="1-1" style="fill:none;stroke:var(--marker);stroke-width:4"/>
              <line x1="84" y1="84" x2="258" y2="96" style="stroke:var(--accent);stroke-width:2" marker-end="url(#arr)"/>
              <text x="172" y="79" text-anchor="middle" font-size="13">SYN（请求建立连接）</text>
            </g>
            <g data-say="1">
              <text x="345" y="88" font-size="14.5"><tspan font-weight="bold">第 1 次 SYN</tspan>：客户端敲门，</text>
              <text x="345" y="108" font-size="14.5">顺便告诉对方初始序号。</text>
            </g>

            <g data-step="2">
              <rect x="112" y="132" width="120" height="24" rx="12" data-step="2-2" style="fill:none;stroke:var(--marker);stroke-width:4"/>
              <line x1="260" y1="146" x2="86" y2="158" style="stroke:var(--ok);stroke-width:2" marker-end="url(#arr)"/>
              <text x="172" y="140" text-anchor="middle" font-size="13">SYN-ACK（同意并确认）</text>
            </g>
            <g data-say="2">
              <text x="345" y="148" font-size="14.5"><tspan font-weight="bold">第 2 次 SYN-ACK</tspan>：服务器确认</text>
              <text x="345" y="168" font-size="14.5">「收到你的门铃，我也能回话」。</text>
            </g>

            <g data-step="3">
              <rect x="118" y="194" width="108" height="24" rx="12" data-step="3-3" style="fill:none;stroke:var(--marker);stroke-width:4"/>
              <line x1="84" y1="208" x2="258" y2="220" style="stroke:var(--accent);stroke-width:2" marker-end="url(#arr)"/>
              <text x="172" y="202" text-anchor="middle" font-size="13">ACK（确认收到回复）</text>
            </g>
            <g data-say="3">
              <text x="345" y="210" font-size="14.5"><tspan font-weight="bold">第 3 次 ACK</tspan>：服务器终于确信</text>
              <text x="345" y="230" font-size="14.5">「我的回复对方真收到了」。</text>
            </g>
          </svg>`,
        },
      ],
    },
    childNotes: [],
    retells: [],
  });
}

(async () => {
  if (window.parent === window && new URLSearchParams(location.search).get('demo') === '1') {
    runStandaloneDemo();
    return;
  }
  render();
  try {
    await app.connect();
    state.connected = true;
    const caps = app.getHostCapabilities() || {};
    state.caps = {
      serverTools: !!caps.serverTools,
      message: !!caps.message,
      updateModelContext: !!caps.updateModelContext,
    };
    applyTheme(app.getHostContext());
  } catch (err) {
    state.mode = 'error';
    state.errorText = '未能连接到 Antigravity 宿主（' + (err?.message || 'unknown') + '）';
    render();
  }
})();
