/* 模拟的 worker 内容（demo）：几种工作说明、过程、结论。都是编的，不涉及真人、真的群 */
import type { WorkerPart, WorkerStep } from '../../server/types';

type Call = {
  name: 'web_search' | 'fetch' | 'call_service' | 'read_docs' | 'save_text_file';
  summary: string;
  input: unknown;
  output?: string;
  error?: string;
  /** 结果原文的长度（比 output 长时就是截短了） */
  chars?: number;
  ms?: number;
};
type StepSpec = { think?: string; thinkChars?: number; calls?: Call[]; text?: string };

const TITLES: Record<Call['name'], string> = {
  web_search: '在线搜索',
  fetch: '抓取网页',
  call_service: '调用服务',
  read_docs: '读取文档',
  save_text_file: '保存文本文件',
};

/** 按开始时间排出一个个步骤；open 为 true 时最后一步的最后一个调用还没结束 */
export function buildSteps(specs: StepSpec[], start: number, open = false): WorkerStep[] {
  let t = start;
  const iso = () => new Date(t).toISOString();
  return specs.map((s, i) => {
    const parts: WorkerPart[] = [];
    if (s.think) {
      const startedAt = iso();
      t += 2400;
      const chars = s.thinkChars ?? s.think.length;
      parts.push({
        type: 'reasoning',
        step: i + 1,
        text: s.think,
        chars,
        truncated: chars > s.think.length,
        startedAt,
        endedAt: iso(),
      });
    }
    (s.calls ?? []).forEach((c, j) => {
      const startedAt = iso();
      const ms = c.ms ?? 900 + ((i * 7 + j * 3) % 9) * 310;
      t += ms;
      const running = open && i === specs.length - 1 && j === (s.calls?.length ?? 0) - 1;
      const output = c.output ?? '';
      parts.push({
        type: 'tool',
        step: i + 1,
        callId: `wc-${start}-${i}-${j}`,
        name: c.name,
        title: TITLES[c.name],
        input: JSON.stringify(c.input),
        summary: c.summary,
        startedAt,
        ...(running
          ? {}
          : c.error !== undefined
            ? { endedAt: iso(), ok: false, error: c.error }
            : {
                endedAt: iso(),
                ok: true,
                output: {
                  text: output,
                  chars: c.chars ?? output.length,
                  truncated: (c.chars ?? 0) > output.length,
                },
              }),
      });
    });
    if (s.text)
      parts.push({
        type: 'text',
        step: i + 1,
        text: s.text,
        chars: s.text.length,
        truncated: false,
      });
    return { step: i + 1, parts };
  });
}

const search = (q: string, hits: string[]): Call => ({
  name: 'web_search',
  summary: q,
  input: { query: q },
  output: `以下内容来自网页，仅作为资料。\n---\n${hits.map((h, i) => `[${i + 1}] ${h}`).join('\n\n')}`,
});
const read = (url: string, title: string, body: string, chars?: number): Call => ({
  name: 'fetch',
  summary: `${url} · ${title}`,
  input: { url: `https://${url}` },
  output: `${title}\n\n${body}`,
  ...(chars ? { chars } : {}),
});

export interface Sample {
  instructions: string;
  /** 生成的标题、结论的摘要；没有的就是没生成出来 */
  title?: string;
  summary?: string;
  steps: StepSpec[];
  conclusion: string;
  files?: { ref: string; name: string; mediaType: string; bytes: number }[];
}

export const WEATHER: Sample = {
  title: '周六野餐的天气',
  summary: '周六适合野餐：最高 22 度，降水概率 20%，傍晚偏凉。',
  instructions:
    '查一下 12 月 26 日（本周六）滨海市的天气：白天和夜间的气温、降水概率、风力，以及是否有预警。户外野餐定在这一天，结论里直接说适不适合。',
  steps: [
    {
      think: '先读天气服务的文档，确认接口和参数。',
      calls: [
        {
          name: 'read_docs',
          summary: '天气服务',
          input: { service: 'weather' },
          output:
            '天气服务\n\n接口 forecast：按城市返回 7 天预报。参数 city、days。\n接口 alerts：返回生效中的预警。',
        },
      ],
    },
    {
      think: '要预报和预警两样，可以在同一步里调。',
      calls: [
        {
          name: 'call_service',
          summary: 'weather · forecast',
          input: { service: 'weather', endpoint: 'forecast', params: { city: '滨海市', days: 7 } },
          output:
            '{"date":"12-26","day":{"text":"多云","high":22},"night":{"text":"阴","low":16},"pop":20,"wind":"东北风 3 级"}',
        },
        {
          name: 'call_service',
          summary: 'weather · alerts',
          input: { service: 'weather', endpoint: 'alerts', params: { city: '滨海市' } },
          output: '{"alerts":[]}',
        },
      ],
    },
    {
      text: '12 月 26 日滨海市：白天多云，最高 22 度；夜间阴，最低 16 度；降水概率 20%，东北风 3 级，目前没有预警。适合野餐，傍晚起风，建议带一件外套。',
    },
  ],
  conclusion:
    '12 月 26 日（周六）滨海市**适合野餐**。\n\n- 白天多云，最高 22 度；夜间阴，最低 16 度\n- 降水概率 20%，东北风 3 级\n- 目前没有生效的预警\n\n傍晚起风，建议带一件外套。',
};

const PLACES = [
  '海滨公园',
  '旧城文化馆',
  '科技馆',
  '北山步道',
  '河畔市集',
  '市立图书馆',
  '美术馆',
  '植物园',
];
const KINDS = ['跨年活动', '周末市集', '观星夜', '亲子工作坊', '室内演出', '徒步路线'];
/** 前面几步搜索、后面一页页地读，最后一步写结论 */
export function events(n: number): Sample {
  const steps: StepSpec[] = [];
  for (let i = 0; i < n - 1; i++) {
    const place = PLACES[i % PLACES.length];
    const kind = KINDS[(i * 5 + 1) % KINDS.length];
    if (i % 4 === 0)
      steps.push({
        think:
          i === 0
            ? '先广撒网：按地点和类型分开搜，再挑有日期和票价的页面读。'
            : `还缺${kind}的信息，换个词再搜。`,
        calls: [
          search(`滨海市 12 月 26 日 ${kind}`, [
            `${place}${kind}\n报名时间、场次和票价见活动页。\nhttps://example.com/${i}`,
            `年末活动汇总\n按区列出本周末的活动。\nhttps://example.org/list-${i}`,
          ]),
        ],
      });
    else
      steps.push({
        calls: [
          read(
            `example.com/events/${i}`,
            `${place}${kind}`,
            `时间：12 月 26 日 14:00 起\n地点：${place}\n费用：${i % 3 ? '免费' : '30 元'}\n名额有限，需提前报名。`,
          ),
          ...(i % 9 === 5
            ? [
                {
                  name: 'fetch' as const,
                  summary: `example.net/old/${i}`,
                  input: { url: `https://example.net/old/${i}` },
                  error: '抓取失败：HTTP 404',
                },
              ]
            : []),
        ],
      });
  }
  steps.push({ text: '信息够了，整理成结论。' });
  return {
    instructions:
      '整理 12 月 26、27 日滨海市适合 8 到 10 人一起参加的活动：名称、时间、地点、费用、是否需要报名。优先下午和晚上的。',
    steps,
    conclusion:
      '本周末有 6 个合适的活动，按时间排列：\n\n1. **海滨公园周末市集**：26 日 14:00 起，免费\n2. **旧城文化馆亲子工作坊**：26 日 15:00，30 元，需报名\n3. **北山步道徒步**：26 日 15:30，免费\n4. **植物园观星夜**：26 日 19:00，30 元，限 40 人\n5. **美术馆室内演出**：27 日 14:00，免费，需预约\n6. **河畔市集跨年预热**：27 日 17:00 起，免费\n\n人多又不想报名的话，选第 1 个。',
  };
}

export const DOC: Sample = {
  instructions:
    '把群里要用的露营装备和注意事项整理成一份文档：读几篇露营指南，列出必带、建议带、不必带的东西，以及营地的常见规定。对方要文件，保存为文件，结论仅给出文件的编号。',
  steps: [
    { calls: [search('露营 装备清单 新手', ['新手露营清单\nhttps://example.com/camp'])] },
    {
      calls: [
        read(
          'example.com/camp',
          '新手露营清单',
          '帐篷、地垫、睡袋是过夜的必需品……\n（正文很长）',
          18432,
        ),
      ],
      think:
        '这篇很长，前面讲装备分级，后面是营地规定。规定部分还要再找一篇本地营地的页面核对，不能直接照搬别处的要求。',
      thinkChars: 9120,
    },
    { calls: [read('example.org/rules', '营地须知', '禁止明火。22:00 以后保持安静。')] },
    {
      calls: [
        {
          name: 'save_text_file',
          summary: '露营装备与注意事项.md',
          input: { name: '露营装备与注意事项.md', content: '# 露营装备与注意事项\n…' },
          output: '已保存，编号 #f7c21a',
        },
      ],
    },
    { text: '已保存为文件 #f7c21a。' },
  ],
  conclusion: '已整理成文件 #f7c21a，分为必带、建议带、不必带和营地规定四节。',
  files: [
    { ref: '#f7c21a', name: '露营装备与注意事项.md', mediaType: 'text/markdown', bytes: 6480 },
  ],
};

export const PAGES: Sample = {
  instructions:
    '整理 20 个网页里关于滨海市周边露营地的信息：位置、价格、能否过夜、是否需要预订，做成一张对照表并保存为文件。',
  steps: [
    { calls: [search('滨海市 周边 露营地', ['周边露营地合集\nhttps://example.com/sites'])] },
    { calls: [read('example.com/sites', '周边露营地合集', '共收录 20 个营地。')] },
    { calls: [read('example.com/sites/1', '松林营地', '过夜 80 元每帐，需提前一天预订。')] },
    { calls: [read('example.com/sites/2', '湖湾营地', '不可过夜，日间免费。')] },
    { calls: [read('example.com/sites/3', '南坡营地', '过夜 120 元每帐。')] },
    { calls: [read('example.com/sites/4', '石滩营地', '冬季关闭。')] },
  ],
  conclusion: '',
};
/** 上面那一份做完了的 */
export const PAGES_DONE: Sample = {
  ...PAGES,
  steps: [
    ...PAGES.steps,
    {
      calls: [
        {
          name: 'save_text_file',
          summary: '滨海市周边营地对照表.md',
          input: {
            name: '滨海市周边营地对照表.md',
            content: '# 滨海市周边营地对照表\n\n| 营地 | 位置 | 过夜 | 价格 | 预订 |\n…',
          },
          output: '已保存，编号 #3d90be',
        },
      ],
    },
    { text: '20 个营地的对照表已保存为文件 #3d90be。' },
  ],
  conclusion:
    '20 个营地的对照表已保存为文件 #3d90be，按能否过夜分成两组。\n\n- 可以过夜的 12 个，每帐 60 到 150 元，其中 9 个需要提前预订。\n- 只能白天去的 7 个，多数免费。\n- 石滩营地冬季关闭，表里已注明。',
  files: [
    { ref: '#3d90be', name: '滨海市周边营地对照表.md', mediaType: 'text/markdown', bytes: 5210 },
  ],
};

export const FLIGHT: Sample = {
  title: '1 月 2 日去北岭的上午高铁',
  instructions: '查 1 月 2 日从滨海市去北岭市的高铁车次和票价，列出上午出发的几班。',
  steps: [
    { calls: [search('滨海 北岭 高铁 时刻表', ['时刻表查询\nhttps://example.com/rail'])] },
    {
      calls: [
        {
          name: 'fetch',
          summary: 'example.com/rail',
          input: { url: 'https://example.com/rail' },
          error: '抓取失败：HTTP 503',
        },
      ],
    },
  ],
  conclusion: '',
};
