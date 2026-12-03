import { IconButton } from '../../../src/controls';
import {
  IconArrange,
  IconEye,
  IconMax,
  IconMin,
  IconRestore,
  IconSearch,
} from '../../../src/icons';
import { Tooltip } from '../../../src/overlay';
import { Stage } from '../../components/Stage';
import { Group } from '../controls/shared';

/* 「提示气泡」一块：一排图标按钮各带一个、四个方向、连着扫过去、长文字换行 */
const ICONS: [typeof IconMin, string][] = [
  [IconMin, '缩小到缩略'],
  [IconMax, '放大到全屏'],
  [IconRestore, '还原'],
  [IconArrange, '整理桌面（Esc 退出）'],
  [IconSearch, '搜索'],
  [IconEye, '显示'],
];

export function TooltipBlock() {
  return (
    <Group id="ov-tooltip">
      <Stage kind="page">
        <div className="sc-ov-row-demo" data-demo="tip-row">
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">一排按钮</span>
            <div className="sc-ov-icons">
              {ICONS.map(([Icon, text]) => (
                <Tooltip key={text} content={text}>
                  <IconButton aria-label={text}>
                    <Icon />
                  </IconButton>
                </Tooltip>
              ))}
            </div>
          </div>
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">四个方向</span>
            <div className="sc-ov-icons">
              {(['top', 'right', 'bottom', 'left'] as const).map((side) => (
                <Tooltip key={side} content={`side=${side}`} side={side}>
                  <IconButton aria-label={`方向 ${side}`} data-tip-side={side}>
                    <IconSearch />
                  </IconButton>
                </Tooltip>
              ))}
            </div>
          </div>
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">长文字</span>
            <Tooltip content="缩小后的部件收在桌面上方，单击即可展开；位置和大小保持不变，不影响其他部件。">
              <IconButton aria-label="长说明" data-tip="long">
                <IconEye />
              </IconButton>
            </Tooltip>
          </div>
        </div>
      </Stage>
    </Group>
  );
}
