import { useState } from 'react';
import { Button } from '../../../src/controls';
import { Composer, MiniInput } from '../../../src/forms';
import { Stage } from '../../components/Stage';
import { Group, Matrix, useStageKind } from '../controls/shared';
import { Force } from './shared';

/* 「输入区」一块：平常、聚焦、回复中、带附件、写满上限的多行、紧凑的一行 */
const MANY = Array.from({ length: 12 }, (_, i) => `第 ${i + 1} 行`).join('\n');

export function ComposerBlock() {
  const kind = useStageKind();
  const [text, setText] = useState('');
  return (
    <Group id="form-composer">
      <Matrix
        name="composer"
        rows={[
          ['normal', '平常'],
          ['focus', '键盘焦点'],
          ['busy', '回复中'],
          ['atts', '带附件'],
          ['many', '多行（到上限滚）'],
        ]}
        cols={[['composer', '输入区']]}
        render={(row) => (
          <Force focus={row === 'focus' ? '.ll-composer-el' : undefined}>
            <div style={{ width: 440 }} data-demo={`composer-${row}`}>
              <Composer
                aria-label="输入"
                placeholder="和洛璃说点什么…"
                defaultValue={row === 'many' ? MANY : undefined}
                disabled={row === 'busy'}
                attachments={
                  row === 'atts' ? (
                    <div className="sp-composer-atts">
                      <span className="sp-att" />
                      <span className="sp-att" />
                    </div>
                  ) : undefined
                }
                hint={row === 'busy' ? '生成中 · Esc 中止' : 'Enter 发送 · Shift+Enter 换行'}
                action={
                  row === 'busy' ? (
                    <Button variant="danger">中止</Button>
                  ) : (
                    <Button variant="primary">发送</Button>
                  )
                }
              />
            </div>
          </Force>
        )}
      />
      <h4 className="sc-h4">自己打字</h4>
      <Stage kind={kind}>
        <div style={{ width: 440 }} data-demo="composer-live">
          <Composer
            aria-label="输入"
            placeholder="打几行试试，到 140 高以后在里面滚"
            value={text}
            onChange={(e) => setText(e.target.value)}
            hint="Enter 换行"
            action={<Button variant="primary">发送</Button>}
          />
        </div>
      </Stage>
      <h4 className="sc-h4">紧凑的一行</h4>
      <Stage kind={kind}>
        <div style={{ width: 320 }} data-demo="mini-input">
          <MiniInput
            action={
              <Button size="sm" variant="primary">
                发送
              </Button>
            }
          >
            和洛璃说点什么…
          </MiniInput>
        </div>
      </Stage>
    </Group>
  );
}
