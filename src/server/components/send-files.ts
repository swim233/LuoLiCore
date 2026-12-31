import { createSaveFileTools } from '../send-files/save-tools.js';
import {
  createSendFileTool,
  createSendFileTools,
  type SendFilesDeps,
} from '../send-files/tools.js';
import { sendFileToolNames } from '../tool-names.js';
import { defineComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    sendFiles: SendFilesDeps;
  }
}

/**
 * 发送文件（见 ../send-files/tools.ts，ADR-0024）：下载经底座的请求器（跟随跳转），交给会话所在平台的投递方。worker 只能保存，由她
 * 凭编号发
 */
export const sendFiles = defineComponent({
  name: 'sendFiles',
  title: '发送文件',
  affects: '所有会话均无法发送文件，worker 无法保存文件，文字回复不受影响',
  needs: ['requester', 'deliveries', 'storage', 'slots'],
  tools: {
    groups: [
      {
        id: 'files',
        title: '发送文件',
        desc: '把网上的文件或写好的文本文件发到会话中。',
        tools: sendFileToolNames,
        worker: false,
      },
    ],
    define: (files) => createSendFileTools(files),
    // 说明里讲 worker 保存的文件的编号
    variants: { dispatching: (files) => [createSendFileTool(files, { dispatching: true })] },
    workerOnly(files) {
      const { saveFile, saveTextFile } = createSaveFileTools(files);
      return [saveFile, saveTextFile];
    },
  },
  start: ({ requester, deliveries, storage, slots }) => ({
    requester,
    deliveries,
    platformOf: async (conversationId) =>
      (await storage.overview(conversationId, { textChars: 0 }))?.platform,
    // worker 启动好了才登记，用到时再取
    get saved() {
      return slots.savedFiles.current();
    },
  }),
});
