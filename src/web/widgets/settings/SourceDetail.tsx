import { useRef, useState } from 'react';
import { Seg, Switch } from '@luoli/ui/controls';
import { ConfirmDialog } from '@luoli/ui/overlay';
import type { ModelSource } from '../../../server/types';
import { useLinkPhase } from '../../model/link';
import { problemText } from '../../model/settings-rules';
import {
  dropDrafts,
  patchSource,
  removeSource,
  useModelSources,
  useSourceDraft,
} from '../../model/sources';
import { draftedFields, usingSource } from '../../model/sources-rules';
import { changedToast } from './changed-toast';
import { DraftBar } from './DraftBar';
import { ActionRow, Row, SecBlock, TwoCols } from './parts';
import { Endpoint, saveSource } from './SourceEndpoint';
import { Models } from './SourceModels';
import { SourceMark } from './Sources';
import { PageHead } from './Stage';

/* 一个来源的详情：左边接口（SourceEndpoint.tsx）、右边模型（SourceModels.tsx），下面是其他几项和删除 */

const FILES_DAYS = [1, 7, 30] as const;

function Other({ source }: { source: ModelSource }) {
  const down = useLinkPhase() === 'down';
  const save = (patch: Parameters<typeof patchSource>[1], label: string) =>
    void patchSource(source.id, patch).then((out) =>
      changedToast(out, `sources:other:${source.id}:${label}`, `已保存：${label}`),
    );
  return (
    <SecBlock title="其他">
      <Row name="附加会话请求头" desc="开启时，请求附加请求头 X-Session-Id，值为会话 id。">
        <Switch
          aria-label="附加会话请求头"
          checked={source.sessionHeader}
          disabled={down}
          onChange={(sessionHeader) => save({ sessionHeader }, '附加会话请求头')}
        />
      </Row>
      <Row name="通过 Files API 发送图片" desc="须模型服务支持，如 DeepSeek 官方 API。">
        <Switch
          aria-label="通过 Files API 发送图片"
          checked={source.filesApi}
          disabled={down}
          onChange={(filesApi) => save({ filesApi }, '通过 Files API 发送图片')}
        />
      </Row>
      {source.filesApi && (
        <Row name="文件保留时间">
          <Seg
            className="set-seg"
            label="文件保留时间"
            value={String(source.filesApiDays)}
            disabled={down}
            items={FILES_DAYS.map((n) => [String(n), `${n} 天`] as const)}
            onPick={(v) =>
              save({ filesApiDays: Number(v) as (typeof FILES_DAYS)[number] }, '文件保留时间')
            }
          />
        </Row>
      )}
    </SecBlock>
  );
}

function Remove({ source, only }: { source: ModelSource; only: boolean }) {
  const down = useLinkPhase() === 'down';
  const [asking, setAsking] = useState(false);
  const { id, name } = source;
  return (
    <SecBlock>
      <ActionRow tone="danger" disabled={only || down} onClick={() => setAsking(true)}>
        删除来源
      </ActionRow>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={`删除来源「${name}」？`}
        description="其中的 API key 与模型一并删除，无法撤销。用到它的用途改为与回复相同。"
        cancelLabel="返回"
        confirmLabel="删除"
        tone="danger"
        onConfirm={() =>
          void removeSource(id).then((out) =>
            changedToast(out, 'sources:remove:' + id, `已删除：${name}`),
          )
        }
      />
    </SecBlock>
  );
}

/** 接口的草稿：放弃、保存 */
function EndpointBar({ source }: { source: ModelSource }) {
  const d = useSourceDraft(source.id);
  return (
    <DraftBar
      n={draftedFields(d.drafts, source).length}
      busy={d.applying}
      problem={d.footError && problemText(d.footError, '')}
      onDrop={() => dropDrafts(source.id)}
      onSave={() => void saveSource(source.id)}
    />
  );
}

export function SourceDetail({ id }: { id: string }) {
  const state = useModelSources();
  /* 刚删掉的：这一页还在淡出，留着最后的样子 */
  const last = useRef<ModelSource | undefined>(undefined);
  const source = state?.sources.find((s) => s.id === id) ?? last.current;
  last.current = source;
  if (!state || !source) return null;
  return (
    <>
      <PageHead title={source.name}>
        <SourceMark source={source} using={usingSource(state.sources) === id} />
      </PageHead>
      <div className="set-in">
        <TwoCols
          left={<Endpoint source={source} />}
          right={<Models source={source} />}
          wide={
            <>
              <Other source={source} />
              <Remove source={source} only={state.sources.length < 2} />
            </>
          }
        />
      </div>
      <EndpointBar source={source} />
    </>
  );
}
