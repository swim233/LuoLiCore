import type { Logger } from '../core/index.js';
import type { Settings } from './settings/settings.js';

// 核心服务的时区（ADR-0034）：设置里的 LUOLI_TIMEZONE 改的是整个进程的时区（process.env.TZ）。Date 的本地方法、
// 没给时区的 Intl 都跟着变，任务、发给模型的时间、今日概况、每天的额度、浏览器渲染都照进程的时区，不另取设置。
// 未填写时是系统时区：核心服务启动时进程原来的时区（启动时环境里有 TZ 就是它）

/** Temporal（Node 26 起有）里用得到的那一点：时区名字照 IANA 的大小写写，别名、旧名照写的原样 */
type TemporalLike = {
  ZonedDateTime: new (epochNs: bigint, timeZone: string) => { timeZoneId: string };
};

/**
 * 一个时区名字存的写法：Intl.DateTimeFormat 当 timeZone 认的（IANA 名，别名、旧名也收，大小写不论）照写的名字，只把
 * 大小写改对（asia/kolkata 是 Asia/Kolkata，US/Eastern 照样是 US/Eastern）；不认的、UTC 偏移量（+08:00 这样的 Intl
 * 认，进程的 TZ 不认，会悄悄退回系统时区）是 undefined。
 * 要改大小写：进程的 TZ 只认大小写对的写法，不对时退回 UTC。不换成 Intl 给的名字：Node 带的 ICU 给的是旧名（Asia/Kolkata
 * 给 Asia/Calcutta），面板上会回显成别的名字。大小写由 Temporal 改；没有 Temporal（Node 26 以前）时退回 Intl 给的名字
 */
export function timeZoneName(text: string): string | undefined {
  let resolved: string;
  try {
    resolved = new Intl.DateTimeFormat('en-US', { timeZone: text }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
  if (/^[+-]/.test(resolved)) return undefined;
  const temporal = (globalThis as { Temporal?: TemporalLike }).Temporal;
  if (!temporal) return resolved;
  try {
    return new temporal.ZonedDateTime(0n, text).timeZoneId;
  } catch {
    return resolved;
  }
}

/**
 * 核心服务此刻的时区的名字（如 Asia/Singapore）：设置里的时区，未填写时是系统时区。运行中会变，用到时现取。
 * 进程的 TZ 是认得的、写法对的名字（设置里存的，或者启动时环境里的）时就是它；不然（没有 TZ，或者写得认不出）是 Intl
 * 的默认时区。不直接用 Intl 的：它给的是 ICU 的名字，设置里写的 Asia/Kolkata 会变成 Asia/Calcutta
 */
export function serverTimeZone(): string {
  const env = process.env.TZ;
  if (env !== undefined && timeZoneName(env) === env) return env;
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** 进程的时区：启动时记下系统时区，之后照设置设、恢复 */
export type TimeZoneControl = {
  /** 系统时区：建它时（核心服务启动时）进程的时区的名字 */
  readonly system: string;
  /**
   * 照设置的值（规范的写法，见 timeZoneName）设进程的时区；未填写（undefined）时恢复成建它时的样子：那时环境里有
   * TZ 就设回去，没有就删掉。返回改之前、之后进程的时区的名字
   */
  apply(name: string | undefined): { from: string; to: string };
};

/** 记下此刻进程的时区（核心服务启动时、照设置改时区之前建） */
export function createTimeZoneControl(): TimeZoneControl {
  const original = process.env.TZ;
  // 环境里的 TZ 写得 Intl 认不出时没有名字（如大小写不对），照原样
  const current = serverTimeZone() as string | undefined;
  return {
    system: current ?? original ?? 'UTC',
    apply(name) {
      const from = serverTimeZone();
      if (name !== undefined) process.env.TZ = name;
      else if (original !== undefined) process.env.TZ = original;
      else delete process.env.TZ;
      return { from, to: serverTimeZone() };
    },
  };
}

/**
 * 时区跟着设置走：LUOLI_TIMEZONE 改了（含恢复）以后，在修改生效时设进程的时区（见 TimeZoneControl 的 apply），记一行
 * time_zone.changed（改之前、之后的名字），进程的时区真变了时再调 changed（周期任务重算下次触发，面板的今日概况、
 * 任务重推）。启动时照设置设一次由调用方做（在任何用到时间的东西开始之前）。返回取消登记的函数
 */
export function followTimeZone({
  settings,
  control,
  logger,
  changed,
}: {
  settings: Pick<Settings, 'addEffect' | 'values'>;
  control: TimeZoneControl;
  logger: Logger;
  /** 不等它、不抛错（自己记日志） */
  changed: () => void;
}): () => void {
  return settings.addEffect((after) => {
    const name = after.LUOLI_TIMEZONE;
    if (name === settings.values().LUOLI_TIMEZONE) return undefined;
    return {
      commit() {
        const { from, to } = control.apply(name);
        logger.info({ from, to }, 'time_zone.changed');
        if (from !== to) changed();
      },
      abort() {},
    };
  });
}
