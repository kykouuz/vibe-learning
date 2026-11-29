import { SVG_NS, arr, plain } from './dom.js';

export function textOffset(root, node, off) {
  const r = document.createRange();
  r.setStart(root, 0);
  r.setEnd(node, off);
  return r.toString().length;
}

export function locateRange(full, m) {
  let a = m.start;
  let b = m.end;
  if (plain(full.slice(a, b)) !== plain(m.text)) {
    a = full.indexOf(m.text);
    if (a < 0) return null;
    b = a + m.text.length;
  }
  return [a, b];
}

export function trimRange(full, start, end) {
  let a = Math.min(start, end);
  let b = Math.max(start, end);
  while (a < b && /\s/.test(full[a])) a++;
  while (b > a && /\s/.test(full[b - 1])) b--;
  return [a, b];
}

export function wrapRange(root, start, end, make) {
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

export function applyMarksAndAnchors(root, qa, childNotes = []) {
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

export function mergeMark(existingMarks, info, fullText) {
  let a = info.start;
  let b = info.end;
  const keep = [];
  for (const m of arr(existingMarks)) {
    if (m.end < a || m.start > b) keep.push(m);
    else {
      a = Math.min(a, m.start);
      b = Math.max(b, m.end);
    }
  }
  return keep
    .concat([{ start: a, end: b, text: (fullText || '').slice(a, b) || info.text }])
    .sort((x, y) => x.start - y.start);
}
