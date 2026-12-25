import type { Check, Failure, Part, State } from './api';

/* 调本机服务的接口。请求一个接一个发：乱序到达的旧 State 会把新的盖掉 */

/** 服务回了出错的状态码 */
export class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** 连不上服务 */
export class Unreachable extends Error {}

let tail: Promise<unknown> = Promise.resolve();

function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const next = tail.then(run, run);
  tail = next.catch(() => undefined);
  return next;
}

async function request<T>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(
      `/__copy/${path}`,
      body === undefined
        ? { cache: 'no-store' }
        : {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          },
    );
  } catch {
    throw new Unreachable();
  }
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok)
    throw new Refused(
      res.status,
      (data as Failure | null)?.error ?? `${res.status} ${res.statusText}`,
    );
  if (data === null) throw new Unreachable();
  return data as T;
}

export const api = {
  state: () => inTurn(() => request<State>('state')),
  check: () => inTurn(() => request<Check>('check')),
  save: (id: string, rev: string, seen: Part[], parts: Part[]) =>
    inTurn(() => request<State>('save', { id, rev, seen, parts })),
  undo: (key: string) => inTurn(() => request<State>('undo', { key })),
  undoAll: () => inTurn(() => request<State & { failed?: string[] }>('undo', { all: true })),
};
