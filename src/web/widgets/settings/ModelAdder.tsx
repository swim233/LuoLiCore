import { useEffect, useRef, useState } from 'react';
import { Button, Spinner } from '@luoli/ui/controls';
import { Checkbox, Input } from '@luoli/ui/forms';
import type { ListedModel, NewSourceModel } from '../../../server/types';
import { useLinkPhase } from '../../model/link';
import { dropList, fetchModels, useAdder } from '../../model/sources';
import { FALLBACK_READY, listedInfo, searchModels, toModel } from '../../model/sources-rules';
import { PickSearch } from './user-parts';

/* 给一个来源（或「新来源」表单）加模型：「获取模型列表」从接口取来勾选，「手动填写」打模型 id。取的状态在 model/sources.ts。 */

/** 名单里不到这么多个时不放搜索框 */
const SEARCH_FROM = 9;
/** 名单一次多画几行（上千个模型时不一次全画） */
const PAGE = 100;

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
  const box = useRef<HTMLDivElement>(null);
  const added = new Set(have);
  const found = searchModels(list, query);
  const searching = query.trim() !== '';
  const chosen = list.filter((m) => picked.has(m.id) && !added.has(m.id));

  /* 展开的这一块在右栏下面时，把右栏滚到能看全它。只滚本来就能滚的那一层：overflow 为 hidden 的外层也能用代码滚，
     会把整个窗口推走 */
  useEffect(() => {
    const el = box.current;
    let view = el?.parentElement;
    while (
      view &&
      !(
        /auto|scroll/.test(getComputedStyle(view).overflowY) &&
        view.scrollHeight > view.clientHeight
      )
    )
      view = view.parentElement;
    if (!el || !view) return;
    const over = el.getBoundingClientRect().bottom - view.getBoundingClientRect().bottom + 12;
    if (over > 0) view.scrollBy({ top: over, behavior: 'smooth' });
  }, []);

  return (
    <div className="ms-list" ref={box}>
      {FALLBACK_READY && <p className="st-desc">接口提供上下文长度、是否支持图片时，自动填写。</p>}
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
        className="ms-opts ll-scrollbar"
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
            <span className="ms-opt" key={m.id} title={m.id}>
              <Checkbox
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
                <span className="ms-oname">{m.id}</span>
                <span className="ms-oinfo">{has ? '已添加' : listedInfo(m)}</span>
              </Checkbox>
            </span>
          );
        })}
        {!found.length && <p className="ms-nomatch">没有匹配的模型</p>}
      </div>
      <div className="ms-listfoot">
        <span className="st-desc">
          共 {list.length} 个{searching ? `，匹配 ${found.length} 个` : ''}
        </span>
        <Button size="sm" variant="ghost" onClick={onClose}>
          收起
        </Button>
        <Button
          size="sm"
          variant="primary"
          disabled={!chosen.length}
          onClick={() => onAdd(chosen.map(toModel))}
        >
          {chosen.length ? `添加 ${chosen.length} 个` : '添加'}
        </Button>
      </div>
    </div>
  );
}

export function ModelAdder({
  owner,
  have,
  hasURL,
  onAdd,
  onManual,
}: {
  /** 来源的 id，或 NEW_SOURCE */
  owner: string;
  /** 已经有的模型 id */
  have: readonly string[];
  /** 接口地址填了没有 */
  hasURL: boolean;
  /** 从名单里勾选的几个。添加成了回 true；没成时勾选、名单留着 */
  onAdd: (models: NewSourceModel[]) => boolean | Promise<boolean>;
  /** 手动填写的一个。同上，没成时输入框里的字留着 */
  onManual: (model: NewSourceModel) => boolean | Promise<boolean>;
}) {
  const adder = useAdder();
  const st = adder.phase !== 'idle' && adder.owner === owner ? adder : null;
  const down = useLinkPhase() === 'down';
  // 手动填写开着没有，和怎么开的：点开的把焦点放进框里；没取到时自己展开的不动焦点（人可能正在别的框里打字）
  const [manual, setManual] = useState<false | 'click' | 'fail'>(false);
  const [text, setText] = useState('');
  const root = useRef<HTMLDivElement>(null);
  // 关掉右栏、换了来源：这里卸掉，还没回来的结果作废
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      dropList(owner);
    };
  }, [owner]);
  // 没取到时打开手动填写
  const failed = st?.phase === 'fail';
  useEffect(() => {
    if (failed) setManual((m) => m || 'fail');
  }, [failed]);
  const busy = st?.phase === 'busy';
  const off = busy || !hasURL || down;

  const close = () => {
    dropList(owner);
    window.setTimeout(() => root.current?.querySelector<HTMLElement>('.ms-fetch')?.focus(), 0);
  };
  const id = text.trim();
  const dup = have.includes(id);
  const addManual = async () => {
    if (!id || dup || down) return;
    // 等回复的这段时间里改过输入框的话，不清它
    if (await onManual({ id })) setText((t) => (t.trim() === id ? '' : t));
  };

  return (
    <div className="ms-adder" ref={root}>
      <div className="ms-getrow">
        <Button
          className="ms-fetch"
          aria-disabled={off || undefined}
          title={hasURL ? undefined : '请先填写接口地址'}
          onClick={() => {
            if (!off) void fetchModels(owner);
          }}
        >
          获取模型列表
        </Button>
        <Button
          variant="ghost"
          aria-expanded={!!manual}
          onClick={() => setManual((m) => (m ? false : 'click'))}
        >
          手动填写
        </Button>
        {busy && (
          <span className="set-probe-note" role="status">
            <Spinner tone="state" /> 正在获取…
          </span>
        )}
        {st?.phase === 'fail' && (
          <span className="set-probe-note ms-fail" data-tone="danger" role="status">
            {st.error}
          </span>
        )}
      </div>
      {manual && (
        <div className="ms-addmodel">
          <Input
            autoFocus={manual === 'click'}
            aria-label="模型 id"
            inputClassName="st-mono"
            placeholder="模型 id"
            value={text}
            maxLength={200}
            spellCheck={false}
            onValueChange={setText}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) void addManual();
            }}
          />
          {/* 用 aria-disabled：加完这个 id 马上算重复，原生 disabled 会让带着焦点的钮丢焦点 */}
          <Button aria-disabled={!id || dup || down || undefined} onClick={() => void addManual()}>
            添加
          </Button>
        </div>
      )}
      {st?.phase === 'open' && (
        <List
          list={st.list}
          have={have}
          onClose={close}
          onAdd={async (models) => {
            // 右栏这时可能已经换掉了，那时的名单不归这里收
            if ((await onAdd(models)) && alive.current) close();
          }}
        />
      )}
    </div>
  );
}
