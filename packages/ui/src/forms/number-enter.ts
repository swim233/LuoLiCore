/* 数字输入回车时「框里该显示什么」的纯逻辑（NumberInput 用）。

   Base UI 的 NumberField 打字时不改框里的字（要到失焦才整理成实际的值：min、max 夹住的、小数取整的、前导的零去掉的），
   值本身打字时就已经夹住、已经经 onValueChange 报出去了。所以输入 999、上限 200 时，回车以后值是 200，框里还是 999。
   回车算「定下来」：框里的字要立刻换成失焦时会整理成的样子，焦点不动。
   **回车只换字、不动值**：换上去的字解析回来不是原来那个数的，就不换（回车什么都不做，留给失焦时 Base UI 自己处理）。
   例：默认格式最多显示 3 位小数，打 1.23456 时 Base UI 的值是 1.23456，换成 1.235 再解析回来是 1.235，值变了，所以不换；
   百分比默认不带小数，打 12.345 同理；999 夹成 200、007 变 7、12.50 变 12.5 换了以后还是同一个数，照换。
   只有「框里现在的字就是 Base UI 刚解析过的那一段」才换：
   - 打字中途的字（输入 99 时）回车前不动；字解析不出数字（只有一个「-」）、空着时回车也不换，和失焦时一样；
   - 打完字又用方向键、加减钮改了值的，Base UI 自己已经把字同步了，这里算出来的字和框里的一样，不用换。
   怎么知道「字就是刚解析过的那一段」：输入事件每来一次记一笔（seq），Base UI 解析成功时调 onValueChange，那一刻记下「解析到第几笔、值是多少」；
   回车时两个数相等，说明最后一次输入就是解析成功的那一次。
   这套「第几笔」靠两样东西同时成立：挂在输入框自己身上的原生监听比 React 在根上的监听先到，和 Base UI 在输入事件的处理里同步调 onValueChange。
   哪一样以后变了、对不上时，结果是回车不换字（textOnEnter 返回 null，退回原来的行为），不会出错。
   「换了以后值变不变」分两道：这里事先算一道（displayText：按格式显示出来的字和不限位数时显示的字一样，说明没有丢精度，解析回来还是原来的数）；
   事先算不准的格式（紧凑写法 1.2K 这类 Base UI 解析不回来的）由 NumberInput 在换字以后再核一道，核出来不是同一个数就把字换回去。 */
export interface EnterTrack {
  /** 输入事件来了几次 */
  seq: number;
  /** 最近一次解析成功（onValueChange）时的 seq；-1 是还没有 */
  parsedAt: number;
  /** 最近一次解析成功的值（已经按 min、max 夹住） */
  value: number | null;
}

export const freshTrack = (): EnterTrack => ({ seq: 0, parsedAt: -1, value: null });

/** 框里的字有了一次输入（打字、粘贴、删除、清除钮……） */
export const inputSeen = (t: EnterTrack): EnterTrack => ({ ...t, seq: t.seq + 1 });

/** Base UI 报了一个值（打字解析成功、方向键、加减钮、滚轮……都会报） */
export const valueSeen = (t: EnterTrack, value: number | null): EnterTrack => ({
  ...t,
  parsedAt: t.seq,
  value,
});

/** 回车时框里该换成什么字；不用换（返回 null）：最后一次输入没解析成功、值是空的、框里的字已经是整理好的样子、
    或者换成显示的字会丢精度（display 返回 null） */
export function textOnEnter(
  t: EnterTrack,
  current: string,
  display: (value: number) => string | null,
): string | null {
  if (t.parsedAt !== t.seq || t.value === null) return null;
  const next = display(t.value);
  return next === null || next === current ? null : next;
}

/** 值按格式显示出来的字；显示会丢精度（最多显示几位小数、百分比、货币的默认位数比值低）时返回 null。
    判断办法：同一个格式、把位数放开（小数位最多 20 位；写了有效数字的放到 21 位）显示一遍，两次显示的字一样，说明按格式显示没有取整，解析回来还是这个数。
    格式的选项不合法、放开位数时报错的，也当成会丢精度（null）：宁可不换字。 */
export function displayText(
  value: number,
  locale: Intl.LocalesArgument,
  format: Intl.NumberFormatOptions,
): string | null {
  try {
    const shown = new Intl.NumberFormat(locale, format).format(value);
    const bySignificant =
      format.maximumSignificantDigits !== undefined ||
      format.minimumSignificantDigits !== undefined;
    const full = new Intl.NumberFormat(
      locale,
      bySignificant
        ? { ...format, maximumSignificantDigits: 21 }
        : { ...format, maximumFractionDigits: 20 },
    ).format(value);
    return shown === full ? shown : null;
  } catch {
    return null;
  }
}
