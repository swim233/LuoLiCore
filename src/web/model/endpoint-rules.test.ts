import { describe, expect, it } from 'vitest';
import type { SettingItem, SettingProblemItem } from '../../server/types';
import {
  API_KEY,
  BASE_URL,
  HEADERS,
  MODEL,
  checkEndpointValue,
  endpointDrafted,
  endpointRejection,
  endpointValues,
  firstEndpointProblem,
  pruneEndpointDrafts,
  secondsText,
} from './endpoint-rules';

/* 接口四项的纯逻辑：哪几项算草稿、送什么、送之前自己先查哪几条、核心服务不收时换成什么字 */

const items = (key = true, headers = false): Record<string, SettingItem> => ({
  [BASE_URL]: {
    name: BASE_URL,
    group: 'model',
    kind: 'url',
    source: 'env',
    required: true,
    value: 'https://llm.example.invalid/v1',
  },
  [API_KEY]: {
    name: API_KEY,
    group: 'model',
    kind: 'secret',
    source: 'env',
    required: false,
    set: key,
  },
  [HEADERS]: {
    name: HEADERS,
    group: 'model',
    kind: 'secret',
    source: 'default',
    required: false,
    multiline: true,
    set: headers,
  },
  [MODEL]: {
    name: MODEL,
    group: 'model',
    kind: 'text',
    source: 'env',
    required: true,
    value: 'demo-chat',
  },
});

describe('endpointDrafted', () => {
  it('和存着的一样（整理以后）的不算，改了的算，次序是地址、密钥、附加请求头、模型', () => {
    expect(endpointDrafted({}, items())).toEqual([]);
    expect(endpointDrafted({ [MODEL]: ' demo-chat ' }, items())).toEqual([]);
    expect(
      endpointDrafted(
        { [MODEL]: 'other', [HEADERS]: 'X-A: 1', [API_KEY]: 'k-1', [BASE_URL]: 'http://a' },
        items(),
      ),
    ).toEqual([BASE_URL, API_KEY, HEADERS, MODEL]);
  });
  it('清空了也算草稿（它不能应用，红字写在下面）', () => {
    expect(endpointDrafted({ [BASE_URL]: '' }, items())).toEqual([BASE_URL]);
  });
  it('密钥：输入框开着还没粘贴、只粘贴了空白的不算，粘贴了新值、要清除的算', () => {
    expect(endpointDrafted({ [API_KEY]: '' }, items())).toEqual([]);
    expect(endpointDrafted({ [API_KEY]: '   ' }, items())).toEqual([]);
    expect(endpointDrafted({ [API_KEY]: 'k-1' }, items(false))).toEqual([API_KEY]);
    expect(endpointDrafted({ [API_KEY]: null }, items())).toEqual([API_KEY]);
  });
  it('附加请求头同密钥：输入框开着、只有空白的不算，写了的、要清除的算', () => {
    expect(endpointDrafted({ [HEADERS]: '' }, items())).toEqual([]);
    expect(endpointDrafted({ [HEADERS]: ' \n ' }, items())).toEqual([]);
    expect(endpointDrafted({ [HEADERS]: 'X-A: 1' }, items())).toEqual([HEADERS]);
    expect(endpointDrafted({ [HEADERS]: null }, items(true, true))).toEqual([HEADERS]);
  });
  it('核心服务没有这一项（版本旧）的不算', () => {
    const old = items();
    delete old[MODEL];
    expect(endpointDrafted({ [MODEL]: 'x' }, old)).toEqual([]);
  });
});

describe('endpointValues：应用、测试连接送什么', () => {
  it('只送有草稿的项，文字去掉首尾空白', () => {
    expect(endpointValues({ [BASE_URL]: ' http://a/v1 ', [MODEL]: 'demo-chat' }, items())).toEqual({
      [BASE_URL]: 'http://a/v1',
    });
  });
  it('密钥替换送粘贴的值（去掉首尾空白），清除送空字符串', () => {
    expect(endpointValues({ [API_KEY]: ' k-2 ' }, items())).toEqual({ [API_KEY]: 'k-2' });
    expect(endpointValues({ [API_KEY]: null }, items())).toEqual({ [API_KEY]: '' });
  });
  it('附加请求头照原样送整份文字（开头的空行留着，核心服务报的行号才对得上），清除送空字符串', () => {
    expect(endpointValues({ [HEADERS]: '\n X-A: 1\nX-B: 2 \n' }, items())).toEqual({
      [HEADERS]: '\n X-A: 1\nX-B: 2 \n',
    });
    expect(endpointValues({ [HEADERS]: null }, items(true, true))).toEqual({ [HEADERS]: '' });
  });
  it('没有草稿时什么都不送', () => {
    expect(endpointValues({}, items())).toEqual({});
  });
});

describe('pruneEndpointDrafts', () => {
  it('和存着的一样的键去掉；正在输入的那项不去；密钥的键不动', () => {
    const drafts = {
      [BASE_URL]: 'https://llm.example.invalid/v1',
      [MODEL]: 'demo-chat',
      [API_KEY]: '',
      [HEADERS]: '',
    };
    expect(pruneEndpointDrafts(drafts, items(), null)).toEqual({ [API_KEY]: '', [HEADERS]: '' });
    expect(pruneEndpointDrafts(drafts, items(), MODEL)).toEqual({
      [MODEL]: 'demo-chat',
      [API_KEY]: '',
      [HEADERS]: '',
    });
  });
  it('没有要去的就是原来那个对象', () => {
    const drafts = { [MODEL]: 'other' };
    expect(pruneEndpointDrafts(drafts, items(), null)).toBe(drafts);
  });
});

describe('checkEndpointValue：送之前自己先查', () => {
  it('地址：须填、合法、是 http 或 https', () => {
    expect(checkEndpointValue(BASE_URL, '  ')).toEqual({ code: 'required' });
    expect(checkEndpointValue(BASE_URL, 'llm.example.invalid/v1')).toEqual({ code: 'url-bad' });
    expect(checkEndpointValue(BASE_URL, 'ftp://llm.example.invalid')).toEqual({
      code: 'url-scheme',
    });
    expect(checkEndpointValue(BASE_URL, ' http://127.0.0.1:8080/v1 ')).toBeNull();
  });
  it('模型：须填', () => {
    expect(checkEndpointValue(MODEL, ' ')).toEqual({ code: 'model-empty' });
    expect(checkEndpointValue(MODEL, 'demo-chat')).toBeNull();
  });
  it('第一项不过的（照界面上的次序）和它的原因', () => {
    expect(firstEndpointProblem({ [MODEL]: '', [BASE_URL]: 'x' }, items())).toEqual({
      name: BASE_URL,
      problem: { code: 'url-bad' },
    });
    expect(firstEndpointProblem({ [MODEL]: 'other' }, items())).toBeNull();
  });
});

describe('endpointRejection：核心服务回 400', () => {
  const p = (
    name: string,
    code: SettingProblemItem['code'],
    text = '原话',
  ): SettingProblemItem => ({
    name,
    code,
    text,
  });
  it('认得的代号换成面板的说法', () => {
    expect(endpointRejection(BASE_URL, [p(BASE_URL, 'required')])).toEqual({ code: 'required' });
    expect(endpointRejection(MODEL, [p(MODEL, 'required')])).toEqual({ code: 'model-empty' });
    expect(endpointRejection(BASE_URL, [p(BASE_URL, 'url')])).toEqual({ code: 'url-bad' });
    expect(endpointRejection(BASE_URL, [p(BASE_URL, 'url-scheme')])).toEqual({
      code: 'url-scheme',
    });
  });
  it('密钥一项被拒（含制表符、太长）：也是「未接受」加原话，和地址、模型一样挂在它那一行', () => {
    expect(endpointRejection(API_KEY, [p(API_KEY, 'control', '不可含控制字符')])).toEqual({
      code: 'rejected',
      detail: '不可含控制字符',
    });
  });
  it('附加请求头被拒：「未接受」加核心服务的原话（第几行、哪个请求头）', () => {
    expect(
      endpointRejection(HEADERS, [p(HEADERS, 'header-line', '第 2 行须写作「名称: 值」')]),
    ).toEqual({ code: 'rejected', detail: '第 2 行须写作「名称: 值」' });
  });
  it('不认得的代号写「未接受」加核心服务的原话；原因里没有这一项的是 undefined', () => {
    expect(endpointRejection(MODEL, [p(MODEL, 'too-long')])).toEqual({
      code: 'rejected',
      detail: '原话',
    });
    expect(endpointRejection(MODEL, [p(BASE_URL, 'url')])).toBeUndefined();
    expect(endpointRejection(MODEL, undefined)).toBeUndefined();
  });
});

describe('secondsText', () => {
  it('毫秒换成秒，保留一位小数', () => {
    expect(secondsText(812)).toBe('0.8');
    expect(secondsText(2049)).toBe('2.0');
    expect(secondsText(12_340)).toBe('12.3');
  });
});
