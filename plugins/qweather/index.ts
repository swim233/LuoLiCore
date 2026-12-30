import { defineService, ServiceConfigError, type ServiceEnv } from '@luoli/plugin-api';
import type { Context } from 'cordis';
import { z } from 'zod';
import { qweatherAuth } from './jwt.js';

// 和风天气（ADR-0014）：第一个服务。查天气和天气预警，都按经纬度查；地名先用城市查询换成经纬度。
// 接口有城市查询、实时天气、分钟级降水（只覆盖中国；旧式路径，经纬度合成一个查询参数 location，
// 经度在前，和别的接口相反）、逐小时预报、逐天预报、天气预警（ADR-0015 加了分钟级降水）。
// 认证是 JWT（Ed25519 密钥对，私钥留在本机），各接口相同；文档在 docs/，是发给模型的原文。
// 凭据五项（ADR-0023）：私钥可以直接给内容（QWEATHER_PRIVATE_KEY，存进设置文件），也可以在 .env 里写私钥
// 文件的路径（QWEATHER_PRIVATE_KEY_FILE），两个都设了时用内容；读文件由核心服务做，这里拿到的就是内容

/** 主机名：带了 https:// 也认，结尾的 / 去掉 */
function baseUrl(env: ServiceEnv): string {
  const host = env
    .QWEATHER_API_HOST!.trim()
    .replace(/^https:\/\//i, '')
    .replace(/\/+$/, '');
  if (!/^[A-Za-z0-9.-]+(:\d+)?$/.test(host)) {
    throw new ServiceConfigError(
      'QWEATHER_API_HOST 须填写账号专属的主机名，如 abc123.def.qweatherapi.com',
      { variable: 'QWEATHER_API_HOST' },
    );
  }
  return `https://${host}`;
}

export const qweatherService = defineService({
  name: 'qweather',
  title: '和风天气',
  summary:
    '查天气和天气预警，全球都能查。接口有城市查询（地名查成经纬度）、实时天气、分钟级降水（仅中国）、逐小时预报、逐天预报、天气预警',
  env: [
    'QWEATHER_API_HOST',
    'QWEATHER_DEVELOPER_ID',
    'QWEATHER_PROJECT_ID',
    'QWEATHER_KEY_ID',
    'QWEATHER_PRIVATE_KEY',
  ],
  baseUrl,
  auth: { type: 'custom', setup: qweatherAuth },
  // 测试凭据（ADR-0023）：城市查询，查北京
  probe: { endpoint: 'city_lookup', params: { location: 'beijing' } },
  endpoints: [
    {
      id: 'city_lookup',
      title: '城市查询',
      path: '/geo/v2/city/lookup',
      query: ['location', 'adm', 'range', 'number', 'lang'],
    },
    {
      id: 'weather_now',
      title: '实时天气',
      path: '/weather/v1/current/{latitude}/{longitude}',
      query: ['localTime', 'lang'],
    },
    {
      id: 'weather_minutely',
      title: '分钟级降水',
      path: '/v7/minutely/5m',
      query: ['location', 'lang'],
    },
    {
      id: 'weather_hourly',
      title: '逐小时预报',
      path: '/weather/v1/hourly/{latitude}/{longitude}',
      query: ['hours', 'localTime', 'lang'],
    },
    {
      id: 'weather_daily',
      title: '逐天预报',
      path: '/weather/v1/daily/{latitude}/{longitude}',
      query: ['days', 'localTime', 'lang'],
    },
    {
      id: 'weather_alert',
      title: '天气预警',
      path: '/weatheralert/v1/current/{latitude}/{longitude}',
      query: ['localTime', 'lang'],
    },
  ],
  // 两项都能在设置里改：QWEATHER_MAX_REQUESTS_PER_DAY、QWEATHER_MIN_INTERVAL_MINUTES
  limits: { minIntervalSeconds: 300, maxRequestsPerDay: 1500 },
  docs: new URL('./docs/', import.meta.url),
});

// ─── 插件（ADR-0030）：只有这一个服务，没有自己的工具 ───

export const name = 'qweather';

/** 凭据五项：服务要的，由核心服务经 env 交给服务层（由文件给出的私钥也是），插件自己不读 */
export const Config = z
  .object({
    QWEATHER_API_HOST: z.string().optional().meta({ title: '主机名' }),
    QWEATHER_DEVELOPER_ID: z.string().optional().meta({ title: '开发者 ID' }),
    QWEATHER_PROJECT_ID: z.string().optional().meta({ title: '项目 ID' }),
    QWEATHER_KEY_ID: z.string().optional().meta({ title: '凭据 ID' }),
    QWEATHER_PRIVATE_KEY: z.string().optional().meta({
      title: '私钥',
      secret: true,
      multiline: true,
      fileEnv: 'QWEATHER_PRIVATE_KEY_FILE',
    }),
  })
  .meta({ title: '和风天气', description: '经和风天气查询实时天气、预报与天气预警。' });

export const inject = ['services'];

export function apply(ctx: Context): void {
  ctx.services.register(qweatherService);
}
