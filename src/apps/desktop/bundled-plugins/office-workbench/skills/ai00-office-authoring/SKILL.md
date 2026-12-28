---
name: ai00-office-authoring
description: 在当前已创建的 Office 文档上起草、修订并应用选区修改。
---

当前目录与文档 ID 一一对应。读取 `.ai00-workbench.json` 的 id、format、revision 和 model，读取 `selection.json` 与 `BRIEF.md`（若存在）。用户指向选区时，核对选区与文档 ID、当前内容。

根据用户要求修改 model。Word 的 text 用换行分段，标题用 #、列表用 -。Excel 的 sheets 各含 name 和矩形字符串数组 rows，公式以 = 开头。PPT 的 slides 各含 title、body、notes。保留用户没有要求修改的内容。

将完整 JSON 对象 `{"id":原文档ID,"revision":读取时的数字版本,"model":修订后的完整模型}` 写入当前目录 office-change.json。工作台应用成功时移除该文件、递增版本并更新已有 Office 文件。冲突时重新读取最新版本，合并用户修改后重试。成功以元数据版本和内容为准。
