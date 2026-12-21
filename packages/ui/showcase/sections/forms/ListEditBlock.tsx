import { useState } from 'react';
import { ListEdit, cleanList } from '../../../src/forms';
import { Stage } from '../../components/Stage';
import { Group } from '../shared';

/* 「列表编辑」一块：一行一个输入框加删除钮，末尾「添加」；增、删有动画，摆两个能试用的样例 */
export function ListEditBlock() {
  const [groups, setGroups] = useState(['-100000000001', '-100000000002', '-100000000003']);
  const [words, setWords] = useState(['nori', '洛璃']);
  return (
    <Group id="fm-list">
      <div className="sc-fm-two">
        <Stage kind="lit">
          <p className="sc-fm-cap">允许的群</p>
          <ListEdit
            aria-label="允许的群"
            value={groups}
            onChange={setGroups}
            rules={{ max: 5 }}
            placeholder="群 id"
          />
          <p className="sc-fm-out" data-out="list-rows">
            {JSON.stringify(cleanList(groups))}
          </p>
        </Stage>
        <Stage kind="lit">
          <p className="sc-fm-cap">唤醒词</p>
          <ListEdit aria-label="唤醒词" value={words} onChange={setWords} placeholder="唤醒词" />
          <p className="sc-fm-out" data-out="list-words">
            {JSON.stringify(cleanList(words))}
          </p>
        </Stage>
      </div>
      <h4 className="sc-h4">空、禁用、尺寸</h4>
      <div className="sc-fm-two">
        <Stage kind="lit">
          <p className="sc-fm-cap">空、禁用</p>
          <div className="sc-fm-live">
            <ListEdit aria-label="空" defaultValue={[]} placeholder="尚无" />
            <ListEdit aria-label="禁用" defaultValue={['甲', '乙']} disabled />
          </div>
        </Stage>
        <Stage kind="lit">
          <p className="sc-fm-cap">尺寸</p>
          <div className="sc-fm-live">
            <ListEdit aria-label="sm" size="sm" defaultValue={['甲', '乙']} />
            <ListEdit aria-label="md" size="md" defaultValue={['甲', '乙']} />
            <ListEdit aria-label="lg" size="lg" defaultValue={['甲', '乙']} />
          </div>
        </Stage>
      </div>
    </Group>
  );
}
