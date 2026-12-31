import { Button } from '@luoli/ui/controls';
import { Input } from '@luoli/ui/forms';
import { toast } from '@luoli/ui/overlay';
import { useLinkPhase } from '../../model/link';
import { closeDetail, openDetail, settingsNav } from '../../model/settings-nav';
import { problemText } from '../../model/settings-rules';
import {
  NEW_SOURCE,
  addToForm,
  dropFromForm,
  formReady,
  probeAdd,
  resetAdd,
  setAdd,
  submitAdd,
  useAddForm,
} from '../../model/sources';
import type { FieldName } from '../../model/sources-rules';
import { ModelAdder } from './ModelAdder';
import { ErrText, Field, SecBlock, TwoCols } from './parts';
import { SecretBox } from './Secret';
import { DESC, LABEL, TestLine, URL_PLACEHOLDER } from './SourceEndpoint';
import { ModelLine, ModelTable, focusAfterRemove } from './SourceModels';
import { PageHead, SaveBar } from './Stage';

/* 「新来源」：填好以后点「添加来源」才有它，添好了直接打开它的详情。填的字留在页面里，退回去再进来还在 */

async function submit() {
  const id = await submitAdd();
  // 回来以前退回去了、看了别的：不把它打开
  if (id && settingsNav.get().sel?.t === 'source-new') openDetail({ t: 'source', id });
}

function Endpoint() {
  const a = useAddForm();
  const disabled = useLinkPhase() === 'down' || a.submitting;
  const error = (name: FieldName) => {
    const problem = a.errors[name];
    return problem ? <ErrText>{problemText(problem, LABEL[name])}</ErrText> : undefined;
  };
  return (
    <SecBlock title="接口" className="set-fields">
      <Field dataKey="name" label={LABEL.name} error={error('name')}>
        <Input
          aria-label={LABEL.name}
          value={a.name}
          disabled={disabled}
          invalid={!!a.errors.name}
          spellCheck={false}
          onValueChange={(v) => setAdd('name', v)}
        />
      </Field>
      <Field dataKey="baseURL" label={LABEL.baseURL} desc={DESC.baseURL} error={error('baseURL')}>
        <Input
          aria-label={LABEL.baseURL}
          placeholder={URL_PLACEHOLDER}
          spellCheck={false}
          value={a.baseURL}
          disabled={disabled}
          invalid={!!a.errors.baseURL}
          onValueChange={(v) => setAdd('baseURL', v)}
        />
      </Field>
      {(['apiKey', 'headers'] as const).map((name) => (
        <Field key={name} dataKey={name} label={LABEL[name]} desc={DESC[name]} error={error(name)}>
          <SecretBox
            id={'st-new-' + name}
            open
            label={LABEL[name]}
            set={false}
            draft={a[name]}
            multiline={name === 'headers'}
            disabled={disabled}
            invalid={!!a.errors[name]}
            onDraft={(v) => setAdd(name, v ?? '')}
          />
        </Field>
      ))}
      <TestLine probe={a.probe} saving={a.submitting} drafted run={probeAdd} />
    </SecBlock>
  );
}

function Models() {
  const a = useAddForm();
  const ids = a.models.map((m) => m.id);
  return (
    <SecBlock title="模型">
      <ModelTable ids={ids} plain>
        {ids.map((id, i) => (
          <ModelLine
            key={id}
            id={id}
            used={i === 0}
            onRemove={(btn) => {
              const next = focusAfterRemove(btn);
              dropFromForm([id]);
              next();
            }}
          />
        ))}
      </ModelTable>
      <ModelAdder
        owner={NEW_SOURCE}
        have={ids}
        hasURL={!!a.baseURL.trim()}
        onAdd={(models, how) => {
          addToForm(models);
          if (how === 'list')
            toast(`已添加 ${models.length} 个模型`, {
              id: 'sources:add:new',
              action: { label: '撤销', onClick: () => dropFromForm(models.map((m) => m.id)) },
            });
          return true;
        }}
      />
    </SecBlock>
  );
}

export function NewSourceDetail() {
  const a = useAddForm();
  const down = useLinkPhase() === 'down';
  return (
    <>
      <PageHead title="新来源" />
      <div className="set-in">
        <TwoCols left={<Endpoint />} right={<Models />} />
      </div>
      <SaveBar on label="新来源">
        {a.foot && <ErrText>{a.foot}</ErrText>}
        <span className="set-save-sp" />
        <Button
          onClick={() => {
            resetAdd();
            closeDetail();
          }}
        >
          放弃
        </Button>
        <Button
          variant="primary"
          aria-disabled={!formReady(a) || down || a.submitting || undefined}
          onClick={() => void submit()}
        >
          添加来源
        </Button>
      </SaveBar>
    </>
  );
}
