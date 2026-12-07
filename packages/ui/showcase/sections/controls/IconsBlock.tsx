import type { ComponentType, SVGProps } from 'react';
import {
  IconAlert,
  IconArchive,
  IconArrange,
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconChevronUp,
  IconCode,
  IconDownload,
  IconEdit,
  IconEye,
  IconEyeOff,
  IconFile,
  IconFileText,
  IconFilm,
  IconGrip,
  IconImage,
  IconImages,
  IconInfo,
  IconMax,
  IconMin,
  IconMinus,
  IconMore,
  IconMusic,
  IconPause,
  IconPlay,
  IconPlus,
  IconRestore,
  IconSearch,
  IconSheet,
  IconTrash,
  IconX,
  Star4,
} from '../../../src/icons';
import { CopyName } from '../../components/CopyName';
import { Stage } from '../../components/Stage';
import { Group, useStageKind } from './shared';

/* 「图标」一块：一格一个，名字、来源；Lucide 抄来的和面板手写的摆在一起，看粗细是不是一家 */
type Icon = ComponentType<SVGProps<SVGSVGElement>>;
const HAND: readonly (readonly [string, string, Icon])[] = [
  ['Star4', '四角星', Star4],
  ['IconMin', '缩小', IconMin],
  ['IconMax', '放大', IconMax],
  ['IconRestore', '还原', IconRestore],
  ['IconArrange', '整理', IconArrange],
  ['IconGrip', '拖动的把手', IconGrip],
  ['IconPlay', '播放（实心三角）', IconPlay],
  ['IconPause', '暂停（两条竖）', IconPause],
];
const LUCIDE: readonly (readonly [string, string, Icon])[] = [
  ['IconCheck', '勾（check）', IconCheck],
  ['IconX', '叉（x）', IconX],
  ['IconSearch', '搜索（search）', IconSearch],
  ['IconEye', '眼睛（eye）', IconEye],
  ['IconEyeOff', '划掉的眼睛（eye-off）', IconEyeOff],
  ['IconPlus', '加（plus）', IconPlus],
  ['IconMinus', '减（minus）', IconMinus],
  ['IconMore', '三个点「更多」（ellipsis）', IconMore],
  ['IconChevronUp', '向上的箭头（chevron-up）', IconChevronUp],
  ['IconChevronDown', '向下的箭头（chevron-down）', IconChevronDown],
  ['IconChevronLeft', '向左的箭头（chevron-left）', IconChevronLeft],
  ['IconChevronRight', '向右的箭头（chevron-right）', IconChevronRight],
  ['IconAlert', '警告（triangle-alert）', IconAlert],
  ['IconInfo', '信息（info）', IconInfo],
  ['IconEdit', '铅笔「修改」（pencil）', IconEdit],
  ['IconTrash', '垃圾桶「删除」（trash-2）', IconTrash],
  ['IconDownload', '下载（download）', IconDownload],
  ['IconFile', '文件（file）', IconFile],
  ['IconFileText', '文本文件（file-text）', IconFileText],
  ['IconSheet', '表格文件（file 加四短横）', IconSheet],
  ['IconCode', '代码文件（file 加尖括号）', IconCode],
  ['IconArchive', '压缩包（file 加拉链）', IconArchive],
  ['IconMusic', '音乐（music）', IconMusic],
  ['IconFilm', '视频（film）', IconFilm],
  ['IconImage', '图片（image）', IconImage],
  ['IconImages', '几张图片（images）', IconImages],
];

function Cell({
  name,
  label,
  I,
  source,
}: {
  name: string;
  label: string;
  I: Icon;
  source: string;
}) {
  return (
    <div className="sc-icon" data-icon={name} data-source={source}>
      <div className="sc-icon-pic">
        <span className="sc-icon-24" data-size="24">
          <I style={{ width: 24, height: 24 }} />
        </span>
        <span className="sc-icon-15" data-size="15">
          <I style={{ width: 15, height: 15 }} />
        </span>
      </div>
      <CopyName name={name} />
      <span className="sc-icon-note">
        {label} · {source}
      </span>
    </div>
  );
}

export function IconsBlock() {
  const kind = useStageKind();
  return (
    <Group id="ctl-icons">
      <h4 className="sc-h4">手写</h4>
      <Stage kind={kind}>
        <div className="sc-icons" data-icons="hand">
          {HAND.map(([n, l, I]) => (
            <Cell key={n} name={n} label={l} I={I} source="手写" />
          ))}
        </div>
      </Stage>
      <h4 className="sc-h4">取自 Lucide</h4>
      <Stage kind={kind}>
        <div className="sc-icons" data-icons="lucide">
          {LUCIDE.map(([n, l, I]) => (
            <Cell key={n} name={n} label={l} I={I} source="Lucide" />
          ))}
        </div>
      </Stage>
      <h4 className="sc-h4">粗细对比</h4>
      <Stage kind={kind}>
        <div className="sc-strokes" data-strokes="">
          {[
            ['手写', IconMax],
            ['手写', IconRestore],
            ['手写', IconArrange],
            ['Lucide', IconPlus],
            ['Lucide', IconCheck],
            ['Lucide', IconChevronDown],
            ['Lucide', IconSearch],
            ['Lucide', IconX],
          ].map(([src, I], i) => {
            const C = I as Icon;
            return (
              <span key={i} className="sc-stroke" data-source={src as string}>
                <C style={{ width: 48, height: 48 }} />
                <C style={{ width: 15, height: 15 }} />
                <em>{src as string}</em>
              </span>
            );
          })}
        </div>
      </Stage>
    </Group>
  );
}
