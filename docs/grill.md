# 需求阶段（grill 拷问）的做法

做法参考 `~/code/ProjectMilkRepo/workflow.md`「需求阶段」，实现参考 `~/code/ProjectMilkRepo/_domain/board/`。

- 每轮问题做成可点选的 Artifact 决策台，不在终端列 Q1/Q2 文字题。终端只给链接和一行本轮摘要。
- 决策台交给**新开的 Sonnet agent** 写（`subagent_type: "general-purpose"`、`model: "sonnet"`）。主会话只写 brief：背景要点、题目、选项、推荐项、单选或多选、提交格式。
  - brief 存 `.grill/<主题>/brief-rN.md`，agent 读文件照做。
  - 后续轮次用 SendMessage 续用同一个 agent；它不在了就新开，brief 里给出 `url.txt` 的链接。
- 页面要求：
  - 每题一张卡：题号、标题、说明、选项卡片、补充说明文本框。推荐项标「推荐」，默认不预选。
  - 题目放在页面脚本的数据结构里，换轮只换数据和 `ROUND`。题目可带 `details` 列表。
  - 声明 capability `{"artifact": {}}`。提交用 files 形式 `artifact.publish({"answers-rN.json": …})`，只写答案文件，页面本体不变。
  - 答案格式：`{"round":N,"submitted_at":"<ISO>","answers":{"q1":{"choice":"A","note":""},"q2":{"choice":["a","b"],"note":""}}}`。单选为字母字符串，多选为字母数组；未答为 `null`，多选一项未选为 `[]`。
  - 允许改后重复提交，覆盖上一次。加载时读回本轮已发布的答案并回填；草稿存 localStorage，读写包 try/catch。
  - 简体中文，系统字体栈，页面本体小。
- 同一主题每轮发布到同一文件 `.grill/<主题>/index.html`，链接不变。链接记在 `.grill/<主题>/url.txt`，跨会话发布时带上该 `url`。
- 页面提交会生成新版本：再次发布前先 `Artifact read`，否则冲突。
- 用户在终端说明已提交后，主会话用 `Artifact read` 加 `path: "answers-rN.json"` 读答案，核对 `round`，复制一份到 `.grill/<主题>/`，再算下一轮。
