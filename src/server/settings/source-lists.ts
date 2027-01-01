import type { ModelSource, SourceList } from '../../core/index.js';
import type { ModelPurpose } from '../types.js';
import type { ModelSources, StoredSource } from './model-sources.js';
import { sessionHeadersOf, type ModelOf, type UploadsOf } from './runtime.js';
import type { Settings } from './settings.js';
import type { SourcePauses } from './source-pauses.js';

/**
 * 一次模型调用能用的几家，排好先后：
 * 1. 这个用途另选了模型的，它排第一；
 * 2. 后面是各来源当前的模型，照来源的先后；同一个来源的同一个模型不重复；
 * 3. 暂停着的挪到最后，相互的先后不变：别家都失败了才试它们，全都暂停着时就是照先后全试一遍。
 * 有几个来源时，每一项另带第 3 条之前的先后（order）。一次调用开始时要一次，从头到尾用它。sources 是照哪一份设置排，不给时照
 * 此刻的
 */
export type SourcesFor = (purpose: 'reply' | ModelPurpose, sources?: ModelSources) => SourceList;

export function createSourceLists({
  settings,
  modelOf,
  uploadsOf = () => undefined,
  pauses,
}: {
  settings: Pick<Settings, 'modelSources'>;
  modelOf: ModelOf;
  uploadsOf?: UploadsOf | undefined;
  pauses?: SourcePauses | undefined;
}): SourcesFor {
  function toModelSource(source: StoredSource, modelId: string, order?: number): ModelSource {
    const model = source.models.find(({ id }) => id === modelId);
    return {
      id: source.id,
      name: source.name,
      model: modelOf(source, modelId),
      sessionHeaders: sessionHeadersOf(source),
      fileUploads: uploadsOf(source),
      images: model?.images ?? true,
      ...(model?.contextLimit == null ? {} : { contextLimit: model.contextLimit }),
      ...(pauses?.pauseOf(source, modelId) ? { paused: true } : {}),
      ...(order === undefined ? {} : { order }),
    };
  }

  return (purpose, { sources, purposes } = settings.modelSources()) => {
    const choice = purpose === 'reply' ? undefined : purposes[purpose];
    const chosen = choice && sources.find(({ id }) => id === choice.source);
    const listed = new Map<ModelSource, StoredSource>();
    const add = (source: StoredSource, modelId: string) =>
      listed.set(
        toModelSource(source, modelId, sources.length > 1 ? listed.size : undefined),
        source,
      );
    if (chosen) add(chosen, choice.model);
    for (const source of sources) {
      if (source !== chosen || source.currentModel !== choice?.model) {
        add(source, source.currentModel);
      }
    }
    const all = [...listed.keys()];
    const [first, ...rest] = [
      ...all.filter(({ paused }) => !paused),
      ...all.filter(({ paused }) => paused),
    ];
    return {
      sources: [first!, ...rest],
      onFailed: (source, kind, statusCode) =>
        pauses?.failed(listed.get(source)!, source.model.modelId, kind, statusCode),
      onSucceeded: (source) => pauses?.worked(listed.get(source)!, source.model.modelId),
    };
  };
}
