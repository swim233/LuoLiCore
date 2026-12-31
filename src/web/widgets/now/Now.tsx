import { link } from '../../model/link';
import { status } from '../../model/status';
import type { WidgetDef } from '../types';
import { cardConv, NowCard, nowLine, openWith } from './NowCard';
import { NowFull } from './NowFull';
import { nowLoad } from './NowParts';

export const NOW_DEF: WidgetDef = {
  id: 'now',
  name: '此刻',
  refreshOn: ['status', 'data:reset'],
  sub: (full) =>
    full || nowLoad(link.get().phase) !== 'data' ? '' : nowLine(status.snapshot(), !cardConv()),
  openWith,
  Card: NowCard,
  View: NowFull,
};
