/* 动态贴纸的数据：.tgs 是 gzip 压缩的 Lottie JSON。贴纸是别人发来的内容，解压和交给播放库之前都要查（纯逻辑，不碰 DOM）。 */

/** 解压出来超过这么多字节就停 */
export const MAX_LOTTIE_BYTES = 4 * 1024 * 1024;
const MAX_SIDE = 4096;
const MAX_FPS = 120;
const MAX_FRAMES = 3600;
/** 预合成套预合成的层数 */
const MAX_NESTING = 200;
/** 边解压边数，超过上限就停下并抛错 */
export async function gunzipLimited(
  body: ReadableStream<BufferSource>,
  max = MAX_LOTTIE_BYTES,
): Promise<string> {
  const reader = body.pipeThrough(new DecompressionStream('gzip')).getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new Error('lottie too large');
    }
    text += decoder.decode(value, { stream: true });
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const within = (v: unknown, min: number, max: number) =>
  typeof v === 'number' && v >= min && v <= max;

/** 素材、字体要去别处取东西 */
const external = (a: unknown) =>
  isObject(a) && (!!a.u || (!!a.p && !String(a.p).startsWith('data:')) || !!a.fPath);

/** 整棵树里有没有这两样的：
    - 带 length 键的对象：播放库按 length 和下标读，像数组的对象它照样用，下面按数组查的就漏了；
    - 亮度蒙版（tt 是 3、4）：播放库靠 SVG 滤镜算亮度，worker 里没有 DOM，画出来是错的 */
function hasUnplayable(data: unknown) {
  const stack = [data];
  while (stack.length) {
    const node = stack.pop();
    if (typeof node !== 'object' || node === null) continue;
    if (!Array.isArray(node) && Object.hasOwn(node, 'length')) return true;
    // 播放库用 >= 比，字符串的数也算
    if (Object.hasOwn(node, 'tt') && Number((node as { tt: unknown }).tt) >= 3) return true;
    for (const child of Object.values(node)) stack.push(child);
  }
  return false;
}

/* 播放库实际用掉的内存在 worker 里数（lottie-meter.ts）。下面两种不经过数的那两处：预合成复制出来的数据、
   轨道蒙版的缓冲，照数据量一量。 */

/** 预合成按引用展开以后的总量上限（字节）。见过的最重的真实贴纸复制约 6 MB */
const MAX_EXPANDED = 32 * 1024 * 1024;
/** 展开出来的每个图层另算这么多：很短的图层建起来也占内存 */
const LAYER_COST = 100;
/** 用轨道蒙版的图层要两块和画布一样大的缓冲 */
const MATTE_COST = 300_000;

/** 展开以后超过上限、或者预合成循环引用。每个预合成只算一次，不真的展开 */
function tooBig(layers: unknown[], assets: unknown[]) {
  const comps = new Map<unknown, unknown>();
  // 同一个 id 有几份时播放库用第一份
  for (const a of assets) if (isObject(a) && !comps.has(a.id)) comps.set(a.id, a.layers);
  const memo = new Map<unknown, number>();
  const sizes = new Map<unknown, number>();
  const count = (list: unknown, depth: number): number => {
    if (!Array.isArray(list)) return 0;
    const known = memo.get(list);
    if (known !== undefined) return known;
    if (depth > MAX_NESTING) return Infinity;
    // 算着的时候先记成超限：绕回自己就是循环引用
    memo.set(list, Infinity);
    let total = 0;
    for (const layer of list) {
      if (!isObject(layer)) continue;
      total += LAYER_COST + (layer.tt ? MATTE_COST : 0);
      // 图层自带的 layers 播放库有时直接用
      total += count(layer.layers, depth + 1);
      const comp = comps.get(layer.refId);
      if (Array.isArray(comp)) {
        total += count(comp, depth + 1);
        // 每引用一次，播放库复制一份它的数据
        let size = sizes.get(comp);
        if (size === undefined) sizes.set(comp, (size = JSON.stringify(comp).length));
        total += size;
      }
      if (total > MAX_EXPANDED) break;
    }
    memo.set(list, total);
    return total;
  };
  return count(layers, 0) > MAX_EXPANDED;
}

/** 解出能播的动画数据；不是对象、没有图层、宽高或帧数不合理、引用了外部素材、会撑爆内存的是 null。
    让播放库卡很久、在播的时候用掉很多内存的写法不在这里查（列不全），由看门狗和计数管 */
export function parseLottie(text: string): Record<string, unknown> | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(data) || hasUnplayable(data)) return null;
  const { layers, assets = [], fonts, slots, w, h, fr, ip, op } = data;
  if (!Array.isArray(layers) || layers.length === 0) return null;
  if (!within(w, 1, MAX_SIDE) || !within(h, 1, MAX_SIDE) || !within(fr, 1, MAX_FPS)) return null;
  if (typeof ip !== 'number' || typeof op !== 'number' || !within(op - ip, 1, MAX_FRAMES))
    return null;
  if (!Array.isArray(assets) || assets.some(external)) return null;
  const list = isObject(fonts) ? (fonts.list ?? []) : [];
  if (!Array.isArray(list) || list.some(external)) return null;
  // 插槽在开播时把属性换掉，查过的就不算数了；贴纸用不到
  if (isObject(slots) && Object.keys(slots).length > 0) return null;
  return tooBig(layers, assets) ? null : data;
}
