/* 文案编辑器：编辑页和本机服务（scripts/copy-edit/）之间的接口，只有类型。
   GET /__copy/state 回 State；POST /__copy/save（id、rev、seen、parts）、/__copy/undo（key 或 all）回 State；GET /__copy/check 回 Check；出错时回 Failure。 */

/** 一句字的一段：字，或第几个变量（从 0 起，指向 Entry.vars） */
export type Part = string | { v: number };

export interface Entry {
  /** 文件加编号；文件被别的东西改过以后会变 */
  id: string;
  /** 这个文件的底稿的版本，保存时原样送回来 */
  rev: string;
  /** 相对仓库根的路径 */
  file: string;
  /** 现在磁盘上的行号 */
  line: number;
  /** 范围的 id，见 State.areas */
  area: string;
  /** 现在的字；存成空的是 [] */
  parts: Part[];
  /** 没改过时的字 */
  original: Part[];
  /** 变量：label 是在输入框里的写法，带花括号、同一句里不重名，如 {n}；源代码短（20 个字符以内）、不带中文和引号就用它，别的和子元素写 {变量 1}。code 是完整的源代码 */
  vars: { label: string; code: string }[];
  /** 这一句所在的几行源代码 */
  context: string;
  /** 锁住的原因；没有就是能改 */
  locked?: string;
  /** 另有几处文字相同；没有字的（空的、只剩变量的）一律是 0 */
  same: number;
  service: string[];
  tests: { file: string; line: number }[];
}

export interface Change {
  /** 对应的位；「已并入」的没有对应的位时是空的 */
  id?: string;
  /** 撤销时用 */
  key: string;
  file: string;
  area: string;
  original: Part[];
  parts: Part[];
  vars: Entry['vars'];
  /** 文件被别的东西改过，已经并入 */
  merged?: boolean;
}

export interface Check {
  /** idle 是还没有改过 */
  state: 'idle' | 'running' | 'ok' | 'bad';
  errors: { file: string; line: number; message: string }[];
}

export interface State {
  entries: Entry[];
  changes: Change[];
  areas: { id: string; name: string; group?: string }[];
  check: Check;
  /** 工作区的目录 */
  root: string;
}

/** 出错时的正文。409：文件被改过，没有写；422：新的字不合格 */
export interface Failure {
  error: string;
}
