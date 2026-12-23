import { DEFAULT_LABELS, Markdown } from '@luoli/ui/chat';
import { Code, Spinner } from '@luoli/ui/controls';
import { IconCheck, IconX } from '@luoli/ui/icons';
import type { WorkerDetail, WorkerPart, WorkerStep } from '../../../server/types';
import { formatBytes } from '../../model/detail-rules';
import { partMs } from '../../model/worker-rules';
import { paramRows, paramsValue } from '../../widgets/now/detail';

/* 一个 worker 的内容块：工作说明、结论、失败原因、保存的文件、一步里的思考、工具和结果。时间线的展开和详情窗共用。
   这些只排版、不带框：外面是气泡里的嵌面，或详情窗的右栏 */
export function Instructions({ text }: { text: string }) {
  return <div className="wk-text">{text}</div>;
}
export function Conclusion({ d }: { d: Pick<WorkerDetail, 'conclusion' | 'error'> }) {
  if (d.error !== undefined) return <div className="wk-text wk-bad">{d.error}</div>;
  return (
    <div className="wk-md">
      <Markdown text={d.conclusion ?? ''} hits={false} />
    </div>
  );
}
export function Files({ files }: { files: WorkerDetail['files'] }) {
  return (
    <ul className="wk-files">
      {files.map((f) => (
        <li key={f.ref}>
          <span className="wk-file-name" title={f.name}>
            {f.name}
          </span>
          <span className="wk-dim">{formatBytes(f.bytes)}</span>
          <Code>{f.ref}</Code>
        </li>
      ))}
    </ul>
  );
}

const cut = (chars: number) => `共 ${chars.toLocaleString('en-US')} 字符，这里只有开头`;
/* 参数（接口给的是 JSON 文字，可能截断过）：同「此刻」，对象一个键一行 */
function params(input: string): string {
  const rows = paramRows(paramsValue(input));
  return Array.isArray(rows) ? rows.map(([k, v]) => `${k}: ${v}`).join('\n') : rows;
}

function Part({ p }: { p: WorkerPart }) {
  if (p.type !== 'tool')
    return (
      <div className="wk-part">
        <div className="wk-k">{p.type === 'reasoning' ? '思考' : '回复'}</div>
        <div className="wk-text" data-kind={p.type}>
          {p.text}
          {p.truncated ? '…' : ''}
        </div>
        {p.truncated && <div className="wk-note">{cut(p.chars)}</div>}
      </div>
    );
  const ms = partMs(p);
  return (
    <div className="wk-part">
      <div className="wk-tool">
        <span className="wk-tool-t">{`◇ ${p.title ?? p.name}${p.summary ? ' · ' + p.summary : ''}`}</span>
        {!p.endedAt ? (
          <Spinner />
        ) : (
          <span className={p.ok === false ? 'wk-bad' : 'wk-ok'}>
            {p.ok === false ? '×' : '✓'}
            {ms !== undefined && ` ${(ms / 1000).toFixed(1)}s`}
          </span>
        )}
      </div>
      <div className="wk-k">{DEFAULT_LABELS.params}</div>
      <pre className="wk-pre ll-scrollbar">{params(p.input)}</pre>
      {p.output && (
        <>
          <div className="wk-k">{DEFAULT_LABELS.result(p.output.chars, p.output.truncated)}</div>
          {p.output.text && <pre className="wk-pre ll-scrollbar">{p.output.text}</pre>}
        </>
      )}
      {p.error !== undefined && (
        <>
          <div className="wk-k wk-bad">{DEFAULT_LABELS.error}</div>
          <pre className="wk-pre ll-scrollbar">{p.error}</pre>
        </>
      )}
      {!p.endedAt && <div className="wk-note">{DEFAULT_LABELS.calling}</div>}
    </div>
  );
}

export function StepBody({ step, running }: { step: WorkerStep; running: boolean }) {
  return (
    <div className="wk-step-body">
      {running && !step.parts.length && <div className="wk-note">{DEFAULT_LABELS.thinking}</div>}
      {step.parts.map((p, i) => (
        <Part key={i} p={p} />
      ))}
      {!!step.omitted && <div className="wk-note">{`另有 ${step.omitted} 项未保留`}</div>}
    </div>
  );
}

export function StepMark({ brief: b }: { brief: { running: boolean; bad: boolean } }) {
  if (b.running) return <Spinner />;
  return b.bad ? (
    <IconX className="wk-mark wk-bad" aria-label="失败" />
  ) : (
    <IconCheck className="wk-mark wk-ok" aria-label="成功" />
  );
}
