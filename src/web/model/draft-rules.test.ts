import { describe, expect, it } from 'vitest';
import type { SettingProblemItem } from '../../server/types';
import { ApiError } from './api';
import { rejectionOf } from './draft-rules';

describe('rejectionOf', () => {
  const rowsOf = (problems: SettingProblemItem[] | undefined) =>
    Object.fromEntries((problems ?? []).filter((p) => p.name === 'A').map((p) => [p.name, p]));

  it('没有行认得出：底下一条写核心服务给的第一句；没给原因时写错误本身的说明', () => {
    const problems: SettingProblemItem[] = [{ name: 'B', code: 'type', text: '值的类型有误' }];
    expect(rejectionOf(new ApiError('有项不合规', 400, problems), rowsOf)).toMatchObject({
      problems,
      rows: {},
      footText: '值的类型有误',
    });
    expect(rejectionOf(new ApiError('请求有误', 400), rowsOf)).toMatchObject({
      problems: undefined,
      rows: {},
      footText: '请求有误',
    });
  });
});
