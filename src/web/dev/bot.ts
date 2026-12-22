import { chars, rand, randi, uid } from '@luoli/ui/util';
import type { ImageInfo, ImagePart, MsgRow, Part, ToolResultInfo } from '../model/types';
import type { NewMessage } from '../model/source';
import type { LiveTask } from '../../server/types';
import { mockLive, mockStatus } from './mock-live';
import { DECIDE_MARKER, watchEventText, watchFailedText } from './mock-monitor';
import { mockServer as server, svgImage } from './mock-server';
import { toolOutput } from '../model/parts';
import { NOW_LONG, nowLongAt } from './now-long';
import { UIDS, U, callPart, imgPart, toolPart, toolSummary } from './seed';
import type { CallSpec } from './seed';
import { sentCall, sentCase } from './seed-files';
import type { SentCaseName } from './seed-files';

/* 模拟 bot 的剧本 */
/** 一次 fetch；wait 是从这一步开始调用起多久结束 */
export interface ScriptFetch {
  url: string;
  ms: number;
  summary: string;
  image?: ImagePart;
  chars?: number;
  wait?: number;
  output?: string;
  /** 工具出错：错误说明（模型看到的第一行） */
  fail?: string;
}
/** 别的工具的一次成功的调用 */
type ScriptCall = CallSpec & { wait?: number };
export interface ScriptStep {
  think?: { ms: number; text: string };
  tools?: (ScriptFetch | ScriptCall)[];
}
/** 这条消息转发自哪里、回复了哪一条（Telegram） */
type MsgMarks = Pick<NonNullable<NewMessage['meta']>, 'forward' | 'replyTo'>;
export interface Script {
  convId?: string;
  msgs?: [number | string, string, MsgMarks?][];
  during?: { at: number; uid: number | string; text: string; trigger?: boolean }[];
  wait?: number;
  retry?: number;
  think?: { ms: number; text: string };
  tool?: ScriptFetch;
  /** 要走好几步的回复（写了它就不看 think、tool）：每一步先想、再同时调这一步的几个工具 */
  steps?: ScriptStep[];
  /** 发送文件（ADR-0024）：调一次 send_file / send_text_file，发出的是哪一种情形（Telegram 里文件发出就删，没有地址）；wait 是调用了多久 */
  files?: { case: SentCaseName; wait?: number };
  text: string;
  usage?: [number, number, number];
  errorAt?: number;
  errorStatus?: number;
  /** 输出到第几个字时流中断，重新生成一次（流中途重试） */
  restreamAt?: number;
  /** 回复每秒出多少个字；不写时按打字的节奏 */
  replyCps?: number;
  /** 任务到点触发的回复：是哪几个任务（开始时带给「此刻」） */
  tasks?: LiveTask[];
  /** 「自行决定」的回复（监听的或定时的）里洛璃回了标记：说完以后什么都没发出，不写进历史（结束事件带 discarded） */
  discard?: boolean;
}

/* 可取消的流程：模拟数据的每一次回复都跑在一个 run 里，切换数据、离线、删会话时整体取消 */
function createRun() {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let dead = false;
  return {
    get dead() {
      return dead;
    },
    sleep(ms: number) {
      return new Promise<void>((res) => {
        if (dead) return;
        const t = setTimeout(() => {
          timers.delete(t);
          if (!dead) res();
        }, ms);
        timers.add(t);
      });
    },
    cancel() {
      dead = true;
      timers.forEach(clearTimeout);
      timers.clear();
    },
  };
}

interface RunState {
  run: ReturnType<typeof createRun>;
  replyId: string;
  phase: string;
  pending: Script | null;
  started: number;
  waitUntil: number;
  text: string;
  parts: Part[];
  /** 每段思考用了多少毫秒 */
  reasoningMs: number[];
  images: Record<string, ImageInfo | null>;
  tools: Record<string, ToolResultInfo>;
  /** 这次回复是哪几个任务到点触发的（等待合并时到点的并进来） */
  tasks: LiveTask[];
}

/* 模拟 bot：一次回复 = 等待合并 →（重试）→ 思考 →（工具）→ 逐字输出 → 结束。
   回复期间又被触发：照「合并回复」，当前回复发出后再回复一次 */
class Bot {
  /** 能收到 Telegram 的消息：启动了 Telegram 前端，而且连得上 */
  get online() {
    return mockStatus.enabled && mockStatus.connected;
  }
  runs = new Map<string, RunState>();

  post(
    convId: string,
    uidv: number | string,
    text: string,
    {
      image = null,
      at,
      forward,
      replyTo,
    }: { trigger?: boolean; image?: ImagePart | null; at?: number } & MsgMarks = {},
  ) {
    if (!server.has(convId)) return null;
    // 写进模拟服务：它像真实的服务那样推 message、conversation 事件，客户端的 sync.ts 放进 db、发总线事件
    return U(convId, uidv, text, at || Date.now(), {
      ...(image ? { image } : {}),
      ...(forward ? { forward } : {}),
      ...(replyTo ? { replyTo } : {}),
    });
  }
  trigger(convId: string, script: Script) {
    if (!this.online) return false;
    const cur = this.runs.get(convId);
    if (!cur) {
      replyFlow(convId, script);
      return true;
    }
    if (cur.phase === 'waiting') {
      cur.waitUntil = Math.min(cur.started + 8000, Date.now() + 2000);
      return true;
    }
    const first = !cur.pending;
    cur.pending = script;
    if (first) mockLive.again(convId);
    return true;
  }
  /**
   * 任务到点（Telegram 会话）：服务先写事件消息、改任务，再把它当作一次触发：空闲时走等待合并，开始时带着是哪几个任务；
   * 正在等待合并就并进这一轮（到点本身不推事件）；正在回复就等这次发完再回复一次（推「又被触发」，补的那次带任务）。
   * Telegram 连不上时只有事件消息，不回复。返回有没有回复。
   * kind：task 定时任务到点（默认）；monitor 监听查到了新的；monitor-failed 监听满 6 小时还查不到（事件正文由 mock-monitor.ts 写）
   * decide：处理方式是「自行决定」的监听任务这次怎么收场（演示用）：silent 洛璃判断不值得说、只回标记，什么都没发出；
   * reply 值得说，照常回复。事件正文、带给「此刻」的任务都按任务的处理方式写，不看这个参数
   */
  dueTasks(
    convId: string,
    ids: number[],
    script: Script,
    kind: 'task' | 'monitor' | 'monitor-failed' = 'task',
    decide?: 'silent' | 'reply',
  ) {
    const live: LiveTask[] = [];
    let silent = false;
    for (const id of ids) {
      const t = server.task(id);
      if (!t) continue;
      const isDecide = kind === 'monitor' && t.monitor?.description.mode === 'decide';
      if (isDecide && decide === 'silent') silent = true;
      const text =
        kind === 'monitor'
          ? watchEventText(
              t.action,
              1,
              isDecide
                ? // 不值得说的演示挑样本里的高温黄色预警，值得说的挑暴雨橙色
                  { decide: true, first: decide === 'silent' ? 2 : 1 }
                : {},
            )
          : kind === 'monitor-failed' && t.monitor?.failing
            ? watchFailedText(t, Date.parse(t.monitor.failing.since), t.monitor.failing.reason)
            : undefined;
      if (!server.fireTask(id, kind, text)) continue;
      live.push({
        id: t.id,
        ref: t.ref,
        action: t.action,
        ...(kind === 'task' ? {} : { event: kind }),
        ...(isDecide ? { decide: true as const } : {}),
      });
    }
    if (!live.length || !this.online) return false;
    // 洛璃照任务说的做：回复里说一遍任务；自行决定、判断不值得说的，只回标记
    const say = (t: LiveTask) =>
      kind === 'monitor'
        ? t.decide
          ? `${t.action}：上海中心气象台刚发布了暴雨橙色预警，未来 3 小时有强降水，路上注意积水～`
          : `${t.action}：上海中心气象台刚发布了大风黄色预警，傍晚起沿海阵风 7～8 级，出门小心～`
        : kind === 'monitor-failed'
          ? `${t.action}，现在已经查不到半天了，可以请人看看服务的配置，或者取消这个任务。`
          : `到点啦～ ${t.action}`;
    script = {
      ...script,
      ...(silent ? { discard: true, text: DECIDE_MARKER } : { text: live.map(say).join('；') }),
    };
    const cur = this.runs.get(convId);
    if (!cur) {
      replyFlow(convId, { ...script, tasks: live });
      return true;
    }
    if (cur.phase === 'waiting') {
      cur.tasks.push(...live);
      return true;
    }
    const first = !cur.pending;
    cur.pending = { ...script, tasks: [...(cur.pending?.tasks ?? []), ...live] };
    if (first) mockLive.again(convId);
    return true;
  }
  abort(convId: string) {
    const st = this.runs.get(convId);
    if (!st) return;
    st.run.cancel();
    this.runs.delete(convId);
    if (server.has(convId) && (st.text || st.parts.length)) {
      const parts = st.parts.slice();
      if (st.text) parts.push({ type: 'text', text: st.text });
      const row = server.addMsg(convId, {
        role: 'assistant',
        parts,
        images: st.images,
        tools: st.tools,
        meta: {
          aborted: true,
          ...(st.reasoningMs.length ? { reasoningMs: st.reasoningMs } : {}),
        },
      });
      server.addCall({
        conversation_id: convId,
        reply_id: row?.id ?? null,
        started_at: new Date(st.started).toISOString(),
        duration_ms: Date.now() - st.started,
        outcome: 'aborted',
        input_tokens: null,
        output_tokens: null,
      });
    }
    mockLive.end(convId, 'aborted');
  }
  abortAll() {
    [...this.runs.keys()].forEach((id) => this.abort(id));
  }
  reset() {
    this.runs.forEach((st) => st.run.cancel());
    this.runs.clear();
  }
  /** 连上、连不上 Telegram。连不上时进行中的回复照样跑完（只是发不到群里），新的触发进不来 */
  setOnline(on: boolean) {
    mockStatus.setConnected(on);
  }
}
export const bot = new Bot();

async function replyFlow(convId: string, script: Script, merged = false) {
  const run = createRun();
  const st: RunState = {
    run,
    replyId: uid('reply'),
    phase: 'waiting',
    pending: null,
    started: Date.now(),
    waitUntil: 0,
    text: '',
    parts: [],
    reasoningMs: [],
    images: {},
    tools: {},
    tasks: [...(script.tasks ?? [])],
  };
  bot.runs.set(convId, st);
  /* 回复中又被触发而再回复一次的（merged），不再等待合并：直接开始 */
  const noWait = merged || script.wait === 0;
  if (!merged) mockLive.wait(convId);
  st.waitUntil = Date.now() + (noWait ? 300 : script.wait || 2400);
  if (!noWait && script.during)
    for (const m of script.during) {
      run.sleep(m.at).then(() => bot.post(convId, m.uid, m.text, { trigger: !!m.trigger }));
    }
  while (Date.now() < st.waitUntil)
    await run.sleep(Math.min(200, Math.max(10, st.waitUntil - Date.now())));

  st.phase = 'request';
  mockLive.start(convId, st.replyId, st.tasks);
  let attempts = 1;
  if (script.retry) {
    await run.sleep(900);
    mockLive.retry(convId, {
      phase: 'request',
      attempt: 1,
      maxRetries: 2,
      statusCode: script.retry,
    });
    await run.sleep(1800);
    attempts++;
  }
  const steps = script.steps ?? [{ think: script.think, tools: script.tool ? [script.tool] : [] }];
  let toolCalls = 0;
  for (const step of steps) {
    if (step.think) await thinkStep(convId, st, step.think);
    if (!step.tools?.length) continue;
    st.phase = 'tool';
    await toolStep(convId, st, step.tools);
    toolCalls += step.tools.length;
    attempts++;
    mockLive.nextStep(convId);
    await run.sleep(700);
  }
  if (script.files) {
    st.phase = 'tool';
    const callId = uid('call');
    const c = sentCase(script.files.case, { gone: true });
    mockLive.toolStart(convId, callId, c.tool, c.input, c.summary);
    await run.sleep(script.files.wait ?? 4200);
    const built = sentCall(callId, c);
    st.parts.push(built.part);
    st.tools[callId] = built.info;
    mockLive.toolEnd(
      convId,
      callId,
      c.ui
        ? {
            ok: true,
            summary: c.summary,
            output: { text: built.resultText, chars: built.info.chars, truncated: false },
          }
        : { ok: false, error: c.error ?? '', summary: c.summary },
    );
    attempts++;
    mockLive.nextStep(convId);
    await run.sleep(700);
  }
  st.phase = 'replying';
  const cs = chars(script.text);
  let i = 0;
  let restreamed = script.restreamAt == null;
  while (i < cs.length) {
    if (script.errorAt != null && i >= script.errorAt)
      return failFlow(convId, st, script, attempts);
    if (!restreamed && i >= script.restreamAt!) {
      /* 流中途出错：重试，这一步已输出的内容作废，从头再来 */
      restreamed = true;
      await run.sleep(500);
      mockLive.retry(convId, { phase: 'stream', attempt: 1, maxRetries: 2 });
      mockLive.resetStep(convId, st.parts.length);
      st.text = '';
      i = 0;
      attempts++;
      await run.sleep(1200);
      continue;
    }
    const cps = script.replyCps;
    const n = cps ? Math.round(cps / 20) || 1 : randi(1, 3);
    const chunk = cs.slice(i, i + n).join('');
    i += n;
    st.text += chunk;
    mockLive.text(convId, chunk);
    await run.sleep(cps ? (n * 1000) / cps : randi(45, 90));
  }
  const inp = script.usage ? script.usage[0] : randi(1600, 4200);
  const usage = script.usage
    ? { input: script.usage[0], cache: script.usage[1], output: script.usage[2] }
    : {
        input: inp,
        cache: Math.floor((inp * rand(0.3, 0.8)) / 128) * 128,
        output: Math.round(cs.length * 1.3) + randi(4, 20),
      };
  bot.runs.delete(convId);
  /* 回了标记（自行决定）：什么都没发出，助手消息不写进历史；模型调用表照常记一行，回复算正常完成 */
  const row =
    server.has(convId) && !script.discard
      ? server.addMsg(convId, {
          id: st.replyId,
          role: 'assistant',
          parts: [...st.parts, { type: 'text', text: st.text }],
          images: st.images,
          tools: st.tools,
          meta: {
            usage: { input: usage.input, cacheRead: usage.cache, output: usage.output },
            ...(st.reasoningMs.length ? { reasoningMs: st.reasoningMs } : {}),
          },
        })
      : null;
  if (row || (script.discard && server.has(convId)))
    server.addCall({
      conversation_id: convId,
      reply_id: row?.id ?? null,
      started_at: new Date(st.started).toISOString(),
      duration_ms: Date.now() - st.started,
      first_output_ms: 900,
      attempts,
      outcome: 'completed',
      finish_reason: 'stop',
      input_tokens: usage.input,
      cache_read_tokens: usage.cache,
      output_tokens: usage.output,
      steps: attempts,
      tool_calls: toolCalls + (script.files ? 1 : 0),
    });
  mockLive.lastReply = row ? { conversationId: convId, at: row.createdAt } : mockLive.lastReply;
  mockLive.end(convId, 'completed', {
    usage: { input: usage.input, cacheRead: usage.cache, output: usage.output },
    ...(script.discard ? { discarded: true } : {}),
  });
  if (st.pending) {
    const next = st.pending;
    setTimeout(() => {
      if (bot.online && server.has(convId) && !bot.runs.has(convId)) replyFlow(convId, next, true);
    }, 500);
  }
}

/* 思考分很多次到（「此刻」里逐段接在下面） */
async function thinkStep(convId: string, st: RunState, think: { ms: number; text: string }) {
  st.phase = 'thinking';
  const part = mockLive.reasoningStart(convId);
  const cs = chars(think.text);
  const pieces = Math.max(4, Math.round(think.ms / 50)); // 核心服务约 50 毫秒合成一个
  const upTo = (k: number) => Math.round((cs.length * k) / pieces);
  for (let k = 0; k < pieces; k++) {
    await st.run.sleep(think.ms / pieces);
    const piece = cs.slice(upTo(k), upTo(k + 1)).join('');
    if (piece) mockLive.reasoningDelta(convId, part, piece);
  }
  st.parts.push({ type: 'reasoning', text: think.text });
  st.reasoningMs.push(think.ms);
  mockLive.reasoningEnd(convId, part);
}

/* 一步里的几个工具同时开始，按各自的 wait 先后结束 */
async function toolStep(convId: string, st: RunState, tools: (ScriptFetch | ScriptCall)[]) {
  const calls = tools.map((t) => {
    const callId = uid('call');
    if ('url' in t) mockLive.toolStart(convId, callId, 'fetch', { url: t.url }, t.url);
    else mockLive.toolStart(convId, callId, t.name, t.input, t.summary);
    return { callId, t, wait: t.wait || 1500, slot: st.parts.length };
  });
  let passed = 0;
  for (const c of [...calls].sort((a, b) => a.wait - b.wait)) {
    await st.run.sleep(c.wait - passed);
    passed = c.wait;
    const { callId, t } = c;
    if (!('url' in t)) {
      const built = callPart(callId, { ...t, ms: c.wait });
      st.parts.push(built.part);
      st.tools[callId] = built.info;
      mockLive.toolEnd(convId, callId, {
        ok: true,
        summary: t.summary,
        output: { text: t.output, chars: built.info.chars, truncated: built.info.truncated },
      });
      continue;
    }
    const built = toolPart(callId, {
      url: t.url,
      summary: t.summary,
      ms: c.wait,
      chars: t.chars,
      image: t.image,
      output: t.output,
      ok: !t.fail,
    });
    st.parts.push(built.part);
    Object.assign(st.images, built.images);
    Object.assign(st.tools, built.tools);
    const info = built.tools[callId]!;
    mockLive.toolEnd(
      convId,
      callId,
      t.fail
        ? { ok: false, error: t.fail, summary: t.url }
        : {
            ok: true,
            images: t.image ? [svgImage(t.image)] : undefined,
            summary: toolSummary(t),
            output: {
              text: toolOutput((built.part as { output?: unknown }).output).text,
              chars: info.chars,
              truncated: info.truncated,
            },
          },
    );
  }
}

function failFlow(convId: string, st: RunState, script: Script, attempts: number) {
  bot.runs.delete(convId);
  let row: MsgRow | null = null;
  const status = script.errorStatus || 429;
  if (server.has(convId)) {
    const parts = st.parts.slice();
    if (st.text) parts.push({ type: 'text', text: st.text });
    if (parts.length)
      row = server.addMsg(convId, {
        id: st.replyId,
        role: 'assistant',
        parts,
        images: st.images,
        tools: st.tools,
        meta: {
          failed: true,
          ...(st.reasoningMs.length ? { reasoningMs: st.reasoningMs } : {}),
        },
      });
    server.addCall({
      conversation_id: convId,
      reply_id: row ? row.id : null,
      started_at: new Date(st.started).toISOString(),
      duration_ms: Date.now() - st.started,
      attempts: attempts + 2,
      outcome: 'failed',
      error: 'APICallError ' + status,
    });
  }
  mockLive.end(convId, 'failed', { error: `请求失败（${status}）`, statusCode: status });
  if (st.pending) {
    const next = st.pending;
    setTimeout(() => {
      if (bot.online && server.has(convId) && !bot.runs.has(convId)) replyFlow(convId, next, true);
    }, 900);
  }
}

/* --- 演示用的剧本 --- */
export const SCRIPTS: Record<'trigger' | 'tool' | 'error' | 'retry' | 'due', Script[]> = {
  trigger: [
    {
      msgs: [[1002, '@洛璃 下周读书会读什么好呀？想要轻松一点的']],
      during: [{ at: 1100, uid: 1003, text: '我投“小王子”一票' }],
      think: {
        ms: 2600,
        text: '小雨想要轻松一点的书，阿澈投了《小王子》。《小王子》一百来页，适合一周读完，可以顺着阿澈的提议，再约一下时间。',
      },
      text: '@小雨 我也投《小王子》！一百来页，一个周末就能读完，聊起来话题也多～ 周六下午 3 点见？',
      usage: [1798, 768, 75],
    },
    {
      msgs: [[1001, '洛璃 第 6 章讲了什么？我还没看到，别剧透太多']],
      during: [{ at: 900, uid: 1004, text: '只说开头就好哈哈' }],
      think: { ms: 2000, text: '小明还没读到第 6 章，只要开头、不剧透。书虫也这么说。' },
      text: '只说开头：查理的进步报告越写越长，字也越来越工整了～ 后面的留给你自己读，不剧透！',
      usage: [2104, 1536, 64],
    },
    {
      msgs: [[1004, 'nori 推荐一本适合冬天读的书']],
      think: { ms: 1800, text: '冬天、温暖、篇幅适中。' },
      text: '冬天适合读《雪国》，第一句就是“穿过县界长长的隧道，便是雪国”，读的时候配一杯热可可刚刚好～',
      usage: [1922, 1024, 70],
    },
  ],
  tool: [
    {
      convId: 'c-star',
      msgs: [[2001, '洛璃 看看这个 https://example.com/m42 讲的是哪个星云']],
      think: { ms: 1400, text: '老周发了一个链接，先读一下页面内容。' },
      tool: {
        url: 'example.com/m42',
        ms: 820,
        summary: '猎户座大星云 M42 的介绍页，附一张照片',
        image: imgPart(330, 200, 'm42.jpg'),
        output:
          '# 猎户座大星云（M42）\n\n猎户座大星云是位于猎户座腰带以南的一片发射星云，距离地球约 1344 光年，直径约 24 光年，视星等 4.0，在远离城市灯光的地方肉眼就能看到一团模糊的光斑。\n\n## 它是什么\n\nM42 是离我们最近的大质量恒星形成区之一。星云中心的猎户座四边形天体（Trapezium）是几颗年轻而炽热的恒星，它们发出的紫外线让周围的氢气发光，照片里常见的粉红色就来自氢的 H-α 谱线。\n\n## 怎么找\n\n冬季夜晚先找到猎户座腰带的三颗星，往下看“佩剑”的位置，中间那一颗看上去发毛的“星”就是 M42。用 7×50 双筒望远镜能看出云气的形状，口径 80 毫米以上的望远镜可以分辨出四边形的四颗星。\n\n## 拍摄\n\n星云中心很亮、外围很暗，建议用长短两组曝光叠加，避免核心过曝。',
      },
      text: '是猎户座大星云 M42！离我们大约 1344 光年，冬天顺着猎户座腰带往下看就能找到～ 照片里粉色的那团就是它',
      usage: [4212, 2304, 88],
    },
    {
      convId: 'c-book',
      msgs: [[1003, '@洛璃 帮我看看 https://book.example.com/fox 这本怎么样']],
      think: { ms: 1200, text: '阿澈发了书的链接，先读一下。' },
      tool: {
        url: 'book.example.com/fox',
        ms: 640,
        summary: '《小王子》新译本的详情页，带一张封面',
        image: imgPart(205, 45, '封面.jpg'),
        output:
          '《小王子》（新译本）\n作者：安托万·德·圣-埃克苏佩里\n出版时间：2026 年 8 月　页数：136　定价：32.00 元　装帧：平装\n评分：9.1（4,218 人评价）\n\n内容简介：飞行员因故障迫降在撒哈拉沙漠，遇见了来自 B612 小行星的小王子。小王子讲起他的玫瑰、他游历过的几颗星球，以及在地球上遇到的狐狸。新译本重新校订了全文，并收录作者手绘插图 47 幅，其中 20 幅为首次随中文版出版。\n\n编辑推荐：适合一周读完的经典，读书会常选书目。\n\n短评：\n“狐狸那一章每次读都有不一样的感受。”\n“封面的星空蓝很好看，纸张手感不错。”\n“译文更口语一些，给小朋友读很顺。”',
      },
      text: '是新译本，评分 9.1，封面是星空蓝的，好看！详情在 https://book.example.com/fox ，纸质书 32 块，比图书馆的版本多了 20 幅插图～',
      usage: [3880, 2048, 71],
    },
    {
      convId: 'c-star',
      msgs: [[2002, '洛璃 这个链接帮我看一下 https://example.com/gone']],
      think: { ms: 1100, text: '小星发了一个链接，先读一下。' },
      tool: {
        url: 'example.com/gone',
        ms: 600,
        summary: '',
        wait: 1200,
        fail: '抓取失败：HTTP 404',
      },
      text: '这个链接打不开呢，网站返回了 404，可能页面已经被删掉了～ 换个链接再发给我试试？',
      usage: [2650, 1536, 60],
    },
  ],
  error: [
    {
      convId: 'c-ball',
      msgs: [[3002, 'nori 周六会下雨吗，要不要改到室内']],
      think: { ms: 1500, text: '胖虎问周六的天气。' },
      text: '我看看哦，周六上午有小雨，下午转阴，建议',
      errorAt: 14,
      errorStatus: 429,
    },
  ],
  /* 任务到点触发的回复：没有人说话，洛璃照任务说的做 */
  due: [
    {
      wait: 1500,
      think: { ms: 1400, text: '任务到点了，按任务里写的提醒大家。' },
      text: '到点啦～ 提醒一下：周六下午 3 点在咖啡馆聚会，别迟到哦！',
      usage: [1688, 1024, 52],
    },
    {
      wait: 1500,
      think: { ms: 1200, text: '到了说天气的时间，简单说两句。' },
      text: '早上好！今天多云，最高 9 度，出门记得围巾～ 晚上 9 点的空间站过境也别错过。',
      usage: [1742, 1024, 63],
    },
  ],
  retry: [
    {
      convId: 'c-dm',
      msgs: [[1002, '洛璃 明早 7 点叫我起床可以吗']],
      wait: 1200,
      retry: 429,
      think: { ms: 1300, text: '小雨想让我叫她起床，我做不到主动发消息，要说清楚。' },
      text: '我还不能主动发消息呢……不过可以提醒你：今晚早点睡，定好 7 点的闹钟，明早见～',
      usage: [1320, 768, 52],
    },
    {
      convId: 'c-dm',
      msgs: [[1002, '洛璃 晚上吃什么好呢，纠结']],
      wait: 1200,
      think: { ms: 1200, text: '小雨在纠结晚饭，给一个轻松的建议。' },
      text: '天冷了，来一碗热乎乎的面吧～ 加个蛋，再配点青菜，简单又舒服。',
      restreamAt: 12,
      usage: [1410, 768, 48],
    },
  ],
};
/* 转发与回复：「转发与回复」群里被转发、被回复的消息把洛璃叫来（「此刻」里看这几行名字后面的标记） */
const FORWARD_SCRIPTS: Script[] = [
  {
    convId: 'c-fwd',
    msgs: [
      [
        1003,
        '洛璃 这篇预报靠谱吗',
        {
          forward: {
            name: '星空观测站官方频道：每日天象预报与观测指南',
            type: 'channel',
            createdAt: new Date(Date.now() - 2 * 3600e3).toISOString(),
          },
        },
      ],
      [
        1002,
        '@洛璃 就是上面这个',
        { replyTo: { name: '阿澈', uid: UIDS[1003], text: '洛璃 这篇预报靠谱吗' } },
      ],
    ],
    think: { ms: 1500, text: '阿澈转发了频道的预报，小雨在回复他，问靠不靠谱。' },
    text: '这个频道的预报一般挺准的～ 不过云量要以当晚为准，出门前再看一眼最新的卫星云图。',
    usage: [2400, 1536, 66],
  },
  {
    convId: 'c-fwd',
    msgs: [
      [
        1001,
        '@洛璃 这本有纸质版吗',
        {
          replyTo: {
            name: '洛璃',
            assistant: true,
            text: '那试试《献给阿尔吉侬的花束》？不到 300 页，读完后劲很大，聊起来能聊一整晚～',
          },
          forward: {
            name: '摄影小组',
            type: 'group',
            createdAt: new Date(Date.now() - 86400e3).toISOString(),
          },
        },
      ],
    ],
    think: { ms: 1200, text: '小明回复了我上一条，问纸质版。' },
    text: '有的，主流书店和网店都能买到纸质版，旧版和新译本都有～',
    usage: [2100, 1536, 52],
  },
];
/* 发送文件：「发送文件（群）」群里有人要文件，洛璃调一次发送文件的工具（「此刻」里先是调用中、四五秒后完成，工具那一行显示文件名），
   发完在群里说一句；文件发出就删，会话的时间线里画成「未保存」的卡片 */
const FILES_SCRIPTS: Script[] = [
  {
    convId: 'c-files-tg',
    msgs: [[1001, '洛璃 把露营的照片发群里']],
    think: { ms: 1400, text: '小明要露营的照片，用发送文件的工具发出去。' },
    files: { case: 'album', wait: 4600 },
    text: '发出去了，一共 5 个文件，其中有一段日落的视频～',
    usage: [2600, 1536, 70],
  },
  {
    convId: 'c-files-tg',
    msgs: [[1002, '洛璃 把方案写成文件发出来']],
    think: { ms: 1200, text: '小雨要方案，写成两个文本文件发出去。' },
    files: { case: 'texts', wait: 3600 },
    text: '方案和数据都发在群里了，有要改的地方告诉我～',
    usage: [2200, 1536, 58],
  },
];
export const nowLongScript = (cps?: number) => (cps ? nowLongAt(cps) : NOW_LONG);
let filesIdx = 0;
export const nextFilesScript = () => FILES_SCRIPTS[filesIdx++ % FILES_SCRIPTS.length];
let forwardIdx = 0;
export const nextForwardScript = () => FORWARD_SCRIPTS[forwardIdx++ % FORWARD_SCRIPTS.length];
export const PLAIN: Record<string, [number, string, boolean?][]> = {
  'c-book': [
    [1001, '刚看完第 7 章，信息量好大'],
    [1002, '有人要一起去图书馆吗'],
    [1004, '周六我可能晚到半小时'],
    [1003, '哈哈哈哈哈哈'],
  ],
  'c-star': [
    [2001, '晚上 9 点有空间站过境，记得抬头'],
    [2002, '今晚的月亮', true],
    [1002, '降温了，观测记得穿厚点'],
  ],
  'c-ball': [
    [3001, '球馆周六只剩 2 号场了'],
    [3002, '我的护膝丢了，谁有多的'],
    [1003, '收到'],
  ],
};
const scriptIdx = { trigger: 0, tool: 0, error: 0, retry: 0, due: 0 };
export const nextScript = (kind: keyof typeof scriptIdx) => {
  const list = SCRIPTS[kind];
  return list[scriptIdx[kind]++ % list.length];
};
