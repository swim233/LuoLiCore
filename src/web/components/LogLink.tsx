import { Button } from '@luoli/ui/controls';
import type { ButtonVariant } from '@luoli/ui/controls';
import { showReplyLogs } from '../model/logs';
import { closeDetail, viewGroup } from '../model/settings-nav';
import { openFull } from '../state/actions';

/** 出错的回复下面的「查看日志」：打开「设置」的「日志」，只看这一次回复 */
export function LogLink({ replyId, variant }: { replyId: string; variant?: ButtonVariant }) {
  return (
    <Button
      size="sm"
      variant={variant}
      onClick={() => {
        showReplyLogs(replyId);
        viewGroup('logs');
        closeDetail();
        openFull('settings');
      }}
    >
      查看日志
    </Button>
  );
}
