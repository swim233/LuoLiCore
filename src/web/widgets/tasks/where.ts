import { db, defaultTitle } from '../../model/db';
import type { TaskRow } from '../../model/types';
import { KIND_LABEL } from '../sessions/ConvList';

/** 会话的名字：列表里现在的标题（网页会话改了标题跟着变），没有就用任务带的，再没有写平台 */
export function convTitleOf(c: TaskRow['conversation']): string {
  return db.conv(c.id)?.title || c.title || KIND_LABEL[c.kind] || defaultTitle(c.kind);
}

/** 筛选里一个会话的名字（titles：任务带着的会话信息，按会话 id）：取法同 convTitleOf；titles 里没有这个会话时写「会话」 */
export function convLabel(titles: ReadonlyMap<string, TaskRow['conversation']>, id: string) {
  const c = titles.get(id);
  return c ? convTitleOf(c) : '会话';
}
