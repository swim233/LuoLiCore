import { useMemo } from 'react';
import { useStore } from '@luoli/ui/store';
import { Seg } from '@luoli/ui/controls';
import { Input, Select } from '@luoli/ui/forms';
import type { SelectItems, SelectOption } from '@luoli/ui/forms';
import { IconSearch } from '@luoli/ui/icons';
import type { State } from './api';
import { Detail } from './Detail';
import { Foot } from './Foot';
import { List } from './List';
import { buildRows, filterRows } from './rows';
import { setFilter, store } from './store';

/* 右栏：上面是筛选，中间是列表，下面是选中的那一句，最下面一条是总的状况 */

/** 范围下拉里「全部范围」的值（下拉框的值不能是空串） */
const EVERY_AREA = '*';

/** 范围的下拉项：同一组的挨着放在组名下面 */
function areaOptions(areas: State['areas']): SelectItems {
  const out: (SelectOption | { label: string; options: SelectOption[] })[] = [
    { value: EVERY_AREA, label: '全部范围' },
  ];
  for (const { id, name, group } of areas) {
    const option = { value: id, label: name };
    const last = out.at(-1)!;
    if (!group) out.push(option);
    else if ('options' in last && last.label === group) last.options.push(option);
    else out.push({ label: group, options: [option] });
  }
  return out;
}

export function Side({ hidden }: { hidden: boolean }) {
  const ui = useStore(store, (s) => s);
  const { data, drafts, query, area, only, exact, selected } = ui;
  const rows = useMemo(() => (data ? buildRows(data, drafts) : null), [data, drafts]);
  const shown = useMemo(
    () => (rows ? filterRows(rows, { query, area, only, exact }) : []),
    [rows, query, area, only, exact],
  );
  const areas = useMemo(() => new Map(data?.areas.map((a) => [a.id, a.name])), [data?.areas]);
  const options = useMemo(() => areaOptions(data?.areas ?? []), [data?.areas]);
  const unsaved = useMemo(() => new Set(Object.keys(drafts)), [drafts]);
  const current = selected === null ? undefined : rows?.byKey.get(selected);
  return (
    <aside className="cp-side" data-hidden={hidden ? '' : undefined}>
      {(ui.down || ui.failure) && (
        <p className="cp-banner" role="alert">
          {ui.down ? '编辑器已停止运行。请在终端中重新运行 pnpm copy。' : ui.failure}
        </p>
      )}
      <div className="cp-filters">
        {/* 不加 type="search"：浏览器会在组件的清除钮旁边再画一个叉 */}
        <Input
          aria-label="搜索原文、新文或文件名"
          placeholder="搜索原文、新文或文件名"
          leading={<IconSearch />}
          clearable
          value={query}
          onValueChange={(v) => setFilter({ query: v })}
        />
        <div className="cp-filter-row">
          <Select
            aria-label="范围"
            className="cp-area-select"
            options={options}
            value={area || EVERY_AREA}
            onValueChange={(v) => setFilter({ area: !v || v === EVERY_AREA ? '' : v })}
          />
          <Seg
            label="筛选"
            value={only}
            items={[
              ['all', '全部'],
              ['changed', '已修改'],
            ]}
            onPick={(v) => setFilter({ only: v })}
          />
          <span className="cp-count">共 {shown.length} 处</span>
        </div>
      </div>
      {data && (
        <List
          rows={shown}
          areas={areas}
          selected={selected}
          unsaved={unsaved}
          view={JSON.stringify([query, area, only, exact])}
          focus={exact === null ? null : selected}
          detail={current !== undefined}
        />
      )}
      {data && (
        <Detail
          row={current}
          draft={selected === null ? undefined : drafts[selected]}
          note={selected === null ? '' : (ui.notes[selected] ?? '')}
          busy={ui.busy}
          down={ui.down}
          areas={areas}
        />
      )}
      {data && <Foot data={data} busy={ui.busy} down={ui.down} />}
    </aside>
  );
}
