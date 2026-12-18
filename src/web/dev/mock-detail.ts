import { hashStr } from '@luoli/ui/util';
import { ApiError } from '../model/api';
import { peerNameOf } from '../model/detail-rules';
import type { MsgRow } from '../model/types';
import type {
  GroupCard,
  ImageDescription,
  ImageDescriptionEvent,
  ImageDetail,
  PersonCard,
} from '../../server/types';
import { devUi } from './demo-state';
import { parsePicName } from './mock-pics';
import type { PicKind } from './mock-pics';

/* 模拟的「点开看详情」接口（GET /api/images/:name、人和群的资料卡）：数据取自模拟服务里的会话，结构同 src/server/types.ts 的 ImageDetail、PersonCard、GroupCard。
   - 图片详情：大小按宽高估（每个像素约 0.22 字节，贴纸 0.4）；描述按演示控制面板里选的状态给：有、生成中、生成中几秒后写好（推 image-description 事件）、写不出、没有；
     她发出的图（mock-img-）不在写描述的范围里，一律没有描述；
   - 资料卡：人的（最近一次发言时的名字、用户名；在这个会话里说了多少条、首次和最近发言）、按用户名找人（所有会话里找，不分大小写）、群的（消息数、说话的人数、最早的消息）；
     「正常、慢 2 秒、出错」也由演示控制面板选；
   - 演示的数太小看不出千分位：几个人和群另加一笔（setExtra）。 */

interface MockConvLike {
  id: string;
  kind: string;
  title?: string;
  platformConversationId?: string;
  msgs: MsgRow[];
}
export interface DetailHost {
  convs(): Iterable<MockConvLike>;
  conv(id: string): MockConvLike | undefined;
  /** 推 image-description 事件 */
  describe(ev: ImageDescriptionEvent): void;
}

const delay = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));

const TEXTS: Record<PicKind, string[]> = {
  grad: ['渐变背景的图片，左下角有一行白色的字。', '蓝紫色的渐变，右上角偏亮，没有别的物体。'],
  wide: [
    '傍晚的湖边，远处是层层叠叠的山，天空从深蓝渐变到橙黄，太阳贴着山脊，水面上有一道细长的倒影，底边有一把带刻度的尺。',
  ],
  tall: [
    '一张竖向的长图，从上到下分成十二段，每段左边写着编号和这一段对应的像素范围，右边有一个空心的圆圈，圆圈的大小依次变化。图的左边缘有一把细密的刻度尺，每隔一百个像素有一条长刻度，底部有一行白色的说明文字。整体是由蓝到紫的渐变，相邻两段的明暗交替，没有出现人物或其他物体。',
  ],
  shot: [
    '一张代码编辑器的截图：左边是文件列表，里面有 viewer、chat、overlay 三个文件夹；右边是一段 TypeScript 代码，几行注释是灰色的，底部状态栏是蓝色的。',
  ],
  tiny: ['一个蓝色的圆角方块，中间是一个带勾的圆圈，下面有一行白色的小字。'],
  sticker: ['一只圆脸的卡通猫，粉色的脸颊，闭着嘴微笑，下面写着一行白色的字。'],
};
const IMG = /^mock-img-(\d+)-(\d+)-(\d+)x(\d+)\.svg$/;

interface Author {
  id: string;
  name: string;
  username?: string;
  at: number;
}

export class MockDetail {
  private extra = new Map<string, { messages: number; speakers?: number; firstAt?: string }>();
  constructor(private host: DetailHost) {}

  /** 演示的数太小：这个人（person:平台里的 id）、这个群（group:会话 id）的消息数另加一笔，最早的一条时间换成给的 */
  setExtra(key: string, v: { messages: number; speakers?: number; firstAt?: string }) {
    this.extra.set(key, v);
  }

  /* ---------- 图片详情 ---------- */
  async imageDetail(name: string): Promise<ImageDetail> {
    await delay(160);
    const pic = parsePicName(name);
    if (pic) {
      const bytes = Math.round(pic.w * pic.h * (pic.kind === 'sticker' ? 0.4 : 0.22));
      return {
        bytes,
        width: pic.w,
        height: pic.h,
        ...this.descriptionOf(name, pic.kind),
      };
    }
    const img = IMG.exec(name);
    if (img) {
      const w = Number(img[3]);
      const h = Number(img[4]);
      // 她发出的图：不在写描述的范围里
      return { bytes: Math.round(w * h * 0.5), width: w, height: h };
    }
    throw new ApiError('没有这个文件', 404);
  }

  private descriptionOf(name: string, kind: PicKind): { description?: ImageDescription } {
    const mode = devUi.get().viewerDesc;
    const list = TEXTS[kind];
    const text = list[hashStr(name) % list.length]!;
    if (mode === 'none') return {};
    if (mode === 'failed') return { description: { state: 'failed' } };
    if (mode === 'pending') return { description: { state: 'pending' } };
    if (mode === 'later') {
      setTimeout(() => this.host.describe({ name, description: { state: 'done', text } }), 5000);
      return { description: { state: 'pending' } };
    }
    return { description: { state: 'done', text } };
  }

  /* ---------- 资料卡 ---------- */
  /** 三种接口状态：正常（很快）、慢 2 秒、出错 */
  private async wait() {
    const mode = devUi.get().profileApi;
    if (mode === 'slow') await delay(2000);
    else await delay(220);
    if (mode === 'error') throw new ApiError('请求失败（HTTP 500）', 500);
  }

  /** 所有会话里，符合条件的发言人里最近一次发言的 */
  private latestAuthor(match: (a: { id: string; name: string; username?: string }) => boolean) {
    let best: Author | undefined;
    for (const c of this.host.convs())
      for (const m of c.msgs) {
        if (m.role !== 'user' || m.message.metadata?.event) continue;
        const a = m.message.metadata?.author;
        if (!a?.id || !a.name || !match({ id: a.id, name: a.name, username: a.username })) continue;
        const at = Date.parse(m.createdAt);
        if (!best || at >= best.at) best = { id: a.id, name: a.name, username: a.username, at };
      }
    return best;
  }

  private cardOf(convId: string, personId: string): PersonCard {
    const conv = this.host.conv(convId);
    if (!conv) throw new ApiError('没有这个会话', 404);
    let name: string;
    let username: string | undefined;
    let mine: (a: { id?: string; name?: string } | undefined) => boolean;
    const known = this.latestAuthor((a) => a.id === personId);
    if (known) {
      name = known.name;
      username = known.username;
      mine = (a) => a?.id === personId;
    } else if (conv.kind === 'private' && conv.platformConversationId === personId) {
      // 私聊的对方：会话在平台里的编号就是他的 id；演示数据里私聊的发言人 id 和它不一样，按名字对。
      // 和真服务一样：对方在平台里一条消息都没有时，名字原样给会话的标题「与 X 的私聊」，面板套 peerNameOf 取出 X
      const peer = peerNameOf(conv.title ?? personId);
      name = conv.title ?? personId;
      username = this.latestAuthor((a) => a.name === peer)?.username;
      mine = (a) => a?.name === peer;
    } else {
      // 在任何会话里都没说过话：名字取会话的标题，没有用户名
      name = conv.title ?? personId;
      mine = () => false;
    }
    const mineMsgs = conv.msgs.filter(
      (m) => m.role === 'user' && !m.message.metadata?.event && mine(m.message.metadata?.author),
    );
    const extra = this.extra.get('person:' + personId);
    const messages = mineMsgs.length + (mineMsgs.length ? (extra?.messages ?? 0) : 0);
    return {
      id: personId,
      name,
      ...(username ? { username } : {}),
      here: {
        messages,
        ...(mineMsgs.length
          ? {
              firstAt: extra?.firstAt ?? mineMsgs[0]!.createdAt,
              lastAt: mineMsgs.at(-1)!.createdAt,
            }
          : {}),
      },
    };
  }

  async person(convId: string, personId: string): Promise<PersonCard> {
    await this.wait();
    return this.cardOf(convId, personId);
  }

  async personByUsername(convId: string, username: string): Promise<PersonCard> {
    await this.wait();
    const want = `@${username}`.toLowerCase();
    const hit = this.latestAuthor((a) => a.username?.toLowerCase() === want);
    if (!hit) throw new ApiError('没有这个用户', 404);
    return this.cardOf(convId, hit.id);
  }

  async groupCard(convId: string): Promise<GroupCard> {
    await this.wait();
    const conv = this.host.conv(convId);
    if (!conv || conv.kind !== 'group') throw new ApiError('不是群', 404);
    const speakers = new Set<string>();
    for (const m of conv.msgs)
      if (m.role === 'user' && !m.message.metadata?.event && m.message.metadata?.author?.id)
        speakers.add(m.message.metadata.author.id);
    const extra = this.extra.get('group:' + convId);
    return {
      messages: conv.msgs.length + (extra?.messages ?? 0),
      speakers: speakers.size + (extra?.speakers ?? 0),
      ...(conv.msgs.length || extra?.firstAt
        ? { firstAt: extra?.firstAt ?? conv.msgs[0]!.createdAt }
        : {}),
    };
  }
}
