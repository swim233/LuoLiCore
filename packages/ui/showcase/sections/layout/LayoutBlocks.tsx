import { Switch, Tag } from '../../../src/controls';
import { Kv, KvItem, SetRow } from '../../../src/layout';
import { Input, NumberInput } from '../../../src/forms';
import { Stage } from '../../components/Stage';
import { WindowDemo } from '../../pages/window';
import { Group, Matrix, useStageKind } from '../controls/shared';

/* 「窗口骨架」「名称和值」「设置行」三块 */

export function WindowBlock() {
  const kind = useStageKind();
  return (
    <Group id="lay-window">
      <h4 className="sc-h4">三栏</h4>
      <Stage kind={kind}>
        <div className="sc-lay-win" data-demo="window-full">
          <WindowDemo v={{ left: true, right: true, long: false, bare: false }} />
        </div>
      </Stage>
      <h4 className="sc-h4">没有左栏（今日概况）</h4>
      <Stage kind={kind}>
        <div className="sc-lay-win" data-demo="window-noleft">
          <WindowDemo v={{ left: false, right: true, long: false, bare: false }} />
        </div>
      </Stage>
      <h4 className="sc-h4">内容很长（三栏都出滚动条）</h4>
      <Stage kind={kind}>
        <div className="sc-lay-win" data-demo="window-long">
          <WindowDemo v={{ left: true, right: true, long: true, bare: false }} />
        </div>
      </Stage>
      <h4 className="sc-h4">外框由外面画（bare）</h4>
      <Stage kind={kind}>
        <div className="sc-lay-win" data-demo="window-bare">
          <WindowDemo v={{ left: true, right: true, long: false, bare: true }} />
        </div>
      </Stage>
    </Group>
  );
}

export function KvBlock() {
  return (
    <Group id="lay-kv">
      <Matrix
        name="kv"
        rows={[
          ['normal', '名称 88'],
          ['wide', '名称 120'],
          ['long', '值很长'],
        ]}
        cols={[['kv', '名称和值']]}
        render={(row) => (
          <div style={{ width: 300 }}>
            <Kv labelWidth={row === 'wide' ? 120 : undefined}>
              <KvItem label="周期">每周日 20:00</KvItem>
              <KvItem label="下次触发">
                {row === 'long'
                  ? '这是一段很长很长的值，窄的时候会在这一列里换行，名称不动。'
                  : '12-13 20:00'}
              </KvItem>
              <KvItem label="编号" mono>
                a3f9
              </KvItem>
            </Kv>
          </div>
        )}
      />
    </Group>
  );
}

export function SetRowBlock() {
  const kind = useStageKind();
  return (
    <Group id="lay-setrow">
      <Matrix
        name="setrow"
        rows={[
          ['plain', '名称不能点'],
          ['link', '名称能点'],
          ['changed', '改过的'],
          ['selected', '选中'],
          ['wide', '控件占满一行'],
        ]}
        cols={[['row', '一行']]}
        render={(row) => (
          <div style={{ width: 480, padding: '0 10px' }} data-demo={`setrow-${row}`}>
            {row === 'wide' ? (
              <SetRow
                name="唤醒词"
                desc="消息里出现其中任何一个时触发回复。"
                wide
                state={<Tag tone="accent">未保存</Tag>}
                foot="每行一个，大小写不分。"
                onName={() => {}}
              >
                <Input aria-label="唤醒词" defaultValue="洛璃" />
              </SetRow>
            ) : (
              <SetRow
                name="重试次数"
                desc="失败后再试几次。"
                changed={row === 'changed'}
                selected={row === 'selected'}
                onName={row === 'plain' ? undefined : () => {}}
              >
                <NumberInput aria-label="重试次数" defaultValue={2} unit="次" size="lg" />
              </SetRow>
            )}
          </div>
        )}
      />
      <h4 className="sc-h4">几行排在一起</h4>
      <Stage kind={kind}>
        <div className="sp-setrow-box" data-demo="setrow-list">
          <SetRow name="动画" desc="关闭后界面不再放动画。" onName={() => {}}>
            <Switch checked aria-label="动画" onChange={() => {}} />
          </SetRow>
          <SetRow name="接口地址" desc="尚未保存。" changed onName={() => {}}>
            <Input aria-label="接口地址" defaultValue="https://llm.example.invalid/v1" />
          </SetRow>
          <SetRow name="首段输出超时" selected onName={() => {}}>
            <NumberInput aria-label="首段输出超时" defaultValue={60} unit="秒" size="lg" />
          </SetRow>
          <SetRow name="输出间隔超时" onName={() => {}}>
            <NumberInput aria-label="输出间隔超时" defaultValue={30} unit="秒" size="lg" />
          </SetRow>
        </div>
      </Stage>
    </Group>
  );
}
