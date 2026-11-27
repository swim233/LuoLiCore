import { Link } from '../../src/controls';
import type { LinkProps } from '../../src/controls';
import { jsxOpen } from './jsx';
import { definePage, propsTable } from './types';
import type { Control, ValuesOf } from './types';

/* 链接的页面定义：库里的链接点了在新标签页打开，舞台里的不能真的跳走（点击、中键都拦下），地址只在悬停时显示（title）。
   自动演示：指针挪上去悬停（变亮）、挪开，再换成 auto（自动认出来的网址，下划线是虚线）重来一遍 */

const controls = [
  { key: 'text', label: '文字', kind: 'text', init: '文档' },
  { key: 'href', label: '地址', kind: 'text', init: 'https://example.com/docs' },
  {
    key: 'variant',
    label: '样式',
    kind: 'seg',
    options: [
      ['default', '默认'],
      ['auto', 'auto'],
    ],
    init: 'default',
  },
] as const satisfies readonly Control[];
export type LinkValues = ValuesOf<typeof controls>;

/** 用法的几行：variant 默认的不写；文字没有时写成地址（自动认出来的网址就是这样） */
export function linkUsage(v: LinkValues): string {
  const attrs = [
    `href="${v.href || 'https://example.com'}"`,
    v.variant === 'auto' ? 'variant="auto"' : null,
  ].filter((a) => a !== null);
  return [
    ...jsxOpen('Link', attrs),
    `  ${v.text || v.href || 'https://example.com'}`,
    '</Link>',
  ].join('\n');
}

export const linkPage = definePage({
  zoom: 2.6,
  controls,
  preset: 'variant',
  related: ['button', 'tag', 'markdown'],
  spot: () => 'rgba(138, 156, 240, 0.34)',
  script: [
    { wait: 900, to: 'target' },
    { wait: 2200, to: 'away' },
    { wait: 1300, set: { variant: 'auto', text: 'https://example.com/docs' } },
    { wait: 900, to: 'target' },
    { wait: 2200, to: 'away' },
    { wait: 1300, set: { variant: 'default', text: '文档' } },
    { wait: 1400 },
  ],
  Stage: ({ v }) => (
    <Link
      href={v.href || 'https://example.com'}
      variant={v.variant === 'auto' ? 'auto' : undefined}
      onClick={(e) => e.preventDefault()}
      onAuxClick={(e) => e.preventDefault()}
    >
      {v.text || v.href || 'https://example.com'}
    </Link>
  ),
  imports: () => `import { Link } from '@luoli/ui/controls';`,
  usage: linkUsage,
  tables: [
    propsTable<LinkProps>(
      [
        { name: 'href', type: 'string' },
        { name: 'variant', type: `'auto'` },
      ],
      `Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>`,
    ),
  ],
});
