import { expect, it } from 'vitest';
import { createEntrances, type TaskEntrance } from './entrances.js';

const entrance = (): TaskEntrance => ({ deliver: () => {}, accepts: () => true });

/** 任务那一头：照先后记下告诉过它的 */
function fakeTasks() {
  const told: string[] = [];
  const entrances = new Map<string, TaskEntrance>();
  return {
    told,
    entrances,
    expectEntrance: (platform: string) => void told.push(`会有 ${platform}`),
    setEntrance(platform: string, given: TaskEntrance) {
      told.push(`有了 ${platform}`);
      entrances.set(platform, given);
      return () => void entrances.delete(platform);
    },
  };
}

it('前端和任务谁先谁后都行：任务接上之前登记的、说过会有的那时补上，之后的当场告诉', () => {
  const entrances = createEntrances();
  const tasks = fakeTasks();
  const web = entrance();
  entrances.expect('telegram');
  entrances.register('web', web);
  entrances.connect(tasks);
  expect(tasks.told).toEqual(['会有 telegram', '有了 web']);
  expect(tasks.entrances.get('web')).toBe(web);

  entrances.register('telegram', entrance());
  entrances.expect('matrix');
  expect(tasks.told.slice(2)).toEqual(['有了 telegram', '会有 matrix']);
});

it('任务接上之前已经登记了的平台，不再说会有', () => {
  const entrances = createEntrances();
  const tasks = fakeTasks();
  entrances.expect('telegram');
  entrances.register('telegram', entrance());
  entrances.connect(tasks);
  expect(tasks.told).toEqual(['有了 telegram']);
});

it('一个平台只有一份：再登记抛错；撤掉以后任务那边也没有了，可以重新登记，再撤一次不影响新的', () => {
  const entrances = createEntrances();
  const tasks = fakeTasks();
  const undo = entrances.register('web', entrance());
  entrances.connect(tasks);
  expect(() => entrances.register('web', entrance())).toThrow(
    'web 平台的到点入口已登记，不可重复登记',
  );
  undo();
  expect(tasks.entrances.has('web')).toBe(false);
  const next = entrance();
  entrances.register('web', next);
  undo();
  expect(tasks.entrances.get('web')).toBe(next);
});
