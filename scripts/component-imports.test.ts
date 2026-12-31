import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import { componentImports, noCordisAugmentation } from './component-imports.js';

// 底座和组件谁能引谁：用自造的表和路径，不读仓库里的文件。主体故意放在子目录里、叫 service.ts

const root = '/repo';
const plugin = {
  rules: {
    imports: componentImports(root, {
      components: {
        titles: { body: 'titles' },
        worker: { body: 'worker/service', tools: ['worker/run-tool', 'worker/stop-tool'] },
        memories: { body: 'memories/service', tools: ['memories/tools'] },
        location: { body: 'location/service', tools: ['location/tools'], pending: true },
        telegram: { body: 'telegram', pending: true },
      },
      pure: ['gists/limits'],
    }),
    cordis: noCordisAugmentation,
  },
};

/** 这个文件里写这一句，报的是哪几条（messageId） */
function reported(file: string, code: string): string[] {
  const messages = new Linter({ cwd: root }).verify(
    code,
    [
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tseslint.parser as Linter.Parser },
        plugins: { test: plugin },
        rules: { 'test/imports': 'error', 'test/cordis': 'error' },
      },
    ],
    { filename: `${root}/src/${file}` },
  );
  return messages.map(({ messageId, message }) => messageId ?? message);
}

const value = (from: string) => `import { x } from '${from}';`;
const type = (from: string) => `import type { X } from '${from}';`;

describe('底座不引组件的主体', () => {
  it.each([
    ['同目录', 'server/worker/texts.ts', './service.js'],
    ['上一级目录', 'server/titles-view.ts', './titles.js'],
    ['别的目录', 'server/gists/service.ts', '../worker/service.js'],
    ['main.ts 也不直接建', 'server/main.ts', './memories/service.js'],
    ['组件宿主也不认识', 'server/components/host.ts', '../titles.js'],
    ['src/server/ 以外的', 'cli/main.ts', '../server/worker/service.js'],
    ['绕路', 'server/views.ts', './gists/../worker/./service.js'],
    ['不带扩展名', 'server/worker/texts.ts', './service'],
    ['绝对路径', 'server/views.ts', '/repo/src/server/titles.js'],
  ])('%s：引值、只引类型都不行', (_, file, from) => {
    expect(reported(file, value(from))).toEqual(['body']);
    expect(reported(file, type(from))).toEqual(['body']);
  });

  it.each([
    ['转出', "export { x } from './service.js';"],
    ['全部转出', "export * from './service.js';"],
    ['只为副作用', "import './service.js';"],
    ['动态', "void import('./service.js');"],
    ['动态，拼出来的', 'void import(`./serv${x}.js`);'],
    ['写在类型里', "type Y = import('./service.js').X;"],
    ['require', "import x = require('./service.js');"],
    ['补类型', "declare module './service.js' {}"],
  ])('换一种写法也不行：%s', (_, code) => {
    expect(reported('server/worker/texts.ts', code)).toEqual(['body']);
  });

  it.each([
    ['同名、不在表里的文件', 'server/auth/notify.ts', value('./service.js')],
    ['名字只是开头一样', 'server/views.ts', value('./titles-view.js')],
    ['纯函数的文件', 'server/views.ts', value('./gists/limits.js')],
    ['包', 'server/views.ts', value('titles')],
    ['算不出引到哪里的', 'server/plugin-host/modules.ts', 'void import(url);'],
    ['还没迁的组件的主体', 'server/views.ts', value('./location/service.js')],
  ])('别的照常：%s', (_, file, code) => {
    expect(reported(file, code)).toEqual([]);
  });
});

it('主体之间、还没迁成组件的：只许 import type', () => {
  for (const file of ['server/titles.ts', 'server/telegram.ts']) {
    expect(reported(file, type('./worker/service.js'))).toEqual([]);
    expect(reported(file, value('./worker/service.js'))).toEqual(['bodies']);
    // 运行时仍会加载那个模块
    expect(reported(file, "import { type X } from './worker/service.js';")).toEqual(['bodies']);
  }
});

describe('组件的工具和接口', () => {
  it('底座只引类型也不行；主体、还没迁的只许 import type', () => {
    for (const file of ['server/toolbox.ts', 'server/components/host.ts']) {
      const from = file.includes('/components/') ? '../memories/tools.js' : './memories/tools.js';
      expect(reported(file, value(from))).toEqual(['tools']);
      expect(reported(file, type(from))).toEqual(['tools']);
    }
    for (const file of ['server/titles.ts', 'server/telegram.ts']) {
      expect(reported(file, value('./memories/tools.js'))).toEqual(['tools']);
      expect(reported(file, type('./memories/tools.js'))).toEqual([]);
    }
  });

  it('自己组件的主体只许引类型，几个工具文件之间照常；别的组件的都不行；忘了写进表的当底座', () => {
    const file = 'server/worker/run-tool.ts';
    expect(reported(file, type('./service.js'))).toEqual([]);
    expect(reported(file, value('./service.js'))).toEqual(['bodies']);
    expect(reported(file, value('./stop-tool.js'))).toEqual([]);
    expect(reported(file, type('../memories/service.js'))).toEqual(['body']);
    expect(reported(file, type('../memories/tools.js'))).toEqual(['tools']);
    expect(reported('server/worker/other-tool.ts', type('./service.js'))).toEqual(['body']);
  });

  it('装配文件引得了自己的，引不了别的组件的；main.ts 只引得了还没迁的组件的', () => {
    const file = 'server/components/worker.ts';
    expect(reported(file, value('../worker/run-tool.js'))).toEqual([]);
    expect(reported(file, value('../memories/tools.js'))).toEqual(['assembly']);
    expect(reported('server/main.ts', value('./location/tools.js'))).toEqual([]);
    expect(reported('server/main.ts', type('./memories/tools.js'))).toEqual(['tools']);
  });
});

it('components/ 只有 main.ts 引得了；底座、主体只引类型也不行', () => {
  expect(reported('server/main.ts', value('./components/host.js'))).toEqual([]);
  expect(reported('server/views.ts', type('./components/component.js'))).toEqual(['components']);
  expect(reported('server/worker/service.ts', value('../components/host.js'))).toEqual([
    'components',
  ]);
  expect(reported('server/views.ts', 'void import(`./components/${x}.js`);')).toEqual([
    'components',
  ]);
});

describe('components/ 里', () => {
  it('装配文件：从自己的主体、component.ts、写进表的纯函数引值；别的只许 import type', () => {
    const file = 'server/components/worker.ts';
    for (const from of ['../worker/service.js', './component.js', '../gists/limits.js']) {
      expect(reported(file, value(from))).toEqual([]);
    }
    for (const from of [
      '../titles.js',
      './titles.js',
      '../views.js',
      '../../core/index.js',
      'zod',
    ]) {
      expect(reported(file, value(from))).toEqual(['assembly']);
      expect(reported(file, type(from))).toEqual([]);
    }
    expect(reported(file, 'void import(url);')).toEqual(['assembly']);
    expect(reported(file, "declare module './component.js' {}")).toEqual([]);
  });

  it('主体忘了写进表：引不了自己的主体；写进清单、component.ts、子目录里也绕不过去', () => {
    expect(reported('server/components/tasks.ts', value('../tasks/service.js'))).toEqual([
      'assembly',
    ]);
    expect(reported('server/components/more/tasks.ts', value('../../tasks/service.js'))).toEqual([
      'assembly',
    ]);
    expect(reported('server/components/component.ts', value('../tasks/service.js'))).toEqual([
      'assembly',
    ]);
    expect(reported('server/components/index.ts', value('../tasks/service.js'))).toEqual(['list']);
  });

  it('清单引全部组件；宿主只认识 component.ts', () => {
    expect(reported('server/components/index.ts', value('./worker.js'))).toEqual([]);
    expect(reported('server/components/host.ts', type('./component.js'))).toEqual([]);
    expect(reported('server/components/host.ts', type('./worker.js'))).toEqual(['host']);
  });
});

it('不往 cordis 的类型里加东西；补别的包的照常', () => {
  const augment = (name: string) => `declare module '${name}' { interface Context { x: 1 } }`;
  expect(reported('server/worker/service.ts', augment('cordis'))).toEqual(['cordis']);
  expect(reported('server/components/worker.ts', augment('cordis'))).toEqual(['cordis']);
  expect(reported('server/views.ts', augment('react'))).toEqual([]);
});
