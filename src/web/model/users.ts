import { toast } from '@luoli/ui/overlay';
import { createStore, useStore } from '@luoli/ui/store';
import type { SettingValue } from '../../server/types';
import { bus } from './bus';
import { isDown, link } from './link';
import { commit, putBack, revert, settings } from './settings';
import {
  CHATS,
  LOGIN_NOTIFY,
  OWNER,
  PRIVATE_USERS,
  isValueItem,
  problemText,
  removeId,
  undoValue,
} from './settings-rules';
import { boundApi } from './sync';
import { putIdBack } from './users-rules';

/* 选人、选群的数据层：在 Telegram 里发过言或私聊过的用户、bot 所在的群（打开右栏时取一次；没取到的重连以后、再打开那一页时重新取），和选人、选群的几项设置
   （两个白名单、所有者、登录通知）的改法。改还是走设置的保存（settings.ts），但一个一个排队做：每一次照上一次存完的名单改自己那一个 id，接连点几个不会互相盖掉。 */

/** 打开面板时取一次的名单 */
interface Fetched<T> {
  /** idle：还没取过；error：最近一次没取到（list 里可能还是上一次的） */
  load: 'idle' | 'loading' | 'ready' | 'error';
  list: T[];
}

function fetched<T>(get: () => Promise<T[]>) {
  const store = createStore<Fetched<T>>({ load: 'idle', list: [] });
  let gen = 0;
  /* 取着的时候又重连了一次：这一次要是没取到，再取一次 */
  let again = false;
  const load = async () => {
    const mine = ++gen;
    again = false;
    // 手上有名单时先留着，取到新的再换：清空的话每次打开都先空一下，小面板跟着先矮后高
    if (store.get().load !== 'ready') store.set({ load: 'loading' });
    try {
      const list = await get();
      if (mine === gen) store.set({ load: 'ready', list });
    } catch {
      if (mine !== gen) return;
      store.set({ load: 'error' });
      if (again) void load();
    }
  };
  return {
    load,
    /** 中栏的概况要名字：还没取过、上次没取到时取一次 */
    ensure: () => {
      const state = store.get().load;
      if (state === 'idle' || state === 'error') void load();
    },
    /** 重新连上了核心服务：上次没取到的重新取 */
    resync: () => {
      const state = store.get().load;
      if (state === 'error') void load();
      else if (state === 'loading') again = true;
    },
    use: () => useStore(store, (s) => s),
    reset: () => {
      gen++;
      store.set({ load: 'idle', list: [] });
    },
  };
}

const users = fetched(async () => (await boundApi().telegramUsers()).users);
export const loadUsers = users.load;
export const ensureUsers = users.ensure;
export function useUsers() {
  const { load, list } = users.use();
  return { load, users: list };
}

const groups = fetched(async () => (await boundApi().telegramGroups()).groups);
export const loadGroups = groups.load;
export const ensureGroups = groups.ensure;
export function useGroups() {
  const { load, list } = groups.use();
  return { load, groups: list };
}

bus.on('link', () => {
  if (link.get().phase !== 'ready') return;
  users.resync();
  groups.resync();
});

/** 测试用 */
export function resetUsers() {
  users.reset();
  groups.reset();
}

let chain: Promise<unknown> = Promise.resolve();
const queue = (job: () => Promise<unknown>) => {
  chain = chain.then(job).catch((e: unknown) => console.error(e));
};

/** 存一项；没存进去时名单弹回去，原因写在底部 */
async function save(name: string, send: () => Promise<boolean>): Promise<boolean> {
  if (await send()) return true;
  const problem = settings.get().errors[name];
  // 没有原因、又连得上：和存着的一样，没有要做的
  if (!problem && !isDown()) return false;
  revert(name);
  toast(problemText(problem ?? { code: 'failed' }, ''), { id: 'user-failed', tone: 'danger' });
  return false;
}
const write = (name: string, value: SettingValue) =>
  save(name, () => commit(name, value, { quiet: true }));

const listNow = (name: string): string[] => {
  const item = settings.get().items[name];
  return isValueItem(item) && Array.isArray(item.value) ? item.value : [];
};

/** 白名单里加、减一个 id，done 是做完以后的提示。撤销只管这一个 */
function setListed(name: string, id: string, on: boolean, done: string) {
  queue(async () => {
    const before = listNow(name);
    if (before.includes(id) === on) return;
    const next = on ? [...before, id] : removeId(before, id);
    if (!(await write(name, next))) return;
    toast(done, {
      id: `${name}:${id}`,
      action: {
        label: '撤销',
        onClick: () =>
          queue(() =>
            write(name, on ? removeId(listNow(name), id) : putIdBack(listNow(name), before, id)),
          ),
      },
    });
  });
}

/** 允许私聊、移出白名单 */
export const setAllowedUser = (id: string, who: string, on: boolean) =>
  setListed(PRIVATE_USERS, id, on, on ? `已允许私聊：${who}` : `已移出白名单：${who}`);

/** 允许的群里加、减一个 */
export const setAllowedChat = (id: string, title: string, on: boolean) =>
  setListed(CHATS, id, on, on ? `已允许群：${title}` : `已移出白名单：${title}`);

/** 只能有一个人的两项。id 是空的就是不设 */
export function setSingle(name: typeof OWNER | typeof LOGIN_NOTIFY, id: string, who: string) {
  queue(async () => {
    const back = undoValue(settings.get().items[name]);
    if (!(await write(name, id))) return;
    const done =
      name === OWNER
        ? id
          ? `所有者已设为：${who}`
          : `已撤销所有者：${who}`
        : id
          ? `登录通知已设为：${who}`
          : `已撤销登录通知：${who}`;
    toast(done, {
      id: 'user:' + name,
      action: {
        // 刚撤销过的叫「恢复」：和前面的「撤销」挨着会看糊涂
        label: id ? '撤销' : '恢复',
        onClick: () => queue(() => save(name, () => putBack(name, back))),
      },
    });
  });
}
