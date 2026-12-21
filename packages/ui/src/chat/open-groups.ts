import type { ChatOpenImage, ChatPart } from './types';

/* 点开看大图时的「一组」（纯函数，不碰 DOM）：一条消息里能点开的图怎么分组、每张图排第几。
   - 图片块（kind: 'image'）和工具结果里的图（只算调用成功的，折叠里展开后才看得见）连着按在气泡里的先后排成一组：同一条消息里的图；
   - 她发出的文件（kind: 'files'）：一个文件块里的图片和动图是一组（视频不进组，照旧原地播放；没有 src 的「未保存」不进组）；一条消息里有几个文件块就几组；
   - 读不到的（info 为 null、undefined，没有地址）不进组。运行时才知道坏了的图（加载失败）还在组里，看图层里那一格写「图片已丢失」。
   组按第一次出现的先后编号。slot 是气泡里每个能点的位置的名字（slotOf），按它查「这张图是第几组的第几张」。 */

/** 一个能点开的图位：mark 写在小图元素的 data-ll-open 上（按它找「这张小图此刻在页面上的哪里」），open 是点了做什么 */
export interface OpenSpot {
  mark: string;
  open: () => void;
}

export interface OpenPlan {
  groups: ChatOpenImage[][];
  /** 位置的名字 → [第几组, 第几张] */
  at: Map<string, readonly [group: number, index: number]>;
}

/** 位置的名字：块的序号，加上块里的小序号（工具结果里第几张；文件块里第几组第几个文件）。图片块是 `3`，工具结果里的图是 `2.0`，文件是 `4.0.1` */
export const slotOf = (part: number, ...sub: number[]): string => [part, ...sub].join('.');

/** 一组里的图在气泡里的标记（写在小图元素的 data-ll-open 上，按它找小图） */
export const openMark = (group: number, index: number): string => `${group}:${index}`;

export function openPlan(parts: readonly ChatPart[]): OpenPlan {
  const groups: ChatOpenImage[][] = [];
  const at = new Map<string, readonly [number, number]>();
  let message = -1;
  const add = (group: number, slot: string, img: ChatOpenImage) => {
    const list = (groups[group] ??= []);
    at.set(slot, [group, list.length]);
    list.push(img);
  };
  const messageGroup = () => (message < 0 ? (message = groups.length) : message);
  parts.forEach((p, i) => {
    if (p.kind === 'image') {
      if (p.info?.src)
        add(messageGroup(), slotOf(i), {
          src: p.info.src,
          width: p.info.width,
          height: p.info.height,
        });
    } else if (p.kind === 'tool') {
      if (p.state !== 'ok') return;
      p.images.forEach((info, k) => {
        if (info?.src)
          add(messageGroup(), slotOf(i, k), {
            src: info.src,
            width: info.width,
            height: info.height,
            tool: p.name,
          });
      });
    } else if (p.kind === 'files') {
      let group = -1;
      p.groups.forEach((g, gi) =>
        g.files.forEach((f, fi) => {
          if ((f.kind !== 'image' && f.kind !== 'animation') || !f.src) return;
          if (group < 0) group = groups.length;
          add(group, slotOf(i, gi, fi), {
            src: f.src,
            width: f.width,
            height: f.height,
            name: f.name,
            download: f.download,
            caption: p.caption,
          });
        }),
      );
    }
  });
  return { groups, at };
}
