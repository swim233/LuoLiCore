import { showSharing } from './mock-sharing';

/* 演示控制里「合并记忆」的四个状态（ADR-0042）。别的状态在模拟设置里改所有者、再点合并走得到 */
export function SharingDemo() {
  return (
    <section>
      <h4>合并记忆</h4>
      <div className="demo-grid">
        <button
          className="dbtn"
          type="button"
          data-act="sharing-joined"
          title="填上私聊「小雨」的用户 id 并合并：网页、CLI、这个私聊用同一份记忆"
          onClick={() => void showSharing('joined')}
        >
          已合并
        </button>
        <button
          className="dbtn"
          type="button"
          data-act="sharing-tidying"
          title="合并了，正在整理重复的记忆：停在这里不自己结束"
          onClick={() => void showSharing('tidying')}
        >
          正在整理
        </button>
        <button
          className="dbtn"
          type="button"
          data-act="sharing-undone"
          title="合并以后又撤销：各会话记忆独立，可以再点「合并」"
          onClick={() => void showSharing('undone')}
        >
          撤销以后
        </button>
        <button
          className="dbtn"
          type="button"
          data-act="sharing-noowner"
          title="没有填所有者，也没有合并"
          onClick={() => void showSharing('noowner')}
        >
          没有填所有者
        </button>
      </div>
    </section>
  );
}
