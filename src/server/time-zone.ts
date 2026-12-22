import type { Logger } from '../core/index.js';
import type { Settings } from './settings/settings.js';

// 核心服务的时区（ADR-0034）：设置里的 LUOLI_TIMEZONE 改的是整个进程的时区（process.env.TZ）。Date 的本地方法、
// 没给时区的 Intl 都跟着变，任务、发给模型的时间、数据统计、每天的额度、浏览器渲染都照进程的时区，不另取设置。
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
 * 进程的 TZ 是认得的、写法对的名字（设置里存的，或者启动时环境里的）时就是它；不然是 Intl 的默认时区。不直接用 Intl 的：
 * 它给的是 ICU 的名字，设置里写的 Asia/Kolkata 会变成 Asia/Calcutta。
 * Intl 的默认时区没有、或者不能用时，按进程此刻实际的偏移起名字（见 usableName、offsetTimeZone）
 */
export function serverTimeZone(): string {
  return processTimeZone() ?? offsetTimeZone();
}

/** 进程的时区的名字（见 serverTimeZone）；Intl 的默认时区没有、或者不能用（见 usableName）时没有 */
function processTimeZone(): string | undefined {
  const env = process.env.TZ;
  if (env !== undefined && timeZoneName(env) === env) return env;
  return usableName(Intl.DateTimeFormat().resolvedOptions().timeZone);
}

/**
 * Intl 的默认时区能不能当名字用（类型上写的是 string，Node 实际可能给 undefined）。不能的几种：
 * - 没有：环境里的 TZ 写得认不出（大小写不对、没有这个时区），或者是 CST-8 这样的 POSIX 写法；
 * - 偏移量写法：POSIX 写法的 GMT+8 给 +08:00，正负号和进程实际的（UTC−8）相反；
 * - Etc/Unknown：TZ 是空的（进程按 UTC 走），它当时区用会抛错
 */
function usableName(name: string | undefined): string | undefined {
  if (name === undefined || /^[+-]/.test(name) || name === 'Etc/Unknown') return undefined;
  return name;
}

/**
 * Intl 的默认时区不能用时，照进程此刻实际的偏移起名字：
 * - 偏移是 0（认不出的名字、空的 TZ，进程按 UTC 走）：UTC；
 * - 整点：Etc/GMT∓N，正负号和 UTC±N 相反（UTC+8 是 Etc/GMT-8）；
 * - 超出 Etc/GMT 的范围（UTC−12 到 UTC+14，如 AAA-15）：不支持，算 UTC；
 * - 不是整点：同样算 UTC。Node 26 走不到这里：它认不了带分钟的 POSIX 写法，进程自己退回本机的时区，Intl 也给本机时区的
 *   名字。留着兜底
 */
function offsetTimeZone(): string {
  // 本地比 UTC 晚多少分钟：UTC+8 是 -480
  const minutes = new Date().getTimezoneOffset();
  if (minutes === 0 || minutes % 60 !== 0) return 'UTC';
  const hours = minutes / 60;
  return timeZoneName(`Etc/GMT${hours > 0 ? '+' : '-'}${Math.abs(hours)}`) ?? 'UTC';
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
  return {
    // Intl 的默认时区不能用时（大小写不对、POSIX 写法），照环境里的原样；TZ 是空的时进程按 UTC 走
    system: processTimeZone() ?? (original === undefined || original === '' ? 'UTC' : original),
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
 * time_zone.changed（改之前、之后的名字），进程的时区真变了时再调 changed（周期任务重算下次触发，面板上今天的汇总、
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
