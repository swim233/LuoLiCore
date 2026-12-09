/* 开发模式里的头像：现画的 SVG 数据地址（160×160，和真实的头像一样大），一张图一个形状加渐变的底，一眼看得出是「图」而不是首字。
   不放图片文件、不访问外网。同一个形状加同一个变体画出来的永远是同一张（同一个人在两个群里是同一张） */

export const AVATAR_SHAPES = ['book', 'moon', 'sun', 'drop', 'worm', 'star', 'ball'] as const;
export type AvatarShape = (typeof AVATAR_SHAPES)[number];

const HUE: Record<AvatarShape, number> = {
  book: 28,
  moon: 232,
  sun: 42,
  drop: 200,
  worm: 140,
  star: 275,
  ball: 8,
};

const DRAW: Record<AvatarShape, string> = {
  book: '<path d="M80 54C64 45 46 45 32 51V113C46 107 64 107 80 115C96 107 114 107 128 113V51C114 45 96 45 80 54Z"/><path d="M80 54V115" stroke="#0006" stroke-width="3" fill="none"/>',
  moon: '<path d="M96 32A48 48 0 1 0 128 106A40 40 0 1 1 96 32Z"/><circle cx="118" cy="52" r="5"/><circle cx="132" cy="76" r="3.5"/>',
  sun:
    '<circle cx="80" cy="80" r="26"/><g stroke-width="7" stroke-linecap="round" stroke="currentColor">' +
    [0, 45, 90, 135, 180, 225, 270, 315]
      .map((a) => {
        const r = (a * Math.PI) / 180;
        const f = (d: number) =>
          (80 + Math.cos(r) * d).toFixed(1) + ' ' + (80 + Math.sin(r) * d).toFixed(1);
        return `<path d="M${f(40)}L${f(54)}"/>`;
      })
      .join('') +
    '</g>',
  drop: '<path d="M80 30C80 30 46 72 46 98A34 34 0 0 0 114 98C114 72 80 30 80 30Z"/>',
  worm: '<circle cx="48" cy="104" r="17"/><circle cx="76" cy="84" r="16"/><circle cx="102" cy="68" r="15"/><circle cx="124" cy="52" r="14"/>',
  star: '<path d="M80 26C84 56 104 76 134 80C104 84 84 104 80 134C76 104 56 84 26 80C56 76 76 56 80 26Z"/>',
  ball: '<circle cx="80" cy="80" r="46"/><path d="M34 80H126M80 34C64 52 64 108 80 126M80 34C96 52 96 108 80 126" stroke="#0007" stroke-width="3.5" fill="none"/>',
};

/** 一张头像：shape 是形状；variant 每加一次换一个形状、一个色相（演示里的「换头像」） */
export function mockAvatar(shape: AvatarShape, variant = 0): string {
  const i = AVATAR_SHAPES.indexOf(shape);
  const s = AVATAR_SHAPES[(i + variant) % AVATAR_SHAPES.length];
  const h = (HUE[shape] + variant * 67) % 360;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h},60%,40%)"/><stop offset="1" stop-color="hsl(${(h + 40) % 360},65%,20%)"/></linearGradient></defs>` +
    `<rect width="160" height="160" fill="url(#g)"/>` +
    `<g fill="hsl(${h},90%,90%)" color="hsl(${h},90%,90%)">${DRAW[s]}</g></svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}
