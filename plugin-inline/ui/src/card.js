import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps/app-with-deps';
import {
  $,
  esc,
  arr,
  str,
  short,
  ICONS,
  createToast,
  parseToolResult,
  extractToolError,
} from './shared/dom.js';
import {
  fixDrawings,
  applySteps,
  renderBlock,
  renderCodeRefs,
} from './shared/render-blocks.js';
import { textOffset, trimRange, applyMarksAndAnchors, mergeMark } from './shared/marks.js';
import { openSvgLightbox, closeLightbox, isLightboxOpen, shouldTriggerZoom } from './shared/lightbox.js';
import { openWorkspaceFile } from './shared/file-opener.js';

const toast = createToast('vl-toast');

// ---------- 状态 ----------
const state = {
  mode: 'loading', // 'loading' | 'qa' | 'retell' | 'error'
  slug: '',
  topicTitle: '',
  sourceQuestion: '',
  qa: null,
  childNotes: [],
  retells: [],
  collapsed: false,
  stepAt: {}, // stepKey -> step index
  allSteps: {}, // stepKey -> boolean (看全图)
  drawer: null, // null | { kind: 'retell', peek: boolean }
  notePreview: null, // null | { thread, qaId, quote, loading, qas }
  caps: { serverTools: false, message: false, updateModelContext: false },
  connected: false,
  isDemo: false,
  demoThreads: {},
  loadingText: '正在准备交互式学习卡片…',
  errorText: '',
};

// ---------- 选词浮条（仅：一键讲讲 / 附到输入框 / 标黄） ----------
let selInfo = null;

function hideSelbar() {
  const bar = $('vl-selbar');
  if (bar) bar.hidden = true;
  selInfo = null;
}

function showSelbar(info, rect) {
  const bar = $('vl-selbar');
  if (!bar) return;
  selInfo = info;
  const btns = [];
  if (state.caps.message) {
    btns.push('<button type="button" data-sb="ask">一键讲讲</button>');
  }
  if (state.caps.updateModelContext) {
    btns.push('<button type="button" data-sb="ctx">附到输入框</button>');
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
  if (
    !state.qa ||
    state.collapsed ||
    (state.drawer && state.drawer.kind === 'retell' && !state.drawer.peek)
  ) {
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
  showSelbar({ start: a, end: b, text: full.slice(a, b) }, range.getBoundingClientRect());
}

// ---------- 持久化与宿主通信 ----------
async function persistMarks(nextMarks) {
  if (!state.qa) return;
  state.qa.marks = nextMarks.length ? nextMarks : undefined;
  render();
  syncCaps();
  if (!state.caps.serverTools) {
    toast(nextMarks.length ? '已标黄（预览模式）' : '已取消标黄');
    return;
  }
  try {
    const res = await app.callServerTool({
      name: 'vl_app_save_marks',
      arguments: { slug: state.slug, qaId: state.qa.id, marks: nextMarks },
    });
    if (res?.isError) throw new Error(extractToolError(res, 'save_failed'));
    toast(nextMarks.length ? '已标黄并保存' : '已取消标黄');
  } catch (err) {
    console.error('[vibe-learning-inline] save_marks failed:', err);
    toast('保存标记失败，请重试');
  }
}

async function sendQuickExplain(info) {
  if (!state.caps.message) {
    toast('当前视图不支持直接发消息');
    return;
  }
  const msg =
    `[Vibe Learning 追问 | slug=${state.slug} | sourceQaId=${state.qa.id} | start=${info.start} | end=${info.end}]\n` +
    `我在上面的回答里选中了：「${info.text}」\n` +
    `请针对这一段展开画图讲讲。`;
  if (state.isDemo) {
    toast(`预览模式：已发送「一键讲讲」(${short(info.text, 16)})`);
    return;
  }
  try {
    const r = await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text: msg }],
    });
    if (r?.isError) {
      toast('宿主拒绝了发送消息');
      return;
    }
    toast('已发出追问');
  } catch {
    toast('发送追问失败');
  }
}

async function attachSnippetToContext(info) {
  if (!state.caps.updateModelContext) {
    toast('当前视图不支持附到输入框');
    return;
  }
  const ctxText =
    `[Vibe Learning 追问上下文 | slug=${state.slug} | sourceQaId=${state.qa.id} | start=${info.start} | end=${info.end}]\n` +
    `学习者正在看主题「${state.topicTitle}」，选中了片段：「${info.text}」。` +
    `请结合该锚点沿用 slug="${state.slug}" 调用 vl_render_card 回答学习者接下来的问题。`;
  if (state.isDemo) {
    toast('预览模式：已附到输入框');
    return;
  }
  try {
    await app.updateModelContext({
      content: [{ type: 'text', text: ctxText }],
    });
    toast('已附到输入框，直接补充你的问题后发送即可');
  } catch {
    toast('附到输入框失败');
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
  if (state.isDemo) {
    state.drawer = null;
    render();
    toast('预览模式：已提交闭卷复述');
    return;
  }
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

// 复用已验证放行的 vl_app_get_qa({ slug, qaId }) 读取整条追问分支（threadQAs），避免新工具权限拦截
async function openThreadPreview(thread, qaId = '', quote = '') {
  if (!thread) return;
  if (state.notePreview && state.notePreview.thread === thread) {
    state.notePreview = null;
    render();
    return;
  }
  const matched = state.childNotes.find((n) => n.thread === thread);
  const targetQaId = qaId || matched?.qaId || '';
  const labelQuote = quote || matched?.quote || '';
  state.notePreview = { thread, qaId: targetQaId, quote: labelQuote, loading: true, qas: [] };
  render();

  if (state.isDemo && state.demoThreads[thread]) {
    state.notePreview = {
      thread,
      qaId: targetQaId,
      quote: labelQuote,
      loading: false,
      qas: state.demoThreads[thread],
    };
    render();
    return;
  }

  syncCaps();
  if (!state.caps.serverTools || !targetQaId) {
    state.notePreview = { thread, qaId: targetQaId, quote: labelQuote, loading: false, qas: [] };
    render();
    toast('当前环境无法读取本地追问记录');
    return;
  }

  try {
    const res = await app.callServerTool({
      name: 'vl_app_get_qa',
      arguments: { slug: state.slug, qaId: targetQaId },
    });
    if (res?.isError) throw new Error(extractToolError(res, 'load_thread_failed'));
    const sc = parseToolResult(res);
    const qas = arr(sc?.threadQAs).length ? sc.threadQAs : sc?.qa ? [sc.qa] : [];
    if (state.notePreview?.thread === thread) {
      state.notePreview = { thread, qaId: targetQaId, quote: labelQuote, loading: false, qas };
      render();
    }
  } catch (err) {
    console.error('[vibe-learning-inline] openThreadPreview failed:', err);
    if (state.notePreview?.thread === thread) {
      state.notePreview = { thread, qaId: targetQaId, quote: labelQuote, loading: false, qas: [] };
      render();
    }
    const detail = err?.message ? `（${short(err.message, 36)}）` : '';
    toast('读取追问记录失败' + detail);
  }
}

async function continueThreadFollowup(thread, quote) {
  if (state.caps.updateModelContext) {
    const ctxText =
      `[Vibe Learning 追问上下文 | slug=${state.slug} | thread=${thread}]\n` +
      `学习者正在继续深入「${quote}」这条追问分支，请沿用 slug="${state.slug}" 与 thread="${thread}" 调用 vl_render_card。`;
    if (state.isDemo) {
      toast('预览模式：已将本追问分支附到输入框');
      return;
    }
    try {
      await app.updateModelContext({ content: [{ type: 'text', text: ctxText }] });
      toast('已附到输入框，直接输入你想继续问的内容即可');
      return;
    } catch {
      /* 降级到发消息 */
    }
  }
  if (state.caps.message) {
    if (state.isDemo) {
      toast('预览模式：继续追问该分支');
      return;
    }
    await app.sendMessage({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `[Vibe Learning 追问 | slug=${state.slug} | thread=${thread}] 关于「${quote}」这一支，请再进一步深入讲讲。`,
        },
      ],
    });
  }
}

let lastRefreshAt = 0;
let refreshInFlight = false;

function qaFingerprint(qa, childNotes, retells) {
  return JSON.stringify({
    marks: qa?.marks || [],
    notes: arr(childNotes).map((n) => [n.thread, n.qaId, n.count, n.quote]),
    retells: arr(retells).map((r) => r.qaId),
  });
}

async function refreshQAFromServer({ force = false } = {}) {
  syncCaps();
  if (!state.caps.serverTools || !state.slug || !state.qa?.id) return;
  if (refreshInFlight) return;
  const now = Date.now();
  if (!force && now - lastRefreshAt < 3500) return;
  if (!force && (isLightboxOpen() || !$('vl-selbar')?.hidden)) return;
  const typing = document.activeElement?.id === 'vl-drawer-input';
  if (!force && typing) return;

  refreshInFlight = true;
  lastRefreshAt = now;
  try {
    const before = qaFingerprint(state.qa, state.childNotes, state.retells);
    const res = await app.callServerTool({
      name: 'vl_app_get_qa',
      arguments: { slug: state.slug, qaId: state.qa.id },
    });
    const sc = !res?.isError ? parseToolResult(res) : null;
    if (sc?.qa) {
      const nextNotes = arr(sc.childNotes);
      const nextRetells = arr(sc.retells);
      const after = qaFingerprint(sc.qa, nextNotes, nextRetells);
      state.qa = sc.qa;
      state.childNotes = nextNotes;
      state.retells = nextRetells;
      state.topicTitle = sc.topicTitle || state.topicTitle;
      state.sourceQuestion = sc.sourceQuestion || state.sourceQuestion;
      if (force || after !== before) {
        const draftEl = $('vl-drawer-input');
        const draftVal = draftEl ? draftEl.value : null;
        render();
        if (draftVal != null) {
          const restored = $('vl-drawer-input');
          if (restored) restored.value = draftVal;
        }
      }
    }
  } catch {
    /* 使用工具结果自带数据兜底 */
  } finally {
    refreshInFlight = false;
  }
}

// ---------- 界面渲染 ----------
function renderNotePreviewDrawer() {
  const np = state.notePreview;
  if (!np) return '';
  const bodyHtml = np.loading
    ? '<div class="vl-loading"><span class="vl-dot"></span><span>正在读取追问记录…</span></div>'
    : !np.qas.length
      ? '<p class="vl-empty">这条分支下还没有已保存的追问内容。</p>'
      : np.qas
          .map((item) => {
            const blocksHtml = arr(item.blocks)
              .map((b, bi) =>
                renderBlock(b, bi, {
                  stepPrefix: 'note-' + item.id,
                  stepAt: state.stepAt,
                  allSteps: state.allSteps,
                }),
              )
              .join('');
            return (
              '<div class="vl-note-item" data-note-qa="' +
              esc(item.id) +
              '">' +
              '<h3 class="vl-note-q">' +
              esc(item.q) +
              '</h3>' +
              blocksHtml +
              renderCodeRefs(item.codeRefs) +
              '</div>'
            );
          })
          .join('');

  const canContinue = state.caps.updateModelContext || state.caps.message;
  return (
    '<section class="vl-note-drawer" aria-label="追问详情">' +
    '<div class="vl-note-drawer-head">' +
    '<span class="vl-note-drawer-title">追问自：「' +
    esc(short(np.quote || '选中的片段', 42)) +
    '」</span>' +
    '<div style="display:flex;align-items:center;gap:6px;flex-shrink:0">' +
    (canContinue
      ? '<button type="button" class="btn sm" data-act="continue-thread">继续追问</button>'
      : '') +
    '<button type="button" class="btn sm" data-act="close-note-drawer" aria-label="收起">' +
    ICONS.close +
    '收起</button>' +
    '</div>' +
    '</div>' +
    '<div class="vl-note-drawer-body">' +
    bodyHtml +
    '</div>' +
    '</section>'
  );
}

function renderQAView() {
  const qa = state.qa;
  const isRetell = state.mode === 'retell' || !!qa.retell;
  const blind = state.drawer && state.drawer.kind === 'retell' && !state.drawer.peek;

  const badge = isRetell
    ? '<span class="vl-badge retell">复述对比 · ' + esc(state.topicTitle) + '</span>'
    : '<span class="vl-badge">' + esc(state.topicTitle || 'Vibe Learning') + '</span>';

  if (state.collapsed) {
    return (
      '<div class="vl-shell collapsed">' +
      '<header class="vl-head">' +
      '<div class="vl-head-left">' +
      badge +
      '<span class="vl-collapsed-q" title="' +
      esc(qa.q) +
      '">' +
      esc(qa.q) +
      '</span>' +
      '</div>' +
      '<div class="vl-actions">' +
      '<button type="button" class="btn sm" data-act="toggle-collapse" title="展开学习卡片">' +
      ICONS.expand +
      '展开</button>' +
      '</div>' +
      '</header>' +
      '</div>'
    );
  }

  const actions = [];
  actions.push(
    '<button type="button" class="btn sm ghost" data-act="toggle-collapse" title="折叠成一行">' +
      ICONS.collapse +
      '折叠</button>',
  );
  if (!isRetell && state.caps.message) {
    const on = state.drawer && state.drawer.kind === 'retell';
    actions.push(
      '<button type="button" class="btn sm' +
        (on ? ' on' : '') +
        '" data-act="toggle-retell" title="盖住原回答，用自己的话讲一遍">' +
        ICONS.retell +
        '复述' +
        (state.retells.length ? ' (' + state.retells.length + ')' : '') +
        '</button>',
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
      '<p>原回答与图已盖住，凭记忆用自己的话讲一遍。</p>' +
      '<button type="button" class="btn sm" data-act="peek-retell">偷看原回答</button>' +
      '</div>';
  } else {
    bodyInner =
      '<div class="vl-content" id="vl-answer-body">' +
      arr(qa.blocks)
        .map((b, i) =>
          renderBlock(b, i, {
            stepPrefix: 'main',
            stepAt: state.stepAt,
            allSteps: state.allSteps,
          }),
        )
        .join('') +
      '</div>' +
      renderCodeRefs(qa.codeRefs);
  }

  let childrenHtml = '';
  if (state.childNotes.length) {
    childrenHtml =
      '<div class="vl-children">' +
      state.childNotes
        .map((n) => {
          const on = state.notePreview && state.notePreview.thread === n.thread;
          return (
            '<button type="button" class="vl-chip' +
            (on ? ' on' : '') +
            '" data-thread="' +
            esc(n.thread) +
            '" data-qa-id="' +
            esc(n.qaId || '') +
            '" data-note-quote="' +
            esc(n.quote) +
            '" title="' +
            esc(n.firstQuestion) +
            '">「' +
            esc(short(n.quote, 14)) +
            '」· ' +
            n.count +
            ' 条</button>'
          );
        })
        .join('') +
      '</div>';
  }

  let retellDrawerHtml = '';
  if (state.drawer && state.drawer.kind === 'retell') {
    retellDrawerHtml =
      '<div class="vl-drawer">' +
      '<div class="vl-drawer-head"><span>闭卷复述</span>' +
      '<div style="display:flex;gap:6px">' +
      (state.drawer.peek
        ? '<button type="button" class="btn sm" data-act="hide-retell">重新盖住</button>'
        : '') +
      '<button type="button" class="btn sm" data-act="close-drawer">取消</button>' +
      '</div></div>' +
      '<textarea id="vl-drawer-input" placeholder="用自己的话说清有哪几样东西、怎么连、背后规律是什么…"></textarea>' +
      '<div class="vl-drawer-foot">' +
      '<button type="button" class="btn sm primary" data-act="submit-retell">提交复述</button>' +
      '</div>' +
      '</div>';
  }

  return (
    '<div class="vl-shell">' +
    '<header class="vl-head">' +
    '<div class="vl-head-left">' +
    badge +
    '</div>' +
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
    renderNotePreviewDrawer() +
    retellDrawerHtml +
    '</div>'
  );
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

  root.innerHTML = renderQAView();
  fixDrawings(root);
  applySteps(root, state.stepAt, state.allSteps);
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

  // 1. 选词浮条按钮
  const sb = target.closest('[data-sb]');
  if (sb) {
    const info = selInfo;
    hideSelbar();
    window.getSelection()?.removeAllRanges();
    if (!info || !state.qa) return;
    const act = sb.dataset.sb;
    if (act === 'mark') {
      const full = $('vl-answer-body')?.textContent || '';
      const next = mergeMark(state.qa.marks, info, full);
      persistMarks(next);
    } else if (act === 'unmark') {
      const next = arr(state.qa.marks).filter((_, i) => i !== info.markIndex);
      persistMarks(next);
    } else if (act === 'ask') {
      sendQuickExplain(info);
    } else if (act === 'ctx') {
      attachSnippetToContext(info);
    }
    return;
  }

  // 2. 步进图「看全图」切换
  const allBtn = target.closest('[data-stall]');
  if (allBtn) {
    const key = allBtn.dataset.stall;
    state.allSteps[key] = !state.allSteps[key];
    render();
    return;
  }

  // 3. 步进翻页
  const stBtn = target.closest('[data-stmove], [data-stgo]');
  if (stBtn) {
    const key = stBtn.dataset.stkey;
    const stEl = stBtn.closest('.st');
    const total = Number(stEl?.dataset.stcount || 1);
    const cur = state.stepAt[key] || 0;
    const next =
      stBtn.dataset.stgo != null
        ? Number(stBtn.dataset.stgo)
        : Math.max(0, Math.min(total - 1, cur + Number(stBtn.dataset.stmove)));
    state.stepAt[key] = next;
    state.allSteps[key] = false;
    render();
    return;
  }

  // 4. 源码胶囊点击打开工作区文件
  const codePill = target.closest('[data-open-file]');
  if (codePill) {
    openWorkspaceFile(app, codePill.dataset.openFile, { connected: state.connected, toast });
    return;
  }

  // 5. SVG 内 data-file 节点点击打开源码（划词时不触发）
  const svgFileEl = target.closest('.dw > svg [data-file]');
  if (svgFileEl && window.getSelection()?.isCollapsed !== false) {
    const fp = svgFileEl.getAttribute('data-file');
    if (fp) {
      openWorkspaceFile(app, fp, { connected: state.connected, toast });
      return;
    }
  }

  // 6. 点击放大按钮或 SVG 区域打开放大灯箱（只取 .dw 直接子级图 <svg>，绝不误取按钮图标）
  const zoomBtn = target.closest('[data-zoom-svg]');
  if (zoomBtn) {
    const dw = zoomBtn.closest('.dw');
    const svg = dw?.querySelector(':scope > svg');
    const st = dw?.closest('.st');
    if (svg) openSvgLightbox(svg, { title: dw.dataset.svgTitle || '', showAll: st?.dataset.all === '1' });
    return;
  }
  const dwSvg = target.closest('.dw.zoomable > svg');
  if (dwSvg && shouldTriggerZoom(target)) {
    const dw = dwSvg.closest('.dw');
    const st = dw?.closest('.st');
    openSvgLightbox(dwSvg, { title: dw?.dataset.svgTitle || '', showAll: st?.dataset.all === '1' });
    return;
  }

  // 7. 顶栏与抽屉动作
  const actBtn = target.closest('[data-act]');
  if (actBtn) {
    const act = actBtn.dataset.act;
    if (act === 'toggle-collapse') {
      state.collapsed = !state.collapsed;
      render();
      if (!state.collapsed) refreshQAFromServer();
    } else if (act === 'toggle-retell') {
      state.drawer = state.drawer?.kind === 'retell' ? null : { kind: 'retell', peek: false };
      render();
      refreshQAFromServer();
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
    } else if (act === 'submit-retell') {
      const val = $('vl-drawer-input')?.value || '';
      sendRetell(val);
    } else if (act === 'close-note-drawer') {
      state.notePreview = null;
      render();
    } else if (act === 'continue-thread') {
      if (state.notePreview) {
        continueThreadFollowup(state.notePreview.thread, state.notePreview.quote);
      }
    }
    return;
  }

  // 8. 点击已派生的追问芯片 或 正文里的追问锚点 .cm → 在原卡片底部就地展开追问抽屉（复用 vl_app_get_qa，零 AI 额度）
  const chip = target.closest('.vl-chip[data-thread]');
  if (chip) {
    openThreadPreview(chip.dataset.thread, chip.dataset.qaId || '', chip.dataset.noteQuote || '');
    return;
  }
  const cm = target.closest('#vl-answer-body .cm[data-thread]');
  if (cm && window.getSelection()?.isCollapsed !== false) {
    openThreadPreview(cm.dataset.thread);
    return;
  }

  // 9. 点击已标黄文字弹出取消标黄
  const hl = target.closest('#vl-answer-body .hl');
  if (hl && window.getSelection()?.isCollapsed && state.qa) {
    const i = Number(hl.dataset.m);
    const m = arr(state.qa.marks)[i];
    if (m) {
      showSelbar({ start: m.start, end: m.end, text: m.text, markIndex: i }, hl.getBoundingClientRect());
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
  if (e.key === 'Escape' && isLightboxOpen()) {
    e.preventDefault();
    closeLightbox();
    return;
  }

  const el = e.target;
  if (el instanceof HTMLTextAreaElement && el.id === 'vl-drawer-input') {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      if (state.drawer?.kind === 'retell') sendRetell(el.value);
    } else if (e.key === 'Escape') {
      state.drawer = null;
      render();
    }
    return;
  }

  // 键盘左右键翻主卡片步进图
  if (
    (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
    state.qa &&
    !state.collapsed &&
    !state.drawer &&
    !isLightboxOpen()
  ) {
    const stEl = document.querySelector('#vl-answer-body .st[data-stkey]');
    if (!stEl) return;
    const key = stEl.dataset.stkey;
    if (state.allSteps[key]) return;
    const total = Number(stEl.dataset.stcount || 1);
    const cur = state.stepAt[key] || 0;
    const next = Math.max(0, Math.min(total - 1, cur + (e.key === 'ArrowRight' ? 1 : -1)));
    if (next !== cur) {
      state.stepAt[key] = next;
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
  state.mode = sc.mode === 'retell' ? 'retell' : 'qa';
  state.slug = sc.slug || '';
  state.topicTitle = sc.topicTitle || '';
  state.sourceQuestion = sc.sourceQuestion || '';
  state.qa = sc.qa || null;
  state.childNotes = sc.childNotes || [];
  state.retells = sc.retells || [];
  state.drawer = null;
  state.notePreview = null;
  render();
}

const app = new App({ name: 'Vibe Learning Inline', version: '0.3.0' }, {});

function syncCaps() {
  if (state.isDemo) return;
  try {
    const caps = app.getHostCapabilities?.();
    if (caps && typeof caps === 'object') {
      state.caps = {
        serverTools: !!caps.serverTools,
        message: !!caps.message,
        updateModelContext: !!caps.updateModelContext,
      };
    }
  } catch {
    /* 未连接前忽略 */
  }
}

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
  syncCaps();
  if (result?.isError) {
    state.mode = 'error';
    state.errorText = '生成卡片失败，请再试一次。';
    render();
    return;
  }
  const sc = parseToolResult(result);
  if (sc) {
    hydrateStructured(sc);
    if (state.mode === 'qa' || state.mode === 'retell') {
      refreshQAFromServer({ force: true });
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

// ---------- 独立预览模式（?demo=1，供无头 Chrome 回归测试与样式调优） ----------
function runStandaloneDemo() {
  const qs = new URLSearchParams(location.search);
  const theme = qs.get('theme');
  if (theme === 'dark' || theme === 'light') {
    document.documentElement.dataset.theme = theme;
  }
  state.isDemo = true;
  state.caps = { serverTools: false, message: true, updateModelContext: true };
  state.demoThreads = {
    't-syn-queue': [
      {
        id: 'demo-child-1',
        at: new Date().toISOString(),
        q: '半连接队列满的时候会发生什么？',
        thread: 't-syn-queue',
        anchor: { qa: 'demo1', start: 22, end: 27, text: '半连接队列' },
        blocks: [
          {
            t: 'text',
            md: '服务器收到 SYN 但还没收到第 3 次 ACK 时，连接暂存在 **半连接队列（SYN Queue）**；队列满了，新来的 SYN 会被丢弃或触发 SYN Cookie。',
          },
          {
            t: 'view',
            kind: 'steps',
            title: 'SYN 队列与 Accept 队列交接',
            alt: '连接从半连接队列进入全连接队列的两步过程',
            steps: [
              { say: '收到第 1 次 SYN，放入半连接队列。' },
              { say: '收到第 3 次 ACK，移入全连接队列等待应用 accept。' },
            ],
            svg: `<svg viewBox="0 0 560 180" xmlns="http://www.w3.org/2000/svg">
              <defs><marker id="arr2" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,1 L10,5 L0,9 z" style="fill:var(--accent)"/></marker></defs>
              <g data-step="1">
                <rect x="24" y="40" width="190" height="58" rx="9" style="fill:var(--pending-soft);stroke:var(--pending);stroke-width:1.6"/>
                <text x="119" y="66" text-anchor="middle" font-size="14" font-weight="bold">半连接队列 (SYN)</text>
                <text x="119" y="86" text-anchor="middle" font-size="12" style="fill:var(--ink-2)">等待客户端回 ACK</text>
              </g>
              <g data-say="1"><text x="24" y="132" font-size="13.5">第 1 步：收到 SYN 后先占一个坑位。</text></g>
              <g data-step="2">
                <line x1="220" y1="69" x2="318" y2="69" style="stroke:var(--accent);stroke-width:2" marker-end="url(#arr2)"/>
                <rect x="326" y="40" width="206" height="58" rx="9" style="fill:var(--ok-soft);stroke:var(--ok);stroke-width:1.6"/>
                <text x="429" y="66" text-anchor="middle" font-size="14" font-weight="bold">全连接队列 (Accept)</text>
                <text x="429" y="86" text-anchor="middle" font-size="12" style="fill:var(--ink-2)">已完成三次握手</text>
              </g>
              <g data-say="2"><text x="24" y="156" font-size="13.5">第 2 步：收到 ACK 后转正，等待应用层取走。</text></g>
            </svg>`,
          },
        ],
      },
    ],
  };

  hydrateStructured({
    mode: 'qa',
    slug: 'demo-tcp',
    topicTitle: 'TCP 三次握手',
    qa: {
      id: 'demo1',
      at: new Date().toISOString(),
      q: 'TCP 为什么必须握手三次，两次不行吗？',
      codeRefs: [
        { label: 'tcp_handshake.ts', path: 'd:/vibe-learning/plugin-inline/server/index.mjs', line: 42 },
      ],
      marks: [{ start: 5, end: 9, text: '三次握手' }],
      blocks: [
        {
          t: 'text',
          md: '核心规律：**三次握手**让双方都确认「自己发得出去、对方收得到、对方也能回」，并避免过期的旧连接占满服务器的 **半连接队列**。',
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
          svg: `<svg viewBox="0 0 600 250" xmlns="http://www.w3.org/2000/svg">
            <defs><marker id="arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,1 L10,5 L0,9 z" style="fill:var(--accent)"/></marker></defs>
            <g data-file="d:/vibe-learning/plugin-inline/server/index.mjs">
              <rect x="24" y="16" width="110" height="36" rx="8" style="fill:var(--accent-soft);stroke:var(--accent);stroke-width:1.5"/>
              <text x="79" y="39" text-anchor="middle" font-size="14" font-weight="bold">客户端</text>
            </g>
            <line x1="79" y1="52" x2="79" y2="236" style="stroke:var(--rule);stroke-width:1.5;stroke-dasharray:4 4"/>
            <rect x="210" y="16" width="110" height="36" rx="8" style="fill:var(--accent-soft);stroke:var(--accent);stroke-width:1.5"/>
            <text x="265" y="39" text-anchor="middle" font-size="14" font-weight="bold">服务器</text>
            <line x1="265" y1="52" x2="265" y2="236" style="stroke:var(--rule);stroke-width:1.5;stroke-dasharray:4 4"/>

            <g data-step="1">
              <rect x="115" y="68" width="114" height="24" rx="12" data-step="1-1" style="fill:none;stroke:var(--marker);stroke-width:4"/>
              <line x1="84" y1="80" x2="258" y2="92" style="stroke:var(--accent);stroke-width:2" marker-end="url(#arr)"/>
              <text x="172" y="75" text-anchor="middle" font-size="13">SYN（请求建立连接）</text>
            </g>
            <g data-say="1">
              <text x="345" y="84" font-size="14"><tspan font-weight="bold">第 1 次 SYN</tspan>：客户端敲门，</text>
              <text x="345" y="104" font-size="14">顺便告诉对方初始序号。</text>
            </g>

            <g data-step="2">
              <rect x="112" y="128" width="120" height="24" rx="12" data-step="2-2" style="fill:none;stroke:var(--marker);stroke-width:4"/>
              <line x1="260" y1="142" x2="86" y2="154" style="stroke:var(--ok);stroke-width:2" marker-end="url(#arr)"/>
              <text x="172" y="136" text-anchor="middle" font-size="13">SYN-ACK（同意并确认）</text>
            </g>
            <g data-say="2">
              <text x="345" y="144" font-size="14"><tspan font-weight="bold">第 2 次 SYN-ACK</tspan>：服务器确认</text>
              <text x="345" y="164" font-size="14">「收到你的门铃，我也能回话」。</text>
            </g>

            <g data-step="3">
              <rect x="118" y="188" width="108" height="24" rx="12" data-step="3-3" style="fill:none;stroke:var(--marker);stroke-width:4"/>
              <line x1="84" y1="202" x2="258" y2="214" style="stroke:var(--accent);stroke-width:2" marker-end="url(#arr)"/>
              <text x="172" y="196" text-anchor="middle" font-size="13">ACK（确认收到回复）</text>
            </g>
            <g data-say="3">
              <text x="345" y="204" font-size="14"><tspan font-weight="bold">第 3 次 ACK</tspan>：服务器终于确信</text>
              <text x="345" y="224" font-size="14">「我的回复对方真收到了」。</text>
            </g>
          </svg>`,
        },
      ],
    },
    childNotes: [
      {
        thread: 't-syn-queue',
        qaId: 'demo-child-1',
        quote: '半连接队列',
        start: 54,
        end: 59,
        firstQuestion: '半连接队列满的时候会发生什么？',
        count: 1,
      },
    ],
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
    syncCaps();
    applyTheme(app.getHostContext());
    if (state.mode === 'qa' || state.mode === 'retell') {
      render();
      refreshQAFromServer({ force: true });
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refreshQAFromServer();
    });
    window.addEventListener('focus', () => refreshQAFromServer());
    document.documentElement.addEventListener('pointerenter', () => refreshQAFromServer());
  } catch (err) {
    state.mode = 'error';
    state.errorText = '未能连接到 Antigravity 宿主（' + (err?.message || 'unknown') + '）';
    render();
  }
})();
