import { useState } from 'react';
import type { CSSProperties } from 'react';
import { Button } from '../../../src/controls';
import { IconAlert, IconEye, IconMore, IconPlus, IconSearch, IconX } from '../../../src/icons';
import {
  Menu,
  MenuButton,
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from '../../../src/overlay';
import { Stage } from '../../components/Stage';
import { Group } from '../controls/shared';
import './dropdown-demo.css';

/* 「下拉菜单」一块：全用库的下拉钮（选值的用槽、操作菜单用胶囊、只有图标的「⋯ ˅」），点开长开；钮很宽菜单很窄、靠边往上往左长、三十项的长菜单、
   自己给触发元素的（不长开）、各状态静态摆出来、键盘说明 */
/* 槽的最小宽度（--ll-dd-min）：让选值的钮像一个格子 */
const dd = (w: number) => ({ '--ll-dd-min': `${w}px` }) as CSSProperties;

const CONVS: [string, string][] = [
  ['星空观测站', '14:02'],
  ['周末打球', '昨天'],
  ['读书会', '周二'],
  ['推荐几部科幻小说', '周一'],
];

function General() {
  return (
    <Menu>
      <MenuButton data-menu="general">更多操作</MenuButton>
      <MenuContent>
        <MenuItem lead={<IconPlus />} hint="⌘N">
          新建对话
        </MenuItem>
        <MenuItem lead={<IconSearch />} hint="⌘K">
          搜索
        </MenuItem>
        <MenuItem lead={<IconEye />}>查看会话的全部详情，包括名称、任务、消息记录和设置</MenuItem>
        <MenuSeparator />
        <MenuGroup>
          <MenuGroupLabel>更多</MenuGroupLabel>
          <MenuItem disabled>已归档</MenuItem>
          <MenuItem tone="danger" lead={<IconX />}>
            删除此会话
          </MenuItem>
        </MenuGroup>
      </MenuContent>
    </Menu>
  );
}

function Current() {
  const [cur, setCur] = useState(CONVS[0][0]);
  return (
    <Menu>
      <MenuButton kind="slot" style={dd(168)} data-menu="current">
        {cur}
      </MenuButton>
      <MenuContent>
        {CONVS.map(([t, time]) => (
          <MenuItem key={t} current={t === cur} hint={time} onClick={() => setCur(t)}>
            {t}
          </MenuItem>
        ))}
        <MenuItem lead={<IconPlus />}>新对话</MenuItem>
      </MenuContent>
    </Menu>
  );
}

/** 单选项的值对应的名称：读数写名称，不写值的代码 */
const DENSITY_NAMES: Record<string, string> = { tight: '紧凑', std: '标准', loose: '宽松' };

function Checks() {
  const [time, setTime] = useState(true);
  const [avatar, setAvatar] = useState(false);
  const [density, setDensity] = useState('std');
  return (
    <div className="sc-ov-cell">
      <Menu>
        <MenuButton data-menu="checks">勾选和单选</MenuButton>
        <MenuContent>
          <MenuCheckboxItem checked={time} onCheckedChange={setTime} closeOnClick={false}>
            显示时间
          </MenuCheckboxItem>
          <MenuCheckboxItem checked={avatar} onCheckedChange={setAvatar} closeOnClick={false}>
            显示头像
          </MenuCheckboxItem>
          <MenuSeparator />
          <MenuRadioGroup value={density} onValueChange={(v) => setDensity(String(v))}>
            <MenuGroupLabel>密度</MenuGroupLabel>
            <MenuRadioItem value="tight" closeOnClick={false}>
              紧凑
            </MenuRadioItem>
            <MenuRadioItem value="std" closeOnClick={false}>
              标准
            </MenuRadioItem>
            <MenuRadioItem value="loose" closeOnClick={false}>
              宽松
            </MenuRadioItem>
          </MenuRadioGroup>
        </MenuContent>
      </Menu>
      <span className="sc-ov-cap" data-demo="menu-checks-state">
        时间：{time ? '开' : '关'} · 头像：{avatar ? '开' : '关'} · 密度：{DENSITY_NAMES[density]}
      </span>
    </div>
  );
}

function Long() {
  return (
    <Menu>
      <MenuButton data-menu="long">三十项</MenuButton>
      <MenuContent>
        {Array.from({ length: 30 }, (_, i) => (
          <MenuItem key={i} hint={i % 5 === 0 ? `#${i + 1}` : undefined}>
            第 {i + 1} 项
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

function Wide() {
  return (
    <Menu>
      <MenuButton kind="slot" data-menu="wide" style={{ maxWidth: 260 }}>
        推荐几部科幻小说，以及它们的后续讨论和书单整理
      </MenuButton>
      <MenuContent>
        <MenuItem>全部标为已读</MenuItem>
        <MenuItem>静音</MenuItem>
        <MenuItem tone="danger">离开</MenuItem>
      </MenuContent>
    </Menu>
  );
}

function Dots() {
  return (
    <Menu>
      <MenuButton icon aria-label="更多" data-menu="icon">
        <IconMore />
      </MenuButton>
      <MenuContent align="end">
        <MenuItem lead={<IconPlus />}>新建对话</MenuItem>
        <MenuItem lead={<IconSearch />}>搜索</MenuItem>
        <MenuSeparator />
        <MenuItem tone="danger" lead={<IconX />}>
          删除
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

function Own() {
  return (
    <Menu>
      <MenuTrigger render={<Button />} data-menu="own">
        更多操作
      </MenuTrigger>
      <MenuContent>
        <MenuItem>新建对话</MenuItem>
        <MenuItem>搜索</MenuItem>
        <MenuItem>删除此会话</MenuItem>
      </MenuContent>
    </Menu>
  );
}

/* 用舞台自己当「边界」：钮靠着舞台的下边、右边，菜单就得往上、往左开（真页面里是视口的边） */
function Bound() {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const items = (
    <>
      <MenuItem lead={<IconPlus />}>新建对话</MenuItem>
      <MenuItem lead={<IconSearch />}>搜索</MenuItem>
      <MenuItem>查看详情</MenuItem>
      <MenuItem>导出记录</MenuItem>
      <MenuItem tone="danger">删除</MenuItem>
    </>
  );
  const corner = (at: string, label: string) => (
    <div className="sc-dd-corner" data-at={at}>
      <Menu>
        <MenuButton data-menu={`bound-${at}`}>{label}</MenuButton>
        <MenuContent collisionBoundary={box ?? undefined}>{items}</MenuContent>
      </Menu>
    </div>
  );
  return (
    <div className="sc-dd-bound" ref={setBox} data-demo="menu-bound">
      {corner('tl', '靠左上')}
      {corner('tr', '靠右上')}
      {corner('bl', '靠下')}
      {corner('br', '靠右下')}
      <span className="sc-dd-bound-tag">虚线框为视口</span>
    </div>
  );
}

/* 各状态静态摆出来：不是真菜单（没有 Base UI），只是同样的类名和属性，方便一眼看清每种状态的样子 */
function Static({ nav }: { nav: 'keyboard' | 'pointer' }) {
  const Item = ({
    label,
    attrs,
    hint,
    lead,
  }: {
    label: string;
    attrs?: Record<string, string>;
    hint?: string;
    lead?: React.ReactNode;
  }) => (
    <div className="ll-menu-item ll-glide-item" role="presentation" {...attrs}>
      {lead && <span className="ll-menu-lead">{lead}</span>}
      <span className="ll-menu-label">{label}</span>
      {hint && <span className="ll-menu-hint">{hint}</span>}
    </div>
  );
  return (
    <div
      className="ll-glass ll-menu sc-ov-static"
      data-nav={nav}
      aria-hidden="true"
      data-demo={`menu-static-${nav}`}
    >
      <Item label="平常" hint="⌘K" lead={<IconSearch />} />
      <Item label="键盘走到" attrs={{ 'data-highlighted': '' }} />
      <Item label="当前项" attrs={{ 'aria-current': 'true' }} hint="14:02" />
      <Item label="危险" attrs={{ 'data-tone': 'danger' }} lead={<IconAlert />} />
      <Item
        label="危险 · 键盘走到"
        attrs={{ 'data-tone': 'danger', 'data-highlighted': '' }}
        lead={<IconAlert />}
      />
      <Item label="禁用" attrs={{ 'data-disabled': '' }} />
    </div>
  );
}

export function MenuBlock() {
  return (
    <Group id="ov-menu">
      <Stage kind="page">
        <div className="sc-ov-row-demo" data-demo="menu-basic">
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">操作菜单</span>
            <General />
          </div>
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">选值</span>
            <Current />
          </div>
          <Checks />
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">三十项</span>
            <Long />
          </div>
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">钮上的字很长</span>
            <Wide />
          </div>
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">只有图标</span>
            <Dots />
          </div>
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">不长开</span>
            <Own />
          </div>
        </div>
      </Stage>
      <h4 className="sc-h4">靠边</h4>
      <Stage kind="page">
        <Bound />
      </Stage>
      <h4 className="sc-h4">状态</h4>
      <Stage kind="lit">
        <div className="sc-ov-row-demo">
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">键盘</span>
            <Static nav="keyboard" />
          </div>
          <div className="sc-ov-cell">
            <span className="sc-ov-cap">鼠标</span>
            <Static nav="pointer" />
          </div>
        </div>
      </Stage>
      <h4 className="sc-h4">键盘</h4>
      <ul className="sc-note sc-ov-list">
        <li>
          下拉钮上：Enter、空格、↓ 打开，焦点进第一项；↑ 打开，焦点进最后一项。
          鼠标打开时没有预选的项，高亮跟着鼠标。
        </li>
        <li>
          菜单内：↑ ↓ 移动（到头循环），Home / End
          到首项、末项，输入英文字母、数字跳到以它开头的项（连续输入算一个词，输入法组词时不可用），Enter
          或空格选中并关闭，Esc 关闭。
        </li>
        <li>
          Tab
          关闭菜单，焦点移向下一个可聚焦的元素；选中、Esc、点外面关闭后，焦点回到下拉钮。禁用的项也能走到，只是选不中。
        </li>
      </ul>
    </Group>
  );
}
