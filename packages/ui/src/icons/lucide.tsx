/* 从 Lucide 抄来的通用图标（路径数据照抄 lucide-react 1.28.0 的源文件）。
   Lucide：https://lucide.dev ，ISC 许可：
     Copyright (c) 2026 Lucide Icons and Contributors
     Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted,
     provided that the above copyright notice and this permission notice appear in all copies.
     THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL
     IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
     INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
     ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF
     THIS SOFTWARE.
   其中 check、chevron-*（四个）、download、file、file-text、film、image、info、minus、music、plus、search、x、triangle-alert（原名 alert-triangle）这几个是 Lucide 从 Feather 带过来的，
   Lucide 的 LICENSE 要求另外带上 Feather 的 MIT 许可：
     The MIT License (MIT)  Copyright (c) 2013-present Cole Bemis
     Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation
     files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy,
     modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
     Software is furnished to do so, subject to the following conditions:
     The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
     THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
     WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
     COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE,
     ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

   统一成：24 格的画布，stroke="currentColor"，线宽 2（Lucide 自己的默认值；和面板里 16 格手写的、线宽 1.4 的图标按比例几乎一样粗：15px 下 1.25 对 1.31），圆头圆角，aria-hidden；
   大小默认 1em，用的地方自己指定。 */
import type { ReactNode, SVGProps } from 'react';

export type IconProps = SVGProps<SVGSVGElement>;

/** IconCheck → check、IconChevronDown → chevron-down：写在 svg 的 data-icon 上，样式按它给图标钮补偿图形的留白（icons/ink.css） */
export const iconKey = (name: string) =>
  name
    .replace(/^Icon/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .toLowerCase();

const make = (name: string, body: ReactNode) => {
  const Icon = (props: IconProps) => (
    <svg
      data-icon={iconKey(name)}
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {body}
    </svg>
  );
  Icon.displayName = name;
  return Icon;
};

/** 勾（Lucide check） */
export const IconCheck = make('IconCheck', <path d="M20 6 9 17l-5-5" />);

/** 叉（Lucide x） */
export const IconX = make(
  'IconX',
  <>
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </>,
);

/** 搜索（Lucide search） */
export const IconSearch = make(
  'IconSearch',
  <>
    <path d="m21 21-4.34-4.34" />
    <circle cx="11" cy="11" r="8" />
  </>,
);

/** 眼睛（Lucide eye） */
export const IconEye = make(
  'IconEye',
  <>
    <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
    <circle cx="12" cy="12" r="3" />
  </>,
);

/** 划掉的眼睛（Lucide eye-off） */
export const IconEyeOff = make(
  'IconEyeOff',
  <>
    <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
    <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
    <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
    <path d="m2 2 20 20" />
  </>,
);

/** 加（Lucide plus） */
export const IconPlus = make(
  'IconPlus',
  <>
    <path d="M5 12h14" />
    <path d="M12 5v14" />
  </>,
);

/** 三个点「更多」（Lucide ellipsis） */
export const IconMore = make(
  'IconMore',
  <>
    <circle cx="12" cy="12" r="1" />
    <circle cx="19" cy="12" r="1" />
    <circle cx="5" cy="12" r="1" />
  </>,
);

/** 减（Lucide minus） */
export const IconMinus = make('IconMinus', <path d="M5 12h14" />);

/** 向上的箭头（Lucide chevron-up） */
export const IconChevronUp = make('IconChevronUp', <path d="m18 15-6-6-6 6" />);

/** 向下的箭头（Lucide chevron-down） */
export const IconChevronDown = make('IconChevronDown', <path d="m6 9 6 6 6-6" />);

/** 向左的箭头（Lucide chevron-left） */
export const IconChevronLeft = make('IconChevronLeft', <path d="m15 18-6-6 6-6" />);

/** 向右的箭头（Lucide chevron-right） */
export const IconChevronRight = make('IconChevronRight', <path d="m9 18 6-6-6-6" />);

/** 警告，三角形里一个叹号（Lucide triangle-alert） */
export const IconAlert = make(
  'IconAlert',
  <>
    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
    <path d="M12 9v4" />
    <path d="M12 17h.01" />
  </>,
);

/** 信息，圆圈里一个 i（Lucide info） */
export const IconInfo = make(
  'IconInfo',
  <>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 16v-4" />
    <path d="M12 8h.01" />
  </>,
);

/** 铅笔「修改」（Lucide pencil） */
export const IconEdit = make(
  'IconEdit',
  <>
    <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
    <path d="m15 5 4 4" />
  </>,
);

/** 垃圾桶「删除」（Lucide trash-2） */
export const IconTrash = make(
  'IconTrash',
  <>
    <path d="M10 11v6" />
    <path d="M14 11v6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
    <path d="M3 6h18" />
    <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </>,
);

/** 下载，一个向下的箭头落在一个浅盘里（Lucide download） */
export const IconDownload = make(
  'IconDownload',
  <>
    <path d="M12 15V3" />
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <path d="m7 10 5 5 5-5" />
  </>,
);

/** 复制（Lucide copy）：两张叠着的纸 */
export const IconCopy = make(
  'IconCopy',
  <>
    <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
    <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
  </>,
);

/* 文件图标共用的纸张轮廓（Lucide file）：折角在右上 */
const FILE = (
  <>
    <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
    <path d="M14 2v5a1 1 0 0 0 1 1h5" />
  </>
);

/** 文件，一张折了角的纸（Lucide file） */
export const IconFile = make('IconFile', FILE);

/** 文本文件，纸上三行字（Lucide file-text） */
export const IconFileText = make(
  'IconFileText',
  <>
    {FILE}
    <path d="M10 9H8" />
    <path d="M16 13H8" />
    <path d="M16 17H8" />
  </>,
);

/** 表格文件，纸上四个格（在 Lucide file 上加了四短横，和 file-spreadsheet 的画法不同） */
export const IconSheet = make(
  'IconSheet',
  <>
    {FILE}
    <path d="M8 13h2" />
    <path d="M14 13h2" />
    <path d="M8 17h2" />
    <path d="M14 17h2" />
  </>,
);

/** 代码文件，纸上一对尖括号（在 Lucide file 上加了一对尖括号，和 file-code 的画法不同） */
export const IconCode = make(
  'IconCode',
  <>
    {FILE}
    <path d="m10 13-2 2 2 2" />
    <path d="m14 17 2-2-2-2" />
  </>,
);

/** 压缩包，纸中间一条拉链（在 Lucide file 上加了拉链，和 file-archive 的画法不同） */
export const IconArchive = make(
  'IconArchive',
  <>
    {FILE}
    <path d="M12 11v1" />
    <path d="M12 15v1" />
    <path d="M12 19v1" />
    <path d="M10 13h2" />
    <path d="M12 17h2" />
  </>,
);

/** 音乐，一对音符（Lucide music） */
export const IconMusic = make(
  'IconMusic',
  <>
    <path d="M9 18V5l12-2v13" />
    <circle cx="6" cy="18" r="3" />
    <circle cx="18" cy="16" r="3" />
  </>,
);

/** 视频，一格胶片（Lucide film） */
export const IconFilm = make(
  'IconFilm',
  <>
    <rect width="18" height="18" x="3" y="3" rx="2" />
    <path d="M7 3v18" />
    <path d="M3 7.5h4" />
    <path d="M3 12h18" />
    <path d="M3 16.5h4" />
    <path d="M17 3v18" />
    <path d="M17 7.5h4" />
    <path d="M17 16.5h4" />
  </>,
);

/** 图片，方框里一座山和一个太阳（Lucide image） */
export const IconImage = make(
  'IconImage',
  <>
    <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
    <circle cx="9" cy="9" r="2" />
    <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
  </>,
);

/** 几张图片，两张叠在一起（Lucide images） */
export const IconImages = make(
  'IconImages',
  <>
    <path d="m22 11-1.296-1.296a2.4 2.4 0 0 0-3.408 0L11 16" />
    <path d="M4 8a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2" />
    <circle cx="13" cy="7" r="1" fill="currentColor" />
    <rect x="8" y="2" width="14" height="14" rx="2" />
  </>,
);
