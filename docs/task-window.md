# 置顶小窗、核实、小网页收藏夹

## 置顶小窗

- 前端：`src/lib/utils/task-window.ts`（开关、换肤、占住部署后的自动刷新）、`task-window-rows.ts`（显示哪些行、哪些要亮一下）、`src/lib/components/layout/TaskWindow.svelte`。
- 用的是浏览器的 Document Picture-in-Picture：只有桌面版 Chrome / Edge，只能由点击打开，网页必须单独打开（Hub 内嵌时不允许），原网页关闭或刷新时小窗一起关。打开期间部署后的自动刷新会等它关掉。
- 小窗里的计时器用小窗自己的 `setInterval`：原标签页在后台时会被浏览器放慢。
- 等你处理的任务：`GET /api/v1/hermes/inbox/ask?id=` 读问题，`POST /api/v1/hermes/inbox/answer` 回答（`utils/inbox_ask.py`）。
  - Hermes 命令审批：按 `approval_ref` 回答，过期的不会误批新的。
  - 网页对话里的后台任务：等同于在对话里回答并「接着上次」。
  - Telegram / QQ 发起的后台任务：经插件 `run_question.py` 作为本人在该私聊里的回复送入，与报告下方按钮共用同一个「只能选一次」的标记。
  - 协作成员的提问：页面直接用协作台接口回复。
  - 其余（批准协作计划、讨论开场提问、看小样）点「去处理」打开原页面。

## 核实

`POST /api/v1/fact-check`（`utils/fact_check.py`）：先把选中的话改写成能独立查证的说法，再用站内联网搜索取网页，最后只凭这些网页判断。没有网页支撑的要点会被去掉，一条都不剩就是「查不到」；链接只取自搜索结果。需要开启联网搜索并有该权限，每人同时只查一条。

## 小网页收藏夹

`/api/v1/pages`（`routers/pages.py`），存在 `mode_draft` 表的 `page:<id>` 行，没有数据库迁移。每人最多 200 个，单个 2 MB，页面自己存的数据 100 KB。页面仍在原来的沙箱里打开（不能联网），`src/lib/utils/saved-page.ts` 给它一个替代的 localStorage；页面自己不存东西时，记住表单里的勾选和填写。
