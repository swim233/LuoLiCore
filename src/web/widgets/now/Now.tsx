import { IconNow } from '../../components/icons';
import { link } from '../../model/link';
import { status } from '../../model/status';
import type { WidgetDef } from '../types';
import { NowCard, nowLine, nowLoad, shownConv } from './NowCard';
import { NowFull } from './NowFull';

export const NOW_DEF: WidgetDef = {
  id: 'now',
  name: '此刻',
  icon: IconNow,
  refreshOn: ['status', 'data:reset'],
  sub: (full) => (full || nowLoad(link.get().phase) !== 'data' ? '' : nowLine(status.snapshot())),
  openWith: () => ({ convId: shownConv() }),
  Card: NowCard,
  View: NowFull,
};
