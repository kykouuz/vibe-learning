export const SVG_NS = 'http://www.w3.org/2000/svg';

export const $ = (id) => document.getElementById(id);

export const esc = (s) =>
  String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );

export const arr = (v) => (Array.isArray(v) ? v : []);
export const str = (v) => typeof v === 'string' && v.trim().length > 0;
export const plain = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
export const short = (t, n = 40) => {
  const s = plain(t);
  return s.length > n ? s.slice(0, n) + '…' : s;
};

let purifyInited = false;
export function initPurify() {
  if (purifyInited || !window.DOMPurify) return;
  purifyInited = true;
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

export function renderMd(src) {
  initPurify();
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

export function formatTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const diffMin = Math.floor((now.getTime() - d.getTime()) / 60000);
  if (diffMin < 1) return '刚刚';
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const pad = (n) => String(n).padStart(2, '0');
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  return d.getFullYear() === now.getFullYear() ? `${md} ${pad(d.getHours())}:${pad(d.getMinutes())}` : `${d.getFullYear()}/${md}`;
}

export function createToast(elId = 'vl-toast') {
  let timer = 0;
  return (msg) => {
    const el = $(elId);
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(timer);
    timer = setTimeout(() => {
      el.hidden = true;
    }, 2800);
  };
}

export const ICONS = {
  retell:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4.5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7.5L7 21v-3.5H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z"/><path d="M14.9 11.3a2.9 2.9 0 1 1-1-2.4M14.3 7.1l-.4 1.8 1.8.4"/></svg>',
  map:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6.5 9 4l6 2.5L21 4v13.5L15 20l-6-2.5L3 20z"/><path d="M9 4v13.5M15 6.5V20"/></svg>',
  collapse:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg>',
  expand:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
  zoom:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>',
  code:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M9 15l-2-2 2-2M15 11l2 2-2 2"/></svg>',
  close:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  copy:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  back:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>',
  edit:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  trash:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>',
  refresh:
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
  bookmark: (filled) =>
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3.5h10a1 1 0 0 1 1 1V20.5l-6-4-6 4V4.5a1 1 0 0 1 1-1z"' +
    (filled ? ' fill="currentColor"' : '') +
    '/></svg>',
};

// 兼容宿主返回 structuredContent 或仅在 content[0].text 里返回 JSON 两种格式
export function parseToolResult(res) {
  if (!res || typeof res !== 'object') return null;
  if (res.structuredContent && typeof res.structuredContent === 'object') {
    return res.structuredContent;
  }
  const list = Array.isArray(res.content) ? res.content : [];
  for (const item of list) {
    if (item?.type === 'text' && typeof item.text === 'string') {
      const t = item.text.trim();
      if (t.startsWith('{') || t.startsWith('[')) {
        try {
          return JSON.parse(t);
        } catch {
          /* ignore */
        }
      }
    }
  }
  return null;
}

export function extractToolError(res, fallback = '') {
  const list = Array.isArray(res?.content) ? res.content : [];
  const txt = list
    .filter((c) => c?.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text.trim())
    .filter(Boolean)
    .join(' ');
  return txt || fallback;
}
