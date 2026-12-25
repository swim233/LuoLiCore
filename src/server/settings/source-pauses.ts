import { isSourceDown, type FailureKind, type Logger } from '../../core/index.js';
import { systemClock, type Clock } from '../tasks/service.js';
import type { StoredSource } from './model-sources.js';
import type { Settings } from './settings.js';

// 暂停着的模型来源：不久前失败过的，所有会话都先用别家（怎么排见 source-lists.ts）。只记在内存里，重启就忘。
//
// 一次请求用的是哪一份来源，认 StoredSource 这个对象：改了来源的任何一项，它就换成新的一个，记在旧的名下的暂停随之作废，改之前
// 发出去的请求后来成了、败了也都不算。只调先后的不换。

/** 暂停多久；再次失败时重新算 */
const pauseMs = 5 * 60_000;

/** 暂停的是整个来源，还是只有它的一个模型；不暂停的为 undefined */
function scopeOf(
  kind: FailureKind,
  statusCode: number | undefined,
): 'source' | 'model' | undefined {
  if (isSourceDown({ kind, statusCode })) return 'source';
  switch (kind) {
    case 'auth':
    case 'timeout':
    case 'not-found':
    case 'rate-limit':
    case 'server':
      return 'model';
    // 是这次的内容不收，或者只是这次断了
    default:
      return undefined;
  }
}

type Pause = {
  source: StoredSource;
  /** 没有时是整个来源 */
  modelId: string | undefined;
  failure: FailureKind;
  until: Date;
  timer: unknown;
};

export type SourcePauses = {
  /** 用这个来源的这个模型失败了、不再试了：该暂停的暂停。只有一个来源时不暂停 */
  failed: (source: StoredSource, modelId: string, kind: FailureKind, statusCode?: number) => void;
  /** 用这个来源的这个模型请求成功了：暂停着的马上恢复。来源的别的模型各自的暂停不动 */
  worked: (source: StoredSource, modelId: string) => void;
  /** 这个来源的这个模型因为哪种失败暂停、到什么时候；没有暂停时为 undefined。整个来源和它各有一个暂停时，是晚到的那个 */
  pauseOf: (
    source: StoredSource,
    modelId: string,
  ) => { failure: FailureKind; until: Date } | undefined;
};

/** onChange：有来源开始暂停、恢复、到时间了，或者又失败、暂停的时间变了。因为改了设置而恢复的不调，设置的通知里已经有了 */
export function createSourcePauses({
  settings,
  onChange,
  logger,
  clock = systemClock,
}: {
  settings: Pick<Settings, 'modelSources' | 'subscribe'>;
  onChange: () => void;
  logger: Logger;
  clock?: Clock;
}): SourcePauses {
  const pauses = new Set<Pause>();

  const isCurrent = (source: StoredSource) => {
    const { sources } = settings.modelSources();
    return sources.length > 1 && sources.includes(source);
  };

  function resume(pause: Pause, reason: 'expired' | 'worked' | 'changed'): void {
    pauses.delete(pause);
    clock.clearTimeout(pause.timer);
    const { source, modelId } = pause;
    logger.info(
      { sourceId: source.id, ...(modelId === undefined ? {} : { modelId }), reason },
      'model.source_resumed',
    );
  }

  settings.subscribe(() => {
    for (const pause of pauses) if (!isCurrent(pause.source)) resume(pause, 'changed');
  });

  return {
    failed(source, modelId, kind, statusCode) {
      const scope = scopeOf(kind, statusCode);
      if (!scope || !isCurrent(source)) return;
      const paused = scope === 'model' ? modelId : undefined;
      for (const pause of pauses) {
        if (pause.source !== source || pause.modelId !== paused) continue;
        clock.clearTimeout(pause.timer);
        pauses.delete(pause);
      }
      const until = new Date(clock.now().getTime() + pauseMs);
      const pause: Pause = {
        source,
        modelId: paused,
        failure: kind,
        until,
        timer: clock.setTimeout(() => {
          resume(pause, 'expired');
          onChange();
        }, pauseMs),
      };
      pauses.add(pause);
      logger.warn(
        {
          sourceId: source.id,
          ...(paused === undefined ? {} : { modelId: paused }),
          failure: kind,
          ...(statusCode === undefined ? {} : { statusCode }),
          until: until.toISOString(),
        },
        'model.source_paused',
      );
      onChange();
    },

    worked(source, modelId) {
      const ended = [...pauses].filter(
        (pause) =>
          pause.source === source && (pause.modelId === undefined || pause.modelId === modelId),
      );
      if (ended.length === 0) return;
      for (const pause of ended) resume(pause, 'worked');
      onChange();
    },

    pauseOf(source, modelId) {
      if (!isCurrent(source)) return undefined;
      const now = clock.now();
      return [...pauses]
        .filter(
          (pause) =>
            pause.source === source &&
            (pause.modelId === undefined || pause.modelId === modelId) &&
            pause.until > now,
        )
        .sort((a, b) => b.until.getTime() - a.until.getTime())[0];
    },
  };
}
