import { peerNameOf } from './detail-rules';
import type { ConvKind } from './types';

/* 会话写给人看的名字和种类，纯函数。画出来用 components/ConvName.tsx。
   只用来显示：存下来的会话名（「与 X 的私聊」）写进给洛璃的 prompt，不改。 */
export const KIND_TEXT: Record<ConvKind, string> = {
  group: '群聊',
  private: '私聊',
  web: '网页',
  cli: 'CLI',
  other: '其他',
};

/** 会话的名字：私聊只写对方的名字；别的种类、种类不知道的原样（群名恰好是「与 X 的私聊」的不动）。
    整句话里、不带标识的地方直接用它 */
export const convNameOf = (title: string, kind: ConvKind | undefined): string =>
  kind === 'private' ? peerNameOf(title) : title;

/** 名字旁边要不要出标识、出哪一种：种类不知道时不出；名字和标识是同一个词时（没有名字、退回成「私聊」「群聊」）不重复出 */
export const tagKindOf = (title: string, kind: ConvKind | undefined): ConvKind | undefined =>
  kind && convNameOf(title, kind) !== KIND_TEXT[kind] ? kind : undefined;

/** 读屏的名字：「小雨，私聊」。整行是按钮、自己写了 aria-label 的地方用它 */
export function spokenName(title: string, kind: ConvKind | undefined): string {
  const tag = tagKindOf(title, kind);
  const name = convNameOf(title, kind);
  return tag ? `${name}，${KIND_TEXT[tag]}` : name;
}
