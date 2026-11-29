#!/usr/bin/env node
// Vibe Learning Inline MCP Server：
// 专注对话区内联交互式学习卡片（card.html）：
// 步进 SVG / 看全图 / 放大灯箱 / 折叠 / 工作区源码轻联动 / 划词标黄与追问 / 就地追问抽屉 / 闭卷复述纠错。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  registerAppTool,
  registerAppResource,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import {
  parseDataDirFromArgv,
  setDataDir,
  ensureTopic,
  newId,
  writeQA,
  getQAWithMeta,
  updateQAMarks,
  listTopics,
  readTopic,
  listQAs,
  cleanCodeRefs,
} from './storage.mjs';

const cliDataDir = parseDataDirFromArgv(process.argv.slice(2));
if (cliDataDir) setDataDir(cliDataDir);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CARD_URI = 'ui://vibe-learning-inline/card.html';

function readCardHtml() {
  const candidates = [
    process.env.VL_INLINE_CARD_HTML,
    process.env.VL_INLINE_UI_HTML,
    path.join(__dirname, '..', 'ui', 'card.html'),
    path.join(__dirname, '..', 'dist', 'ui', 'card.html'),
  ].filter(Boolean);
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      return fs.readFileSync(file, 'utf8');
    }
  }
  throw new Error('找不到内联卡片 UI 资源 card.html，请先运行 npm run build。');
}

// ---------- 参数校验 Schema ----------
const StepItemSchema = z.object({
  say: z.string().optional().describe('这一页画在图里的那句话（纯文字版）'),
  md: z.string().optional().describe('可选：旧版图上方说明文字'),
});

const BlockSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('text'),
    md: z.string().min(1).describe('简短的 Markdown 说明文字'),
  }),
  z.object({
    t: z.literal('view'),
    kind: z.enum(['draw', 'steps', 'compare', 'formula', 'instance']),
    title: z.string().optional().describe('图标题：一句话说清这张图在看什么'),
    alt: z.string().optional().describe('一句话：画了什么、用了什么比喻'),
    svg: z.string().optional().describe('完整的 <svg viewBox="..."> 字符串（draw 和 steps 必填）'),
    steps: z.array(StepItemSchema).optional().describe('steps 模式下每一步的说明，3 到 7 步'),
    items: z
      .array(z.object({ name: z.string() }))
      .optional()
      .describe('compare 模式下要对比的对象'),
    rows: z
      .array(
        z.union([
          z.object({ aspect: z.string(), values: z.array(z.string()) }),
          z.object({ label: z.string(), value: z.string() }),
        ]),
      )
      .optional()
      .describe('compare 的对比行，或 instance 的键值行'),
    bottom: z.string().optional().describe('compare 底部一句话结论'),
    tex: z.string().optional().describe('formula 的 LaTeX 公式'),
    parts: z
      .array(z.object({ sym: z.string(), means: z.string() }))
      .optional()
      .describe('formula 中每个符号的解释'),
    read: z.string().optional().describe('formula 的大白话读法'),
    lang: z.string().optional().describe('instance 代码语言'),
    code: z.string().optional().describe('instance 代码片段'),
    marks: z
      .array(z.object({ line: z.number().int(), note: z.string() }))
      .optional()
      .describe('instance 要标出的行号和说明'),
  }),
]);

const AnchorSchema = z.object({
  qa: z.string().describe('被选中的原问答 id'),
  start: z.number().int().min(0).describe('选中文字起始偏移'),
  end: z.number().int().min(0).describe('选中文字结束偏移'),
  text: z.string().min(1).describe('选中的原文片段'),
});

const MarkSchema = z.object({
  start: z.number().int().min(0),
  end: z.number().int().min(1),
  text: z.string().min(1),
});

const CodeRefSchema = z.object({
  label: z.string().optional().describe('显示在胶囊里的短标签，例如 authMiddleware.ts'),
  path: z.string().min(1).describe('工作区源码文件的绝对路径'),
  line: z.number().int().min(1).optional().describe('可选：关键代码所在行号'),
});

// App-only 工具统一同时返回 content JSON 与 structuredContent
function appJsonResult(payload) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

// ---------- 初始化 MCP Server ----------
const server = new McpServer(
  { name: 'vibe-learning-inline', version: '0.3.0' },
  { capabilities: { resources: {}, tools: {} } },
);

registerAppResource(
  server,
  'Vibe Learning Card',
  CARD_URI,
  {
    description: '对话区内联交互式学习卡片（步进图/看全图/放大、划词标黄、就地追问抽屉、闭卷复述与源码联动）',
    _meta: { ui: { prefersBorder: false } },
  },
  async () => ({
    contents: [
      {
        uri: CARD_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: readCardHtml(),
        _meta: { ui: { prefersBorder: false } },
      },
    ],
  }),
);

// ---------- 1. 模型可见工具（Model-visible，全部内联渲染，绝不声明 aux_pane / global） ----------

registerAppTool(
  server,
  'vl_render_card',
  {
    title: '渲染交互式学习卡片',
    description:
      '把一次带图的教学回答（draw 静态图 / steps 步进图 / compare 对比表 / formula 公式 / instance 实物）直接内联渲染在对话区，并保存到插件专属数据目录。支持绑定工作区源码 codeRefs 供学习者一键打开对照。',
    inputSchema: z.object({
      slug: z
        .string()
        .optional()
        .describe('已有学习主题的 slug（同一主题接着问时传入，省略则自动新建）'),
      topicTitle: z
        .string()
        .optional()
        .describe('新主题短标题（6 到 20 字），例如「TCP 三次握手」或「登录鉴权流转」'),
      topicScope: z.string().optional().describe('一句话说明这个主题想弄懂什么'),
      topicBrief: z.string().optional().describe('可选：主题核心背景、术语或涉及模块摘要'),
      question: z.string().min(1).describe('学习者这次问的问题'),
      blocks: z.array(BlockSchema).min(1).describe('回答内容块：简短文字块 + 至少一张可视化图块'),
      thread: z
        .string()
        .optional()
        .describe('追问分支 thread id（首次追问可省略，服务端自动生成）'),
      anchor: AnchorSchema.optional().describe('从原回答划选片段发起追问时填入锚点信息'),
      codeRefs: z
        .array(CodeRefSchema)
        .optional()
        .describe('结合当前工作区代码学习时，附上相关源码文件的绝对路径供点击打开'),
    }),
    _meta: { ui: { resourceUri: CARD_URI } },
  },
  async (args) => {
    const topic = ensureTopic({
      slug: args.slug,
      title: args.topicTitle,
      scope: args.topicScope,
      brief: args.topicBrief,
      question: args.question,
    });

    const thread = args.thread || (args.anchor ? newId() : undefined);
    const refs = cleanCodeRefs(args.codeRefs);
    const qa = {
      id: newId(),
      at: new Date().toISOString(),
      q: args.question.trim(),
      ...(thread ? { thread } : {}),
      ...(args.anchor ? { anchor: args.anchor } : {}),
      ...(refs.length ? { codeRefs: refs } : {}),
      blocks: args.blocks,
    };

    writeQA(topic.slug, qa);
    const payload = getQAWithMeta(topic.slug, qa.id);

    const viewKinds = args.blocks
      .filter((b) => b.t === 'view')
      .map((b) => (b.kind === 'steps' ? `steps(${b.steps?.length || 0}步)` : b.kind))
      .join('、');

    return {
      content: [
        {
          type: 'text',
          text: `已在对话区渲染学习卡片并保存。slug=${topic.slug}，qaId=${qa.id}${thread ? `，thread=${thread}` : ''}，主题「${topic.title}」，包含图块：${viewKinds || '无'}。后续追问请沿用 slug="${topic.slug}"。`,
        },
      ],
      structuredContent: {
        mode: 'qa',
        ...payload,
      },
    };
  },
);

registerAppTool(
  server,
  'vl_render_retell',
  {
    title: '渲染复述纠错对比卡片',
    description:
      '学习者闭卷用自己的话复述理解后，把「你讲的模型（标红错处、虚线补漏）」和「改对的模型（标黄改动）」渲染为对话内对比卡片。',
    inputSchema: z.object({
      slug: z.string().min(1).describe('所属学习主题的 slug'),
      sourceQaId: z.string().min(1).describe('被复述的原问答 id'),
      learnerRetell: z.string().min(1).describe('学习者自己复述的原话'),
      blocks: z
        .array(BlockSchema)
        .min(1)
        .describe('评语文字块 + 1 到 2 张 draw SVG 图（你讲的模型 + 改对的模型）'),
      thread: z.string().optional().describe('可选：已有复述分支的 thread id'),
    }),
    _meta: { ui: { resourceUri: CARD_URI } },
  },
  async (args) => {
    const topic = ensureTopic({ slug: args.slug, question: args.learnerRetell });
    const thread = args.thread || newId();
    const qa = {
      id: newId(),
      at: new Date().toISOString(),
      q: args.learnerRetell.trim(),
      thread,
      retell: { qa: args.sourceQaId },
      blocks: args.blocks,
    };

    writeQA(topic.slug, qa);
    const payload = getQAWithMeta(topic.slug, qa.id);

    return {
      content: [
        {
          type: 'text',
          text: `已渲染复述对比卡片并保存。slug=${topic.slug}，qaId=${qa.id}，thread=${thread}，对应原回答 qaId=${args.sourceQaId}。`,
        },
      ],
      structuredContent: {
        mode: 'retell',
        ...payload,
      },
    };
  },
);

// ---------- 2. 仅卡片界面可见工具（仅保留 2 个已放行的基础工具） ----------

registerAppTool(
  server,
  'vl_app_get_qa',
  {
    title: '读取单条问答最新状态',
    description: '拉取指定问答最新的标黄、追问摘要与复述记录；若该问答属于追问分支，同时返回整条分支的完整问答供原卡片抽屉展示',
    inputSchema: z.object({
      slug: z.string().min(1),
      qaId: z.string().min(1),
    }),
    _meta: { ui: { visibility: ['app'] } },
  },
  async ({ slug, qaId }) => {
    const payload = getQAWithMeta(slug, qaId);
    if (!payload) {
      return { isError: true, content: [{ type: 'text', text: `找不到这条问答记录（${slug}/${qaId}）。` }] };
    }
    return appJsonResult(payload);
  },
);

registerAppTool(
  server,
  'vl_app_save_marks',
  {
    title: '保存荧光笔标记',
    description: '在本地 QA 文件中即时持久保存或更新荧光笔标黄',
    inputSchema: z.object({
      slug: z.string().min(1),
      qaId: z.string().min(1),
      marks: z.array(MarkSchema).optional(),
      qmarks: z.array(MarkSchema).optional(),
    }),
    _meta: { ui: { visibility: ['app'] } },
  },
  async ({ slug, qaId, marks, qmarks }) => {
    const qa = updateQAMarks(slug, qaId, { marks, qmarks });
    if (!qa) {
      return { isError: true, content: [{ type: 'text', text: `保存标记失败：找不到该问答（${slug}/${qaId}）。` }] };
    }
    return appJsonResult({ marks: qa.marks || [], qmarks: qa.qmarks || [] });
  },
);

// ---------- 3. 纯文本只读工具（供 AI 核对原回答与底稿） ----------
server.registerTool(
  'vl_read_topic',
  {
    title: '读取学习主题与原回答',
    description:
      '当学习者继续之前的主题、或在卡片里发起追问/复述时，用这个工具读取插件数据目录下的主题底稿、最近问答或指定原问答全文与 SVG，不渲染界面。',
    inputSchema: z.object({
      slug: z.string().optional().describe('主题 slug；不传则列出所有已有学习主题'),
      qaId: z.string().optional().describe('可选：指定某条问答 id，返回它的完整文字、SVG 与源码引用'),
    }),
  },
  async ({ slug, qaId } = {}) => {
    if (!slug) {
      const topics = listTopics();
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ topics: topics.slice(0, 20) }, null, 2),
          },
        ],
      };
    }
    const topic = readTopic(slug);
    if (!topic) {
      return {
        isError: true,
        content: [{ type: 'text', text: `找不到主题 slug="${slug}"` }],
      };
    }
    const all = listQAs(slug);
    if (qaId) {
      const target = all.find((q) => q.id === qaId);
      if (!target) {
        return {
          isError: true,
          content: [{ type: 'text', text: `主题 ${slug} 中找不到 qaId="${qaId}"` }],
        };
      }
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                topic: { slug: topic.slug, title: topic.title, scope: topic.scope, brief: topic.brief },
                qa: target,
              },
              null,
              2,
            ),
          },
        ],
      };
    }
    const recent = all.slice(-8).map((q) => ({
      id: q.id,
      q: q.q,
      thread: q.thread || '',
      anchor: q.anchor || null,
      codeRefs: q.codeRefs || [],
      summary: (q.blocks || [])
        .map((b) =>
          b.t === 'text'
            ? b.md
            : b.t === 'view'
              ? `[${b.kind}${b.title ? '「' + b.title + '」' : ''}${b.alt ? '：' + b.alt : ''}]`
              : '',
        )
        .filter(Boolean)
        .join(' '),
    }));
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            { topic, recentCount: recent.length, totalCount: all.length, recent },
            null,
            2,
          ),
        },
      ],
    };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
