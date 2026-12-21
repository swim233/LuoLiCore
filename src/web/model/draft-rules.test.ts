import { describe, expect, it } from 'vitest';
import type { SettingProblemItem } from '../../server/types';
import { ApiError } from './api';
import { draftValue, pruneDrafts, rejectionOf, textDrafted } from './draft-rules';

describe('textDrafted', () => {
  it('整理以后和存着的不一样才算；不是字符串（密钥的清除）不算', () => {
    expect(textDrafted(' a ', 'a')).toBe(false);
    expect(textDrafted('b', 'a')).toBe(true);
    expect(textDrafted('', 'a')).toBe(true);
    expect(textDrafted(null, 'a')).toBe(false);
    expect(textDrafted(undefined, '')).toBe(false);
  });
});

describe('draftValue', () => {
  it('清除和没有的送空字符串，文字去掉首尾空白，trim 为假时照原样', () => {
    expect(draftValue(null)).toBe('');
    expect(draftValue(undefined)).toBe('');
    expect(draftValue(' a b ')).toBe('a b');
    expect(draftValue(' a\nb \n', false)).toBe(' a\nb \n');
  });
});

describe('pruneDrafts', () => {
  it('keep 为假的去掉；一个都没去掉时返回原对象', () => {
    const drafts = { a: '1', b: '2' };
    expect(pruneDrafts(drafts, (name) => name === 'a')).toEqual({ a: '1' });
    expect(pruneDrafts(drafts, () => true)).toBe(drafts);
  });
});

describe('rejectionOf', () => {
  const rowsOf = (problems: SettingProblemItem[] | undefined) =>
    Object.fromEntries((problems ?? []).filter((p) => p.name === 'A').map((p) => [p.name, p]));

  it('不是核心服务回的 400（连不上、5xx、别的错误）：null', () => {
    expect(rejectionOf(new ApiError('断了', 0), rowsOf)).toBeNull();
    expect(rejectionOf(new ApiError('出错', 500), rowsOf)).toBeNull();
    expect(rejectionOf(new Error('x'), rowsOf)).toBeNull();
  });

  it('有行认得出：带上各行的原因，底下一条不写', () => {
    const problems: SettingProblemItem[] = [{ name: 'A', code: 'too-long', text: '太长了' }];
    const r = rejectionOf(new ApiError('有项不合规', 400, problems), rowsOf);
    expect(r).toEqual({ problems, rows: { A: problems[0] }, footText: null });
  });

  it('没有行认得出：底下一条写核心服务给的第一句；没给原因时写错误本身的说明', () => {
    const problems: SettingProblemItem[] = [{ name: 'B', code: 'type', text: '值的类型有误' }];
    expect(rejectionOf(new ApiError('有项不合规', 400, problems), rowsOf)).toMatchObject({
      problems,
      rows: {},
      footText: '值的类型有误',
    });
    expect(rejectionOf(new ApiError('请求有误', 400), rowsOf)).toMatchObject({
      problems: undefined,
      rows: {},
      footText: '请求有误',
    });
  });
});
