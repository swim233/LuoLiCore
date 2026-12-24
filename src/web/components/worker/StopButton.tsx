import { ConfirmButton } from '@luoli/ui/controls';
import { focusWhileHeld } from '../../lib/held-key';
import { stopWorker } from '../../model/workers';

const FOCUSABLE = 'button:not(:disabled), [tabindex="0"]';

/* 「此刻」那一块外面能停的地方：往外一层层找，先要排在这一块后面的，没有就要前面最近的 */
function outside(block: Element) {
  for (let up = block.parentElement; up; up = up.parentElement) {
    const all = [...up.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (el) => !block.contains(el) && el.checkVisibility(),
    );
    if (all.length)
      return (
        all.find((el) => block.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) ??
        all.at(-1)
      );
  }
}

/* 「此刻」里这一项的下一项，没有就上一项；正在收起的不算 */
function neighbour(slot: Element) {
  for (const step of ['nextElementSibling', 'previousElementSibling'] as const)
    for (let n = slot[step]; n; n = n[step])
      if (!n.hasAttribute('data-gone')) return n.querySelector<HTMLElement>('.wk-item-main');
}

/** 确认以后这个钮就没了：用键盘按的，先把焦点交出去，不让它掉到页面上；回车可能还按着，接手的钮、折叠头不能被自动重复按下 */
function handOff() {
  const at = document.activeElement;
  if (!at?.matches('.wk-stop:focus-visible')) return;
  const slot = at.closest('.wk-slot');
  const to = slot
    ? (neighbour(slot) ?? outside(slot.closest('.wk-now')!))
    : (at.closest('.wk-row')?.querySelector('summary') ??
      at.closest('.wk-dlg')?.querySelector<HTMLElement>('[aria-current="true"]'));
  if (to) focusWhileHeld(to);
}

/** 两次点击的「中止」 */
export function StopButton({ workerRef }: { workerRef: string }) {
  return (
    <ConfirmButton
      size="xs"
      className="wk-stop"
      armedLabel="确认中止"
      onConfirm={() => {
        handOff();
        void stopWorker(workerRef);
      }}
    >
      中止
    </ConfirmButton>
  );
}
