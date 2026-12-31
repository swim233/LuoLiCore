import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { IconButton, Switch } from '@luoli/ui/controls';
import { IconTrash } from '@luoli/ui/icons';
import type { ModelSource, SourceModel } from '../../../server/types';
import { useLinkPhase } from '../../model/link';
import { addModels, patchModel, removeModel, useSourceDraft } from '../../model/sources';
import { changedToast } from './changed-toast';
import { passFocus } from './focus';
import { ModelAdder } from './ModelAdder';
import { Num } from './num/Num';
import { Mark, SecBlock } from './parts';

/* 来源的「模型」一节：一张表，一个模型一行：id、上下文上限、支持图片、移除；下面两颗钮往里加（ModelAdder.tsx）。改了就存 */

const THOUSAND = 1000;
/** 上下文上限空着时按加号，从多少 k 起 */
const FIRST_LIMIT = 128;

/** 名单的壳子：表头和各行。plain：只有 id 和移除（「新来源」里还没存，别的到详情里再改） */
export function ModelTable({
  ids,
  plain,
  children,
}: {
  ids: readonly string[];
  plain?: boolean;
  children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const count = useRef(ids.length);
  useLayoutEffect(() => {
    const el = list.current;
    /* 加进来的在最下面 */
    if (el && ids.length > count.current) el.scrollTop = el.scrollHeight;
    count.current = ids.length;
  }, [ids.length]);
  if (!ids.length) return null;
  return (
    <div className="set-models" data-plain={plain ? '' : undefined}>
      {!plain && (
        <div className="set-model set-model-h" aria-hidden="true">
          <span />
          <span>上下文上限</span>
          <span>支持图片</span>
          <span />
        </div>
      )}
      <div className="set-model-list" ref={list}>
        {children}
      </div>
    </div>
  );
}

const removeKey = 'button[data-remove]';
/** 点了移除：等这一行没了，焦点给替上来的那一行 */
export function focusAfterRemove(btn: HTMLElement) {
  const list = btn.closest('.set-model-list');
  const at = [...(list?.querySelectorAll(removeKey) ?? [])].indexOf(btn);
  return () =>
    passFocus(btn, () => {
      const rest = [
        ...document.querySelectorAll<HTMLElement>(
          `.set-page[data-place="on"] .set-model-list ${removeKey}`,
        ),
      ];
      return rest[Math.min(at, rest.length - 1)];
    });
}

export function ModelLine({
  id,
  used,
  disabled,
  title = '移除',
  onRemove,
  children,
}: {
  id: string;
  used?: boolean;
  disabled?: boolean;
  title?: string;
  onRemove: (btn: HTMLElement) => void;
  children?: ReactNode;
}) {
  return (
    <div className="set-model" data-key={'model-' + id}>
      <div className="set-model-name">
        <b title={id}>{id}</b>
        {used && <Mark>使用中</Mark>}
      </div>
      {children}
      <IconButton
        size="sm"
        className="set-model-x"
        data-remove=""
        aria-label={`移除 ${id}`}
        aria-disabled={disabled || undefined}
        title={title}
        onClick={(e) => {
          if (!disabled) onRemove(e.currentTarget);
        }}
      >
        <IconTrash />
      </IconButton>
    </div>
  );
}

function ModelRow({ source, model }: { source: ModelSource; model: SourceModel }) {
  const down = useLinkPhase() === 'down';
  const used = model.id === source.currentModel;
  const key = `sources:model:${source.id}:${model.id}`;
  return (
    <ModelLine
      id={model.id}
      used={used}
      disabled={used || down}
      title={used ? '使用中的模型无法移除' : '移除'}
      onRemove={(btn) => {
        const next = focusAfterRemove(btn);
        void removeModel(source.id, model.id).then((out) => {
          changedToast(out, key, `已移除：${model.id}`);
          if (out?.ok) next();
        });
      }}
    >
      <Num
        label={`${model.id} 的上下文上限`}
        value={model.contextLimit}
        min={1}
        scale={THOUSAND}
        unit="k token"
        empty={{ text: '不限', first: FIRST_LIMIT }}
        disabled={down}
        onSave={(contextLimit) =>
          patchModel(source.id, model.id, { contextLimit }).then((out) => {
            changedToast(out, key + ':limit', '已保存：上下文上限');
            return !!out?.ok;
          })
        }
      />
      <span className="set-model-img">
        <Switch
          aria-label={`${model.id} 支持图片`}
          checked={model.images}
          disabled={down}
          onChange={(images) =>
            void patchModel(source.id, model.id, { images }).then((out) =>
              changedToast(out, key + ':images', '已保存：支持图片'),
            )
          }
        />
      </span>
    </ModelLine>
  );
}

export function Models({ source }: { source: ModelSource }) {
  const d = useSourceDraft(source.id);
  const url = d.drafts.baseURL ?? source.baseURL;
  const add = (models: Parameters<typeof addModels>[1]) =>
    addModels(source.id, models).then((out) => {
      changedToast(
        out,
        'sources:add:' + source.id,
        out?.ok ? `已添加 ${out.count} 个模型` : undefined,
      );
      return !!out?.ok;
    });
  const ids = source.models.map((m) => m.id);
  return (
    <SecBlock title="模型" after="上下文超过上限时跳过此模型。不支持图片时，图片以描述代替。">
      <ModelTable ids={ids}>
        {source.models.map((model) => (
          <ModelRow key={model.id} source={source} model={model} />
        ))}
      </ModelTable>
      <ModelAdder key={source.id} owner={source.id} have={ids} hasURL={!!url.trim()} onAdd={add} />
    </SecBlock>
  );
}
