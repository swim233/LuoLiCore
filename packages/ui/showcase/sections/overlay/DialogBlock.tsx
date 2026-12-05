import { useState } from 'react';
import { Button } from '../../../src/controls';
import {
  ConfirmDialog,
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
} from '../../../src/overlay';
import type { DialogSize } from '../../../src/overlay';
import { Stage } from '../../components/Stage';
import { DIALOG_HUES } from '../../lib/dialog-hues';
import { Group } from '../controls/shared';

/* 「对话框和确认框」一块：三种大小、内容很长、嵌套确认框、普通确认和危险确认、几种光的颜色（窗体是光面，光的颜色由用的地方给） */
const SIZES: readonly (readonly [DialogSize, string])[] = [
  ['sm', '小 360'],
  ['md', '中 480'],
  ['lg', '大 640'],
];

function Sized({ size }: { size: DialogSize }) {
  return (
    <Dialog>
      <DialogTrigger render={<Button size="sm" />} data-dlg={`size-${size}`}>
        {SIZES.find(([s]) => s === size)?.[1]}
      </DialogTrigger>
      <DialogContent size={size} closable>
        <DialogTitle>设置分组</DialogTitle>
        <DialogDescription>
          宽度 {size === 'sm' ? 360 : size === 'md' ? 480 : 640}
        </DialogDescription>
        <DialogBody>
          <p>选择此分组下要显示的设置项。</p>
        </DialogBody>
        <DialogFooter>
          <DialogClose render={<Button />}>关闭</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Long() {
  return (
    <Dialog>
      <DialogTrigger render={<Button />} data-dlg="long">
        内容很长
      </DialogTrigger>
      <DialogContent closable>
        <DialogTitle>用户协议</DialogTitle>
        <DialogDescription>请阅读以下条款。</DialogDescription>
        <DialogBody data-demo="dlg-body">
          {Array.from({ length: 40 }, (_, i) => (
            <p key={i}>
              第 {i + 1} 条：本服务按现状提供，使用时请遵守相关规定，具体条款以页面公布的为准。
            </p>
          ))}
        </DialogBody>
        <DialogFooter>
          <DialogClose render={<Button />}>不同意</DialogClose>
          <DialogClose render={<Button variant="primary" />}>同意</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Nested() {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  return (
    <div className="sc-ov-cell">
      <Dialog>
        <DialogTrigger render={<Button />} data-dlg="nested">
          嵌套确认框
        </DialogTrigger>
        <DialogContent closable>
          <DialogTitle>会话设置</DialogTitle>
          <DialogDescription>管理此会话。</DialogDescription>
          <DialogBody>
            <p>删除此会话会连它的任务一起删除。</p>
          </DialogBody>
          <DialogFooter>
            <Button variant="danger" onClick={() => setOpen(true)} data-dlg="nested-open">
              删除会话…
            </Button>
            <DialogClose render={<Button />}>关闭</DialogClose>
          </DialogFooter>
          <ConfirmDialog
            open={open}
            onOpenChange={setOpen}
            tone="danger"
            title="删除此会话？"
            description="删除后无法恢复。"
            confirmLabel="删除"
            onConfirm={() => setNote('已点击「删除」')}
          />
        </DialogContent>
      </Dialog>
      <span className="sc-ov-cap" data-demo="dlg-nested-note">
        {note}
      </span>
    </div>
  );
}

function Confirms() {
  const [note, setNote] = useState('');
  return (
    <div className="sc-ov-cell">
      <div className="sc-ov-icons">
        <ConfirmDialog
          trigger={<Button data-dlg="confirm">普通确认</Button>}
          title="恢复默认布局？"
          description="部件的位置和大小会回到默认的样子。"
          confirmLabel="恢复"
          onConfirm={() => setNote('普通确认 · 恢复')}
          onOpenChange={(o, d) =>
            !o && d.reason !== 'close-press' && setNote(`普通确认 · 关闭（${d.reason}）`)
          }
        ></ConfirmDialog>
        <ConfirmDialog
          trigger={
            <Button variant="danger" data-dlg="confirm-danger">
              危险确认
            </Button>
          }
          tone="danger"
          title="清空此会话？"
          description="全部消息会一起删除，删除后无法恢复。"
          confirmLabel="清空"
          onConfirm={() => setNote('危险确认 · 清空')}
          onOpenChange={(o, d) =>
            !o && d.reason !== 'close-press' && setNote(`危险确认 · 关闭（${d.reason}）`)
          }
        />
      </div>
      <span className="sc-ov-cap" data-demo="dlg-confirm-note">
        {note || '（点击后显示结果）'}
      </span>
    </div>
  );
}

/* 光的颜色：四扇窗体同时摆着（非模态、放在各自的格子里、不要遮罩、焦点不进去），和对话框实际打开时是同一个 DialogContent；
   颜色就是 hue 传的，默认那一扇不传（库的 --ll-dialog-hue） */
function Hues() {
  return (
    <div className="sc-dlg-hues" data-demo="dlg-hues">
      {DIALOG_HUES.map((h) => (
        <div key={h.key} className="sc-dlg-hue" data-dlg-hue={h.key}>
          <span className="sc-ov-cap">{h.label}</span>
          <HueBox hue={h.hue} />
        </div>
      ))}
    </div>
  );
}

function HueBox({ hue }: { hue: string | undefined }) {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  return (
    <div className="sc-dlg-box" ref={setBox}>
      {box && (
        <Dialog open modal={false} disablePointerDismissal>
          <DialogContent
            size="sm"
            hue={hue}
            container={box}
            initialFocus={false}
            finalFocus={false}
          >
            <DialogTitle>清空此会话？</DialogTitle>
            <DialogDescription>全部消息会一起删除，删除后无法恢复。</DialogDescription>
            <DialogFooter>
              <Button>取消</Button>
              <Button variant="danger">清空</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

export function DialogBlock() {
  return (
    <Group id="ov-dialog">
      <Stage kind="page">
        <div className="sc-ov-row-demo" data-demo="dlg-real">
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">三种尺寸</span>
            <div className="sc-ov-icons">
              {SIZES.map(([s]) => (
                <Sized key={s} size={s} />
              ))}
            </div>
          </div>
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">内容很长</span>
            <Long />
          </div>
          <Nested />
          <Confirms />
        </div>
      </Stage>
      <Stage kind="page">
        <Hues />
      </Stage>
    </Group>
  );
}
