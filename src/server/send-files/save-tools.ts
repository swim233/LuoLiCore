import { z } from 'zod';
import {
  defineTool,
  formatRef,
  ToolError,
  type ToolContext,
  type ToolDefinition,
} from '../../core/index.js';
import { deliveryReasons } from './deliver.js';
import { fileLine, textFileLine } from './describe.js';
import { prepareUrls } from './download.js';
import { codeOf, type SavedFiles } from './saved-files.js';
import { prepareTextFiles } from './text-files.js';
import {
  checkTextFiles,
  checkUrls,
  doneText,
  nothingDoneText,
  sendFileSummary,
  sendTextFileSummary,
  textFilesInput,
  timeoutMs,
  type SendFilesDeps,
} from './tools.js';
import { saveFileName, saveTextFileName } from '../tool-names.js';
import type { FailedUrl, PreparedFile, SavedFile } from './types.js';

// worker 的两个保存工具：save_file「保存文件」、save_text_file「保存文本文件」。下载、检查、上限、失败的原因和她的两个发送
// 工具是同一套，只有最后一步不同：存下来、给出编号（见 saved-files.ts），不投递。她凭编号用 send_file 发。只给 worker，
// 不在工具的清单里（给不给见 worker/service.ts），没有自己的开关。说明是用户逐段审过的（.grill/worker/brief-r4.md 的 Q6），
// 结果的字在 .handoff/worker/step-4/questions.md

const saveFileDescription = [
  '此工具用于下载网上的图片、视频、音频和文档并保存，供助手稍后发到会话。填写文件的网址；一次最多 10 个。',
  '网址须直接指向文件；指向网页时不会保存，请先用 fetch 读取网页，从中找到文件的网址。不确定图片的内容时，先用 fetch 查看图片再保存。',
  '仅支持常见的图片、视频、音频、文档（含 .txt、.md、.csv、.json）和 ZIP 压缩包；单个文件最大 50 MB，一次合计最大 100 MB。',
  '结果给出每个文件的编号，写进结论。',
].join('\n');

const saveTextFileDescription = [
  '此工具用于把你写的内容存成文本文件，供助手稍后发到会话。工作说明要求以文件交付，或内容放不进结论时使用。一次最多 10 个。',
  '仅支持纯文本格式，如 .md、.txt、.csv、.json、.html 和代码文件；内容按 UTF-8 原样写入，单个文件最大 1 MB。',
  '结果给出每个文件的编号，写进结论。',
].join('\n');

/** 逐个存下准备好的，给出结果的文字；一个都没存成时以错误结束。line 是一个文件的写法 */
async function saveAll(
  saved: SavedFiles | undefined,
  ctx: ToolContext,
  prepared: { files: readonly PreparedFile[]; failed: readonly FailedUrl[] },
  line: (file: SavedFile) => string,
): Promise<string> {
  const { workerId, conversation } = ctx;
  if (!saved || workerId === undefined || conversation.id === undefined) {
    throw new Error('不在 worker 里，不能保存文件');
  }
  const owner = { workerId, conversationId: conversation.id };
  const done: SavedFile[] = [];
  const failed = [...prepared.failed];
  for (const { index, ...file } of prepared.files) {
    ctx.abortSignal.throwIfAborted();
    try {
      done.push(await saved.save(owner, file));
    } catch (error) {
      ctx.logger.warn(
        { mediaType: file.mediaType, bytes: file.bytes, errorType: codeOf(error) },
        'worker_file.save_failed',
      );
      failed.push({ index, url: file.url ?? file.name, reason: deliveryReasons.saveFailed });
    }
  }
  failed.sort((a, b) => a.index - b.index);
  ctx.logger.info(
    {
      saved: done.length,
      failed: failed.length,
      bytes: done.reduce((sum, file) => sum + file.bytes, 0),
    },
    'worker_file.saved',
  );
  if (done.length === 0) throw new ToolError(nothingDoneText('保存', failed));
  return doneText(
    '保存',
    done.map((file) => `${formatRef(file.ref)} ${line(file)}`),
    failed,
  );
}

/** 造两个保存工具（和发送工具同一份 deps，执行时才取） */
export function createSaveFileTools(deps: () => Pick<SendFilesDeps, 'requester' | 'saved'>): {
  saveFile: ToolDefinition;
  saveTextFile: ToolDefinition;
} {
  return {
    saveFile: defineTool({
      name: saveFileName,
      title: '保存文件',
      description: saveFileDescription,
      input: z.object({
        urls: z.array(z.string()).describe('文件的网址，1 到 10 个；未填写协议时默认为 https'),
      }),
      timeoutMs,
      history: 'full',
      summary: sendFileSummary,
      async execute({ urls }, ctx) {
        checkUrls(urls);
        const { requester, saved } = deps();
        const prepared = await prepareUrls(urls, {
          requester,
          signal: ctx.abortSignal,
          logger: ctx.logger,
        });
        return saveAll(saved, ctx, prepared, fileLine);
      },
    }),
    saveTextFile: defineTool({
      name: saveTextFileName,
      title: '保存文本文件',
      description: saveTextFileDescription,
      input: z.object({ files: textFilesInput.describe('要保存的文件，1 到 10 个') }),
      timeoutMs,
      history: 'full',
      summary: sendTextFileSummary,
      async execute({ files }, ctx) {
        checkTextFiles(files);
        const prepared = { files: prepareTextFiles(files), failed: [] };
        return saveAll(deps().saved, ctx, prepared, textFileLine);
      },
    }),
  };
}
