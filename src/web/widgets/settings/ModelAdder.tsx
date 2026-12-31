import { useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { Button, Spinner } from '@luoli/ui/controls';
import { Checkbox, Input } from '@luoli/ui/forms';
import { Popover, PopoverContent, PopoverTrigger } from '@luoli/ui/overlay';
import type { ListedModel, NewSourceModel } from '../../../server/types';
import { useLinkPhase } from '../../model/link';
import { dropList, fetchModels, useAdder } from '../../model/sources';
import { listedInfo, searchModels, toModel } from '../../model/sources-rules';
import { ErrText, useWaiting } from './parts';
import { PickSearch } from './user-parts';

/* 给一个来源（或「新来源」表单）加模型的两颗钮：「获取模型列表」从接口取来，在弹出框里勾选；「手动填写」打模型 id。
   取的状态在 model/sources.ts */

/** 名单里不到这么多个时不放搜索框 */
const SEARCH_FROM = 9;
/** 名单一次多画几行（上千个模型时不一次全画） */
const PAGE = 100;

/** 加进去的：从名单里勾的几个，或者手动填的一个。成了回真；没成时勾选、填的字留着 */
type Add = (models: NewSourceModel[], how: 'list' | 'manual') => boolean | Promise<boolean>;

function List({
  list,
  have,
  onAdd,
  onClose,
}: {
  list: ListedModel[];
  have: readonly string[];
  onAdd: (picked: NewSourceModel[]) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [drawn, setDrawn] = useState(PAGE);
  const added = new Set(have);
  const found = searchModels(list, query);
  const searching = query.trim() !== '';
  const chosen = list.filter((m) => picked.has(m.id) && !added.has(m.id));
  return (
    <>
      {list.length >= SEARCH_FROM && (
        <PickSearch
          label="搜索模型"
          placeholder="搜索模型"
          onSearch={(q) => {
            setQuery(q);
            setDrawn(PAGE);
          }}
        />
      )}
      <div
        className="set-opts"
        role="group"
        aria-label="模型列表"
        onScroll={(e) => {
          const { scrollTop, clientHeight, scrollHeight } = e.currentTarget;
          if (scrollTop + clientHeight >= scrollHeight - clientHeight)
            setDrawn((n) => (n < found.length ? n + PAGE : n));
        }}
      >
        {found.slice(0, drawn).map((m) => {
          const has = added.has(m.id);
          return (
            <Checkbox
              key={m.id}
              className="set-opt"
              checked={has || picked.has(m.id)}
              disabled={has}
              onCheckedChange={(on) =>
                setPicked((p) => {
                  const next = new Set(p);
                  if (on) next.add(m.id);
                  else next.delete(m.id);
                  return next;
                })
              }
            >
              <b title={m.id}>{m.id}</b>
              <small>{has ? '已添加' : listedInfo(m)}</small>
            </Checkbox>
          );
        })}
        {!found.length && <p className="set-opts-none">没有匹配的模型</p>}
      </div>
      <div className="set-opts-foot">
        <span>
          共 {list.length} 个{searching ? `，匹配 ${found.length} 个` : ''}
        </span>
        <Button variant="link" onClick={onClose}>
          收起
        </Button>
        <Button
          variant="primary"
          disabled={!chosen.length}
          onClick={() => onAdd(chosen.map(toModel))}
        >
          {chosen.length ? `添加 ${chosen.length} 个` : '添加'}
        </Button>
      </div>
      <p className="set-opts-tip">接口提供上下文长度、是否支持图片时，自动填写。</p>
    </>
  );
}

/** 弹出框照着卡片摆：左右和卡片齐，从钮的下面 6 出来（钮下面卡片还留了 16） */
interface Place {
  anchor: RefObject<HTMLElement | null>;
  sideOffset: number;
}

function Manual({ have, onAdd, place }: { have: readonly string[]; onAdd: Add; place: Place }) {
  const down = useLinkPhase() === 'down';
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const id = text.trim();
  const off = !id || have.includes(id) || down;
  const add = async () => {
    if (off || !(await onAdd([{ id }], 'manual'))) return;
    // 等回复的这段时间里改过输入框的话，不清它
    setText((t) => (t.trim() === id ? '' : t));
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button />}>手动填写</PopoverTrigger>
      <PopoverContent {...place} align="end" className="set-pop set-pop-manual">
        <Input
          aria-label="模型 id"
          placeholder="模型 id"
          value={text}
          maxLength={200}
          spellCheck={false}
          onValueChange={setText}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            /* 收起以后焦点回到「手动填写」，同一下回车不能再把它按开 */
            e.preventDefault();
            if (!e.repeat) void add();
          }}
        />
        <Button variant="primary" aria-disabled={off || undefined} onClick={() => void add()}>
          添加
        </Button>
      </PopoverContent>
    </Popover>
  );
}

export function ModelAdder({
  owner,
  have,
  hasURL,
  onAdd,
}: {
  /** 来源的 id，或 NEW_SOURCE */
  owner: string;
  /** 已经有的模型 id */
  have: readonly string[];
  /** 接口地址填了没有 */
  hasURL: boolean;
  onAdd: Add;
}) {
  const box = useRef<HTMLDivElement>(null);
  const place = { anchor: box, sideOffset: -10 };
  const adder = useAdder();
  const st = adder.phase !== 'idle' && adder.owner === owner ? adder : null;
  const down = useLinkPhase() === 'down';
  // 退回去了、换了来源：这里卸掉，还没回来的结果作废
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      dropList(owner);
    };
  }, [owner]);
  const busy = st?.phase === 'busy';
  const off = busy || !hasURL || down;
  const wait = useWaiting(
    busy,
    '获取模型列表',
    <>
      <Spinner tone="dim" /> 正在获取…
    </>,
  );
  /* 收起时淡出的那一会儿名单已经没了：留着上一次的 */
  const last = useRef<ListedModel[]>([]);
  if (st?.phase === 'open') last.current = st.list;
  return (
    <div className="set-adder" ref={box}>
      <Popover
        open={st?.phase === 'open'}
        onOpenChange={(open) => {
          if (!open) dropList(owner);
          else if (!off) void fetchModels(owner);
        }}
      >
        <PopoverTrigger
          render={<Button {...wait} />}
          aria-disabled={off || undefined}
          title={hasURL ? undefined : '请先填写接口地址'}
        >
          {wait.children}
        </PopoverTrigger>
        <PopoverContent {...place} align="start" className="set-pop set-pop-list">
          <List
            list={last.current}
            have={have}
            onClose={() => dropList(owner)}
            onAdd={async (models) => {
              if ((await onAdd(models, 'list')) && alive.current) dropList(owner);
            }}
          />
        </PopoverContent>
      </Popover>
      <Manual have={have} onAdd={onAdd} place={place} />
      {st?.phase === 'fail' && <ErrText>{st.error}</ErrText>}
    </div>
  );
}
