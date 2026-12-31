import { createSaveFileTools } from '../send-files/save-tools.js';
import {
  createSendFileTool,
  createSendFileTools,
  type SendFilesDeps,
} from '../send-files/tools.js';
import { sendFileToolNames } from '../tool-names.js';
import { declareComponent } from './component.js';

declare module './component.js' {
  interface Offers {
    sendFiles: SendFilesDeps;
  }
}

/** 发送文件（见 ../send-files/tools.ts），还没迁。worker 只能保存，由她凭编号发 */
export const sendFiles = declareComponent({
  name: 'sendFiles',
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
});
