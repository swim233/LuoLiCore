import { describe, expect, it } from 'vitest';
import type { SettingItem, SettingProblemItem } from '../../server/types';
import {
  LOGIN_NOTIFY,
  MAX_WAIT,
  PRIVATE_USERS,
  TIMEZONE,
  WAIT,
  addId,
  checkValue,
  cleanValue,
  idName,
  isTimeZone,
  problemText,
  rejectedProblem,
  freshSaves,
  removeId,
  restoredValue,
  sameValue,
  undoValue,
} from './settings-rules';
import type { ValueItem } from './settings-rules';

/* 设置的纯逻辑：整理、送之前自己查的几条、核心服务不收时的字、撤销送什么、白名单的增删 */

const base = { group: 'telegram', source: 'env', required: false } as const;
const text = (over: Partial<ValueItem> = {}) =>
  ({ ...base, name: 'LUOLI_NAME', kind: 'text', value: '洛璃', ...over }) as ValueItem;
const required = text({ name: 'LUOLI_MODEL', required: true });
const ids = { ...base, name: 'LUOLI_TELEGRAM_CHATS', kind: 'ids', value: [] } as ValueItem;
const words = { ...base, name: 'LUOLI_WAKE_WORDS', kind: 'words', value: ['nori'] } as ValueItem;
const wait = { ...base, name: WAIT, kind: 'int', value: 2, min: 1, max: 60 } as ValueItem;
const maxWait = { ...base, name: MAX_WAIT, kind: 'int', value: 8, min: 1, max: 120 } as ValueItem;

describe('cleanValue', () => {
  it('文字去掉首尾空白', () => {
    expect(cleanValue(text(), '  星河 ')).toBe('星河');
  });
  it('白名单每项去掉首尾空白、去掉空的，不去重（重复交给检查）', () => {
    expect(cleanValue(ids, [' -100 ', '', '  ', '200', '200'])).toEqual(['-100', '200', '200']);
  });
  it('唤醒词转小写、去掉空的、去重', () => {
    expect(cleanValue(words, [' NORI ', 'nori', '', '洛璃'])).toEqual(['nori', '洛璃']);
  });
  it('数字、开关原样', () => {
    expect(cleanValue(wait, 5)).toBe(5);
    expect(
      cleanValue({ ...base, name: 'X', kind: 'switch', value: true } as ValueItem, false),
    ).toBe(false);
  });
});

describe('sameValue', () => {
  it('列表按内容比', () => {
    expect(sameValue(['a', 'b'], ['a', 'b'])).toBe(true);
    expect(sameValue(['a', 'b'], ['b', 'a'])).toBe(false);
    expect(sameValue(['a'], 'a')).toBe(false);
    expect(sameValue(undefined, '')).toBe(false);
  });
});

describe('checkValue', () => {
  const none = () => undefined;
  it('必填的清空了', () => {
    expect(checkValue(required, '', none)).toMatchObject({ code: 'required' });
    expect(checkValue(required, 'demo', none)).toBeNull();
  });
  it('不必填的文字可以清空', () => {
    expect(checkValue(text(), '', none)).toBeNull();
  });
  it('唤醒词一个不剩', () => {
    expect(checkValue(words, [], none)).toMatchObject({ code: 'words' });
    expect(checkValue(words, ['nori'], none)).toBeNull();
  });
  it('id 不是数字、重复', () => {
    expect(checkValue(ids, ['-100', 'abc'], none)).toMatchObject({ code: 'nan' });
    expect(checkValue(ids, ['-100', '-100'], none)).toMatchObject({ code: 'dup' });
    expect(checkValue(ids, ['-100', '200'], none)).toBeNull();
    expect(checkValue(ids, [], none)).toBeNull();
  });
  it('等待合并不能大于最长等待，最长等待不能小于等待合并', () => {
    const other = (name: string) => (name === MAX_WAIT ? 8 : name === WAIT ? 2 : undefined);
    expect(checkValue(wait, 9, other)).toMatchObject({ code: 'wait-long' });
    expect(checkValue(wait, 8, other)).toBeNull();
    expect(checkValue(maxWait, 1, other)).toMatchObject({ code: 'wait-short' });
    expect(checkValue(maxWait, 2, other)).toBeNull();
  });
  it('别的整数项不查先后', () => {
    expect(checkValue({ ...wait, name: 'LUOLI_MAX_STEPS' } as ValueItem, 999, () => 1)).toBeNull();
  });
});

describe('problemText', () => {
  it('各个代号的字', () => {
    expect(problemText({ code: 'required' }, '模型')).toBe('请填写模型');
    expect(problemText({ code: 'words' }, '')).toBe('须至少保留一个唤醒词');
    expect(problemText({ code: 'nan' }, '')).toBe('id 须为数字');
    expect(problemText({ code: 'dup' }, '')).toBe('此 id 已在列表中');
    expect(problemText({ code: 'wait-long' }, '')).toBe('不能长于「最长等待」');
    expect(problemText({ code: 'wait-short' }, '')).toBe('不能短于「等待合并」');
    expect(problemText({ code: 'failed' }, '')).toBe('未保存：核心服务未响应');
  });
  it('不认得的代号写「未接受」，后面接服务给的原话', () => {
    expect(problemText({ code: 'rejected', detail: '须为 1 至 60 之间的整数' }, '')).toBe(
      '未保存：核心服务未接受此值（须为 1 至 60 之间的整数）',
    );
    expect(problemText({ code: 'rejected' }, '')).toBe('未保存：核心服务未接受此值');
  });
});

describe('rejectedProblem', () => {
  const p = (name: string, code: SettingProblemItem['code'], t = '原话'): SettingProblemItem => ({
    name,
    code,
    text: t,
  });
  it('认得的代号换成面板的说法', () => {
    expect(rejectedProblem('A', [p('A', 'required')], '')).toMatchObject({ code: 'required' });
    expect(rejectedProblem('A', [p('A', 'words')], '')).toMatchObject({ code: 'words' });
    expect(rejectedProblem('A', [p('A', 'ids')], '')).toMatchObject({ code: 'nan' });
    expect(rejectedProblem('A', [p('A', 'wait-order')], '')).toMatchObject({ code: 'wait-long' });
    expect(rejectedProblem('A', [p('A', 'max-wait-order')], '')).toMatchObject({
      code: 'wait-short',
    });
  });
  it('不认得的代号带服务给的原话', () => {
    expect(rejectedProblem('A', [p('A', 'int-range', '须为 1 至 60 之间的整数')], '')).toEqual({
      code: 'rejected',
      detail: '须为 1 至 60 之间的整数',
      retry: 'commit',
    });
  });
  it('只看这一项自己的原因；没有时用整个响应的说明', () => {
    expect(rejectedProblem('A', [p('B', 'required')], '请求体有误')).toMatchObject({
      code: 'rejected',
      detail: '请求体有误',
    });
    expect(rejectedProblem('A', undefined, '请求体有误')).toMatchObject({ detail: '请求体有误' });
  });
});

describe('undoValue、restoredValue', () => {
  const item = (source: SettingItem['source'], value: ValueItem['value'], more = {}) =>
    ({ ...base, name: 'LUOLI_WAKE_WORDS', kind: 'words', source, value, ...more }) as SettingItem;
  it('存之前在设置文件里：撤销送原来的值（复制一份）', () => {
    const before = item('file', ['nori', '洛璃']);
    const back = undoValue(before);
    expect(back).toEqual(['nori', '洛璃']);
    expect(back).not.toBe((before as ValueItem).value);
  });
  it('存之前来历是环境变量或默认值：撤销送 null', () => {
    expect(undoValue(item('env', ['nori']))).toBeNull();
    expect(undoValue(item('default', ['nori']))).toBeNull();
    expect(undoValue(undefined)).toBeNull();
  });
  it('恢复以后是什么：服务给的 fallback，没有就是默认值', () => {
    expect(
      restoredValue(item('file', ['a'], { fallback: { source: 'env', value: ['b'] } })),
    ).toEqual(['b']);
    expect(restoredValue(item('env', ['a'], { default: ['c'] }))).toEqual(['c']);
  });
});

describe('白名单', () => {
  it('加一个：整理、查数字、查重复，空的不算', () => {
    expect(addId(['1'], ' -100 ')).toEqual({ ok: true, list: ['1', '-100'] });
    expect(addId(['1'], 'abc')).toEqual({ ok: false, code: 'nan' });
    expect(addId(['1'], '1')).toEqual({ ok: false, code: 'dup' });
    expect(addId(['1'], '  ')).toEqual({ ok: false, code: 'empty' });
  });
  it('移除一个', () => {
    expect(removeId(['1', '2', '3'], '2')).toEqual(['1', '3']);
    expect(removeId(['1'], '9')).toEqual(['1']);
  });
  it('名称：认得的写名称，不认得的写「尚无会话」', () => {
    expect(idName({ '1': '读书会' }, '1')).toBe('读书会');
    expect(idName({ '1': '读书会' }, '2')).toBe('尚无会话');
    expect(idName(undefined, '2')).toBe('尚无会话');
  });
});

describe('freshSaves：哪几项是新存好的', () => {
  it('序号和上次见到的不同的才算新的一次；同一项连着存两次是两次；没有了的项再存好时又算新的', () => {
    const seen = new Map<string, number>();
    expect(freshSaves({ A: { n: 1 } }, seen)).toEqual(['A']);
    expect(freshSaves({ A: { n: 1 } }, seen)).toEqual([]);
    expect(freshSaves({ A: { n: 2 }, B: { n: 3 } }, seen)).toEqual(['A', 'B']);
    expect(freshSaves({}, seen)).toEqual([]);
    expect(freshSaves({ B: { n: 3 } }, seen)).toEqual(['B']);
  });
});

describe('时区、登录通知（ADR-0034）：面板自己先查的两条', () => {
  const zone = text({ name: TIMEZONE, value: '' });
  const notify = text({ name: LOGIN_NOTIFY, value: '' });
  const other = (name: string) => (name === PRIVATE_USERS ? ['700000001', '700000009'] : undefined);

  it('时区：照核心服务的认法——Intl 建得出来的都收（大小写、别名也收），UTC 偏移量不收', () => {
    for (const ok of [
      'Asia/Singapore',
      'asia/tokyo',
      'UTC',
      'US/Eastern',
      'Asia/Calcutta',
      'Etc/GMT+8',
    ])
      expect(isTimeZone(ok), ok).toBe(true);
    for (const bad of ['Mars/Phobos', '+08:00', '-0500', 'Asia', 'Asia Tokyo'])
      expect(isTimeZone(bad), bad).toBe(false);
  });
  it('时区：空的（未填写）过，不认得的写「时区无效」', () => {
    expect(checkValue(zone, '', other)).toBeNull();
    expect(checkValue(zone, 'asia/tokyo', other)).toBeNull();
    const bad = checkValue(zone, 'Mars/Phobos', other);
    expect(bad).toEqual({ code: 'tz-bad' });
    expect(problemText(bad!, '时区')).toBe('时区无效');
  });
  it('登录通知：空的过；不是数字写 id 须为数字；不在私聊白名单里写「须为允许私聊的用户」', () => {
    expect(checkValue(notify, '', other)).toBeNull();
    expect(checkValue(notify, '700000009', other)).toBeNull();
    expect(checkValue(notify, 'abc', other)).toEqual({ code: 'nan' });
    const bad = checkValue(notify, '700000002', other);
    expect(bad).toEqual({ code: 'not-allowed' });
    expect(problemText(bad!, '登录通知')).toBe('须为允许私聊的用户');
  });
  it('核心服务不收时区（代号 timezone）：也写「时区无效」', () => {
    const hit: SettingProblemItem = { name: TIMEZONE, code: 'timezone', text: '时区无效' };
    expect(problemText(rejectedProblem(TIMEZONE, [hit], ''), '时区')).toBe('时区无效');
  });
  it('核心服务不收登录通知：不在允许私聊的用户里写同一句，不是数字写 id 须为数字，别的照写核心服务的原话', () => {
    const hit = (code: SettingProblemItem['code']): SettingProblemItem => ({
      name: LOGIN_NOTIFY,
      code,
      text: '核心服务的原话',
    });
    const text = (code: SettingProblemItem['code']) =>
      problemText(rejectedProblem(LOGIN_NOTIFY, [hit(code)], ''), '登录通知');
    expect(text('not-private-user')).toBe('须为允许私聊的用户');
    expect(text('ids')).toBe('id 须为数字');
    expect(text('unknown')).toBe('未保存：核心服务未接受此值（核心服务的原话）');
  });
});
