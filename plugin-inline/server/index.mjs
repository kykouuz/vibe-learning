#!/usr/bin/env node
// Vibe Learning Inline MCP Server：
// 把交互式学习卡片（步进 SVG、选词标黄落盘、选词追问、闭卷复述、收藏思维模型、知识地图）
// 直接渲染在 Antigravity 对话区域内，不依赖侧边栏浏览器。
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
  ensureTopic,
  newId,
  writeQA,
  getQAWithMeta,
  updateQAMarks,
  toggleKeepModel,
  getOverview,
  readTopic,
  listQAs,
} from './storage.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_URI = 'ui://vibe-learning-inline/card.html';

// 支持环境变量覆盖 HTML 路径，方便改界面后免重启即时生效
function readCardHtml() {
  const candidates = [
    process.env.VL_INLINE_UI_HTML,
    path.join(__dirname, '..', 'ui', 'card.html'),
    path.join(__dirname, '..', 'ui', 'dist', 'card.html'),
  ].filter(Boolean);
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      return fs.readFileSync(file, 'utf8');
    }
  }
  throw new Error('找不到内联卡片 HTML 文件，请先运行 npm run build。');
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

// ---------- 初始化 MCP Server ----------
const server = new McpServer(
  { name: 'vibe-learning-inline', version: '0.1.0' },
  { capabilities: { resources: {}, tools: {} } },
);

// 注册内联卡片 UI 资源（MCP App 协议）
registerAppResource(
  server,
  'Vibe Learning Card',
  APP_URI,
  {
    description: '对话区内联交互式学习卡片（支持步进 SVG、选词标黄、选词追问、闭卷复述与知识地图）',
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: RESOURCE_MIME_TYPE,
        text: readCardHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
          },
        },
      },
    ],
  }),
);

// ---------- 1. AI 可调用的工具（结果直接内联渲染在对话区） ----------

registerAppTool(
  server,
  'vl_render_card',
  {
    title: '渲染交互式学习卡片',
    description:
      '把一次带图的教学回答（支持静态 SVG 图 draw、一步步翻的边讲边画图 steps、对比表 compare、公式 formula、代码实物 instance）直接渲染为对话区内的交互卡片，并保存到 ~/.vibe-learning/。卡片支持学习者翻页、选词标黄、选词追问和闭卷复述。',
    inputSchema: z.object({
      slug: z
        .string()
        .optional()
        .describe('已有学习项目的 slug（同一主题接着问时传入，省略则自动新建项目）'),
      topicTitle: z
        .string()
        .optional()
        .describe('新主题的短标题（6 到 16 个字），例如「TCP 三次握手」'),
      topicScope: z.string().optional().describe('一句话说明这个主题想弄懂什么'),
      question: z.string().min(1).describe('学习者这次问的问题'),
      blocks: z.array(BlockSchema).min(1).describe('回答内容块：简短文字块 + 至少一张可视化图块'),
      thread: z
        .string()
        .optional()
        .describe('如果是针对某段话的追问分支，传分支 thread id（首次追问可省略，服务端自动生成）'),
      anchor: AnchorSchema.optional().describe('如果学习者是从某条回答中选中一段来追问的，填入锚点信息'),
    }),
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
    },
  },
  async (args) => {
    const topic = ensureTopic({
      slug: args.slug,
      title: args.topicTitle,
      scope: args.topicScope,
      question: args.question,
    });

    const thread = args.thread || (args.anchor ? newId() : undefined);
    const qa = {
      id: newId(),
      at: new Date().toISOString(),
      q: args.question.trim(),
      ...(thread ? { thread } : {}),
      ...(args.anchor ? { anchor: args.anchor } : {}),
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
      '学习者用自己的话复述理解后，把「你讲的模型（标红错处、虚线补漏）」和「改对的模型（标黄改动）」渲染为对话内对比卡片，支持一键收进思维模型库。',
    inputSchema: z.object({
      slug: z.string().min(1).describe('所属学习项目的 slug'),
      sourceQaId: z.string().min(1).describe('被复述的那条原问答 id'),
      learnerRetell: z.string().min(1).describe('学习者自己复述的原话'),
      blocks: z
        .array(BlockSchema)
        .min(1)
        .describe('评语文字块 + 1 到 2 张 draw SVG 图（你讲的模型 + 改对的模型）'),
      thread: z.string().optional().describe('可选：已有复述分支的 thread id'),
    }),
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
    },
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
          text: `已渲染复述对比卡片并保存。slug=${topic.slug}，qaId=${qa.id}，thread=${thread}，对应原回答 qaId=${args.sourceQaId}。学习者可在卡片右上角将改对的图收进思维模型。`,
        },
      ],
      structuredContent: {
        mode: 'retell',
        ...payload,
      },
    };
  },
);

registerAppTool(
  server,
  'vl_render_overview',
  {
    title: '渲染学习地图与思维模型库',
    description:
      '在对话区内渲染当前学习项目的知识探索地图、所有学过的主题，以及收藏的思维模型图集。',
    inputSchema: z.object({
      slug: z.string().optional().describe('可选：指定某个学习项目的 slug 以查看它的知识地图'),
      tab: z
        .enum(['map', 'models', 'topics'])
        .optional()
        .describe('默认打开的标签页：map（当前主题地图）、models（思维模型库）、topics（学过的主题）'),
    }),
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
    },
  },
  async (args) => {
    const overview = getOverview(args.slug);
    const defaultTab = args.tab || (overview.activeTopic ? 'map' : 'topics');
    return {
      content: [
        {
          type: 'text',
          text: `已渲染学习总览卡片（${overview.topics.length} 个主题，${overview.models.length} 个已收藏思维模型${overview.activeTopic ? `，当前主题「${overview.activeTopic.title}」共 ${overview.qas.length} 条记录` : ''}）。`,
        },
      ],
      structuredContent: {
        mode: 'overview',
        tab: defaultTab,
        slug: args.slug || '',
        ...overview,
      },
    };
  },
);

// ---------- 2. 仅卡片界面可调用的工具（对 AI 隐藏） ----------

registerAppTool(
  server,
  'vl_app_get_qa',
  {
    title: '读取单条问答最新状态',
    description: '卡片重新加载时拉取最新的标记、收藏与追问记录',
    inputSchema: z.object({
      slug: z.string().min(1),
      qaId: z.string().min(1),
    }),
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async ({ slug, qaId }) => {
    const payload = getQAWithMeta(slug, qaId);
    if (!payload) {
      return {
        isError: true,
        content: [{ type: 'text', text: '找不到这条问答记录。' }],
      };
    }
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: payload,
    };
  },
);

registerAppTool(
  server,
  'vl_app_save_marks',
  {
    title: '保存荧光笔标记',
    description: '在本地 qa JSON 中持久保存或更新荧光笔标黄',
    inputSchema: z.object({
      slug: z.string().min(1),
      qaId: z.string().min(1),
      marks: z.array(MarkSchema).optional(),
      qmarks: z.array(MarkSchema).optional(),
    }),
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async ({ slug, qaId, marks, qmarks }) => {
    const qa = updateQAMarks(slug, qaId, { marks, qmarks });
    if (!qa) {
      return {
        isError: true,
        content: [{ type: 'text', text: '保存标记失败：找不到该问答。' }],
      };
    }
    return {
      content: [{ type: 'text', text: 'saved' }],
      structuredContent: { marks: qa.marks || [], qmarks: qa.qmarks || [] },
    };
  },
);

registerAppTool(
  server,
  'vl_app_toggle_keep',
  {
    title: '收藏或取消思维模型',
    description: '切换复述卡片中某张图的思维模型收藏状态',
    inputSchema: z.object({
      slug: z.string().min(1),
      qaId: z.string().min(1),
      blockIndex: z.number().int().min(0),
    }),
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async ({ slug, qaId, blockIndex }) => {
    const res = toggleKeepModel(slug, qaId, blockIndex);
    if (!res) {
      return {
        isError: true,
        content: [{ type: 'text', text: '无法切换收藏状态。' }],
      };
    }
    return {
      content: [{ type: 'text', text: res.kept ? 'kept' : 'removed' }],
      structuredContent: { kept: res.kept },
    };
  },
);

registerAppTool(
  server,
  'vl_app_get_overview',
  {
    title: '刷新学习总览',
    description: '在总览卡片中切换主题或刷新思维模型库',
    inputSchema: z.object({
      slug: z.string().optional(),
    }),
    _meta: {
      ui: {
        visibility: ['app'],
      },
    },
  },
  async ({ slug }) => {
    const overview = getOverview(slug);
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: overview,
    };
  },
);

// 额外提供一个只读查询工具给 AI（纯文本，不渲染卡片），方便 AI 在续学旧主题或复述前快速查到原回答和底稿
server.registerTool(
  'vl_read_topic',
  {
    title: '读取学习项目与原回答',
    description:
      '当学习者继续之前的主题、或在卡片里点了「追问 / 复述」时，用这个工具读取 ~/.vibe-learning/<slug>/ 下的主题信息、最近问答或指定的原问答全文与 SVG，不渲染界面。',
    inputSchema: z.object({
      slug: z.string().optional().describe('项目 slug；不传则列出所有已有学习项目'),
      qaId: z.string().optional().describe('可选：指定某条问答 id，返回它的完整文字与图'),
    }),
  },
  async ({ slug, qaId }) => {
    if (!slug) {
      const overview = getOverview();
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ topics: overview.topics.slice(0, 15) }, null, 2),
          },
        ],
      };
    }
    const topic = readTopic(slug);
    if (!topic) {
      return {
        isError: true,
        content: [{ type: 'text', text: `找不到项目 slug="${slug}"` }],
      };
    }
    const all = listQAs(slug);
    if (qaId) {
      const target = all.find((q) => q.id === qaId);
      if (!target) {
        return {
          isError: true,
          content: [{ type: 'text', text: `项目 ${slug} 中找不到 qaId="${qaId}"` }],
        };
      }
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ topic: { slug: topic.slug, title: topic.title, scope: topic.scope, brief: topic.brief }, qa: target }, null, 2),
          },
        ],
      };
    }
    const recent = all.slice(-6).map((q) => ({
      id: q.id,
      q: q.q,
      thread: q.thread || '',
      anchor: q.anchor || null,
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
          text: JSON.stringify({ topic, recentCount: recent.length, totalCount: all.length, recent }, null, 2),
        },
      ],
    };
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
