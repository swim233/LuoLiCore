import { useCssRev } from '../lib/css-read';
import { FontScale } from './scale/FontScale';
import { RadiusScale } from './scale/RadiusScale';
import { SizeScale } from './scale/SizeScale';
import { SpaceScale } from './scale/SpaceScale';

/* 「刻度」页：字号、间距、圆角的档位（已经定了，pnpm lint 里的样式检查按它查），每组列出每一档，字号和圆角另有专用值一节。
   档位从页面上读（tokens.css 里的 --ll-text-*、--ll-space-*、--ll-radius-*），改了 tokens.css 这一页跟着变。
   层级（z-index）和专用值（窗口 22、气泡 16 和 5）在「变量」页和这里的圆角里 */
export function Scale() {
  useCssRev();
  return (
    <>
      <FontScale />
      <SpaceScale />
      <RadiusScale />
      <SizeScale />
    </>
  );
}
