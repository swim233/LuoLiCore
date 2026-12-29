# 需求澄清阶段（Grill）工作规范

流程参考 `~/code/ProjectMilkRepo/workflow.md`「需求阶段」，实现参考 `~/code/ProjectMilkRepo/_domain/board/`。

- **决策台形式**：每轮问题均制作为可点选的 Artifact 决策台，不在终端罗列 Q1/Q2 文字题目；终端仅输出链接与一行本轮摘要。
- **编写分工**：交由**新开的 Sonnet agent**（`subagent_type: "general-purpose"`、`model: "sonnet"`）编写。主会话仅编写 brief，明确背景要点、题目、选项、推荐项、单选或多选及提交格式。
  - brief 保存至 `.grill/<主题>/brief-rN.md`，由 agent 读取后执行。
  - 后续轮次通过 SendMessage 续用同一 agent；若其不可用则新开，并在 brief 中附带 `url.txt` 内的链接。
- **页面规范**：
  - **题目卡片**：每题一张卡片，包含题号、标题、说明、选项卡片及补充说明文本框。推荐项标注「推荐」，默认不预选。
  - **数据与轮次**：题目定义于页面脚本的数据结构中，换轮仅更新数据与 `ROUND`；题目支持携带 `details` 列表。
  - **发布与提交**：声明 capability `{"artifact": {}}`。提交采用 files 形式 `artifact.publish({"answers-rN.json": …})`，仅写入答案文件，保持页面本体不变。
  - **答案格式**：`{"round":N,"submitted_at":"<ISO>","answers":{"q1":{"choice":"A","note":""},"q2":{"choice":["a","b"],"note":""}}}`。单选为字母字符串，多选为字母数组；单选未答为 `null`，多选未选为 `[]`。
  - **回填与草稿**：允许修改后重复提交并覆盖前次结果。页面加载时读取并回填本轮已发布的答案；本地草稿存储于 `localStorage`，读写须包裹 `try/catch`。
  - **界面与体积**：采用简体中文与系统字体栈，控制页面本体体积精简。
- **发布路径与版本**：同一主题各轮均发布至同一文件 `.grill/<主题>/index.html`，保持链接不变。链接记录于 `.grill/<主题>/url.txt`，跨会话发布时须携带该 `url`。
- **防冲突读取**：页面提交会生成新版本；再次发布前须先执行 `Artifact read`，否则将发生版本冲突。
- **回收答案**：用户在终端告知已提交后，主会话执行 `Artifact read` 并指定 `path: "answers-rN.json"` 读取答案，核对 `round` 后拷贝备份至 `.grill/<主题>/`，再规划下一轮。
