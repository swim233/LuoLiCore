import { useEffect, useState } from 'react';
import { CATEGORIES } from '../entries';
import { Tag } from '../../src/controls';
import { Input } from '../../src/forms';
import { IconSearch } from '../../src/icons';
import { useGlide } from '../../src/scroll';

/* 左边的列表：全部条目按类别分组，顶上一个筛选框（按标题或组件名，不分大小写）。
   悬停的高亮跟着鼠标滑（库的 useGlide）；当前的条目带 aria-current；已经有页面定义（预览、代码、属性表）的条目后面标一个「示例」，全部补完以后去掉。
   列表贴在顶栏下面不动，自己能滚；打开一个地址时，当前的条目不在看得见的范围里就把它滚进来（只在换了条目时滚，筛选时不动） */
export function Sidebar({ current }: { current: string }) {
  const [q, setQ] = useState('');
  const glide = useGlide('.sp-side-item');
  const key = q.trim().toLowerCase();
  const groups = CATEGORIES.map((c) => ({
    ...c,
    entries: c.entries.filter(
      (e) => !key || e.title.toLowerCase().includes(key) || e.name?.toLowerCase().includes(key),
    ),
  })).filter((c) => c.entries.length > 0);
  useEffect(() => {
    const box = glide.list.current;
    const el = box?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!box || !el) return;
    /* offsetTop 和 scrollTop 都是列表自己的坐标（不受页面缩放影响）；上边多留一点，把它所在的类别名也带出来 */
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top < box.scrollTop) box.scrollTop = Math.max(0, top - 48);
    else if (bottom > box.scrollTop + box.clientHeight)
      box.scrollTop = bottom - box.clientHeight + 16;
  }, [current]);
  return (
    <aside className="sp-side">
      <Input
        size="md"
        aria-label="筛选条目"
        placeholder="筛选"
        leading={<IconSearch />}
        clearable
        value={q}
        onValueChange={setQ}
      />
      <nav className="sp-side-scroll" aria-label="全部条目" ref={glide.list}>
        <i className="ll-glide" ref={glide.glide} />
        {groups.map((c) => (
          <div className="sp-side-group" key={c.id}>
            <div className="sp-side-label">{c.title}</div>
            {c.entries.map((e) => (
              <a
                key={e.id}
                className="sp-side-item ll-glide-item"
                href={`#${e.id}`}
                aria-current={e.id === current ? 'page' : undefined}
              >
                {e.title}
                {e.page && (
                  <Tag tone="star" size="sm">
                    示例
                  </Tag>
                )}
              </a>
            ))}
          </div>
        ))}
        {groups.length === 0 && <p className="sp-side-empty">无匹配项</p>}
      </nav>
    </aside>
  );
}
