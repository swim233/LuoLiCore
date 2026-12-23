import type { ReactNode } from 'react';

/* 聊天内容的数据形状：库不认识 AI SDK 的消息，只收这些简单的结构，由用它的项目把自己的消息变成这些（面板在 model/bubble.ts 里转）。 */

/** 一张图的信息：地址和（知道的话）原图的宽高（知道宽高时按原图比例占位，加载完不会把列表顶开） */
export interface ChatImage {
  src: string;
  width?: number;
  height?: number;
  /** 这张图是动态、视频贴纸的缩略图时：贴纸原文件的地址和种类。video 是 WebM；lottie 是 .tgs（gzip 压缩的 Lottie JSON） */
  motion?: { src: string; kind: 'video' | 'lottie' };
}

/** 气泡里的角色：决定底色和名字的颜色。别人、自己、助手 */
export type ChatRole = 'other' | 'self' | 'assistant';
/** 气泡靠哪边：start 靠左、end 靠右，靠近说话人的那个下角收尖 */
export type ChatSide = 'start' | 'end';

/** 她发出的文件的种类：图片、动图（照图片画）、视频、音频、文档（PDF、Office、文本等）、压缩包。决定图标、颜色和怎么画 */
export type ChatFileKind = 'image' | 'animation' | 'video' | 'audio' | 'document' | 'archive';

/**
 * 她发出的一个文件。库不认识发送方的数据，也不认识文件存储的地址：这里只收写好的字和能直接用的地址，
 * 由用的项目算好。图片上不显示文件名；文件名出现在卡片、下载钮和播放钮的读屏名字和悬停里。
 */
export interface ChatFile {
  kind: ChatFileKind;
  /** 给人看的名称（带扩展名的文件名） */
  name: string;
  /** 一行类型和大小，如「PDF · 2.4 MB」（jpg 写 JPEG）；库不算大小。显示在卡片上 */
  meta: string;
  /** 显示、播放用的地址；没有就是没保存（发出以后已经删了），画成带「未保存」标签的卡片，不能看、不能下载 */
  src?: string;
  /** 下载用的地址（作为附件下载）；没有就不出下载钮 */
  download?: string;
  /** 视频的封面地址；没有时，相册里的视频格子用视频自己的第一帧 */
  poster?: string;
  /** 图片、视频的宽高（像素）：知道时按原来的比例占位，加载完不会把列表顶开 */
  width?: number;
  height?: number;
  /** 视频、音频的时长（毫秒）：视频格子的角上写时长；音频的播放条在读到音频自己的时长以前用它 */
  durationMs?: number;
}

/**
 * 一组文件，一次发送。组由用的项目分好，库不自己分组：
 * album 是相册：图片、视频，2 个以上、而且每个都有 src 时排成格子（视频格子点了在相册的位置上放大播放）；
 * documents 是一组文件、audio 是一组音频、single 是单独的一个：这三种逐个画，每个文件按自己的种类（图片、视频、音频、卡片）。
 * 相册里只要有一个文件没有 src，整个相册也改成逐个画：有 src 的按自己的种类画（图片、视频、……），没有 src 的画成「未保存」的卡片；
 * 一个相册里只有 1 个文件时同样逐个画
 */
export interface ChatFileGroup {
  kind: 'album' | 'documents' | 'audio' | 'single';
  files: ChatFile[];
}

/** 一条消息按先后排的块：文字、图片（连着的并成一排）、思考、工具调用、她发出的文件 */
export type ChatPart =
  | { kind: 'text'; text: string }
  /* sticker：贴纸，按统一的最长边显示（小的放大、大的缩小），没有底框 */
  | { kind: 'image'; info: ChatImage | null | undefined; name?: string; sticker?: boolean }
  | { kind: 'think'; text: string; sec?: number; streaming: boolean }
  | {
      kind: 'tool';
      name: string;
      /** 工具名后面那一行写的话：给界面看的一句话，没有就是参数的前一截（由用的项目算好，库不认识参数） */
      label: string;
      state: 'running' | 'ok' | 'error';
      input: unknown;
      /** 用了多少毫秒 */
      ms?: number;
      /** 结果的文字（接口里截短过的）与原来的长度 */
      outText?: string;
      chars?: number;
      truncated?: boolean;
      images: (ChatImage | null | undefined)[];
      errorText?: string;
      /** 这次调用没有执行，也不算出错：头上不画打勾打叉、不写耗时（原因写在 label 里） */
      skipped?: boolean;
    }
  | {
      /** 用的项目自己画的一块（库不认识它是什么），放在这一段该在的位置 */
      kind: 'node';
      node: ReactNode;
    }
  | {
      /** 她发出的文件（发送成功时画在她调用工具的那个位置，代替工具那一行） */
      kind: 'files';
      /** 发出的各组，照发送的先后 */
      groups: ChatFileGroup[];
      /** 说明文字（纯文字，不按 Markdown，只有网址是能点的链接，别的高亮都没有）：画在第一组的下面，紧贴着 */
      caption?: string;
      /** 部分失败时没发出去的，每个是写好的一行（如「网址：原因」）；文件下面一行「n 个未发送」，展开看这些行 */
      unsent?: string[];
    };

/** 气泡里最上面的引用行：转发自哪里、回复了哪一条。库不认识消息的来源和被回复的消息，只收写好的字（由用的项目算好，面板在 model/quote.ts 里算） */
export type ChatQuote =
  | {
      kind: 'forward';
      /** 一整句，如「转发自 某频道 · 12-01 10:00」 */
      text: string;
    }
  | {
      kind: 'reply';
      /** 名称前面的字，如「回复」 */
      label: string;
      /** 被回复者的名称 */
      name: string;
      /** 名称的颜色取自它（用户 id 或名字），和气泡上发言人名字同一种算法；被回复的是助手时不给 */
      colorKey?: string;
      /** 被回复的是助手：名称用助手的颜色 */
      assistant?: boolean;
      /** 名称后面淡一些的补充，如「（其他聊天）」 */
      note?: string;
      /** 被回复的内容（放不下截断，悬停看全）；没有就只有名称一行 */
      text?: string;
    };

/** 一条消息已经结束的方式：中止、出错；还在进行或正常结束为 null */
export type ChatEnded = 'abort' | 'fail' | null;

/** 正在逐字出的回复的状态 */
export interface ChatLive {
  /** 这一处逐字输出的标识：光标上的 data-stream 写它，用的项目按它找「这一处现在看得见的光标」 */
  streamId: string;
  streaming: boolean;
  lingerUntil: number;
  /** 回复正常完成、最后一个字出现的那一刻（刚渲染完，光标已经在最后一个字后面）。每次回复只调一次；参数是取光标的函数。中止、出错不给 */
  onRevealed?: (cursor: () => HTMLElement | null) => void;
}

/** 毛玻璃：默认气泡自己实时模糊（backdrop-filter）；用的项目有别的做法（自己画一层垫在气泡里）时从这里传进来 */
export interface ChatGlass {
  /** 气泡自己实时模糊（默认 true）；false 就不模糊，由 layer 画气泡后面的东西 */
  blur?: boolean;
  /** 垫在气泡里第一个子元素的位置的一层（气泡后面的星空）：库只给它留位置，铺满气泡、圆角跟着气泡（样子和对位是用的项目的事） */
  layer?: ReactNode;
}

/** 正文里「提到助手」的高亮要认的名字：助手的显示名、唤醒词、bot 的 @用户名（不带 @）。没有就不高亮「提到」 */
export interface ChatMentionsValue {
  name: string;
  wakeWords: readonly string[];
  username?: string;
}

/**
 * 点开看大图：气泡里能点开的一张图（群友、自己发的图片，工具结果里的图，她发出的图片、动图；坏了的「图片已丢失」不算）。
 * 库不认识消息的来源、发言人、文件存储：只给出图自己的信息，由用的项目补上发图的人、时间、尺寸大小、下载地址
 */
export interface ChatOpenImage {
  /** 显示的地址 */
  src: string;
  width?: number;
  height?: number;
  /** 她发出的文件：文件名（带扩展名）；别的没有 */
  name?: string;
  /** 她发出的文件：下载地址（同 ChatFile.download）；别的没有 */
  download?: string;
  /** 工具结果里的图：那一行写的工具显示名；别的没有 */
  tool?: string;
  /** 她发出的文件：这一块的说明文字（纯文字）；别的没有 */
  caption?: string;
}

/**
 * 点开一张图时气泡交给用的项目的东西：一组图（同一条消息里的图：图片块、工具结果里的图，按在气泡里的先后；
 * 她发出的文件按那一个文件块里的图片和动图，视频跳过）、点的是第几张、取某一张的小图此刻的元素（翻页后关闭要缩回那一张的小图；没有或已经不在页面上是 null）
 */
export interface ChatOpenRequest {
  images: ChatOpenImage[];
  index: number;
  thumb: (index: number) => HTMLElement | null;
}

/** 正文里一个能点的 @用户名（5 到 32 位英文字母、数字、下划线，前面不是字母数字下划线；提到助手的不算）交给用的项目画：children 是 @ 那一段该显示的东西，className 是高亮的类名 */
export interface MentionLinkProps {
  /** 不带 @ */
  username: string;
  className: string;
  children: ReactNode;
}
