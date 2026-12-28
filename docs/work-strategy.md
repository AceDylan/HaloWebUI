# /work 策略引擎：配置与接口契约

给设置页编辑器、对话卡 / 协作台前端的接口契约。后端实现在分支 `feat/work-strategy`：

- `integrations/hermes-plugin/halowebui-teams/work_strategy.py`：配置模型、校验、旧配置换算、解析（计划展开与预览共用一个函数）、保存 / 回退、`/work help`。
- `integrations/hermes-plugin/halowebui-teams/runners.py`：执行器能力表（`SPECS` 是唯一清单）、按次参数拼装 `run_args`、不等探针的可用状态 `peek`。
- `deploy.py`：交付前独立审查读团队冻结的策略；`reclaude.py`：派发时按次传模型 / 强度。
- HaloWebUI 代理：`backend/open_webui/routers/hermes.py`（`/api/v1/hermes/work-config*`，仅管理员）。

## 1. 概念

| 概念 | 说明 |
| --- | --- |
| 执行器（runner） | officlaude / cchclaude / anyclaude / reclaude / codex / offiagy / agy / hermes。能力见第 6 节。以后新增执行器只需在 `runners.SPECS` 加一条。 |
| 席位（seat） | 可复用的分工组合 `{id, label, runner, fallback[], model, effort, on_fail}`。`model` / `effort` 为空 = 沿用执行器自己的默认；`on_fail`：`fallback` 自动切备用（默认）/ `pause` 暂停问我。备用链可以跨家族。 |
| 档位（profile） | 默认（配置顶层）、深度（`presets.deep`）、快速（`presets.fast`），互相独立。 |
| 主环节（steps） | `plan` 规划 / 方案顾问、`plan_review` 规划审阅 / 主控、`dev` 后端 / 全栈开发、`frontend` 前端开发、`review` 审阅（修复）。每个引用一个席位或自定义执行器。 |
| 细分环节（substeps） | 默认 `null` = 继承主环节：`plan_alt` 第二方案（继承 `plan`）、`plan_merge` 摸底与方案合成（继承 `plan_review`，分拆开发且不做 UI 互审时也写派活单）、`design` 设计稿（继承 `plan_review`）、`copy_review` 交互文案审稿（继承 `plan`）、`design_final` 设计定稿（继承 `plan_review`）。 |
| 审修策略（review） | 最终审阅（`review` 环节）审出问题怎么修。`fix_by`：`reviewer` 审阅者直接修（旧行为、默认）/ `author` 原作者修 / `fixer` 指定修复者；`split`：`together` 一起修 / `separate` 前后端分开修。没有轮数设置：审出问题一直修到复审通过（见下文「审修环」）。 |
| 交付前独立审查（audit） | 开关仍是 `codex_review`（键名不变，界面称「交付前独立审查」）。`reviewer` 审查者（审到通过为止，没有轮数设置；只在 `AUDIT_MAX_ROUNDS` = 5 轮仍不通过时停下暂停合并）、`fixer` 不通过后的修复者（`null` = 自动：Claude 家族按顺序挑，命令点名了 Claude 执行器就锁定它，等价于旧行为）、`fixer_frontend`（`null` = 同 `fixer`）、`split`。 |

## 2. 配置结构

存在 `~/.hermes/halo-teams-runners.json` 的 `work` 键，`version: 2`。默认档在顶层，深度 / 快速在 `presets`：

```json
{
  "version": 2,
  "seats": [
    {"id": "planner", "label": "规划席", "runner": "offiagy", "fallback": ["agy"], "model": "", "effort": "", "on_fail": "fallback"},
    {"id": "plan_reviewer", "label": "规划审阅席", "runner": "officlaude", "fallback": ["cchclaude", "anyclaude", "reclaude"], "model": "", "effort": "", "on_fail": "fallback"},
    {"id": "backend", "label": "后端席", "runner": "codex", "fallback": [], "model": "gpt-6.2-astra", "effort": "xhigh", "on_fail": "fallback"},
    {"id": "frontend", "label": "前端席", "runner": "offiagy", "fallback": ["agy"], "model": "", "effort": "", "on_fail": "fallback"},
    {"id": "reviewer", "label": "审阅席", "runner": "officlaude", "fallback": ["cchclaude", "anyclaude", "reclaude"], "model": "", "effort": "", "on_fail": "fallback"},
    {"id": "auditor", "label": "独立审查席", "runner": "codex", "fallback": [], "model": "", "effort": "", "on_fail": "fallback"}
  ],
  "plan_review": true, "dual_plan": false, "plan_approval": false, "ui_review": false, "split_dev": true, "codex_review": false,
  "steps": {
    "plan":        {"seat": "planner", "runner": "offiagy", "fallback": ["agy"], "model": "", "effort": "", "on_fail": "fallback"},
    "plan_review": {"seat": "plan_reviewer", "...": "..."},
    "dev":         {"seat": "backend", "...": "..."},
    "frontend":    {"seat": null, "runner": "cchclaude", "fallback": ["anyclaude"], "model": "opus", "effort": "high", "on_fail": "pause"},
    "review":      {"seat": "reviewer", "...": "..."}
  },
  "substeps": {"plan_alt": null, "plan_merge": null, "design": null, "copy_review": null, "design_final": null},
  "review": {"fix_by": "author", "split": "separate", "fixer": null, "fixer_frontend": null},
  "audit": {"reviewer": {"seat": "auditor", "...": "..."}, "fixer": null, "fixer_frontend": null, "split": "together"},
  "presets": {"deep": {"...": "同上一档的全部字段（六个开关、steps、substeps、review、audit）"}, "fast": {"...": "..."}}
}
```

### 环节引用（step ref）

- **引用席位**：`{"seat": "<id>"}`。读出来时会带上席位当前的 `runner / fallback / model / effort / on_fail`（只读镜像，给旧读者用）；写入时有 `seat` 就以席位为准，其余字段忽略。
- **自定义**：`{"seat": null, "runner": "...", "fallback": [...], "model": "", "effort": "", "on_fail": "fallback"}`（`seat` 可省略）。
- **继承**：细分环节、修复者写 `null`（或省略、`{}`、`{"inherit": true}`）。

### 字段约束（不满足时保存返回 400，中文、指明哪档哪步）

| 字段 | 约束 |
| --- | --- |
| `seats[].id` | `^[a-z][a-z0-9_-]{0,31}$`，不能重复；被引用的席位不能删除（会列出被哪几档哪几步使用）。 |
| `seats[].label` | 1–20 个字，不能重复。 |
| `runner` / `fallback` | 必须是已知执行器；`fallback` 不重复、不含首选。最多 24 个席位。 |
| `model` | 只有能按次指定模型的执行器可填（见第 6 节）；字母数字开头，只含字母数字和 `. _ - : / @ + [ ]`，最长 128。 |
| `effort` | 只有能按次指定强度的执行器可填，取值见第 6 节。 |
| `on_fail` | `fallback` / `pause`。 |
| `review.fix_by` | `reviewer` / `author` / `fixer`；选 `fixer` 必须给 `review.fixer`。 |
| `review.split` / `audit.split` | `together` / `separate`。纯后端需求或没开前后端分拆时自动按一起修执行（预览会提示）。 |
| `review.rounds` / `audit.rounds` | 已取消（2026-12-08）：旧页面仍可能提交，保存时直接丢弃、不报错。 |
| `audit.reviewer` 及其备用 | 必须能做只读审查（不能是 Hermes）。 |
| `audit.fixer` / `fixer_frontend` 及其备用 | 必须是外部执行器（不能是 Hermes：发布流水线没法同步等任务板上的 Hermes 任务）。 |

### 校验错误样例（`{"error": {"message": ...}}`，HTTP 400）

```
默认工作流 · 后端 / 全栈开发：引用的席位「nope」不存在
席位「规划席」：agy 不能按次指定模型（agy 跟随 Hermes 网关 gemini-chat 的模型），请留空沿用它自己的设置
席位「审阅席」：官方 Claude 的思考强度只能是 low / medium / high / xhigh / max
深度多模型 · 交付前独立审查 · 审查者：Hermes 不能在发布流水线里审查（…），请换一个外部执行器
默认工作流 · 审修策略 · 修复者：选了「指定修复者」就要选一个席位或自定义执行器
默认工作流 · 审修策略 · 前后端：只能是 一起修（together） / 前后端分开修（separate）
席位「GPT 审阅」还在被使用：默认工作流 · 审阅修复；先把这些环节换成别的席位或自定义，再删除它
presets 必须包含深度（deep）和快速（fast）两档配置
```

## 3. 接口

Hermes 插件（api_server，同 `/v1/runs` 的密钥）与 HaloWebUI 代理（管理员）一一对应：

| Hermes | HaloWebUI | 说明 |
| --- | --- | --- |
| `GET /v1/halo-teams/work-config` | `GET /api/v1/hermes/work-config` | 读配置（不会等可用性探针） |
| `PUT /v1/halo-teams/work-config` | `PUT /api/v1/hermes/work-config` | 保存（version 2 或旧格式），返回同 GET |
| `POST /v1/halo-teams/work-config/preview` | `POST /api/v1/hermes/work-config/preview` | 预览草稿，不保存、不调模型 |
| `POST /v1/halo-teams/work-config/history` | `POST /api/v1/hermes/work-config/history` | 按当前版本校验，预览、标记稳定版或恢复指定历史版本（管理员） |
| `POST /v1/halo-teams/work-config/rollback` | `POST /api/v1/hermes/work-config/rollback` | 回退到上一次保存之前的版本（再点一次 = 前进回来） |

HaloWebUI 代理只校验形状（422），值由 Hermes 校验并返回中文 400；Hermes 版本过旧（没有这些路由）时代理返回 501「这个 Hermes 还不支持网页配置 /work…」。

### GET 响应

```jsonc
{
  // —— 旧字段，含义不变（旧设置页继续可用）——
  "config":   {"plan_review": true, "...": "...", "steps": {"plan": {"runner": "offiagy", "fallback": ["agy"]}, "...": "..."}, "presets": {"deep": {}, "fast": {}}},
  "defaults": {"...": "内置默认，旧格式"},
  "runners":  [/* 第 6 节的能力表，每项也含旧字段 name/label/engine/family/note/native */],
  "steps_meta":   [{"key": "plan", "label": "规划 / 方案顾问", "hint": "...", "optional": false}],
  "presets_meta": [{"key": "default", "preset": "", "command": "/work", "label": "默认工作流", "hint": "..."}],
  // —— 新字段 ——
  "version": 2,
  "strategy": {/* 第 2 节结构：当前生效的配置（旧文件已换算） */},
  "strategy_defaults": {/* 内置默认，第 2 节结构：恢复本档默认 / 恢复全部默认用 */},
  "substeps_meta": [{"key": "plan_alt", "label": "第二方案", "inherits": "plan", "inherits_label": "规划 / 方案顾问", "when": "dual_plan", "hint": "..."}],
  "options": {
    "on_fail": [{"value": "fallback", "label": "自动切备用"}, {"value": "pause", "label": "暂停问我"}],
    "fix_by": [{"value": "reviewer", "label": "审阅者直接修"}, {"value": "author", "label": "原作者修"}, {"value": "fixer", "label": "指定修复者"}],
    "split": [{"value": "together", "label": "一起修"}, {"value": "separate", "label": "前后端分开修"}],
    "scenarios": [{"value": "fullstack", "label": "全栈需求"}, {"value": "backend", "label": "纯后端需求"}, {"value": "nodesign", "label": "不要设计稿"}],
    "max_seats": 24
  },
  "seat_usage": {"backend": ["默认工作流 · 后端 / 全栈开发", "深度多模型 · 后端 / 全栈开发"], "auditor": ["..."]},
  "source": "builtin | legacy | v2",          // 没有 work 键 / 旧格式 / 新格式
  "previous": {"saved_at": 1764700000, "builtin": false} | null,   // 可回退时有值；builtin=true 表示上一版是内置默认
  "preview": {"default": {/* 第 4 节 */}, "deep": {}, "fast": {}},   // 每档全栈需求的预览
  "help": "<b>工作流 /work</b>\n/work 需求 —— 当前默认流程：…"      // TG/QQ 发的 /work help（Telegram HTML）
}
```

### PUT 请求

- **新格式**：带 `"version": 2` 的第 2 节结构（必须有 `seats`、六个开关、五个主环节、`presets.deep` / `presets.fast`；`substeps` / `review` / `audit` 可省略，省略按内置默认）。保存的值等于内置默认时删除 `work` 键。
- **旧格式**（旧前端，不带 `version`）：只含六个开关 + `steps{runner, fallback}` + `presets`。
  - 文件里还是旧格式 / 没有：照旧保存旧格式（文件内容与以前一致）。
  - 文件里已是新格式：开关照搬；某环节的 `runner / fallback` 与当前解析结果相同就保留原席位引用（含模型 / 强度）；不同就改成自定义（执行器没变时保留模型 / 强度）；席位、细分环节、审修策略、独立审查配置原样保留。不会清空新字段，也不会 500。
- 响应同 GET。

### POST preview

请求（都可省略）：

```json
{"config": {/* 草稿，version 2 或旧格式；省略 = 已保存的配置 */}, "preset": "default|deep|fast", "scenario": "fullstack|backend|nodesign", "named": "cchclaude"}
```

`named` 模拟命令点名执行器（`/work cchclaude 需求`）。草稿不合法时返回 `{"ok": false, "error": "<同保存时的中文错误>"}`（HTTP 200），合法时返回 `{"ok": true, ...第 4 节}`。

### POST rollback

无请求体。没有可回退的版本时 400「还没有可以回退的上一次保存」。成功返回 GET 的内容 + `"rolled_back": true`。

## 4. 解析结果（预览、计划、`/work help`、卡片共用）

`work_strategy.build()` 同时产出计划的成员 / 任务和下面的预览，所以预览里的标题、执行器与实际计划一致。

```jsonc
{
  "preset": "deep", "preset_label": "深度多模型", "command": "/work 深度",
  "scenario": "fullstack", "scenario_label": "全栈需求", "named": {"claude": "cchclaude"},
  "flow": "officlaude（不行依次换 …） 摸底 → … → 交付前独立审查（Codex，审到通过为止） → 提交推送部署清理",
  "steps": [
    {
      "task": "T1", "title": "Claude 摸底（查代码 / 查现状）", "member": "plan-reviewer", "depends_on": [],
      "step": "plan_merge", "step_label": "摸底与方案合成",
      "runner": "officlaude", "model": "", "effort": "",      // 实际起始执行器（命令点名时是点名的那个）及按次参数
      "fallback": ["cchclaude", "anyclaude", "reclaude"],     // 会自动切的备用（点名或暂停时为空）
      "backup": [],                                           // on_fail=pause 时：可手动选的备用
      "on_fail": "fallback",
      "seat": "plan_reviewer", "seat_label": "规划审阅席",
      "source": "seat | custom | inherit | author | auto",     // 来自席位 / 自定义 / 继承主环节 / 原作者修 / 自动（Claude 家族）
      "custom": false, "inherits": "plan_review", "inherits_label": "规划审阅 / 主控",
      "locked": false,                                        // 被命令点名锁定
      "auto": "",                                             // "claude"：独立审查后的自动修复者
      "status": {"state": "ok | quota | down | unknown", "available": true, "reason": "可用"}
    },
    // …每个计划任务一条；开启独立审查时再加 step = audit / audit_fix / audit_fix_frontend（task 为 null）
  ],
  "skipped": [{"step": "frontend", "step_label": "前端开发", "reason": "纯后端需求，跳过前端"}],
  "review": {"fix_by": "author", "fix_by_label": "原作者修", "split": "separate", "split_effective": "separate", "rounds": 5,
             "ship_tail": "不要 git push、……", "text": "原作者修 · 前后端分开修 · 复审到通过为止"},
  "audit": {"enabled": true, "rounds": 5, "split": "together", "split_effective": "together",
            "reviewer": {/* role brief，见第 7 节 */}, "fixer": {"auto": "claude", "...": "..."}, "fixer_frontend": null,
            "text": "交付前独立审查（Codex，审到通过为止）"},
  "warnings": [
    "后端 / 全栈开发和审阅修复最终都由 codex 来做，审阅不够独立",
    "规划 / 方案顾问：offiagy 现在不可用（未登录），而且没有备用",
    "交付前独立审查由 cchclaude 做：没有只读沙箱：按任务说明只读，…"
  ],
  "task_count": 12, "member_count": 7
}
```

环节键（`step`）：`plan` `plan_review` `dev` `frontend` `review` `plan_alt` `plan_merge` `design` `copy_review` `design_final` `fix` `fix_frontend` `audit` `audit_fix` `audit_fix_frontend`。

审修策略展开成的任务（计划是冻结的静态任务图）：

| 策略 | 任务 |
| --- | --- |
| 审阅者直接修 | `review`「X 审阅并修复问题」（末尾加结论行要求） |
| 原作者修 / 指定修复者，一起修 | `review`「X 审阅并列出问题（不改代码）」→ `fix`「Y 修复审阅问题（第 1 轮）」→ `review`「X 复审修复结果（第 1 轮）」；之后的轮次运行时按需追加 |
| 分开修 | `fix`「Y 修复审阅问题（后端）」与 `fix_frontend`「Z 修复审阅问题（前端）」并行，复审依赖两者 |

审阅者把问题写进 `.halo/review.md`（每条标【后端】/【前端】、文件、问题、改法，最后一行 `结论：通过` / `结论：需要修复`）；修复任务说明里写明「结论为通过或没有归你修的问题时，写一句无需修复的回执后直接结束」；复审只审不改，重大分歧按 `QUESTION:` 协议暂停。原作者修 = 后端问题给后端 / 全栈开发者，前端问题给前端开发者（一起修时全部给后端 / 全栈开发者）。

**审修环（2026-12-08 起，`review_loop.py`）**：没有轮数设置，计划只排第 1 轮，审到通过为止。runner tick 在跟进运行中任务之后、启动就绪任务之前看最新完成的审阅：
- 结论 `通过`，后面只剩没开始的修复 / 复审 → 直接完成它们、不启动执行器：修复写「无需修复：Tn 审阅结论为通过……自动跳过」，复审首行写 `结论：通过` 并注明沿用 Tn，所以发布闸门照常读到通过。
- 结论 `需要修复`（或没写结论），且它是看板上最后一个任务 → 追加下一轮：同样的修复者（分开修时前后端各一个，依赖该审阅）+ 同一审阅者的「复审修复结果（第 n 轮）」；审阅者直接修时追加「审阅并修复问题（第 n 轮）」。`strategy.final_review` 改指新复审。快照在这一刻不把团队标成完成（`round_due`）。
- 复审已到 `MAX_REVIEW_ROUNDS`（5）轮仍要修复 → 不再追加，团队完成，发布闸门读到「需要修复」跳过自动发布，等用户处理。
- 后面已有任务开始执行、或负责人追加了别的任务时不动。

成员名只说职责、不带执行器：`planner`（规划）、`plan-reviewer`、`developer`（后端 / 全栈开发）、`frontend-dev`、`reviewer`（审阅），执行器由策略决定（2026-12-08 起；之前叫 `agy-planner` / `codex-dev` / `claude-review`，旧团队记录保留旧名）。

### 产品定界（规划、审阅、验收）

- 规则正文只在 Hermes 技能 `~/.hermes/skills/software-development/product-spec/SKILL.md`（Hermes 仓库 `local/hermes-home/` 维护）；`work_strategy.py` 只放指针常量 `SCOPING_RULE` 和审阅检查项 `REVIEW_SCOPE`。
- 只有第一步规划（单规划的「出规划」、双规划的「摸底」）读技能：判断需求类型并只套对应骨架，已核实事实和假设分开写，验收标准含至少一条失败或边界路径，「本期不做」只写用户没要求的延伸项；用户点名的功能要裁先 `QUESTION:`。后续步骤照 `.halo/plan.md` 做，不重新定界（runner 约定里同样写明）。
- 规划审阅核查有没有擅自裁掉点名功能、失败与边界路径是否写进验收标准；每个代码审阅（含列问题、直接修）都检查范围越界、漏做点名功能、失败与边界路径是否落地，改到 HaloWebUI / Hermes 功能时还看工作台、对话和 TG / QQ 机器人入口是否都方便用（技能底线第 7 条）。
- 负责人验收除目标和追加要求外，还读取用户在任务里给成员的答复（看板 `task_comments` 里 `user:` 开头、不含负责人便条，最近 10 条）：点名功能被自行推迟 / 删掉且用户没同意的算缺口，用户在答复或拍板里同意不做的不算。

### 逐项验收与自动补做

验收把目标拆成一条条要求（最多 20 条），每条是「通过 / 失败 / 未验证」加证据（测试命令与结果、截图、审阅结论、代码位置）。写了通过却没有可用证据的，追问一次，仍没有就按未验证。模型只写观察到的事实，后果由 `acceptance.py` 按下表算：

| 情况 | 处理 |
| --- | --- |
| 用户点名的要求没做到（`missing`） | 自动退回团队补做并复审，最多 2 次；还缺就暂停自动发布 |
| 关键要求没有验证（`unverified`） | 自动补验 1 次；还是没有就暂停自动发布，等用户决定 |
| 只有上线后才能看出来（`after_release`） | 照常发布；发布成功约 1 分钟后由发布审查者在线上只读核验，有问题或没核成才通知 |
| 其余没验证的小项（`minor`） | 列出来，不影响发布 |

- 只有项目分支上、自动写的结论、最终审阅已通过、还没发布的团队会自动补做；用户追加了新工作，次数重新算。
- 「让团队补上」点一次就开做，只补按钮旁列出的那几条（有没做到或关键没验证的，就不带上小项）：项目团队直接加「补上验收缺口」和「复审补做的内容」两个任务，不用再等负责人出计划；其他团队（没有分支、最终审阅没通过、已经发布）由负责人写任务，写好自动开始，只有它还想取消或改写别的任务时才停下来等你点。
- 负责人没给出能用的验收时重试一次，再失败就暂停自动发布，不当作通过。
- 暂停后状态是「发布被扣下，等你决定」（失败、中断时是「发布没成功」「发布中断了」），不显示「已完成」：对话卡片、协作台、任务中心的「等你处理」和 Telegram 都这样写。卡片列出没过的条目，给「让团队补上」和「仍然发布」，后者再确认一次。关掉自动发布、手动合并或删掉团队分支，就不再算等你决定。跨项目协作里某个仓库自己的验收没通过时，整组改为等用户按发布。
- 截图放在工作目录的 `.halo/evidence/`，发布清理后仍能打开。

### 最终审阅与自动部署

- 计划生成时冻结 `strategy.final_review`：审阅者直接修时取「审阅并修复问题」的任务键，另派修复时取第 1 轮复审的任务键，只读时为 `null`；审修环追加一轮时改指新的复审。
- 最终审阅结论独立一行写 `结论：通过` 或 `结论：需要修复`。使用 `RESULT:` 协议时写在标记下一行，直接交付报告时写在最终回答第一行，调用 `kanban_complete` 时写在 `result` 第一行。门禁读取看板任务结果，以代码块外最后一条格式正确的结论为准。
- 最终审阅未完成或已取消、明确需要修复、缺少有效结论、审阅之后还有未取消的追加任务，都会跳过自动推送部署。跳过原因会提示用户，可通过「变更」中的手动入口继续发布。
- `final_review` 为空或未记录该字段的旧团队沿用原有自动部署条件。

### 只读需求

- 对已识别项目的 `/work`，系统只读标记、带分隔符的前缀（`只读`、`只要结论`、`只给结论`、`只出结论`、`只评估`、`只分析`）或首行的「只给结论」「只要结论」「只出结论」都会启用只读计划。
- 首行有「不要改代码」等约束且没有其他改动请求时，也启用只读计划。例如「评估缓存，不要改代码」进入只读计划，「只改文档，不改代码」仍安排开发。首行规则不读取后续正文或重新规划意见，避免把引用误作约束。
- 只读计划先分析，档位打开规划审阅或双规划时再核查定稿，完整结论写进最终回答和 `.halo/analysis.md`。计划设置 `repo_change: false` 和 `codex_review: false`，快照为 `read_only: true`、`final_review: null`、`review: {}`、`audit.enabled: false`。团队交付结论后结束，不提交、不部署。

## 5. 失败、点名与切换

- 额度用完不走下面的切换：默认停下等用户决定，和这一步的 `on_fail` 无关（插件 `quota_policy`，见 [quota-decisions.md](quota-decisions.md)）。备用链留给「换 Runner 接手」排序；`quota_policy.switch_runner` 打开时才按下面的规则自动切。
- 首选不可用：`on_fail = fallback` 沿备用链切（计划时、启动前、运行中三个时机都一样）；`on_fail = pause` 不切，任务停下，原因「指定的执行来源不可用（codex；这一步设为不可用时暂停问你，备用可选 officlaude，请选择执行来源后重试）」。
- 命令点名（`/work cchclaude 需求`）：同家族的环节锁定为点名的执行器，不自动切；锁定到别的执行器时，环节为原执行器设的模型 / 强度不带过去（用点名执行器自己的默认）。独立审查的审查者 / 修复者同理；自动修复者仍按旧规则尊重点名的 Claude 执行器。
- 备用执行器、用户手动换的执行器都用它们自己的默认模型 / 强度（`runner_settings` 按执行器名存）。
- 切换记录：任务的 `trail[]`（`{from, to, reason, phase}`）+ 时间线 `halo_runner` 事件；发布流水线里审查者 / 修复者的切换记在 `deploy.audit_switches[]`。
- 自由协作（`/team`、对话里的「协作」）认出项目、又要改仓库时自动转到 `/work`，走哪一档由负责人按活的大小定（计划 JSON 里的 `size` / `size_reason`，`workflow.promotion`）：小活走「快速精简」；跨前后端、改数据结构、动登录权限 / 付款 / 部署、重做一块功能这类大活走标准档（`/work`），动手前多一道另一家模型的规划审阅，计划摘要里写明为什么算大活。没写或拿不准按小活。
- 没认出项目：本文的策略（规划 → 开发 → 审阅修复 → 提交推送部署清理）只用在需求点名的 git 项目里（`projects.suggest`，本地匹配、不调模型、不沿用上次项目）。需求里没认出项目（或网页上选了「新目录」）时，/work 不报错，改在新目录里按自由协作做：负责人自己拆任务，不提交、不部署，计划带 `fresh_from: "work"`（由代码决定，负责人输出里的同名字段会被丢掉），没有 `strategy`。TG / QQ 的回执直接说明在哪做（认出项目时多一行「📁 项目 …」；没认出时不列航线，列出能认出的项目，最多 8 个）。重新规划这类计划时，补充意见里点名了项目（「/team 重做 在 HaloWebUI 里做」）就转进那个项目走 /work 流水线；网页上明确选了「新目录」则不再匹配。做完后（结论写好或失败、验收 / 配图 / 知识库归档都结束），桥接循环清理一次临时文件（依赖与缓存目录、顶层 `inputs/`、执行器 CLI 状态、`.halo/image-templates.md` 等，详见插件 README），结论里列出的产出文件、`.halo/`、`.git/` 都保留；团队追加新任务再做完会再清一次。

## 6. 执行器能力表

| 执行器 | 按次模型 | 按次强度（取值） | 模型列表来源 | 交付前独立审查 |
| --- | --- | --- | --- | --- |
| officlaude / cchclaude / anyclaude / reclaude | 能：runner 命令 `--` 之后把 `--model` 交给 Claude CLI（run 与 answer 都带） | 能：`--` 之后 `--effort`（low / medium / high / xhigh / max） | 手填（提示 fable / opus / sonnet），保存过的模型会记住 | 能，但没有只读沙箱：按说明只读，结论取回答最后一行 `VERDICT: PASS/FAIL`，审查时改了分支或工作区判无结论（暂停合并） |
| codex | 能：`codex-run.sh --model`（run 与 answer） | 能：`--reasoning-effort`（minimal / low / medium / high / xhigh） | 手填，记住 | 能：`--audit` 只读沙箱 + runner 解析的 `review_verdict` |
| offiagy | 能：每次运行写一份 `{"offiagy_model": ...}` 文件，用 `HALO_TEAMS_RUNNERS_FILE` 指给 `agy_runner.py`（不改全局 `offiagy_model`） | 不能单独指定（档位体现在模型 ID 里） | `offiagy models`（缓存一小时，读配置时不等待） | 同 Claude 家族（按说明只读 + VERDICT 行） |
| agy | 不能（跟随 Hermes 网关 gemini-chat 的模型） | 不能 | — | 同上 |
| hermes | 能：成员任务的 `model_override`（Hermes 已配置的模型） | 能：成员任务的 `reasoning_effort`（none / minimal / low / medium / high / xhigh / max / ultra），不改 Hermes 默认思考强度 | Hermes `config.yaml` 已配置的模型 | 不能（也不能在发布流水线里修复） |

`GET` 的 `runners[]` 每项：

```json
{"name": "codex", "label": "codex", "engine": "Codex", "family": "codex", "note": "...", "native": false,
 "model": {"per_run": true, "via": "flag", "how": "codex-run.sh 的 --model，只对这一次运行生效", "source": "manual", "free_text": true,
           "choices": [{"id": "gpt-6.2-astra", "name": "gpt-6.2-astra", "remembered": true}]},
 "effort": {"per_run": true, "via": "flag", "how": "codex-run.sh 的 --reasoning-effort", "choices": ["minimal", "low", "medium", "high", "xhigh"]},
 "default": "gpt-6.2-astra (high)",
 "audit": {"can": true, "mode": "sandbox", "note": "只读沙箱 + runner 解析的结论（codex-run.sh --audit）"},
 "pipeline": true,
 "status": {"state": "ok", "available": true, "reason": "已登录"}}
```

`status.state = unknown` 表示还没探测过（读配置时会在后台补测一次，不阻塞）。

## 7. 团队、任务、对话卡能拿到的数据

计划和团队都冻结了策略：保存新配置只影响之后的新任务，运行中的团队（含发布流水线的独立审查）用启动时的快照。

| 位置 | 字段 | 形状 / 空值 |
| --- | --- | --- |
| 计划（HaloWebUI `team.plan`） | `strategy` | 完整快照：`{version, preset, preset_label, command, flow, read_only, final_review, scenario{backend_only, skip_design, named}, flags, roles{step: role brief}, review{...}, audit{...}}`；非 /work 计划没有 |
| 计划成员 `plan.members[]` | `runner_settings` | `{"codex": {"model": "...", "effort": "..."}}`，没设时没有此键 |
|  | `on_fail` / `backup` | 只有暂停问我的成员有：`"pause"` / `["officlaude"]` |
| 计划任务 `plan.tasks[]` | `step` | 环节键（第 4 节） |
| Hermes 快照 `live.team` | `strategy` | 简版：`{version, preset, preset_label, command, flow, scenario, review, audit{enabled, rounds, split, split_effective, text, reviewer, fixer, fixer_frontend}, roles{step: role brief}}`；非 /work 团队没有 |
| `live.tasks[]` | `step`, `step_label` | 非 /work 团队没有 |
|  | `model` | 实际执行器 · 模型（强度）标签，如 `gpt-6.2-astra (xhigh)`；运行前为空 |
|  | `settings` | 该任务在当前执行器上设定的 `{model?, effort?}`；用默认时没有此键 |
|  | `on_fail` | `"pause"` 或没有 |
|  | `trail[]` | `{from, to, reason, phase, at}`，`to` 为 null 表示停下等你换 |
|  | `current_run.runner_args` | 本次运行实际带的 `{model?, effort?}` |
| `live.members[]` | `runner_settings` / `on_fail` / `backup` | 同计划成员 |
| `live.team.deploy` | `audit` | `{reviewer, label, rounds, split, settings?}`（开始独立审查后才有） |
|  | `audit_switches[]` | `{what: "审查者" / "修复者" / …, text: "codex 不可用（额度用完），改由 cchclaude 审查", at}` |
| HaloWebUI 团队列表 / 卡片 `team` | `work_strategy` | `{preset, preset_label, flow, review{fix_by, fix_by_label, split_effective, rounds, text}, audit{enabled, rounds, text, reviewer, model} | null}`；非 /work 团队为 `null` |
|  | `fresh_from` | `"work"` = /work 没认出项目、在新目录里自由协作做的团队（此时 `workflow` 为 `auto`、`work_preset` 为 `null`，不再沿用请求里的 /work）；其他为 `null` |
| 计划 `team.plan` / Hermes 快照 `live.team` | `fresh_from` | 同上；没有时不带此键 |
| Hermes 快照 `live.team` | `workspace_cleaned` | 这次完成后新目录的临时文件已清理（团队记录里的 `workspace_cleanup` 记着数量、大小和路径） |

role brief：`{key, label, runner, fallback, model, effort, on_fail, seat, seat_label, source, inherits, locked, executor, member, auto?}`（`executor` = 点名后的实际起始执行器）。

## 8. 旧配置换算规则

没有 `version` 的旧配置读取时在内存里换算（文件不改，直到下一次保存）：

- 默认档五个环节各生成一个席位：规划席 `planner`、规划审阅席 `plan_reviewer`、后端席 `backend`、前端席 `frontend`、审阅席 `reviewer`；外加独立审查席 `auditor`（codex，无备用）。
- 深度 / 快速档某环节与默认档不同时另建席位，id `<席位>_<档>`、名称「深度 · 后端席」这类。
- 细分环节全部继承；审修策略 = 审阅者直接修（审到通过为止）；独立审查 = codex · 审到通过为止 · Claude 家族自动修 · 一起修。
- `tests/test_work_legacy.py` 用升级前代码生成的 465 组摘要比对换算后的成员、执行器、兜底链、任务标题与说明。比较时归一化独立审查名称并移除新增的最终审阅结论要求。`/work help` 此外增加了只读用法。
- 交付前独立审查的轮数：有冻结策略的团队审到通过为止（上限 `AUDIT_MAX_ROUNDS` = 5，到了仍不通过就暂停合并）；没有的（旧团队、多模型研发等其他工作流）照旧读项目发布配置 `codex_review_rounds`（默认 2）。

## 9. 回滚

- **版本历史**：设置 → Hermes 模型 → /work 策略 → 策略版本历史，选择已保存版本先看执行器、模型、思考强度等差异，再确认恢复。最多保留 10 个不同的历史配置，可以标记一个稳定版本以免被淘汰；运行中的团队继续使用创建时的策略。自动兼容旧文件。API：`POST …/work-config/history`，请求 `{action: "preview" | "mark" | "restore", id, revision}`，其中 `id` 为目标版本，`revision` 来自 GET 的 `history.current`；如当前策略已变须刷新后重新预览。仅保存规范化的策略字段，不存储其他执行器配置或认证信息。
- **旧版回退配置**：`POST …/work-config/rollback`。上一版存在 `halo-teams-runners.work-prev.json`（与配置文件同目录，每次内容有变化的保存前写入）；回退时两者互换，所以再回退一次会回到回退前。
- **手动恢复旧格式**：删掉 `halo-teams-runners.json` 里的 `work` 键 = 内置默认；或把 `work-prev.json` 里的 `work` 拷回去。
- **回滚代码**：新格式文件里每个环节都同时写了解析后的 `runner` / `fallback`，旧代码读得懂（按每档每步的执行器和兜底照常工作）；席位、按次模型 / 强度、细分环节、审修策略、独立审查配置在旧代码里不生效。已在运行的团队计划里多出的字段旧代码会忽略。

### 两个设备同时编辑
新版插件在 GET 中返回 `save_revision`（与历史版本的 `current` 同一个内容指纹）。新版策略编辑器调用
`PUT /work-config/checked`，请求为 `{revision, config}`。网关在写配置的同一把锁内校验旧版本；
不匹配返回 409，不写配置或历史记录。页面保留草稿，对照此后发生的改动，可放弃本页策略改动，
或只将未冲突的编辑合到最新草稿，之后还需明确保存。别的页签的草稿不会因此丢失。
此保护面向同一 Hermes 网关；不协调多个独立网关或手工编辑配置文件。

旧调用方的裸 PUT 仍保留原语义，不提供冲突保护。新策略编辑器不会在旧插件上降级为裸写，
需同时更新 HaloWebUI 后端及 Hermes 插件；仅有旧工作流（无 v2 策略）的兼容卡会提示避免跨设备编辑。

## 10. 查看一次 /work 的运行记录

在协作台打开「结论」，或从对话点「结果页」，都能看到同一份运行复盘，不需要另读每个执行器的日志。

- **看板用时**从 Hermes 记录的批准算到看板完成，包含期间的等待，不累加并行任务，也不包含后续写结论或部署所花的时间。已确认停止的看板改为显示「批准到停止派发」；停止回执仍待核对时不显示复盘。
- **最长任务**只比较有有效开始、完成时间的已完成任务；部分任务没有计时时，会标出实际覆盖数。
- **重跑**是同一任务首轮之后新增的执行次数，另建任务的审阅轮次不算重跑；**改派**只数任务轨迹里实际改到另一执行器的记录，包括启动前改派和手动改派，不等于备用执行器已成功运行。展开可按任务核对。
- 追加任务会重开同一看板，复盘按这个看板累计。缺记录时不估算耗时、重跑、改派或费用。
