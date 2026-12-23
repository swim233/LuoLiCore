import { memo, useId, useState, useSyncExternalStore } from 'react';
import { Chevron, Time } from '@luoli/ui/controls';
import { motionOn } from '@luoli/ui/motion';
import { bus } from '../model/bus';
import { db } from '../model/db';
import { eventOf, hasFoldedBody, rowEventLine } from '../model/events';
import { textOf } from '../model/parts';
import type { MsgRow } from '../model/types';
import { workers } from '../model/workers';

/* 事件（任务触发、任务超时、监听触发、监听失败，插件写的，worker 做完、作废的）在时间线里不是气泡：居中的一行灰字，没有头像、名字，
   时间放在末尾、小一号。
   这一行不参与发言人的分组，也不带「排队中」。桌面卡片和全屏里的时间线（网页会话、别的会话）共用。
   - 任务触发、任务超时、插件写的：悬停显示事件的完整正文，不能点（插件写的一行字是「插件 {插件名} · 正文第一句」）；
   - 监听触发、监听失败，worker 的：正文可能有几千个字（查到的条目、查不到的原因，工作说明和结论），这一行是个按钮（带 aria-expanded，键盘能操作），
     点一下在下面展开正文（原样文字、保留换行，最高 240 像素，超出在里面滚），再点收起；不放悬停的说明。
     展开、收起时高度平滑地变（样式表里 .evt-body，关动画时直接到位）；时间线的长列表会观察每一条的高度，
     贴着底部时继续贴着，往上翻着时点的这一行不动。展开的状态按消息 id 记在页面里：这一条滚出长列表、被卸下再挂上，仍是展开的 */
const openBodies = new Set<string>();

/* 任务行、worker 行一变就重新拼这一行字；拼出来的字没变的不重画（监听每次执行都推任务，worker 在做时每步都推） */
function subscribe(changed: () => void) {
  const offTasks = bus.on('tasks:update', changed);
  const offWorkers = workers.subscribe(changed);
  return () => {
    offTasks();
    offWorkers();
  };
}
const latest = {
  task: (id: number) => db.tasks.get(id),
  workerTitle: (ref: string) => workers.get().rows[ref]?.title,
};

export const EventLine = memo(function EventLine({ row, isNew }: { row: MsgRow; isNew: boolean }) {
  const type = eventOf(row);
  const bodyId = useId();
  const [open, setOpen] = useState(() => openBodies.has(row.id));
  const body = textOf(row);
  const line = useSyncExternalStore(subscribe, () =>
    type ? rowEventLine(type, row, body, latest) : '',
  );
  if (!type) return null;
  // 「触发 · 内容」中间的点两边各空 6（设计稿里是三个挨着的小块，间隔 6）；不用空格，免得宽度随字体变
  const cut = line.indexOf(' · ');
  const text =
    cut < 0 ? (
      line
    ) : (
      <>
        {line.slice(0, cut)}
        <span className="evt-dot">·</span>
        {line.slice(cut + 3)}
      </>
    );
  const time = <Time clock value={Date.parse(row.createdAt)} />;
  const cls = 'evt' + (isNew && motionOn() ? ' is-new' : '');
  if (!hasFoldedBody(type))
    return (
      <div className={cls} title={body}>
        <span className="evt-text">{text}</span>
        <span className="evt-time">{time}</span>
      </div>
    );
  const toggle = () => {
    const next = !open;
    if (next) openBodies.add(row.id);
    else openBodies.delete(row.id);
    setOpen(next);
  };
  return (
    <div className={cls + ' is-fold'}>
      <button
        type="button"
        className="evt-head"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={toggle}
      >
        <span className="evt-text">{text}</span>
        <span className="evt-time">
          {time}
          {/* 箭头不是按钮的直接子元素（和时间放在一起，免得单独掉到下一行），库的 Chevron 不会自己跟着 aria-expanded 转向，方向用 dir 说 */}
          <Chevron edge="end" dir={open ? 'down' : 'right'} />
        </span>
      </button>
      <div id={bodyId} className="evt-body" data-open={open ? '' : undefined} inert={!open}>
        <div className="evt-body-in ll-inset ll-scrollbar" data-size="sm" tabIndex={0}>
          {body}
        </div>
      </div>
    </div>
  );
});
