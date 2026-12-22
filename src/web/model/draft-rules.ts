import type { SettingProblemItem } from '../../server/types';
import { ApiError, settingProblems } from './api';

/* 模型的接口四项（endpoint-rules.ts、endpoint.ts）、一个服务的凭据（creds-rules.ts、service-creds.ts）、语义检索的五项
   （history-rules.ts、history.ts）是三套草稿流程，下面是几套逐句相同的那几条规矩；各自不同的（密钥清除算不算草稿、哪一项照原样送、
   失焦校验等）留在各自的文件里。 */

/** 文字项算不算草稿：整理（去掉首尾空白）以后和存着的不一样 */
export const textDrafted = (draft: unknown, stored: string): boolean =>
  typeof draft === 'string' && draft.trim() !== stored;

/** 草稿送出去的值（应用、测试用）：清除（null）和没有的送空字符串（和 PATCH 的写法一致：空字符串是清空），文字去掉首尾空白；trim 为假时照原样 */
export const draftValue = (v: string | null | undefined, trim = true): string =>
  v === null || v === undefined ? '' : trim ? v.trim() : v;

/** 去掉不该留的草稿键（keep 为假的）；一个都没去掉时返回原对象，store 靠它认出没变 */
export function pruneDrafts<D extends object>(
  drafts: D,
  keep: (name: keyof D & string, value: D[keyof D]) => boolean,
): D {
  const next: Record<string, unknown> = {};
  let changed = false;
  for (const [name, value] of Object.entries(drafts) as [keyof D & string, D[keyof D]][]) {
    if (keep(name, value)) next[name] = value;
    else changed = true;
  }
  return changed ? (next as D) : drafts;
}

/** 核心服务回 400 时，失败落在哪里 */
interface Rejection<Rows> {
  /** 核心服务给的各项原因；没带时没有 */
  problems: SettingProblemItem[] | undefined;
  /** 落在各行下面的原因（rowsOf 照每套的写法算的） */
  rows: Rows;
  /** 没有一行认得出时，写在底下一条里的字：核心服务给的第一句，没有就是错误本身的说明；有行认得出时是 null */
  footText: string | null;
}

/** 失败的结果是核心服务回的 400 时换成各行的原因或底下一条的字；不是 400（连不上、5xx、不是 ApiError）返回 null */
export function rejectionOf<Rows extends object>(
  e: unknown,
  rowsOf: (problems: SettingProblemItem[] | undefined) => Rows,
): Rejection<Rows> | null {
  if (!(e instanceof ApiError) || e.status !== 400) return null;
  const problems = settingProblems(e);
  const rows = rowsOf(problems);
  return {
    problems,
    rows,
    footText: Object.keys(rows).length ? null : (problems?.[0]?.text ?? e.message),
  };
}
