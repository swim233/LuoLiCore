import { useState } from 'react';
import { Empty } from '@luoli/ui/controls';
import type { EmptyProps } from '@luoli/ui/controls';

/** 空状态、读取失败。late：这一页先有过别的内容才换成它（取到了、最后一条没了），淡入；一打开就是它的不淡，跟着整页走 */
export function LateEmpty({ late, ...rest }: EmptyProps & { late: boolean }) {
  const [came] = useState(late);
  return <Empty data-late-in={came ? '' : undefined} {...rest} />;
}
