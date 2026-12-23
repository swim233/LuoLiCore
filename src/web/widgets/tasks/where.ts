import { db, defaultTitle } from '../../model/db';
import type { TaskRow } from '../../model/types';

/** 会话存下来的名字（画出来、去「与 … 的私聊」见 components/ConvName.tsx）：列表里现在的标题（网页会话改了标题跟着变），没有就用任务带的，再没有按种类给个说法 */
export function convTitleOf(c: TaskRow['conversation']): string {
  return db.conv(c.id)?.title || c.title || defaultTitle(c.kind);
}

/** 筛选里一个会话的名字（titles：任务带着的会话信息，按会话 id）：取法同 convTitleOf；titles 里没有这个会话时写「会话」 */
export function convLabel(titles: ReadonlyMap<string, TaskRow['conversation']>, id: string) {
  const c = titles.get(id);
  return c ? convTitleOf(c) : '会话';
}
