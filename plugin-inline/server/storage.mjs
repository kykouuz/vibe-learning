// 独立本地存储层：写入插件专属数据目录（--data_dir / VL_INLINE_DATA_DIR / ~/.vibe-learning-inline），
// 与原网页版 ~/.vibe-learning/ 彻底隔离。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
export const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

const str = (v) => typeof v === 'string' && v.trim().length > 0;
const arr = (v) => (Array.isArray(v) ? v : []);

let configuredDataDir = '';

export function parseDataDirFromArgv(argv = process.argv.slice(2)) {
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i] || '');
    if (a.startsWith('--data_dir=')) {
      const val = a.slice('--data_dir='.length).trim();
      if (val) return path.resolve(val);
    } else if (a === '--data_dir' && argv[i + 1]) {
      const val = String(argv[i + 1]).trim();
      if (val) return path.resolve(val);
    }
  }
  return '';
}

export function setDataDir(dir) {
  configuredDataDir = str(dir) ? path.resolve(dir.trim()) : '';
}

export function dataRoot() {
  if (configuredDataDir) return configuredDataDir;
  const fromArgv = parseDataDirFromArgv();
  if (fromArgv) {
    configuredDataDir = fromArgv;
    return configuredDataDir;
  }
  if (str(process.env.VL_INLINE_DATA_DIR)) {
    return path.resolve(process.env.VL_INLINE_DATA_DIR.trim());
  }
  return path.join(os.homedir(), '.vibe-learning-inline');
}

export function newId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export function newSlug() {
  const root = dataRoot();
  let slug;
  do {
    slug = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  } while (fs.existsSync(path.join(root, slug)));
  return slug;
}

function retry(fn, times = 4, ms = 50) {
  for (let i = 1; ; i++) {
    try {
      return fn();
    } catch (e) {
      if (i >= times || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    }
  }
}

export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  retry(() => fs.renameSync(tmp, file), 4, 50);
}

export function topicDir(slug) {
  if (!SLUG_RE.test(String(slug ?? ''))) return null;
  return path.join(dataRoot(), slug);
}

export function readTopic(slug) {
  const dir = topicDir(slug);
  if (!dir) return null;
  return readJson(path.join(dir, 'topic.json'));
}

function touchTopicUpdatedAt(slug, iso = new Date().toISOString()) {
  const dir = topicDir(slug);
  if (!dir) return;
  const topic = readTopic(slug);
  if (!topic) return;
  topic.updatedAt = iso;
  writeJson(path.join(dir, 'topic.json'), topic);
}

export function ensureTopic({ slug, title, scope, brief, question }) {
  const root = dataRoot();
  fs.mkdirSync(root, { recursive: true });
  const now = new Date().toISOString();

  if (slug && SLUG_RE.test(slug)) {
    const existing = readTopic(slug);
    if (existing) {
      let dirty = false;
      if (!str(existing.title) && str(title)) {
        existing.title = title.trim().slice(0, 40);
        dirty = true;
      }
      if (!str(existing.scope) && str(scope)) {
        existing.scope = scope.trim().slice(0, 300);
        dirty = true;
      }
      if (!str(existing.brief) && str(brief)) {
        existing.brief = brief.trim().slice(0, 12000);
        dirty = true;
      }
      if (!str(existing.updatedAt)) {
        existing.updatedAt = existing.createdAt || now;
        dirty = true;
      }
      if (dirty) {
        writeJson(path.join(root, slug, 'topic.json'), existing);
      }
      return existing;
    }
  }

  const finalSlug = slug && SLUG_RE.test(slug) ? slug : newSlug();
  const plainQ = String(question || title || '新学习主题').replace(/\s+/g, ' ').trim();
  const finalTitle = str(title)
    ? title.trim().slice(0, 40)
    : plainQ.length > 24
      ? plainQ.slice(0, 24) + '…'
      : plainQ;

  const topic = {
    schema: 3,
    slug: finalSlug,
    title: finalTitle,
    scope: str(scope) ? scope.trim().slice(0, 300) : '',
    brief: str(brief) ? brief.trim().slice(0, 12000) : '',
    createdAt: now,
    updatedAt: now,
  };

  const dir = path.join(root, finalSlug);
  writeJson(path.join(dir, 'topic.json'), topic);
  return topic;
}

export function cleanCodeRefs(codeRefs) {
  return arr(codeRefs)
    .filter((r) => r && str(r.path))
    .map((r) => {
      const p = r.path.trim();
      const fallbackLabel = p.split(/[\\/]/).pop() || p;
      const out = {
        label: str(r.label) ? r.label.trim().slice(0, 80) : fallbackLabel,
        path: p,
      };
      if (Number.isInteger(r.line) && r.line > 0) out.line = r.line;
      return out;
    })
    .slice(0, 12);
}

export function qaFile(slug, qaId) {
  const dir = topicDir(slug);
  if (!dir || !ID_RE.test(String(qaId ?? ''))) return null;
  return path.join(dir, 'data', 'qa', `${qaId}.json`);
}

export function readQA(slug, qaId) {
  const f = qaFile(slug, qaId);
  return f ? readJson(f) : null;
}

export function writeQA(slug, qa, { touchTopic = true } = {}) {
  const f = qaFile(slug, qa.id);
  if (!f) throw new Error('无效的项目名或问答 ID');
  writeJson(f, qa);
  if (touchTopic) touchTopicUpdatedAt(slug, qa.at || new Date().toISOString());
  return qa;
}

export function listQAs(slug) {
  const dir = topicDir(slug);
  if (!dir) return [];
  const qaDir = path.join(dir, 'data', 'qa');
  let names = [];
  try {
    names = fs.readdirSync(qaDir);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith('.json'))
    .map((n) => readJson(path.join(qaDir, n)))
    .filter((q) => q && str(q.id) && str(q.q))
    .sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')));
}

export function getQAWithMeta(slug, qaId) {
  const topic = readTopic(slug);
  const qa = readQA(slug, qaId);
  if (!topic || !qa) return null;
  const all = listQAs(slug);

  const seenThreads = new Set();
  const childNotes = [];
  for (const item of all) {
    if (item.anchor && item.anchor.qa === qaId && str(item.thread) && !seenThreads.has(item.thread)) {
      seenThreads.add(item.thread);
      const count = all.filter((x) => x.thread === item.thread).length;
      childNotes.push({
        thread: item.thread,
        qaId: item.id,
        quote: item.anchor.text || '',
        start: item.anchor.start,
        end: item.anchor.end,
        firstQuestion: item.q,
        count,
        color: item.color || '',
      });
    }
  }
  childNotes.sort((a, b) => (a.start ?? 0) - (b.start ?? 0));

  const retellThreads = new Set();
  const retells = [];
  for (const item of all) {
    if (item.retell && item.retell.qa === qaId && str(item.thread) && !retellThreads.has(item.thread)) {
      retellThreads.add(item.thread);
      retells.push({
        thread: item.thread,
        qaId: item.id,
        at: item.at,
        summary: item.q.slice(0, 80),
      });
    }
  }

  let sourceQuestion = '';
  let sourceQaId = '';
  if (qa.retell?.qa) {
    sourceQaId = qa.retell.qa;
    const src = all.find((x) => x.id === qa.retell.qa);
    sourceQuestion = src?.q || '';
  }

  // 若读取的是追问分支中的某条问答，顺带返回整条分支按时间排好的完整问答，供原卡片底部抽屉就地渲染
  const threadQAs = str(qa.thread) ? all.filter((x) => x.thread === qa.thread) : [];

  return {
    slug,
    topicTitle: topic.title || slug,
    qa,
    childNotes,
    retells,
    sourceQuestion,
    sourceQaId,
    ...(threadQAs.length ? { threadQAs } : {}),
  };
}

export function updateQAMarks(slug, qaId, { marks, qmarks }) {
  const f = qaFile(slug, qaId);
  const qa = f ? readJson(f) : null;
  if (!qa) return null;
  if (Array.isArray(marks)) {
    const cleaned = marks
      .filter((m) => m && Number.isFinite(m.start) && Number.isFinite(m.end) && m.end > m.start && str(m.text))
      .map((m) => ({ start: Math.floor(m.start), end: Math.floor(m.end), text: String(m.text) }))
      .sort((a, b) => a.start - b.start);
    if (cleaned.length) qa.marks = cleaned;
    else delete qa.marks;
  }
  if (Array.isArray(qmarks)) {
    const cleaned = qmarks
      .filter((m) => m && Number.isFinite(m.start) && Number.isFinite(m.end) && m.end > m.start && str(m.text))
      .map((m) => ({ start: Math.floor(m.start), end: Math.floor(m.end), text: String(m.text) }))
      .sort((a, b) => a.start - b.start);
    if (cleaned.length) qa.qmarks = cleaned;
    else delete qa.qmarks;
  }
  writeQA(slug, qa, { touchTopic: false });
  return qa;
}

function listTopicSlugs() {
  const root = dataRoot();
  try {
    return fs
      .readdirSync(root)
      .filter((d) => SLUG_RE.test(d) && fs.existsSync(path.join(root, d, 'topic.json')));
  } catch {
    return [];
  }
}

export function listTopics() {
  const root = dataRoot();
  return listTopicSlugs()
    .map((slug) => {
      const topic = readJson(path.join(root, slug, 'topic.json')) ?? {};
      const qas = listQAs(slug);
      const retold = new Set(qas.filter((q) => q.retell && q.thread).map((q) => q.thread));
      const asked = qas.filter((q) => !retold.has(q.thread) && !q.lesson);
      const last = asked[asked.length - 1];
      const at = qas[qas.length - 1]?.at || topic.updatedAt || topic.createdAt || '';
      return {
        slug,
        title: str(topic.title) ? topic.title : slug,
        scope: str(topic.scope) ? topic.scope : '',
        count: asked.length,
        retellCount: retold.size,
        last: last ? last.q : '',
        at,
        updatedAt: topic.updatedAt || at,
      };
    })
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
}
