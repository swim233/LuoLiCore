import { createStore, useStore } from '@luoli/ui/store';
import { ApiError, settingProblems } from './api';
import { credProblemText, credRejections, probeSeconds } from './creds-rules';
import type { ProbeState } from './creds-rules';
import { link } from './link';
import { mergeSaved } from './settings';
import { problemText, rejectedProblem } from './settings-rules';
import { getSource } from './source';

/* 一组工具的凭据（现在只有在线搜索的 API key，ADR-0023）：和服务的凭据不同，不是草稿，保存、清除是马上送出（PATCH /api/settings），
   成功后底部的提示说「{名称} 已保存」「{名称} 已清除」。密码框里没存的字只留在页面的状态里（edits：键在就是输入的地方开着）。
   没存进去时原因写在这一项下面（写法同别的设置项，见 settings-rules.ts 的 problemText）。
   「测试」测存着的凭据，密码框里有字时测的是框里的（POST /api/settings/probe 的 values，不保存）；结果、没收的原因按工具名记。 */

interface ToolCredState {
  /** 输入的地方开着的项（设置的名字）和里面的字 */
  edits: Record<string, string>;
  /** 正在存的项 */
  busy: Record<string, true>;
  /** 这一项下面的红字（已经写好的一句话） */
  errors: Record<string, string>;
  /** 测试的结果，按工具名 */
  probe: Record<string, ProbeState>;
}

export const toolCreds = createStore<ToolCredState>({
  edits: {},
  busy: {},
  errors: {},
  probe: {},
});
export const useToolCreds = () => useStore(toolCreds, (s) => s);

const without = <T>(o: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

/** 测试的第几次：字变了、保存了，上一次还没回来的结果作废（按工具名） */
const probeGen = new Map<string, number>();
const bump = (tool: string) => probeGen.set(tool, (probeGen.get(tool) ?? 0) + 1);

/** 输入的地方打开（替换、设置） */
export function startToolCred(name: string) {
  toolCreds.set((s) => ({ edits: { ...s.edits, [name]: '' }, errors: without(s.errors, name) }));
}

/** 密码框里的字变了；这一项所属工具上一次的测试结果作废 */
export function setToolCred(name: string, tool: string | undefined, text: string) {
  if (tool) bump(tool);
  toolCreds.set((s) => ({
    edits: { ...s.edits, [name]: text },
    errors: without(s.errors, name),
    probe: tool ? without(s.probe, tool) : s.probe,
  }));
}

/** 输入的地方关掉，字不要了（取消、Esc） */
export function dropToolCred(name: string, tool: string | undefined) {
  if (tool) bump(tool);
  toolCreds.set((s) => ({
    edits: without(s.edits, name),
    errors: without(s.errors, name),
    probe: tool ? without(s.probe, tool) : s.probe,
  }));
}

/** 存一项（保存是 value 非空，清除是空字符串）：成功 true，字和红字清掉；没存进去 false，原因写在这一项下面。正在存、连不上核心服务时什么都不做（undefined） */
async function put(
  name: string,
  label: string,
  tool: string | undefined,
  value: string,
): Promise<boolean | undefined> {
  if (toolCreds.get().busy[name] || link.get().phase === 'down') return undefined;
  toolCreds.set((s) => ({
    busy: { ...s.busy, [name]: true },
    errors: without(s.errors, name),
  }));
  try {
    const saved = await getSource().saveSettings({ [name]: value });
    mergeSaved(saved, [name]);
    if (tool) bump(tool);
    toolCreds.set((s) => ({
      busy: without(s.busy, name),
      edits: without(s.edits, name),
      probe: tool ? without(s.probe, tool) : s.probe,
    }));
    return true;
  } catch (e) {
    const problem =
      e instanceof ApiError && e.status === 400
        ? rejectedProblem(name, settingProblems(e), e.message)
        : ({ code: 'failed' } as const);
    toolCreds.set((s) => ({
      busy: without(s.busy, name),
      errors: { ...s.errors, [name]: problemText(problem, label) },
    }));
    return false;
  }
}

/** 保存密码框里的字（去掉首尾空白，空的不送） */
export function saveToolCred(name: string, label: string, tool: string | undefined) {
  const text = toolCreds.get().edits[name]?.trim();
  return text ? put(name, label, tool, text) : Promise.resolve(undefined);
}

/** 清除：送空字符串（算未设置） */
export const clearToolCred = (name: string, label: string, tool: string | undefined) =>
  put(name, label, tool, '');

/** 原因：认得的说「核心服务未响应」，核心服务自己报的（503 正在退出等）用它的说明 */
const reachText = (e: unknown) =>
  e instanceof ApiError && e.status !== 0 && e.status !== 400 ? e.message : '核心服务未响应';

/** 测试这个工具的凭据：密码框里有字时测框里的（name 是那一项），没有时测存着的。连不上核心服务、正在测试时什么都不做 */
export async function probeTool(
  tool: string,
  creds: ReadonlyArray<{ name: string; label: string }>,
): Promise<void> {
  const names = creds.map((c) => c.name);
  if (toolCreds.get().probe[tool]?.phase === 'busy' || link.get().phase === 'down') return;
  const s = toolCreds.get();
  const values: Record<string, string> = {};
  for (const name of names) {
    const text = s.edits[name]?.trim();
    if (text) values[name] = text;
  }
  const gen = (probeGen.get(tool) ?? 0) + 1;
  probeGen.set(tool, gen);
  toolCreds.set((cur) => ({
    probe: { ...cur.probe, [tool]: { phase: 'busy' } },
    errors: Object.fromEntries(Object.entries(cur.errors).filter(([k]) => !names.includes(k))),
  }));
  const done = (state: ProbeState, errors: Record<string, string> = {}) => {
    if (probeGen.get(tool) !== gen) return;
    toolCreds.set((cur) => ({
      probe: { ...cur.probe, [tool]: state },
      errors: { ...cur.errors, ...errors },
    }));
  };
  try {
    const res = await getSource().probeSettings({
      tool,
      ...(Object.keys(values).length ? { values } : {}),
    });
    done(
      res.ok
        ? { phase: 'ok', seconds: probeSeconds(res.durationMs) }
        : { phase: 'fail', error: res.error },
    );
  } catch (e) {
    if (e instanceof ApiError && e.status === 400) {
      const problems = settingProblems(e);
      const rejections = credRejections(names, problems);
      done(
        { phase: 'invalid', n: problems?.length || 1 },
        Object.fromEntries(
          Object.entries(rejections).map(([name, p]) => [
            name,
            credProblemText(p, creds.find((c) => c.name === name)?.label ?? name),
          ]),
        ),
      );
    } else done({ phase: 'fail', error: reachText(e) });
  }
}
