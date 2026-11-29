import { esc, ICONS } from './dom.js';

let activeLightbox = null;

export function isLightboxOpen() {
  return !!activeLightbox;
}

export function closeLightbox() {
  if (!activeLightbox) return;
  activeLightbox.remove();
  activeLightbox = null;
}

export function shouldTriggerZoom(target) {
  const sel = window.getSelection?.();
  if (sel && !sel.isCollapsed) return false;
  if (!(target instanceof Element)) return false;
  if (target.closest('[data-file], .hl, .cm, button, a')) return false;
  return true;
}

export function openSvgLightbox(svgEl, { title = '', showAll = false } = {}) {
  if (!svgEl) return;
  closeLightbox();

  const hasSteps = !!svgEl.querySelector('[data-step], [data-say]');
  const clone = svgEl.cloneNode(true);
  clone.style.maxWidth = '';
  clone.style.cursor = 'default';
  if (!clone.getAttribute('preserveAspectRatio')) {
    clone.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  }

  // 给克隆 SVG 的 id 加独立后缀避免与底图冲突
  const suf = '-lb' + Math.random().toString(36).slice(2, 5);
  const map = {};
  clone.querySelectorAll('[id]').forEach((el) => {
    map[el.id] = el.id + suf;
    el.id = el.id + suf;
  });
  if (Object.keys(map).length) {
    const fix = (v) =>
      v
        .replace(/url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/g, (m, id) =>
          map[id] ? 'url(#' + map[id] + ')' : m,
        )
        .replace(/^#(.+)$/, (m, id) => (map[id] ? '#' + map[id] : m));
    clone.querySelectorAll('*').forEach((el) => {
      for (const a of [...el.attributes]) {
        const v = fix(a.value);
        if (v !== a.value) el.setAttribute(a.name, v);
      }
    });
  }

  const wrap = document.createElement('div');
  wrap.className = 'vl-lightbox';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-modal', 'true');
  wrap.innerHTML =
    '<div class="vl-lightbox-box">' +
    '<div class="vl-lightbox-head">' +
    '<span class="vl-lightbox-title">' +
    esc(title || '大图查看') +
    '</span>' +
    '<div style="display:flex;align-items:center;gap:6px">' +
    (hasSteps
      ? '<button type="button" class="btn sm' +
        (showAll ? ' on' : '') +
        '" data-lb-all="1">' +
        (showAll ? '当前步' : '看全图') +
        '</button>'
      : '') +
    '<button type="button" class="btn sm" data-lb-close="1" aria-label="关闭">' +
    ICONS.close +
    '关闭</button>' +
    '</div>' +
    '</div>' +
    '<div class="vl-lightbox-stage' +
    (showAll ? ' lb-all' : '') +
    '"></div>' +
    '</div>';

  const stage = wrap.querySelector('.vl-lightbox-stage');
  stage.appendChild(clone);

  wrap.addEventListener('click', (e) => {
    const t = e.target;
    if (t === wrap || (t instanceof Element && t.closest('[data-lb-close]'))) {
      closeLightbox();
      return;
    }
    const allBtn = t instanceof Element && t.closest('[data-lb-all]');
    if (allBtn) {
      const next = !stage.classList.contains('lb-all');
      stage.classList.toggle('lb-all', next);
      allBtn.classList.toggle('on', next);
      allBtn.textContent = next ? '当前步' : '看全图';
    }
  });

  document.body.appendChild(wrap);
  activeLightbox = wrap;
}
