import type { Plugin } from 'vite';
import { parsePicName, picSvg } from './mock-pics.ts';
import { stickerFile } from './mock-stickers.ts';

/* 开发模式里模拟 GET /api/files/:名字（取文件的接口，ADR-0024）：只给 vite 的开发服务用（apply: 'serve'），正式构建里没有。
   真实的服务从文件存储里取；这里认几种模拟数据（dev/seed-files.ts）用的名字：
   - mock-img-<色相 1>-<色相 2>-<宽>x<高>.svg：现画的渐变（图片上没有字，同真的图片）；
   - mock-pic-<种类>-<色相 1>-<色相 2>-<宽>x<高>-<字>.svg：时间线里各种图（渐变加一行字、横的大图、竖的长图、有小字的截图、小图、贴纸，见 mock-pics.ts）；
   - mock-doc-<名目>.txt：一小段演示用的文字；
   - mock-stk-*：动态贴纸的缩略图和 .tgs（mock-stickers.ts）；mock-video-sticker.* 是 dev/media/ 里的视频贴纸；mock-missing.* 回 404；
   - mock-clip.mp4、mock-tone.mp3：dev/media/ 里的小文件，交给 vite 自己的静态服务（支持 Range，视频能拖进度）。
   带 ?download=<文件名> 时和真实的接口一样作为附件下载、名字是这个文件名。别的名字不管，交给后面的处理。 */
const MEDIA: Readonly<Record<string, string>> = {
  'mock-clip.mp4': '/dev/media/clip.mp4',
  'mock-tone.mp3': '/dev/media/tone.mp3',
  'mock-video-sticker.webm': '/dev/media/sticker.webm',
  'mock-video-sticker.webp': '/dev/media/sticker.webp',
};
const IMG = /^mock-img-(\d+)-(\d+)-(\d+)x(\d+)\.svg$/;
const DOC = /^mock-doc-([\w-]+)\.txt$/;

const svg = (h1: number, h2: number, w: number, h: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
  `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
  `<stop offset="0" stop-color="hsl(${h1} 70% 55%)"/><stop offset="1" stop-color="hsl(${h2} 70% 38%)"/>` +
  `</linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`;

export function mockFiles(): Plugin {
  return {
    name: 'luoli-mock-files',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const m = /^\/api\/files\/([^/?#]+)(?:\?([^#]*))?/.exec(req.url ?? '');
        if (!m) return next();
        const name = decodeURIComponent(m[1]!);
        const download = new URLSearchParams(m[2] ?? '').get('download');
        if (download)
          res.setHeader(
            'Content-Disposition',
            `attachment; filename*=UTF-8''${encodeURIComponent(download)}`,
          );
        if (name.startsWith('mock-missing.')) {
          res.statusCode = 404;
          res.end();
          return;
        }
        const sticker = await stickerFile(name);
        if (sticker) {
          res.setHeader('Content-Type', sticker.type);
          res.end(typeof sticker.body === 'string' ? sticker.body : new Uint8Array(sticker.body));
          return;
        }
        const media = MEDIA[name];
        if (media) {
          req.url = media;
          return next();
        }
        const pic = parsePicName(name);
        if (pic) {
          res.setHeader('Content-Type', 'image/svg+xml');
          res.end(picSvg(pic));
          return;
        }
        const img = IMG.exec(name);
        const doc = DOC.exec(name);
        if (!img && !doc) return next();
        res.setHeader('Content-Type', img ? 'image/svg+xml' : 'text/plain; charset=utf-8');
        res.end(
          img
            ? svg(Number(img[1]), Number(img[2]), Number(img[3]), Number(img[4]))
            : `演示用的文件（${doc![1]}）\n`,
        );
      });
    },
  };
}
