import { useSettings } from '../../model/settings';
import { openDetail } from '../../model/settings-nav';
import { loadFailed } from '../../model/plugins-rules';
import { fromText } from '../../model/tools-rules';

/* 工具组、服务的右栏栏头里的「插件 xxx」：这个插件在清单里时是个钮，点了右栏换成这个插件。样式见 styles/settings.css */

/** 来自哪个插件：这个插件在清单里时是个钮，点了右栏换成它；核心服务自己的、清单里没有的只是一段字 */
export function FromPlugin({ plugin }: { plugin: string | undefined }) {
  const { plugins } = useSettings();
  const target = plugin ? plugins.find((p) => p.name === plugin && !loadFailed(p)) : undefined;
  if (!target) return <span className="st-from">{fromText(plugin)}</span>;
  return (
    <button
      type="button"
      className="st-from st-from-link"
      aria-label={`查看${fromText(plugin)}`}
      onClick={() => openDetail({ t: 'plugin', id: target.id })}
    >
      {fromText(plugin)}
    </button>
  );
}
