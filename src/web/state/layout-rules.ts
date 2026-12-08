import type { SizeKey } from '../widgets/types';

/* 桌面布局的读取：纯逻辑（存取、默认值在 desk.ts）。 */
export interface Layout {
  order: string[];
  size: Record<string, SizeKey>;
  hidden: Record<string, boolean>;
  mini: Record<string, boolean>;
  extra: string[];
}

/** 不在桌面上的部件（没有卡片、没有胶囊，不能添加和移除；只有全屏）：浏览器里存着的布局里有它的，读的时候忽略 */
export const OFF_DESK: readonly string[] = ['now'];
export const onDesk = (id: string) => !OFF_DESK.includes(id);

const strs = (v: unknown[]) => v.filter((x): x is string => typeof x === 'string');
const rec = <T>(v: unknown) => (v && typeof v === 'object' ? (v as Record<string, T>) : {});
const without = <T>(r: Record<string, T>): Record<string, T> =>
  Object.fromEntries(Object.entries(r).filter(([k]) => onDesk(k)));

/** 读浏览器里存着的布局。格式不对（没有 order）用默认的；缺了的默认部件补在最后，后来新增的部件（late）里还没加过的（todo）加一次。
    存着的布局里有不在桌面上的部件的，各处都忽略，不报错 */
export function parseLayout(
  raw: Record<string, unknown> | null,
  d: Layout,
  late: readonly string[],
  todo: readonly string[],
): Layout {
  if (!raw || !Array.isArray(raw.order)) return d;
  const L: Layout = {
    order: strs(raw.order).filter(onDesk),
    size: without(rec<SizeKey>(raw.size)),
    hidden: without(rec<boolean>(raw.hidden)),
    mini: without(rec<boolean>(raw.mini)),
    extra: Array.isArray(raw.extra) ? strs(raw.extra).filter(onDesk) : [],
  };
  for (const id of d.order) if (!L.order.includes(id) && !late.includes(id)) L.order.push(id);
  for (const id of todo) if (!L.order.includes(id)) L.order.push(id);
  return L;
}
