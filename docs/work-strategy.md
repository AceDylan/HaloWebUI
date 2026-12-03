# /work 策略引擎：配置与接口契约

> 状态：后端实现中（分支 `feat/work-strategy`）。本文是给设置页编辑器、对话卡 / 协作台前端的接口契约，随实现更新。
> 代码：`integrations/hermes-plugin/halowebui-teams/work_strategy.py`（模型、校验、解析、预览）、`runners.py`（执行器能力表）。

## 1. 概念

| 概念 | 说明 |
| --- | --- |
| 执行器（runner） | `runners.SPECS` 是唯一清单：officlaude / cchclaude / anyclaude / reclaude / codex / offiagy / agy / hermes。每个执行器带能力描述（能否按次指定模型 / 强度、怎么传、列表来源、能否做交付前独立审查）。 |
| 席位（seat） | 可复用的分工组合 `{id, label, runner, fallback[], model, effort, on_fail}`。`model` / `effort` 为空 = 沿用执行器默认；`on_fail`：`fallback` 自动切备用（默认）/ `pause` 暂停问我。 |
| 档位（profile） | 默认（顶层）、深度（`presets.deep`）、快速（`presets.fast`），各自独立。 |
| 环节（step） | 五个主环节 `plan` / `plan_review` / `dev` / `frontend` / `review`，每个引用席位 `{seat}` 或自定义执行器。 |
| 细分环节（substep） | `plan_alt` 第二方案（默认继承 `plan`）、`plan_merge` 摸底与方案合成（继承 `plan_review`）、`design` 设计稿（继承 `plan_review`）、`copy_review` 交互文案审稿（继承 `plan`）、`design_final` 设计定稿（继承 `plan_review`）。`null` = 继承。 |
| 审修策略（review） | 最终审阅（`review` 环节）审出问题怎么修：`fix_by` = `reviewer` 审阅者直接修（旧行为，默认）/ `author` 原作者修 / `fixer` 指定修复者；`split` = `together` 一起修 / `separate` 前后端分开修；`rounds` 修完复审 0–2 轮。 |
| 交付前独立审查（audit） | 开关仍是 `codex_review`（键名不变）。`reviewer` 审查者（默认席位「独立审查席」= codex）、`rounds` 1–3（默认 2）、`fixer` 不通过后的修复者（`null` = 自动：Claude 家族按顺序挑，尊重命令点名）、`fixer_frontend`、`split`。 |

## 2. 配置结构（`~/.hermes/halo-teams-runners.json` → `work`，`version: 2`）

（待补：完整示例、每个字段的取值与默认、校验错误样例。）

## 3. 接口

（待补：GET/PUT `/work-config`、POST `/work-config/preview`、POST `/work-config/rollback`，HaloWebUI 代理 `/api/v1/hermes/work-config*`。）

## 4. 执行器能力表

（待补。）

## 5. 旧配置换算规则

没有 `version` 的旧配置读取时在内存里换算（文件不改）：默认档五个环节各生成一个席位（规划席 `planner`、规划审阅席 `plan_reviewer`、后端席 `backend`、前端席 `frontend`、审阅席 `reviewer`），外加独立审查席 `auditor`（codex，无备用）；深度 / 快速档某环节与默认档不同时另建「深度 · 后端席」这类席位。细分环节全部继承，审修策略 = 审阅者直接修，独立审查 = codex · 最多 2 轮 · Claude 家族自动修。换算后的计划与升级前逐字节一致（`tests/test_work_legacy.py`，465 组用例）。

## 6. 回滚

（待补。）
