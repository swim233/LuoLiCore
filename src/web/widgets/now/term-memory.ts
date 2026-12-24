/* 终端「往上翻着」时记下的位置（换到别的全屏、终端重建以后回来时停在原来看的那一行）。纯逻辑，记在哪见 Terminal.tsx 的 termMemory。 */
export interface TermMemory {
  /** 视野里的第一行和它离视口顶边多远 */
  anchor: { id: string; off: number };
  /** 记下那一刻的最后一行：回来时最后一行换了，说明下面来了新内容 */
  lastId: string | undefined;
}

/**
 * 此刻该记下的：往上翻着（不贴底）而且有视野里的第一行时记一份，贴底的不用记（回来就是从底部开始）。
 * 要边翻边记，不能等终端卸掉时才记：会话从「服务说的上次回复」换成新来的回复时，新的终端先渲染、旧的才卸掉，
 * 新的读到的是还没写进去的空的，往上翻着的人就被拉回底部了
 */
export function memoryToKeep(
  stick: boolean,
  anchor: TermMemory['anchor'] | null,
  lastId: string | undefined,
): TermMemory | null {
  return !stick && anchor ? { anchor, lastId } : null;
}

/** 记下的还能不能用：记着的那一项还在终端里。不在了（重连以后这个会话换过对象，行都是新的）就当没记过，从底部开始 */
export function usableMemory(
  memory: TermMemory | undefined,
  items: readonly { id: string }[],
): TermMemory | undefined {
  return memory && items.some((x) => x.id === memory.anchor.id) ? memory : undefined;
}
