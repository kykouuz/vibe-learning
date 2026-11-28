// 本地存储层：完全复用 Vibe Learning 的 ~/.vibe-learning/ 数据目录与 schema.md 格式，
// 让对话内插件与原网页版的数据可以无缝互通。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;
export const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

const DEFAULT_LEARNER =
  '没有特别说明。当他从零学起：讲真概念、真术语，每个术语紧跟一句大白话；图上的字写成完整的话，不用暗号式的缩写。';

export function dataRoot() {
  return (
    process.env.VIBE_LEARNING_HOME ||
    process.env.VISUAL_LEARNING_HOME ||
    path.join(os.homedir(), '.vibe-learning')
  );
}

const str = (v) => typeof v === 'string' && v.trim().length > 0;
const arr = (v) => (Array.isArray(v) ? v : []);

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

function retry(fn, times = 3, ms = 50) {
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

function getLearnerProfile() {
  const p = readJson(path.join(dataRoot(), 'profile.json'));
  return str(p?.learner) ? p.learner.trim() : DEFAULT_LEARNER;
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

export function ensureTopic({ slug, title, scope, brief, starters, question }) {
  const root = dataRoot();
  fs.mkdirSync(root, { recursive: true });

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
    schema: 2,
    slug: finalSlug,
    title: finalTitle,
    scope: str(scope) ? scope.trim().slice(0, 300) : '',
    learner: getLearnerProfile(),
    sources: [],
    brief: str(brief) ? brief.trim().slice(0, 12000) : '',
    starters: arr(starters)
      .map((s) => (typeof s === 'string' ? s.trim().slice(0, 200) : ''))
      .filter(Boolean)
      .slice(0, 4),
    createdAt: new Date().toISOString(),
  };

  const dir = path.join(root, finalSlug);
  writeJson(path.join(dir, 'topic.json'), topic);
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  return topic;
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

export function writeQA(slug, qa) {
  const f = qaFile(slug, qa.id);
  if (!f) throw new Error('无效的项目名或问答 ID');
  writeJson(f, qa);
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

  // 汇总挂在这条问答下面的追问备注（按 thread 去重，取每条分支的第一个问题）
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

  // 汇总复述过这条问答的记录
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
  if (qa.retell?.qa) {
    const src = all.find((x) => x.id === qa.retell.qa);
    sourceQuestion = src?.q || '';
  }

  return {
    slug,
    topicTitle: topic.title || slug,
    qa,
    childNotes,
    retells,
    sourceQuestion,
  };
}

export function updateQAMarks(slug, qaId, { marks, qmarks }) {
  const qa = readQA(slug, qaId);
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
  writeQA(slug, qa);
  return qa;
}

export function toggleKeepModel(slug, qaId, blockIndex) {
  const qa = readQA(slug, qaId);
  if (!qa || !Array.isArray(qa.blocks)) return null;
  const blk = qa.blocks[blockIndex];
  if (!blk || blk.t !== 'view' || blk.kind !== 'draw') return null;
  if (blk.kept) delete blk.kept;
  else blk.kept = new Date().toISOString();
  writeQA(slug, qa);
  return { kept: blk.kept || null, qa };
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
      return {
        slug,
        title: str(topic.title) ? topic.title : slug,
        scope: str(topic.scope) ? topic.scope : '',
        count: asked.length,
        retellCount: retold.size,
        last: last ? last.q : '',
        at: qas[qas.length - 1]?.at || topic.createdAt || '',
      };
    })
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

export function listModels(filterSlug) {
  const slugs = filterSlug && SLUG_RE.test(filterSlug) ? [filterSlug] : listTopicSlugs();
  const out = [];
  for (const slug of slugs) {
    const topic = readTopic(slug) ?? {};
    for (const qa of listQAs(slug)) {
      arr(qa.blocks).forEach((b, i) => {
        if (b?.t !== 'view' || b.kind !== 'draw' || !str(b.kept) || !str(b.svg)) return;
        out.push({
          slug,
          project: str(topic.title) ? topic.title : slug,
          qaId: qa.id,
          thread: qa.thread || '',
          blockIndex: i,
          title: str(b.title) ? b.title : '思维模型',
          alt: str(b.alt) ? b.alt : '',
          svg: b.svg,
          at: b.kept,
        });
      });
    }
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

export function getOverview(slug) {
  const topics = listTopics();
  const models = listModels(slug);
  let activeTopic = null;
  let qas = [];
  if (slug && SLUG_RE.test(slug)) {
    const t = readTopic(slug);
    if (t) {
      activeTopic = { slug: t.slug, title: t.title, scope: t.scope || '' };
      qas = listQAs(slug).map((q) => ({
        id: q.id,
        at: q.at,
        q: q.q,
        thread: q.thread || '',
        anchor: q.anchor || null,
        retell: q.retell || null,
        color: q.color || '',
        markCount: arr(q.marks).length,
        hasSteps: arr(q.blocks).some((b) => b?.t === 'view' && b.kind === 'steps'),
      }));
    }
  }
  return {
    topics: topics.slice(0, 30),
    models: models.slice(0, 20),
    activeTopic,
    qas,
  };
}
