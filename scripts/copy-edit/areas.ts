/* 文案编辑器：从文件到范围的表。用户按页面找字，不按文件。
   设置各组的名称、schema.ts 里哪一句属于哪一组，都从 schema.ts 的 GROUPS 里读。 */
import ts from 'typescript';
import type { State } from '../../src/web/dev/copy/api.js';
import type { Parsed, Slot } from './scan.js';

export const SCHEMA = 'src/web/widgets/settings/schema.ts';

type Area = State['areas'][number];

/** 设置各组的范围写成 set-<组的 id>，插在「登录」后面 */
const BEFORE: Area[] = [
  { id: 'chat', name: '会话' },
  { id: 'related', name: '会话右栏' },
  { id: 'now', name: '此刻' },
  { id: 'stats', name: '数据统计' },
  { id: 'tasks', name: '任务' },
  { id: 'worker', name: 'worker' },
  { id: 'desk', name: '顶栏和桌面' },
  { id: 'login', name: '登录' },
];
const AFTER: Area[] = [
  { id: 'set', name: '各组共用', group: '设置' },
  { id: 'float', name: '浮层和提示条' },
  { id: 'error', name: '出错提示' },
  { id: 'ui', name: '组件库' },
  { id: 'shared', name: '多处共用' },
  { id: 'other', name: '其他' },
];

/** 路径（去掉 src/web/）的开头 → 范围，先写的先算。model/ 下的按谁用它的字来定，几个范围都用的归「多处共用」 */
const FILES: readonly (readonly [string, RegExp])[] = [
  ['set-appearance', /^(widgets\/settings\/Appearance|lib\/fps)\b/],
  [
    'set-model',
    /^(widgets\/settings\/(Source|Sources|SourceDetail|ModelAdder)|model\/sources(-rules)?)\b/,
  ],
  ['set-prompts', /^(widgets\/settings\/Prompts|model\/prompts(-rules)?)\b/],
  [
    'set-telegram',
    /^(widgets\/settings\/(ChatPicker|PickColumn|TgRow|UserPicker|UserPopover|chat-parts|pick|user-parts)|model\/(users|chats)(-rules)?)\b/,
  ],
  [
    'set-tools',
    /^(widgets\/settings\/(FromPlugin|History|MemorySharing|Plugins|Tools|ToolDetail)|model\/(creds-rules|history|history-rules|memory-sharing|plugins|plugins-rules|service-creds|tool-creds|tools|tools-rules))\.tsx?$/,
  ],
  ['set-account', /^(widgets\/settings\/Account|model\/account)\b/],
  ['set-about', /^(widgets\/settings\/Info|model\/(info-rules|changed-rules|restore))\b/],
  ['set-logs', /^(widgets\/settings\/(Logs|LogDetail)|model\/(logs|log-rules))\b/],
  ['set', /^(widgets\/settings\/|model\/(settings|about-rules|drafts))/],
  [
    'chat',
    /^(widgets\/(chat|sessions)\/|components\/(EventLine|LogLink|Thumb)\b|model\/chat-api\b)/,
  ],
  ['related', /^(widgets\/related\/|model\/memory(-rules)?\.ts$)/],
  ['now', /^(widgets\/now\/|shell\/NowPopLayer\b|model\/(nowModel|now-rules|live-feed|capsule)\b)/],
  ['stats', /^widgets\/stats\//],
  ['tasks', /^widgets\/tasks\//],
  ['worker', /^(components\/worker\/|model\/worker(s|-rules)\b)/],
  ['login', /^(shell\/LoginPage|model\/(auth|auth-http|session))\b/],
  ['desk', /^(shell\/|state\/|app\b)/],
  ['error', /^components\/(ErrorBoundary|error-report|ReadFailed)\b/],
  ['float', /^(components\/(Profile|ViewerHost)|model\/(detail-rules|profile|viewer))\b/],
  ['shared', /^(boot\b|components\/|lib\/|model\/)/],
];

/** schema.ts 里 GROUPS 以外的几份表 */
const SCHEMA_CONSTS: Record<string, string> = {
  TOOL_GROUP_FIELDS: 'set-tools',
  HISTORY_SECTION: 'set-tools',
  HISTORY_FIELDS: 'set-tools',
  PROMPT_COPY: 'set-prompts',
  STARTUP_LABELS: 'set-about',
  CHANGED_LAYOUT: 'set-about',
};

const constOf = (n: ts.Node): ts.VariableDeclaration | undefined => {
  let at: ts.Node | undefined = n;
  while (at && !(ts.isVariableDeclaration(at) && ts.isSourceFile(at.parent.parent.parent)))
    at = at.parent;
  return at as ts.VariableDeclaration | undefined;
};

const stringProp = (o: ts.ObjectLiteralExpression, name: string): string | undefined => {
  for (const p of o.properties)
    if (
      ts.isPropertyAssignment(p) &&
      p.name.getText() === name &&
      ts.isStringLiteral(p.initializer)
    )
      return p.initializer.text;
  return undefined;
};

/** GROUPS 里的一组一组 */
function groupsOf(schema: Parsed): { node: ts.Node; id: string; name: string }[] {
  for (const st of schema.sf.statements) {
    if (!ts.isVariableStatement(st)) continue;
    const d = st.declarationList.declarations[0];
    if (!d || d.name.getText() !== 'GROUPS') continue;
    if (!d.initializer || !ts.isArrayLiteralExpression(d.initializer)) continue;
    return d.initializer.elements.filter(ts.isObjectLiteralExpression).map((node) => {
      const id = stringProp(node, 'id') ?? '';
      return { node, id: `set-${id}`, name: stringProp(node, 'name') ?? id };
    });
  }
  return [];
}

export const areasOf = (schema: Parsed | undefined): Area[] => [
  ...BEFORE,
  ...(schema ? groupsOf(schema) : []).map(({ id, name }) => ({ id, name, group: '设置' })),
  ...AFTER,
];

/** 一个文件的范围；schema.ts 见 slotArea */
export function fileArea(file: string): string {
  if (file.startsWith('packages/ui/')) return 'ui';
  const rel = file.replace(/^src\/web\//, '');
  return FILES.find(([, re]) => re.test(rel))?.[0] ?? 'other';
}

/** 一个文件里各个位的范围 */
export function slotAreas(p: Parsed): (s: Slot) => string {
  const area = fileArea(p.file);
  if (p.file !== SCHEMA) return () => area;
  const groups = groupsOf(p);
  return (s) => {
    const g = groups.find((x) => s.start >= x.node.pos && s.end <= x.node.end);
    return g?.id ?? SCHEMA_CONSTS[constOf(s.node)?.name.getText() ?? ''] ?? area;
  };
}
