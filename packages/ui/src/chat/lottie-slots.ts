/* 同时开着的动态贴纸有上限（纯逻辑）：一张一个 worker，来回翻不能越积越多。 */

export const MAX_STICKERS = 12;

export interface Slot {
  /** 现在看不看得见；要让位时先让看不见最久的 */
  seen(visible: boolean): void;
  free(): void;
}

interface Held {
  /** 从第几步起看不见的；看得见是 null */
  gone: number | null;
  evict(): void;
}

/** freed：刚才有要不到位置的，现在可能要得到了 */
export function createSlots(max: number, freed: () => void) {
  const held = new Set<Held>();
  let clock = 0;
  let refused = false;
  const retry = () => {
    if (!refused) return;
    refused = false;
    freed();
  };
  /** 要一个位置；满了先收回看不见最久的那一个（调它的 evict）。都看得见就没有 */
  return function take(evict: () => void): Slot | null {
    if (held.size >= max) {
      let oldest: Held | undefined;
      for (const h of held) if (h.gone !== null && (!oldest || h.gone < oldest.gone!)) oldest = h;
      if (!oldest) {
        refused = true;
        return null;
      }
      held.delete(oldest);
      oldest.evict();
    }
    const entry: Held = { gone: null, evict };
    held.add(entry);
    return {
      seen(visible) {
        if (visible) entry.gone = null;
        else if (entry.gone === null) {
          entry.gone = ++clock;
          retry();
        }
      },
      free() {
        if (held.delete(entry)) retry();
      },
    };
  };
}
