import type { ViewerImage } from '../../src/overlay';

/* 看图层、资料卡展示页用的样例图：运行时在 canvas 上画出来，不读文件、不访问网络，库里也不放大图。
   四种：横图（1600×1000，看适合窗口和放大）、竖图（600×2400，每 100 像素一道带数字的线，看拖动和边界）、
   小图（320×200，比舞台小，不放大）、截图（1280×800，一屏 12 号的小字，原图大小才读得清）。
   画图只在第一次要的时候做（入口加载时不碰 DOM，测试在 node 里跑也不报错），画好缓存。 */
export type SampleKind = 'landscape' | 'tall' | 'small' | 'shot';

export const SAMPLE_KINDS: readonly (readonly [SampleKind, string])[] = [
  ['landscape', '横图'],
  ['tall', '竖图'],
  ['small', '小图'],
  ['shot', '截图'],
];

export interface Sample {
  src: string;
  width: number;
  height: number;
  /** 「1600 × 1000 · 245 KB」 */
  meta: string;
}

/** 固定种子的随机数（星点每次画出来一样） */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function paint(kind: SampleKind): {
  w: number;
  h: number;
  draw: (c: CanvasRenderingContext2D) => void;
} {
  if (kind === 'landscape')
    return {
      w: 1600,
      h: 1000,
      draw: (c) => {
        const g = c.createLinearGradient(0, 0, 0, 1000);
        g.addColorStop(0, '#0b1230');
        g.addColorStop(0.6, '#1d3b6b');
        g.addColorStop(1, '#3d7f8f');
        c.fillStyle = g;
        c.fillRect(0, 0, 1600, 1000);
        const r = rng(7);
        for (let i = 0; i < 260; i++) {
          c.fillStyle = `rgba(255,255,255,${0.35 + r() * 0.65})`;
          const s = r() < 0.1 ? 3 : 1.5;
          c.fillRect(r() * 1600, r() * 620, s, s);
        }
        c.fillStyle = '#05080f';
        c.beginPath();
        c.moveTo(0, 1000);
        for (let x = 0; x <= 1600; x += 40)
          c.lineTo(x, 760 + Math.sin(x / 130) * 50 + Math.sin(x / 41) * 14);
        c.lineTo(1600, 1000);
        c.fill();
        c.fillStyle = 'rgba(255,255,255,0.85)';
        c.font = '600 56px sans-serif';
        c.fillText('1600 × 1000', 64, 120);
      },
    };
  if (kind === 'tall')
    return {
      w: 600,
      h: 2400,
      draw: (c) => {
        const g = c.createLinearGradient(0, 0, 0, 2400);
        g.addColorStop(0, '#2b1650');
        g.addColorStop(0.5, '#7a3a7a');
        g.addColorStop(1, '#e58a6a');
        c.fillStyle = g;
        c.fillRect(0, 0, 600, 2400);
        c.font = '600 40px sans-serif';
        for (let y = 0; y < 2400; y += 100) {
          c.fillStyle = 'rgba(255,255,255,0.35)';
          c.fillRect(0, y, 600, 2);
          c.fillStyle = 'rgba(255,255,255,0.9)';
          c.fillText(String(y), 24, y + 56);
        }
      },
    };
  if (kind === 'small')
    return {
      w: 320,
      h: 200,
      draw: (c) => {
        const g = c.createLinearGradient(0, 0, 320, 200);
        g.addColorStop(0, '#ffb86b');
        g.addColorStop(1, '#ff6b8b');
        c.fillStyle = g;
        c.fillRect(0, 0, 320, 200);
        c.fillStyle = 'rgba(255,255,255,0.9)';
        c.beginPath();
        c.arc(160, 100, 56, 0, Math.PI * 2);
        c.fill();
        c.fillStyle = '#ff6b8b';
        c.font = '600 22px sans-serif';
        c.textAlign = 'center';
        c.fillText('320 × 200', 160, 108);
      },
    };
  return {
    w: 1280,
    h: 800,
    draw: (c) => {
      c.fillStyle = '#10131c';
      c.fillRect(0, 0, 1280, 800);
      c.fillStyle = '#1b2030';
      c.fillRect(0, 0, 1280, 36);
      for (const [i, col] of ['#ff6b6b', '#ffd166', '#6bd18a'].entries()) {
        c.fillStyle = col;
        c.beginPath();
        c.arc(20 + i * 22, 18, 6, 0, Math.PI * 2);
        c.fill();
      }
      c.font = '12px monospace';
      const r = rng(3);
      const words = ['request', 'session', 'cache', 'stream', 'retry', 'token', 'tool', 'step'];
      for (let i = 0; i < 52; i++) {
        const y = 62 + i * 14;
        const t = `[${String(12 + Math.floor(i / 20)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:${String(Math.floor(r() * 60)).padStart(2, '0')}]`;
        c.fillStyle = '#6f7a99';
        c.fillText(t, 24, y);
        c.fillStyle = i % 9 === 4 ? '#ff9a8b' : '#b8c2e0';
        c.fillText(
          `${words[Math.floor(r() * words.length)]} ${words[Math.floor(r() * words.length)]} ok id=${Math.floor(r() * 1e6)} ${Math.floor(r() * 900)}ms`,
          100,
          y,
        );
      }
      c.fillStyle = '#e8ecf8';
      c.font = '600 18px sans-serif';
      c.fillText('1280 × 800', 24, 780);
    },
  };
}

const cache = new Map<SampleKind, Sample>();

/** 一张样例图；只能在浏览器里调（要 canvas），第一次画、之后取缓存 */
export function sample(kind: SampleKind): Sample {
  const hit = cache.get(kind);
  if (hit) return hit;
  const { w, h, draw } = paint(kind);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (ctx) draw(ctx);
  const src = canvas.toDataURL('image/png');
  const kb = Math.max(1, Math.round(((src.length - 22) * 0.75) / 1024));
  const s = { src, width: w, height: h, meta: `${w} × ${h} · ${kb} KB` };
  cache.set(kind, s);
  return s;
}

/** 读不出来的图（加载失败，「图片已丢失」） */
export const LOST_SRC = 'data:image/png;base64,AAAA';

/** 样例的文字：长的（折叠、「展开」）、短的 */
export const LONG_TEXT =
  '周末去郊外拍了一晚上星空，月亮太亮，一开始几乎看不到银河，等月落以后才拍到这几张。' +
  '用的是 24mm、f/1.8、ISO 3200，曝光 15 秒，三脚架没带，是把相机垫在车顶上拍的，所以有几张有点糊。' +
  '回来以后在电脑上叠了十几张降噪，地面是单独拍的一张补进去的，山的轮廓看起来比实际更黑一些，你觉得呢？' +
  '另外银河的位置偏了一点，是因为后半夜云多，只能在云缝里等了二十分钟才拍到。';
export const SHORT_TEXT = '这张怎么样？';
export const LONG_DESC =
  '一张夜空的照片：深蓝色的天空布满白色的星点，下方是起伏的黑色山脊，山脊后面的地平线泛着青绿色的微光。' +
  '图片左上角有白色的文字「1600 × 1000」。整体像是一张星空摄影的示例图，没有人物。';

export type DescState = 'done' | 'pending' | 'failed' | 'none';

export const DESC_STATES: readonly (readonly [DescState, string])[] = [
  ['done', '有'],
  ['pending', '生成中'],
  ['failed', '写不出'],
  ['none', '没有'],
];

/** 一组样例图：第一张是 kind，后面按顺序取别的种类；三种文字的搭配（长的、短的、没有），描述都是 desc 那个状态 */
export function sampleGroup(
  kind: SampleKind,
  size: number,
  desc: DescState,
  at: number,
): ViewerImage[] {
  const order: SampleKind[] = [kind, ...SAMPLE_KINDS.map(([k]) => k).filter((k) => k !== kind)];
  const texts = [LONG_TEXT, SHORT_TEXT, undefined];
  return Array.from({ length: size }, (_, i) => {
    const s = sample(order[i % order.length]);
    return {
      key: `k${i}`,
      src: s.src,
      width: s.width,
      height: s.height,
      download: s.src,
      who:
        i % 2 === 0
          ? { name: '阿远', color: 'var(--ll-who-1)', avatar: { color: 'var(--ll-who-1)' } }
          : { name: '洛璃', avatar: undefined },
      at,
      text: texts[i % texts.length],
      meta: s.meta,
      description:
        desc === 'none'
          ? undefined
          : desc === 'done'
            ? { state: 'done' as const, text: LONG_DESC }
            : { state: desc },
    };
  });
}
