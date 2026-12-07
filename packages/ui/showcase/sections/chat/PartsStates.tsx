import { BlocksBlock } from './BlocksBlock';
import { FilesStatesBlock } from './FilesStatesBlock';

/* 「气泡里的块」页的全部状态：文字、图片、思考、工具调用的各种状态（BlocksBlock），再加她发出的文件的各种状态（FilesStatesBlock） */
export function PartsStates() {
  return (
    <>
      <BlocksBlock />
      <FilesStatesBlock />
    </>
  );
}
