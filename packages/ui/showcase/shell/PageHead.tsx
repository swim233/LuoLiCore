import type { ReactNode } from 'react';
import type { Category, Entry } from '../entries';

/* 每一页的页首：一行小字（类别，后面是它的入口），下面是大标题和组件名，名称不足以说明用途时标题下面再有一句话。
   右边留一块放这一页自己的开关（基础控件页的「舞台的底」） */
export function PageHead({
  entry,
  category,
  tool,
}: {
  entry: Entry;
  category: Category;
  tool?: ReactNode;
}) {
  const blurb = entry.page?.blurb;
  return (
    <header className="sp-head">
      <div className="sp-head-text">
        <div className="sp-crumb">
          {category.title}
          {category.from && <code>{category.from}</code>}
        </div>
        <h1 className="sp-title">
          {entry.title}
          {entry.name && <code>{entry.name}</code>}
        </h1>
        {blurb && <p className="sp-blurb">{blurb}</p>}
      </div>
      {tool && <div className="sp-head-tool">{tool}</div>}
    </header>
  );
}
