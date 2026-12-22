import { afterEach, describe, expect, it } from 'vitest';
import { closeAll } from '../../net/test-server.js';
import { declarePlugin } from '../plugin-host/declaration.js';
import { fakeService } from '../services/test-services.js';
import { describeServices } from './view.js';

// GET /api/settings 里服务的几项（ADR-0023）：直接测拼服务那一行的函数

afterEach(closeAll);

describe('describeServices', () => {
  it('接口清单照声明的次序（不排序），每项只有 id 和名称；接口数照旧', () => {
    const service = fakeService({
      endpoints: [
        { id: 'zeta', title: '最后一个字母', path: '/z', query: [] },
        { id: 'alpha', title: '第一个字母', path: '/a/{id}', query: ['q'] },
        { id: 'mid', title: '中间', path: '/m', query: ['lang'] },
      ],
    });
    const [row] = describeServices({
      plugins: [declarePlugin({ name: 'p', services: [service] })],
      installed: [],
      credentials: { has: () => true },
      limits: (definition) => definition.limits,
      enabled: () => true,
      requestsToday: () => 0,
    });

    expect(row!.endpoints).toBe(3);
    expect(row!.endpointList).toEqual([
      { id: 'zeta', title: '最后一个字母' },
      { id: 'alpha', title: '第一个字母' },
      { id: 'mid', title: '中间' },
    ]);
  });
});
