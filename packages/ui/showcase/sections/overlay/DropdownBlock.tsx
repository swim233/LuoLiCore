import { Button, Chevron } from '../../../src/controls';
import { IconMore } from '../../../src/icons';
import {
  Menu,
  MenuButton,
  MenuContent,
  MenuItem,
  Popover,
  PopoverButton,
  PopoverContent,
  PopoverDescription,
} from '../../../src/overlay';
import { Stage } from '../../components/Stage';
import { Group } from '../controls/shared';
import './dropdown-demo.css';

/* 「下拉钮」一块：库里专门用来打开菜单、弹出框的钮（MenuButton、PopoverButton）长什么样：两种、只有图标的、五种状态。
   这里摆的是静态的（同样的类名和属性，不是真菜单），好并排看；真的能点开的在「下拉菜单」「弹出框」两块里。 */
const STATE_COLS: readonly (readonly [string, string])[] = [
  ['rest', '平时'],
  ['hover', '悬停'],
  ['focus', '键盘焦点'],
  ['open', '打开着'],
  ['disabled', '禁用'],
];
type Kind = 'pill' | 'slot';
type Size = 'xs' | 'sm' | 'md' | 'lg';
const SIZES: readonly (readonly [Size, string])[] = [
  ['xs', 'xs 18'],
  ['sm', 'sm 22'],
  ['md', 'md 28'],
  ['lg', 'lg 32'],
];

function Static({
  kind,
  state,
  icon,
  size = 'md',
}: {
  kind: Kind;
  state: string;
  icon?: boolean;
  size?: Size;
}) {
  const cls =
    'll-dd' + (state === 'hover' ? ' sc-dd-hover' : '') + (state === 'focus' ? ' sc-dd-focus' : '');
  return (
    <button
      type="button"
      className={cls}
      data-kind={kind}
      data-size={size}
      data-icon={icon ? '' : undefined}
      aria-expanded={state === 'open' ? 'true' : 'false'}
      disabled={state === 'disabled'}
      tabIndex={-1}
      style={
        !icon && kind === 'slot' ? ({ '--ll-dd-min': '150px' } as React.CSSProperties) : undefined
      }
    >
      <span className="ll-dd-main">{icon ? <IconMore /> : '星空观测站'}</span>
      <Chevron dir="down" className="ll-dd-chev" />
    </button>
  );
}

export function DropdownBlock() {
  const rows: [Kind, boolean, string][] = [
    ['pill', false, 'pill'],
    ['pill', true, 'pill 图标'],
    ['slot', false, 'slot'],
    ['slot', true, 'slot 图标'],
  ];
  return (
    <Group id="ov-dd">
      <Stage kind="lit">
        <div className="sc-dd-states" data-demo="dd-states">
          <span />
          {STATE_COLS.map(([k, label]) => (
            <span key={k}>{label}</span>
          ))}
          {rows.map(([kind, icon, label]) => (
            <StateRow key={label} kind={kind} icon={icon} label={label} />
          ))}
        </div>
      </Stage>
      <h4 className="sc-h4">尺寸</h4>
      <Stage kind="lit">
        <div className="sc-dd-sizes" data-demo="dd-sizes">
          {SIZES.map(([size, label]) => (
            <div className="sc-dd-sizes-row" key={size} data-size-row={size}>
              <span>{label}</span>
              <Button size={size}>按钮</Button>
              <Live kind="pill" size={size} />
              <Live kind="pill" size={size} icon />
              <Live kind="slot" size={size} />
              <Live kind="slot" size={size} icon />
              <LivePop size={size} />
              <Button size={size} variant="primary">
                确定
              </Button>
            </div>
          ))}
        </div>
      </Stage>
    </Group>
  );
}

/* 四档尺寸那一排里真的能点开的钮 */
function Live({ kind, size, icon }: { kind: Kind; size: Size; icon?: boolean }) {
  return (
    <Menu>
      <MenuButton
        kind={kind}
        size={size}
        icon={icon}
        aria-label={icon ? '更多' : undefined}
        data-dd={`${kind}-${size}${icon ? '-icon' : ''}`}
        style={
          !icon && kind === 'slot' ? ({ '--ll-dd-min': '120px' } as React.CSSProperties) : undefined
        }
      >
        {icon ? <IconMore /> : '星空观测站'}
      </MenuButton>
      <MenuContent align={icon ? 'end' : 'start'}>
        <MenuItem>第一项</MenuItem>
        <MenuItem>第二项</MenuItem>
        <MenuItem>第三项</MenuItem>
      </MenuContent>
    </Menu>
  );
}

function LivePop({ size }: { size: Size }) {
  return (
    <Popover>
      <PopoverButton size={size} data-dd={`pop-${size}`}>
        3 个任务
      </PopoverButton>
      <PopoverContent>
        <PopoverDescription>每天 08:00 说说天气</PopoverDescription>
      </PopoverContent>
    </Popover>
  );
}

function StateRow({ kind, icon, label }: { kind: Kind; icon: boolean; label: string }) {
  return (
    <>
      <span>{label}</span>
      {STATE_COLS.map(([k]) => (
        <Static key={k} kind={kind} state={k} icon={icon} />
      ))}
    </>
  );
}
