import { useRef } from 'react';
import { Button } from '@luoli/ui/controls';
import { ConfirmDialog } from '@luoli/ui/overlay';
import type { SettingsKept } from '../../../server/types';
import { useLinkPhase } from '../../model/link';
import {
  askForget,
  cancelForget,
  cancelUninstall,
  confirmForget,
  confirmUninstall,
  usePluginsUi,
} from '../../model/plugins';
import {
  KEPT_NOTE,
  KEPT_REASON,
  KEPT_TITLE,
  forgetText,
  keptId,
  keptName,
  keptTotal,
  uninstallText,
} from '../../model/plugins-rules';
import { useSettings } from '../../model/settings';
import { toast } from '../../state/ui';
import { SecBlock } from './parts';
import { pickOf } from './pick';
import { PageHead } from './Stage';
import { Codes, LampRow } from './tool-parts';

/* 设置文件里留着的设置（没有对应的插件或设置项）：列表最后的一行，和详情里一处一张卡片，各能删除。
   卸载插件、删除保留的设置的两个确认框也在这里，挂在窗口上 */

export function KeptRow() {
  const { kept } = useSettings();
  return (
    <LampRow
      lamp="off"
      name={KEPT_TITLE}
      desc="没有对应的插件或设置项，原样保留，不生效。"
      pick={pickOf({ t: 'kept' })}
    >
      <span className="set-fact">{keptTotal(kept)} 项</span>
    </LampRow>
  );
}

function KeptEntry({ k }: { k: SettingsKept }) {
  const busy = usePluginsUi().forgetBusy === keptId(k);
  const down = useLinkPhase() === 'down';
  return (
    <SecBlock
      title={keptName(k)}
      aside={
        <>
          <span className="set-aside">
            {KEPT_REASON[k.reason]} · {k.keys.length} 项
          </span>
          <Button
            variant="link"
            tone="danger"
            className="set-aside-end"
            disabled={down}
            aria-disabled={busy || undefined}
            aria-label={`删除${keptName(k)}保留的设置`}
            data-forget=""
            onClick={() => askForget(k)}
          >
            删除
          </Button>
        </>
      }
    >
      <Codes list={k.keys} />
    </SecBlock>
  );
}

export function KeptDetail() {
  const { kept } = useSettings();
  /* 删光了要退回列表：这一页还在淡出，留着最后的样子 */
  const last = useRef(kept);
  if (kept.length) last.current = kept;
  return (
    <>
      <PageHead title={KEPT_TITLE} />
      <div className="set-in">
        <p className="set-lead">{KEPT_NOTE}</p>
        {last.current.map((k) => (
          <KeptEntry key={keptId(k)} k={k} />
        ))}
      </div>
    </>
  );
}

/* ---------- 确认框 ---------- */

const WAIT_MS = 1000;
/** 删掉一处以后，被点的「删除」跟着没了。等确认框收完，焦点落空了就给原处的下一个「删除」，没有就给这一页 */
function focusAfterForget(at: number) {
  const t0 = performance.now();
  const step = () => {
    if (document.querySelector('.ll-dialog') && performance.now() - t0 < WAIT_MS) {
      requestAnimationFrame(step);
      return;
    }
    const now = document.activeElement;
    if (now && now !== document.body && now.isConnected) return;
    const page = document.querySelector<HTMLElement>('.set-page[data-place="on"]');
    const dels = page?.querySelectorAll<HTMLElement>('[data-forget]') ?? [];
    (dels[Math.min(at, dels.length - 1)] ?? page)?.focus({ preventScroll: true });
  };
  requestAnimationFrame(step);
}

/** 关的动画期间对象可能已经没有，文字留着上一次的 */
export function PluginDialogs() {
  const { uninstalling, forgetting } = usePluginsUi();
  const { plugins, services, kept } = useSettings();
  const p = uninstalling ? plugins.find((x) => x.id === uninstalling) : undefined;
  const k = forgetting ? kept.find((x) => keptId(x) === forgetting) : undefined;
  const pText = useRef({ title: '', description: '' });
  const kText = useRef({ title: '', description: '' });
  if (p) pText.current = uninstallText(p, services);
  if (k) kText.current = forgetText(k);
  const forget = (one: SettingsKept) => {
    const at = kept.findIndex((x) => keptId(x) === keptId(one));
    void confirmForget(one).then((reason) => {
      if (reason === null) {
        toast(`已删除：${keptName(one)}`);
        focusAfterForget(at);
      } else if (typeof reason === 'string') toast(reason, { tone: 'danger' });
    });
  };
  return (
    <>
      <ConfirmDialog
        open={!!p}
        onOpenChange={(open) => {
          if (!open) cancelUninstall();
        }}
        {...pText.current}
        confirmLabel="卸载"
        cancelLabel="返回"
        tone="danger"
        onConfirm={() => {
          if (uninstalling) void confirmUninstall(uninstalling);
        }}
      />
      <ConfirmDialog
        open={!!k}
        onOpenChange={(open) => {
          if (!open) cancelForget();
        }}
        {...kText.current}
        confirmLabel="删除"
        cancelLabel="返回"
        tone="danger"
        onConfirm={() => {
          if (k) forget(k);
        }}
      />
    </>
  );
}
