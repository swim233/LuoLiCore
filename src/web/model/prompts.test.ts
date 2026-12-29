import { beforeEach, describe, expect, it } from 'vitest';
import type { PromptItem } from '../../server/types';
import { ApiError } from './api';
import { draftCount } from './drafts';
import { link } from './link';
import { savedNote, savedToast } from './prompts-rules';
import {
  applyPromptEvent,
  dropPromptDraft,
  prompts,
  savePromptDraft,
  setPromptDraft,
  textOf,
} from './prompts';
import { bindApi } from './sync';
import { fakeApi, tick } from './test-kit';

/* 提示词的数据层：读、事件按 id 换、草稿怎么记、保存送什么、成败以后草稿怎么样、别处保存了同一份草稿不动。
   接口换成假的，结果由测试里的 deferred 控制 */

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

let fetched: Array<{ ok(items: PromptItem[]): void; fail(e: unknown): void }> = [];
const fake = fakeApi({
  prompts: () =>
    new Promise((res, rej) => fetched.push({ ok: (prompts) => res({ prompts }), fail: rej })),
});
const { promptSaves: saves } = fake;

beforeEach(() => {
  fake.clear();
  fetched = [];
  bindApi(fake.api);
  link.set({ phase: 'ready' });
  prompts.set({
    load: 'ready',
    loadError: '',
    items: fixtures(),
    drafts: {},
    focused: null,
    saving: {},
    errors: {},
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

  it('别处保存了同一份：现在生效的内容跟着变，草稿不动；草稿和新内容一样了，就不再算草稿', () => {
    setPromptDraft('cleared', '我的 {{time}}');
    applyPromptEvent(prompt('cleared', '别人的 {{time}}', ['time']));
    expect(prompts.get().drafts['cleared']).toBe('我的 {{time}}');
    expect(draftCount('prompts')).toBe(1);
    applyPromptEvent(prompt('cleared', '我的 {{time}}', ['time']));
    expect(draftCount('prompts')).toBe(0);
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
    // 保存前后写自何时起生效：概括指令不是「下一次回复」
    expect(savedNote('gist')).toBe('保存后，自下一次生成标题或摘要起生效');
    expect(savedToast('gist')).toBe('已保存，自下一次生成标题或摘要起生效');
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
});
