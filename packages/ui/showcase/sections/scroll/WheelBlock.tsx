import { Switch } from '../../../src/controls';
import { Stage } from '../../components/Stage';
import { useWheelEase, setWheelEase } from '../../lib/wheel-demo';
import { Group } from '../controls/shared';

/* 「滚轮缓动」一块：installWheel() 整个页面装一份，鼠标滚轮滚一格时内容带着缓动滑过去；下面的开关能拆掉，对着浏览器原生的滚动比。
   三个能滚的框：设了 overscroll-behavior: contain 的、没设的、带 data-native-wheel 的。下面一张表列出不接管的情形（install-wheel.ts 开头的注释里有） */
const LINES = Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 行`);

/** 不接管、交给浏览器的情形 */
const NATIVE = [
  '触控板一类的小步连续事件',
  '按住 Ctrl、Shift、Alt 或 Meta',
  '动画关闭',
  'busy() 返回真',
  '输入框（textarea、input、select）内',
  '带 data-native-wheel 的元素内',
] as const;

export function WheelBlock() {
  const on = useWheelEase();
  return (
    <Group id="scr-wheel">
      <div className="sc-pill-row sc-scr-ctl">
        <Switch checked={on} onChange={setWheelEase} label="滚轮缓动" data-demo="wheel-switch" />
        <span className="sc-stage-tag">对整个展示页生效</span>
      </div>
      <Stage kind="lit">
        <div className="sc-pill-row" style={{ alignItems: 'flex-start' }}>
          <div className="sc-scr-box ll-scrollbar" data-demo="wheel-box-contain" tabIndex={0}>
            <b>overscroll-behavior: contain</b>
            {LINES.map((t) => (
              <p key={t}>{t}</p>
            ))}
          </div>
          <div
            className="sc-scr-box sc-scr-loose ll-scrollbar"
            data-demo="wheel-box-loose"
            tabIndex={0}
          >
            <b>未设置</b>
            {LINES.map((t) => (
              <p key={t}>{t}</p>
            ))}
          </div>
          <div className="sc-scr-strip ll-scrollbar" data-native-wheel="" data-demo="wheel-native">
            <span>data-native-wheel → </span>
            {LINES.map((t) => (
              <i key={t}>{t}</i>
            ))}
          </div>
        </div>
      </Stage>
      <table className="sc-table" data-table="wheel-native" style={{ maxWidth: 420 }}>
        <thead>
          <tr>
            <th>不接管的情形</th>
          </tr>
        </thead>
        <tbody>
          {NATIVE.map((t) => (
            <tr key={t}>
              <td>{t}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Group>
  );
}
