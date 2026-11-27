import { useRef, useState } from 'react';
import { Button, Chevron, Fold, Tag } from '../../../src/controls';
import { Stage } from '../../components/Stage';
import { Group, PanelEnv, useStageKind } from './shared';

/* 「折叠」一块：气泡里思考和工具调用的折叠、任务部件的「已结束」 */

const THINK = '先看一下群里刚才聊到哪儿了，再决定要不要查一下那个网址。';
const ARGS = '{\n  "url": "https://example.com/post/42"\n}';
const OUT = '# 一篇文章\n\n正文一共 1,203 个字符……';

/* 折叠的几种状态：收着、展开、悬停（强制成悬停的样子）、键盘焦点（强制成键盘焦点的样子） */
const FOLD_STATES: readonly (readonly [string, boolean, string])[] = [
  ['closed', false, ''],
  ['open', true, ''],
  ['hover', false, 'sc-hover'],
  ['focus', false, 'sc-focus'],
];

/** 思考的折叠：Fold，头是一枚 soft、accent 的 Tag（里面带 Chevron，箭头在胶囊里面），展开的框是 inset（sm） */
function MergedThink({ open, cls }: { open: boolean; cls: string }) {
  return (
    <Fold
      className="sc-m-fold sc-m-think"
      defaultOpen={open}
      head={
        <Tag variant="soft" tone="accent" className="sc-m-tag-gap">
          思考了 3 秒
          <Chevron />
        </Tag>
      }
      headClassName={`sc-m-think-head ${cls}`}
    >
      <div className="ll-inset sc-m-foldbody" data-size="sm">
        {THINK}
      </div>
    </Fold>
  );
}
function MergedTool({ open, cls }: { open: boolean; cls: string }) {
  return (
    <Fold
      className="sc-m-fold sc-m-tool"
      headClassName={cls}
      defaultOpen={open}
      head={
        <>
          <span>◇ fetch · https://example.com/post/42</span>
          <span className="ok">✓ 0.8s</span>
          <Chevron />
        </>
      }
    >
      <div className="ll-inset sc-m-foldbody" data-size="sm">
        <div className="fold-k">参数</div>
        <pre className="fold-pre">{ARGS}</pre>
        <div className="fold-k">结果 · 共 1,203 字符</div>
        <pre className="fold-pre">{OUT}</pre>
      </div>
    </Fold>
  );
}

const ENDED_ROWS = ['每天 08:00 说说天气', '周五提醒小明交周报', '下周一 09:00 开会前提醒'];
/* 展开后的内容：几行任务（行的样子是下面「列表行」那一块的事，这里只用来撑出高度） */
const endedRows = () =>
  ENDED_ROWS.map((t) => (
    <div role="listitem" key={t} className="sc-ended-row">
      {t}
    </div>
  ));

const ENDED_STATES = FOLD_STATES;

export function FoldBlock() {
  const kind = useStageKind();
  const [open, setOpen] = useState(false);
  const [n, setN] = useState(0);
  const [baseN, setBaseN] = useState(0);
  const [lockedN, setLockedN] = useState(0);
  const lockedWrap = useRef<HTMLDivElement>(null);
  return (
    <Group id="ctl-fold">
      <Stage kind={kind}>
        <div className="sc-fold-demos">
          <div data-demo="fold-basic-wrap">
            <span className="sc-stage-tag">
              不受控 · 回调 <b data-demo-count="fold-basic">{baseN}</b> 次
            </span>
            <Fold
              onOpenChange={() => setBaseN((c) => c + 1)}
              head={
                <>
                  已结束（3）
                  <Chevron />
                </>
              }
              data-demo="fold-basic"
            >
              <p className="sc-fold-p">收起时 Tab 键跳过：</p>
              <button type="button" className="ll-btn" data-demo="fold-inner-btn">
                里面的按钮
              </button>
            </Fold>
          </div>
          <div data-demo="fold-controlled-wrap">
            <span className="sc-stage-tag">受控</span>
            <Fold
              open={open}
              onOpenChange={(v) => {
                setOpen(v);
                setN((c) => c + 1);
              }}
              head={
                <>
                  受控的折叠
                  <Chevron />
                </>
              }
              data-demo="fold-controlled"
            >
              <div className="ll-inset sc-m-foldbody" data-size="sm">
                展开着：{String(open)}
              </div>
            </Fold>
            <div className="sc-pill-row" style={{ marginTop: 8 }}>
              <Button size="sm" onClick={() => setOpen(true)} data-demo="fold-ext-open">
                展开
              </Button>
              <Button size="sm" onClick={() => setOpen(false)} data-demo="fold-ext-close">
                收起
              </Button>
              <span className="sc-stage-tag">
                点击 <b data-demo-count="fold">{n}</b> 次
              </span>
            </div>
          </div>
          <div data-demo="fold-locked-wrap" ref={lockedWrap}>
            <span className="sc-stage-tag">
              受控，始终收起 · 回调 <b data-demo-count="fold-locked">{lockedN}</b> 次
            </span>
            <Fold
              open={false}
              onOpenChange={() => setLockedN((c) => c + 1)}
              head={
                <>
                  始终收起
                  <Chevron />
                </>
              }
              data-demo="fold-locked"
            >
              <div className="ll-inset sc-m-foldbody" data-size="sm">
                仅查找命中的一行
              </div>
            </Fold>
            <div className="sc-pill-row" style={{ marginTop: 8 }}>
              <Button
                size="sm"
                onClick={() => {
                  /* 浏览器页面内查找命中收着的内容时做的就是这件事：把 details 的 open 改成 true（随后发 toggle 事件） */
                  const el = lockedWrap.current?.querySelector('details');
                  if (el) el.open = true;
                }}
                data-demo="fold-locked-sim"
              >
                模拟查找命中
              </Button>
            </div>
          </div>
          <div data-demo="fold-defaultopen-wrap">
            <span className="sc-stage-tag">defaultOpen · 标签作头</span>
            <Fold
              defaultOpen
              data-demo="fold-tagged"
              head={
                <Tag variant="soft" tone="accent" className="sc-m-tag-gap">
                  思考了 3 秒
                  <Chevron />
                </Tag>
              }
            >
              <div className="ll-inset sc-m-foldbody" data-size="sm">
                {THINK}
              </div>
            </Fold>
          </div>
        </div>
      </Stage>
      <h4 className="sc-h4">气泡里的思考</h4>
      <Stage kind={kind}>
        <PanelEnv>
          <div className="sc-env-text">
            {FOLD_STATES.map(([st, open, cls]) => (
              <MergedThink key={st} open={open} cls={cls} />
            ))}
          </div>
        </PanelEnv>
      </Stage>
      <h4 className="sc-h4">气泡里的工具调用</h4>
      <Stage kind={kind}>
        <PanelEnv>
          <div className="sc-env-text">
            {FOLD_STATES.map(([st, open, cls]) => (
              <MergedTool key={st} open={open} cls={cls} />
            ))}
          </div>
        </PanelEnv>
      </Stage>
      <h4 className="sc-h4">任务部件的「已结束」</h4>
      <Stage kind={kind}>
        <PanelEnv>
          <div className="sc-env-col sc-env-ended">
            {ENDED_STATES.map(([st, open, cls]) => (
              <Fold
                key={st}
                className="task-ended sc-m-ended"
                headClassName={`sc-m-more ${cls}`}
                defaultOpen={open}
                head={
                  <>
                    已结束（3）
                    <Chevron />
                  </>
                }
              >
                <div className="sc-m-wrap">{endedRows()}</div>
              </Fold>
            ))}
          </div>
        </PanelEnv>
      </Stage>
      <h4 className="sc-h4">试用</h4>
      <Stage kind={kind}>
        <div className="sc-fold-demos">
          <div data-demo="ended-merged">
            <div className="sc-ctx sc-env-col sc-env-ended-live">
              <Fold
                className="task-ended sc-m-ended"
                headClassName="sc-m-more"
                data-demo="ended-fold"
                head={
                  <>
                    已结束（3）
                    <Chevron />
                  </>
                }
              >
                <div className="sc-m-wrap">{endedRows()}</div>
              </Fold>
            </div>
          </div>
        </div>
      </Stage>
    </Group>
  );
}
