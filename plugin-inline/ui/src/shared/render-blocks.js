import { esc, arr, str, initPurify, renderMd, ICONS } from './dom.js';

let idSeq = 0;

export function drawSvgHtml(svgSrc, { zoomable = true, title = '' } = {}) {
  initPurify();
  const src = String(svgSrc || '');
  if (!window.DOMPurify || !/^\s*<svg[\s>]/i.test(src)) return '';
  const clean = window.DOMPurify.sanitize(src, {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_ATTR: ['data-step', 'data-say', 'data-file'],
    FORBID_TAGS: ['style', 'image', 'foreignObject', 'a', 'script'],
  });
  const zoomBtn = zoomable
    ? '<button type="button" class="dw-zoom-btn" data-zoom-svg="1" title="放大查看" aria-label="放大查看">' +
      ICONS.zoom +
      '</button>'
    : '';
  return (
    '<div class="dw' +
    (zoomable ? ' zoomable' : '') +
    '" data-svg-title="' +
    esc(title) +
    '">' +
    clean +
    zoomBtn +
    '</div>'
  );
}

export function fixDrawings(root) {
  if (!root) return;
  root.querySelectorAll('.dw > svg').forEach((svg) => {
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

export function renderSteps(v, stepKey, { stepAt, allSteps, zoomable = true }) {
  const ss = arr(v.steps).filter((x) => x && (str(x.say) || str(x.md))).slice(0, 16);
  if (!ss.length) return drawSvgHtml(v.svg, { zoomable, title: v.title || '' });
  const cur = Math.max(0, Math.min(ss.length - 1, stepAt[stepKey] || 0));
  stepAt[stepKey] = cur;
  const isAll = !!allSteps[stepKey];
  const hasMd = ss.some((x) => str(x.md));
  const cap = !isAll && hasMd && ss[cur]?.md ? '<div class="md st-cap">' + renderMd(ss[cur].md) + '</div>' : '';
  const dots = ss
    .map(
      (_, i) =>
        '<button type="button" class="st-dot' +
        (i === cur && !isAll ? ' on' : '') +
        '" data-stkey="' +
        esc(stepKey) +
        '" data-stgo="' +
        i +
        '"' +
        (isAll ? ' disabled' : '') +
        ' aria-label="第 ' +
        (i + 1) +
        ' 步"></button>',
    )
    .join('');

  return (
    '<div class="st" data-stkey="' +
    esc(stepKey) +
    '" data-stcount="' +
    ss.length +
    '"' +
    (isAll ? ' data-all="1"' : '') +
    '>' +
    cap +
    '<div class="st-pic">' +
    drawSvgHtml(v.svg, { zoomable, title: v.title || '' }) +
    '</div>' +
    '<div class="st-bar">' +
    '<button type="button" class="btn sm" data-stkey="' +
    esc(stepKey) +
    '" data-stmove="-1"' +
    (isAll || cur === 0 ? ' disabled' : '') +
    '>上一步</button>' +
    '<span class="st-dots">' +
    dots +
    '</span>' +
    '<span class="st-counter">' +
    (isAll ? '全图' : cur + 1 + '/' + ss.length) +
    '</span>' +
    '<button type="button" class="btn sm primary" data-stkey="' +
    esc(stepKey) +
    '" data-stmove="1"' +
    (isAll || cur === ss.length - 1 ? ' disabled' : '') +
    '>下一步</button>' +
    '<button type="button" class="btn sm' +
    (isAll ? ' on' : '') +
    '" data-stall="' +
    esc(stepKey) +
    '">' +
    (isAll ? '单步翻页' : '看全图') +
    '</button>' +
    '</div></div>'
  );
}

export function applySteps(root, stepAt, allSteps) {
  if (!root) return;
  root.querySelectorAll('.st[data-stkey]').forEach((st) => {
    const key = st.dataset.stkey;
    const total = Number(st.dataset.stcount || 1);
    const k = Math.max(0, Math.min(total - 1, stepAt[key] || 0));
    const isAll = !!allSteps[key];
    if (isAll) st.setAttribute('data-all', '1');
    else st.removeAttribute('data-all');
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

export function renderCompare(v) {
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

export function renderFormula(v) {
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

export function renderInstance(v) {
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

export function renderBlock(
  b,
  idx,
  {
    stepPrefix = 'main',
    stepAt = {},
    allSteps = {},
    zoomable = true,
  } = {},
) {
  if (!b) return '';
  if (b.t === 'text') return '<div class="md a-text">' + renderMd(b.md) + '</div>';
  if (b.t !== 'view') return '';
  const stepKey = `${stepPrefix}:${idx}`;
  let inner = '';
  if (b.kind === 'draw') inner = drawSvgHtml(b.svg, { zoomable, title: b.title || '' });
  else if (b.kind === 'steps') inner = renderSteps(b, stepKey, { stepAt, allSteps, zoomable });
  else if (b.kind === 'compare') inner = renderCompare(b);
  else if (b.kind === 'formula') inner = renderFormula(b);
  else if (b.kind === 'instance') inner = renderInstance(b);
  if (!inner) return '';

  const head = b.title
    ? '<div class="vt-row"><figcaption class="vt">' + esc(b.title) + '</figcaption></div>'
    : '';

  return (
    '<figure class="view-fig" aria-label="' +
    esc(b.alt || b.title || b.kind) +
    '">' +
    head +
    inner +
    '</figure>'
  );
}

export function renderCodeRefs(codeRefs) {
  const list = arr(codeRefs).filter((r) => r && str(r.path));
  if (!list.length) return '';
  return (
    '<div class="vl-code-refs">' +
    list
      .map((r) => {
        const label = r.label || r.path.split(/[\\/]/).pop() || r.path;
        const suffix = Number.isInteger(r.line) && r.line > 0 ? ':' + r.line : '';
        return (
          '<button type="button" class="vl-code-pill" data-open-file="' +
          esc(r.path) +
          '"' +
          (r.line ? ' data-open-line="' + r.line + '"' : '') +
          ' title="打开源码：' +
          esc(r.path + suffix) +
          '">' +
          ICONS.code +
          '<span>' +
          esc(label + suffix) +
          '</span></button>'
        );
      })
      .join('') +
    '</div>'
  );
}
