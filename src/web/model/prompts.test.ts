import { beforeEach, describe, expect, it } from 'vitest';
import type { PromptItem } from '../../server/types';
import { ApiError } from './api';
import type { Api } from './api';
import { draftCount, draftTotal } from './drafts';
import { link } from './link';
import { MAX_PROMPT_BODY } from './prompts-rules';
import {
  applyPromptEvent,
  dropPromptDraft,
  focusPrompt,
  loadPrompts,
  prompts,
  savePromptDraft,
  setPromptDraft,
  textOf,
} from './prompts';
import { setSource } from './source';
import type { DataSource } from './source';
import { bindApi } from './sync';

/* 提示词的数据层：读、事件按 id 换、草稿怎么记、保存送什么、成败以后草稿怎么样、别处保存了同一份草稿不动。
   数据源与接口换成假的，结果由测试里的 deferred 控制 */

const prompt = (id: string, text: string, required: string[] = [], optional: string[] = []) =>
  ({
    id,
    file: `prompts/${id}.md`,
    text,
    variables: { required, optional },
    modified: false,
    restorable: true,
  }) as PromptItem;
const fixtures = (): PromptItem[] => [
  prompt('persona', '你是洛璃。'),
  prompt('cleared', '已清空 {{time}}', ['time']),
  prompt('summary', '摘要 {{scope}}', ['scope'], ['maxChars']),
];

interface SaveCall {
  id: string;
  text: string;
  ok(item: PromptItem): void;
  fail(e: unknown): void;
}
let saves: SaveCall[] = [];
let fetched: Array<{ ok(items: PromptItem[]): void; fail(e: unknown): void }> = [];
const source = {
  kind: 'mock',
  savePrompt: (id: string, text: string) =>
    new Promise<PromptItem>((ok, fail) => saves.push({ id, text, ok, fail })),
} as unknown as DataSource;
const api = {
  prompts: () =>
    new Promise<{ prompts: PromptItem[] }>((res, rej) =>
      fetched.push({ ok: (prompts) => res({ prompts }), fail: rej }),
    ),
} as unknown as Api;
const tick = () => new Promise<void>((res) => setTimeout(res, 0));

beforeEach(() => {
  saves = [];
  fetched = [];
  setSource(source);
  bindApi(api);
  link.set({ phase: 'ready' });
  prompts.set({
    load: 'ready',
    loadError: '',
    items: fixtures(),
    drafts: {},
    open: null,
    focused: null,
    saving: {},
    errors: {},
  });
});

describe('读', () => {
  it('第一次取不到：读取失败；取到了：ready，打开着的那一份不在了就回列表', async () => {
    prompts.set({ load: 'loading', items: [], open: 'gone' });
    const first = loadPrompts();
    await tick();
    fetched[0].fail(new ApiError('请求失败（HTTP 500）', 500));
    await first;
    expect(prompts.get()).toMatchObject({ load: 'error', loadError: '请求失败（HTTP 500）' });
    const again = loadPrompts();
    await tick();
    fetched[1].ok(fixtures());
    await again;
    expect(prompts.get()).toMatchObject({ load: 'ready', open: null });
    expect(prompts.get().items).toHaveLength(3);
  });

  it('已经取到过的，重连后再取失败：照旧，不换成读取失败', async () => {
    const again = loadPrompts();
    await tick();
    fetched[0].fail(new ApiError('与核心服务的连接中断', 0));
    await again;
    expect(prompts.get().load).toBe('ready');
    expect(prompts.get().items).toHaveLength(3);
  });

  it('取的期间 prompts 事件到了：事件的比取回来的新', async () => {
    const loading = loadPrompts();
    await tick();
    applyPromptEvent(prompt('cleared', '新的 {{time}}', ['time']));
    fetched[0].ok(fixtures());
    await loading;
    expect(textOf(prompts.get(), 'cleared')).toBe('新的 {{time}}');
  });

  it('prompts 事件按 id 换掉那一个，次序不变', () => {
    applyPromptEvent(prompt('cleared', '换了 {{time}}', ['time']));
    expect(prompts.get().items.map((p) => p.id)).toEqual(['persona', 'cleared', 'summary']);
    expect(prompts.get().items[1].text).toBe('换了 {{time}}');
  });
});

describe('草稿', () => {
  it('编辑器里改了就是草稿（显示的是草稿）；整理以后和现在生效的一样不算；放弃就没了', () => {
    setPromptDraft('cleared', '已清空 {{time}}。');
    expect(draftCount('prompts')).toBe(1);
    expect(textOf(prompts.get(), 'cleared')).toBe('已清空 {{time}}。');
    setPromptDraft('cleared', '  已清空 {{time}}\n');
    expect(draftCount('prompts')).toBe(0);
    setPromptDraft('cleared', 'x');
    dropPromptDraft('cleared');
    expect(draftCount('prompts')).toBe(0);
    expect(textOf(prompts.get(), 'cleared')).toBe('已清空 {{time}}');
  });

  it('几份一起数；数目和模型的草稿合计', () => {
    setPromptDraft('cleared', 'a {{time}}');
    setPromptDraft('persona', '新人设');
    expect(draftCount('prompts')).toBe(2);
    expect(draftTotal()).toBeGreaterThanOrEqual(2);
  });

  it('别处保存了同一份：现在生效的内容跟着变，草稿不动；草稿和新内容一样了，就不再算草稿', () => {
    setPromptDraft('cleared', '我的 {{time}}');
    applyPromptEvent(prompt('cleared', '别人的 {{time}}', ['time']));
    expect(prompts.get().drafts['cleared']).toBe('我的 {{time}}');
    expect(draftCount('prompts')).toBe(1);
    applyPromptEvent(prompt('cleared', '我的 {{time}}', ['time']));
    expect(draftCount('prompts')).toBe(0);
    expect(prompts.get().drafts).toEqual({});
  });

  it('正在输入的那份，和现在生效的一样时键先留着，离开输入框才去掉', () => {
    focusPrompt('cleared');
    setPromptDraft('cleared', '已清空 {{time}}');
    applyPromptEvent(prompt('cleared', '已清空 {{time}}', ['time']));
    expect(prompts.get().drafts['cleared']).toBe('已清空 {{time}}');
    focusPrompt(null);
    expect(prompts.get().drafts).toEqual({});
  });
});

describe('保存', () => {
  it('送去的是整理（去掉首尾空白）以后的全文；成功后草稿清掉、换成新的样子', async () => {
    setPromptDraft('cleared', '\n新的 {{time}}  \n');
    const done = savePromptDraft('cleared');
    await tick();
    expect(saves).toHaveLength(1);
    expect(saves[0]).toMatchObject({ id: 'cleared', text: '新的 {{time}}' });
    expect(prompts.get().saving['cleared']).toBe(true);
    saves[0].ok({ ...prompt('cleared', '新的 {{time}}', ['time']), modified: true });
    expect(await done).toBe(true);
    expect(prompts.get().drafts).toEqual({});
    expect(prompts.get().saving).toEqual({});
    expect(prompts.get().items[1]).toMatchObject({ text: '新的 {{time}}', modified: true });
  });

  it('变量有误（缺必需的、有不认识的、内容是空的）：不送', async () => {
    setPromptDraft('cleared', '没有变量');
    expect(await savePromptDraft('cleared')).toBeUndefined();
    setPromptDraft('cleared', '{{time}} {{x}}');
    expect(await savePromptDraft('cleared')).toBeUndefined();
    setPromptDraft('cleared', '   ');
    expect(await savePromptDraft('cleared')).toBeUndefined();
    expect(saves).toHaveLength(0);
  });

  it('人设不查变量', async () => {
    setPromptDraft('persona', '新人设 {{随便}}');
    void savePromptDraft('persona');
    await tick();
    expect(saves).toHaveLength(1);
  });

  it('核心服务没收（400）：原因记下来，草稿留着', async () => {
    setPromptDraft('cleared', 'a {{time}}');
    const done = savePromptDraft('cleared');
    await tick();
    saves[0].fail(
      new ApiError('提示词有误', 400, [
        { code: 'unknown', variables: ['x'], text: '存在未知的变量 {{x}}' },
      ]),
    );
    expect(await done).toBe(false);
    expect(prompts.get().errors['cleared']).toEqual({
      kind: 'rejected',
      problems: [{ code: 'unknown', variables: ['x'], text: '存在未知的变量 {{x}}' }],
    });
    expect(prompts.get().drafts['cleared']).toBe('a {{time}}');
    expect(prompts.get().saving).toEqual({});
    // 再改一下，原因去掉
    setPromptDraft('cleared', 'b {{time}}');
    expect(prompts.get().errors).toEqual({});
  });

  it('内容太长：面板先查，不送', async () => {
    setPromptDraft('persona', 'x'.repeat(MAX_PROMPT_BODY));
    expect(await savePromptDraft('persona')).toBeUndefined();
    expect(saves).toHaveLength(0);
    expect(draftCount('prompts')).toBe(1);
  });

  it('核心服务回了别的 4xx、又没带原因（413 等）：记下它说的那一句，不写成「没响应」', async () => {
    setPromptDraft('cleared', 'a {{time}}');
    const done = savePromptDraft('cleared');
    await tick();
    saves[0].fail(new ApiError('请求体太大', 413));
    expect(await done).toBe(false);
    expect(prompts.get().errors['cleared']).toEqual({ kind: 'refused', message: '请求体太大' });
    expect(prompts.get().drafts['cleared']).toBe('a {{time}}');
    // 没有这个提示词（404）、400 没带原因，同样
    const again = savePromptDraft('cleared');
    await tick();
    saves[1].fail(new ApiError('没有这个提示词', 404));
    await again;
    expect(prompts.get().errors['cleared']).toEqual({ kind: 'refused', message: '没有这个提示词' });
    const third = savePromptDraft('cleared');
    await tick();
    saves[2].fail(new ApiError('请求有误', 400));
    await third;
    expect(prompts.get().errors['cleared']).toEqual({ kind: 'refused', message: '请求有误' });
    // 再改一下，原因去掉
    setPromptDraft('cleared', 'b {{time}}');
    expect(prompts.get().errors).toEqual({});
  });

  it('5xx：记成「没响应」', async () => {
    setPromptDraft('cleared', 'a {{time}}');
    const done = savePromptDraft('cleared');
    await tick();
    saves[0].fail(new ApiError('请求失败（HTTP 500）', 500));
    await done;
    expect(prompts.get().errors['cleared']).toEqual({ kind: 'failed' });
  });

  it('没响应：记成「没响应」，草稿留着，能再存', async () => {
    setPromptDraft('cleared', 'a {{time}}');
    const done = savePromptDraft('cleared');
    await tick();
    saves[0].fail(new ApiError('与核心服务的连接中断', 0));
    expect(await done).toBe(false);
    expect(prompts.get().errors['cleared']).toEqual({ kind: 'failed' });
    void savePromptDraft('cleared');
    await tick();
    expect(saves).toHaveLength(2);
    expect(prompts.get().errors).toEqual({});
  });

  it('正在保存时、连不上核心服务时不再送；没有草稿也不送', async () => {
    expect(await savePromptDraft('cleared')).toBeUndefined();
    setPromptDraft('cleared', 'a {{time}}');
    void savePromptDraft('cleared');
    await tick();
    void savePromptDraft('cleared');
    await tick();
    expect(saves).toHaveLength(1);
    saves[0].ok(prompt('cleared', 'a {{time}}', ['time']));
    await tick();
    link.set({ phase: 'down' });
    setPromptDraft('cleared', 'b {{time}}');
    expect(await savePromptDraft('cleared')).toBeUndefined();
    expect(saves).toHaveLength(1);
    expect(draftCount('prompts')).toBe(1);
  });
});
