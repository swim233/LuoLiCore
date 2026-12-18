// 从 User-Agent 认出「浏览器 · 系统」（ADR-0034）：通行密钥的默认名字、登录通知里「设备：」那一行都用它。
// 只认常见的几种；认不出的那一半写「未知浏览器」「未知系统」，两样都认不出时写「未知设备」

/** 浏览器：先认那些在 User-Agent 里也写着 Chrome、Safari 的（Edge、Opera、三星浏览器），再认 Chrome、Safari */
const browsers: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(?:Edg|EdgA|EdgiOS)\//, 'Edge'],
  [/\b(?:OPR|OPT)\/|\bOpera\b/, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\b(?:Firefox|FxiOS)\//, 'Firefox'],
  [/\b(?:HeadlessChrome|Chrome|CriOS|Chromium)\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*\bSafari\//, 'Safari'],
];

/** 系统：Android、iOS 的 User-Agent 里也有 Linux、Mac OS X，先认 */
const systems: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bAndroid\b/, 'Android'],
  [/\b(?:iPhone|iPad|iPod)\b/, 'iOS'],
  [/\bWindows\b/, 'Windows'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\b(?:Macintosh|Mac OS X)\b/, 'macOS'],
  [/\bLinux\b/, 'Linux'],
];

/** 一个设备的说法：「浏览器 · 系统」，如「Chrome · Android」「Edge · Windows」 */
export function deviceName(userAgent: string): string {
  const browser = browsers.find(([pattern]) => pattern.test(userAgent))?.[1];
  const system = systems.find(([pattern]) => pattern.test(userAgent))?.[1];
  if (!browser && !system) return '未知设备';
  return `${browser ?? '未知浏览器'} · ${system ?? '未知系统'}`;
}
