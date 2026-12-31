import { draftCount } from '../../model/drafts';
import { settingsNav } from '../../model/settings-nav';
import { entryTarget } from '../../model/settings-nav-rules';
import { GROUPS } from './schema';

const ORDER = GROUPS.map((g) => g.id);

/** 点左上角的「设置」进哪个分组：有草稿的第一个分组，没有草稿时上次看的，上次看的是「外观」或没看过时「模型」 */
export function entryGroup(): string {
  const drafts = Object.fromEntries(ORDER.map((id) => [id, draftCount(id)]));
  return entryTarget(ORDER, drafts, settingsNav.get().group);
}
