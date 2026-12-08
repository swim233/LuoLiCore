import { db, defaultTitle } from '../../model/db';
import type { TaskRow } from '../../model/types';
import { KIND_LABEL } from '../sessions/ConvList';

/** 会话的名字：列表里现在的标题（网页会话改了标题跟着变），没有就用任务带的，再没有写平台 */
export function convTitleOf(c: TaskRow['conversation']): string {
  return db.conv(c.id)?.title || c.title || KIND_LABEL[c.kind] || defaultTitle(c.kind);
}
