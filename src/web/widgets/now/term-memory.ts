/* 终端往上翻着时记下的位置：换个会话、换个整页再回来，停在原来看的那一行。每个会话一份，不存页面以外的地方。
   卡片和整页各记各的（两边都一直在页面上，合成一份的话贴着底的那边会把另一边记的抹掉）；从卡片展开成整页时，整页接着卡片的（Terminal 的 from）。
   要边翻边记，不能等终端卸掉时才记：会话从「服务说的上次回复」换成新来的回复时，新的终端先渲染、旧的才卸掉，新的读到的是空的 */
export type Host = 'card' | 'full';
export interface Anchor {
  /** 视野里的第一行，和它离视口顶边多远 */
  id: string;
  off: number;
  /** 离开最底时是哪一次回复，写它触发的时间（卡片用，见 term-follow.ts 的 comesBack） */
  reply?: number;
}
const kept: Record<Host, Map<string, Anchor>> = { card: new Map(), full: new Map() };

/** 贴着底的不用记（null）：回来就是从底部开始 */
export function keepPlace(host: Host, convId: string, anchor: Anchor | null) {
  if (anchor) kept[host].set(convId, anchor);
  else kept[host].delete(convId);
}
/** 接着 host 那边记的。记下的那一行现在还在不在：整页不写的行（用量）换成它后面的第一行；不在了（重连以后换过对象，行都是新的）就当没记过 */
export function placeOf(
  host: Host,
  convId: string,
  items: readonly { id: string }[],
  lines: readonly { id: string }[],
): Anchor | null {
  const anchor = kept[host].get(convId);
  if (!anchor) return null;
  const has = (x: { id: string }) => items.some((y) => y.id === x.id);
  if (has(anchor)) return anchor;
  const at = lines.findIndex((l) => l.id === anchor.id);
  const next = at < 0 ? undefined : lines.slice(at).find(has);
  return next ? { ...anchor, id: next.id } : null;
}
