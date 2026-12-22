/* 「复制错误信息」复制出来的字。用户会把它贴给别人，所以不能带会话正文、密钥。报错的话可能引到数据（JSON.parse 出错会带一段原文，
   fetch 会带整个地址），error.stack 的开头又就是这句话（可能有好几行），因此不照抄，只取认得的东西拼起来；拿不准的一律当作会带数据。
   控制台里另有 React 打的完整错误，那一份不处理 */

/* 代码里的名字。限长是为了挡住长串的密钥 */
const NAME = '[A-Za-z_$][\\w$]{0,29}';

/* 引擎给的、认得的几种话。读不到属性时的属性名按变量取就可能是数据（用户名、id、密钥），只收纯字母的名字和很短的数组下标。
   「不是函数」一类的主语整个去掉：拿数据当回调传的时候，引擎把数据原样写在那里，看不出是代码还是数据 */
const KNOWN: ReadonlyArray<readonly [RegExp, (m: RegExpExecArray) => string]> = [
  [
    /^Cannot (read|set) properties of (undefined|null)(?: \((reading|setting) '([^]*)'\))?$/,
    ([, verb, of, ing, key]) => {
      const safe = key !== undefined && /^(?:[A-Za-z_$]{1,30}|\d{1,4})$/.test(key);
      return `Cannot ${verb} properties of ${of}${safe ? ` (${ing} '${key}')` : ''}`;
    },
  ],
  [/^[^]* is not (a function|a constructor|iterable)$/, ([, what]) => `… is not ${what}`],
  [new RegExp(`^${NAME} is not defined$`), ([all]) => all],
  [new RegExp(`^Cannot access '${NAME}' before initialization$`), ([all]) => all],
];

function safeMessage(error: Error): string {
  /* 压缩过的 React 报错：后面的链接里带着参数，只留编号 */
  const react = /^Minified React error #(\d+);/.exec(error.message);
  if (react) return `Minified React error #${react[1]}`;
  if (!(error instanceof TypeError || error instanceof ReferenceError)) return '';
  for (const [pattern, write] of KNOWN) {
    const m = pattern.exec(error.message);
    if (m) return write(m);
  }
  return '';
}

/* 类型名可以被代码改成任何字，只认字母拼的 …Error、…Exception */
const typeName = (error: Error) =>
  /^[A-Za-z]{0,40}(?:Error|Exception)$/.test(error.name) ? error.name : 'Error';

const FN = /^(?:async )?(?:new )?[\w$.<>[\] ]{1,100}$/;

/* 一行调用位置。认不出的整行不要；地址只留路径。bare：允许只有名字、没有地址（React 组件位置里的「at div」） */
function frame(line: string, bare: boolean): string | null {
  const at = /^\s*at (.+)$/.exec(line)?.[1];
  if (!at) return null;
  const withName = /^(.*?) \((.*)\)$/.exec(at);
  /* 「[as 键名]」是按变量挂上去的方法名，可能是数据 */
  const fn = withName?.[1].replace(/ \[as .*\]$/, '');
  const where = withName ? withName[2] : at;
  if (fn !== undefined && !FN.test(fn)) return null;
  const loc = /^(?:async )?((?:https?|file):\/\/.+):(\d+):(\d+)$/.exec(where);
  if (!loc) {
    const anonymous = where === '<anonymous>' || where === 'native';
    if (fn !== undefined) return anonymous ? `at ${fn}` : null;
    return bare && new RegExp(`^${NAME}$`).test(where) ? `at ${where}` : null;
  }
  let path: string;
  try {
    path = new URL(loc[1]).pathname;
  } catch {
    return null;
  }
  const spot = `${path}:${loc[2]}:${loc[3]}`;
  return fn === undefined ? `at ${spot}` : `at ${fn} (${spot})`;
}

const frames = (text: string, bare: boolean) =>
  text
    .split('\n')
    .map((l) => frame(l, bare))
    .filter((l) => l !== null)
    .map((l) => `    ${l}`);

/* stack 的开头是「类型名: 报错的话」，话里可以有长得像调用位置的行，所以要先整段切掉。开头对不上、后面不全是调用位置时
   （话或 stack 在抛出以后被改过）分不清哪里是话，位置一行都不要。开头的类型名不一定是现在的 name：子类在构造以后才改名 */
const HEAD = /^[A-Za-z]{0,40}(?:Error|Exception)/;

function stackFrames({ stack, message }: Error): string[] {
  const head = typeof stack === 'string' ? HEAD.exec(stack)?.[0] : undefined;
  if (head === undefined) return [];
  const start = `${head}${message && `: ${message}`}\n`;
  if (!stack!.startsWith(start)) return [];
  const rest = stack!.slice(start.length).replace(/\n$/, '');
  return rest.split('\n').every((l) => /^\s+at /.test(l)) ? frames(rest, false) : [];
}

/* cause 链最多走这么深 */
const DEPTH = 5;

function describe(thrown: unknown, depth: number): string[] {
  if (!(thrown instanceof Error))
    return [`抛出的值类型：${thrown === null ? 'null' : typeof thrown}`];
  const message = safeMessage(thrown);
  const lines = [typeName(thrown) + (message && `: ${message}`), ...stackFrames(thrown)];
  if (thrown.cause !== undefined && depth < DEPTH) {
    const [first, ...rest] = describe(thrown.cause, depth + 1);
    lines.push(`原因：${first}`, ...rest);
  }
  return lines;
}

export function errorReport(error: unknown, componentStack: string): string {
  const where = ['组件位置：', ...frames(componentStack, true)];
  try {
    return [...describe(error, 0), ...where].join('\n');
  } catch {
    /* 读 stack、cause 时又抛错（getter）：退成只写类型 */
    return [typeOnly(error), ...where].join('\n');
  }
}

function typeOnly(error: unknown): string {
  try {
    return error instanceof Error ? typeName(error) : `抛出的值类型：${typeof error}`;
  } catch {
    return 'Error';
  }
}
