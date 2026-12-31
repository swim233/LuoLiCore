import { DEFAULT_LABELS, Markdown } from '@luoli/ui/chat';
import { Spinner } from '@luoli/ui/controls';
import { IconCheck, IconFile, IconX } from '@luoli/ui/icons';
import type { WorkerDetail, WorkerPart, WorkerStep } from '../../../server/types';
import { formatBytes } from '../../model/detail-rules';
import { partMs } from '../../model/worker-rules';
import { paramRows, paramsValue } from '../../widgets/now/detail';
import { IconArrow } from '../event-icons';

/* 一个 worker 的内容：结论、失败原因、保存的文件，和一步里的思考、工具、结果。时间线的展开和详情窗共用 */
export function Conclusion({ d }: { d: Pick<WorkerDetail, 'conclusion' | 'error'> }) {
  if (d.error !== undefined)
    return (
      <p className="wk-text" data-bad="">
        {d.error}
      </p>
    );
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
          <IconFile />
          <span className="wk-file-name" title={f.name}>
            {f.name}
          </span>
          <small>{`${formatBytes(f.bytes)} · ${f.ref}`}</small>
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
      <>
        <small>{p.type === 'reasoning' ? '思考' : '回复'}</small>
        <p className="wk-text">
          {p.text}
          {p.truncated ? '…' : ''}
        </p>
        {p.truncated && <small>{cut(p.chars)}</small>}
      </>
    );
  const ms = partMs(p);
  const bad = p.ok === false ? '' : undefined;
  return (
    <section className="wk-tool">
      <div className="wk-tool-head">
        <IconArrow />
        <b>{p.title ?? p.name}</b>
        <span title={p.summary}>{p.summary}</span>
        <small data-bad={bad}>
          {!p.endedAt ? <Spinner /> : bad === '' ? <IconX /> : <IconCheck />}
          {ms !== undefined && `${(ms / 1000).toFixed(1)}s`}
        </small>
      </div>
      <small>{DEFAULT_LABELS.params}</small>
      <pre className="ll-io ll-scrollbar">{params(p.input)}</pre>
      {p.output && (
        <>
          <small>{DEFAULT_LABELS.result(p.output.chars, p.output.truncated)}</small>
          {p.output.text && <pre className="ll-io ll-scrollbar">{p.output.text}</pre>}
        </>
      )}
      {p.error !== undefined && (
        <>
          <small data-bad="">{DEFAULT_LABELS.error}</small>
          <pre className="ll-io ll-scrollbar" data-bad="">
            {p.error}
          </pre>
        </>
      )}
      {!p.endedAt && <small>{DEFAULT_LABELS.calling}</small>}
    </section>
  );
}

export function StepBody({ step, running }: { step: WorkerStep; running: boolean }) {
  return (
    <>
      {running && !step.parts.length && <small>{DEFAULT_LABELS.thinking}</small>}
      {step.parts.map((p, i) => (
        <Part key={i} p={p} />
      ))}
      {!!step.omitted && <small>{`另有 ${step.omitted} 项未保留`}</small>}
    </>
  );
}
