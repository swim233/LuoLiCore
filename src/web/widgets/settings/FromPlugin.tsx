import { Tag } from '@luoli/ui/controls';
import { loadFailed } from '../../model/plugins-rules';
import { useSettings } from '../../model/settings';
import { openDetail } from '../../model/settings-nav';
import { fromText } from '../../model/tools-rules';

/** 工具组、服务来自哪个插件。这个插件在清单里时是个钮，点了换成它的详情；核心服务自己的、清单里没有的只是一段字 */
export function FromPlugin({ plugin }: { plugin: string | undefined }) {
  const { plugins } = useSettings();
  const target = plugin ? plugins.find((p) => p.name === plugin && !loadFailed(p)) : undefined;
  if (!target) return <Tag>{fromText(plugin)}</Tag>;
  return (
    <button
      type="button"
      className="ll-tag set-from"
      aria-label={`查看${fromText(plugin)}`}
      onClick={() => openDetail({ t: 'plugin', id: target.id })}
    >
      {fromText(plugin)}
    </button>
  );
}
