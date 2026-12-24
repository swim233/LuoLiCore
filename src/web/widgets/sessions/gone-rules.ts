/* 移出了上下文的消息在时间线里怎么分组、那一行写什么。「一组」是时间线里挨着的、都移出了的消息，不管是谁说的；
   别的条目（没移出的消息、事件行、段的分隔线、「以下是新消息」）都把它断开 */

export interface GonePos {
  /** 这一组在条目里从哪到哪（含两头） */
  group: [number, number];
  groupFirst: boolean;
  groupLast: boolean;
}

/** gone 按条目给：是不是移出了的消息。返回每个条目在组里的位置；不是移出了的消息是 undefined */
export function gonePositions(gone: readonly boolean[]): (GonePos | undefined)[] {
  const out: (GonePos | undefined)[] = gone.map(() => undefined);
  for (let a = 0; a < gone.length; a++) {
    if (!gone[a]) continue;
    let b = a;
    while (gone[b + 1]) b++;
    for (let i = a; i <= b; i++)
      out[i] = { group: [a, b], groupFirst: i === a, groupLast: i === b };
    a = b;
  }
  return out;
}

export interface GoneMember {
  name: string;
  /** 发言人的标识，洛璃是固定的一个 */
  who: string;
  assistant: boolean;
  /** 相册：一条消息里不止一张图 */
  album: boolean;
}

/** 那一行的字，名字单独给（太长时只截名字）。不写时间：写消息的时间会被看成移除的时间，写移除的时间又和前后消息的先后对不上 */
export interface GoneText {
  name?: string;
  text: string;
}

/** 一组收成一行时写的话。几个人的没有名字 */
export function goneLabel(members: readonly GoneMember[]): GoneText {
  const [one] = members;
  const n = members.length;
  if (!one || members.some((m) => m.who !== one.who)) return { text: `${n} 条消息已移出上下文` };
  const what = one.assistant ? '回复' : '消息';
  return {
    name: one.name,
    text:
      n === 1
        ? `的${one.album && !one.assistant ? '相册' : what}已移出上下文`
        : `的 ${n} 条${what}已移出上下文`,
  };
}
