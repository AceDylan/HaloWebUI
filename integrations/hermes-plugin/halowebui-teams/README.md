# halowebui-teams — HaloWebUI 协作台 on the Hermes Kanban

HaloWebUI's 协作台 (agent teams: a lead, members with roles, a shared task board with
dependencies, member messages and logs, live view and replay) runs on Hermes. This plugin
is the Hermes side. It adds no service, port or second task store:

* **One Kanban board per team** (`halo-<16 hex of the HaloWebUI team id>`). Tasks,
  dependencies, attempts (`task_runs`), comments and events are the Kanban's own tables.
  The team record (members, which member owns which task, executor per member, owner,
  chat, workspace, paused/stopped) is `board.json` → `halowebui_team`.
* **Hermes members** are assigned to the `default` profile and run by the gateway's
  built-in Kanban dispatcher (`hermes -p default chat -q "work kanban task <id>"`). The
  member identity is the team record, not a profile.
* **Runner members** (`reclaude`, `cchclaude`, `anyclaude`, `codex`, `agy`) are assigned to the
  runner's name, which the dispatcher leaves alone (not a profile). `reclaude.py` claims them
  and drives the runner script in `~/.hermes/scripts` (`<name>-run.sh`) directly — see its
  docstring for launch / follow / quota / QUESTION / notes / stop. The scripts' own waiting for a
  quota reset and reclaude's own change of model are switched off for a team's runs (`quota.run_env`,
  environment of that run only); runs started elsewhere keep them. agy's progress.log has no
  tool lines, so agy members show no tool records. Runner runs it starts
  carry no `HERMES_SESSION_*`: no chat gets their completion notice and autopilot-supervisor
  does not resume them (it only resumes runs whose origin can get a report); only this
  bridge does.
* **Runners as data** (`runners.py`): the registry (reclaude, cchclaude, anyclaude, codex, agy,
  hermes), task kinds and the runner each starts on (code → cchclaude, ui → agy, complex →
  reclaude, research / writing → hermes), the fallback order reclaude → cchclaude → anyclaude →
  codex → agy → hermes, and layered availability checks (configured, installed, executable,
  account / quota, reachable, recent failure; cached 120 s). `fallback.py` moves a task forward
  along its chain at approval, before launch, on a runtime failure of the runner itself (login,
  region, network, missing command) and on retry, and records every move. A spent quota moves
  nothing: the task pauses and the user decides (next point). `~/.hermes/halo-teams-runners.json` overrides order / kinds / disabled / marks a
  runner down (`unavailable`), effective at once.
* **Quota is the user's decision** (`quota.py` policy and what is left on each account, `quota_holds.py`
  the pauses): a member (or the review / repair of a release, `release_quota.py`) that hits a limit
  is `blocked` on the board with a record in `quota_holds`, takes no slot and stays there until the
  user picks: wait for the reset, retry now, another runner (with a handover, `handoff.py`), keep it
  paused, end it. The web, Telegram and QQ (`quota_notice.py`) decide the same record by its id, so a
  second press starts nothing twice. Policy: `quota_policy` in `~/.hermes/halo-teams-runners.json`.
  See `docs/quota-decisions.md`.
* **One goal over several repositories** (`groups.py`): the lead's one plan for all of them and the
  joint acceptance; each repository is an ordinary team, moved on by HaloWebUI
  (`utils/team_groups.py`). `release_rollback.py` takes a team's release back out with a revert.
* **Roles are HaloWebUI assistant templates** (`assistants.py`): the 「协作」 group of
  `src/lib/data/agents-zh.json` (with `team_kind`) is the lead's catalog; a member's template
  prompt is its role in the task body.
* **The lead** (`plan.py`) runs on Hermes' `model.default` read on every call, then its
  `fallback_providers`; `auxiliary.halo_team_lead` overrides.
* **The conclusion** (`conclusion.py`): when a team finishes, the lead hands over the task's
  **complete result** — the full answer / document / images the goal asked for, not a report on
  who did what — from every task's full result and the workspace files. A member's finished
  document is placed in full (`<!-- halo:include path -->`, expanded by `expand_includes`: links
  rebased, headings under the result's title), never rewritten or shortened. Assembled from the
  deliverables and records when no model answers; stored in `<workspace>/.halo/conclusion.md`
  (entry `format: 2`, `included`).
* **Manual personal archives (精答／讨论台).** Upgrade/restart this plugin **before** serving the
  matching HaloWebUI backend and frontend. Older plugins may write before the UI can detect
  their missing v2 receipt: check the note, do not blindly retry. New answer/discussion exports
  start as drafts (待本人核实). An unchanged export verifies its original path through the host
  helper; changed text, links or illustrations offer **另存新版** without overwriting hand edits.
  Preserve the private manual save state directory (`HALO_TEAMS_VAULT_SAVE_RUN_DIR`): receipts
  under `manual-receipts/` hold hashes and relative paths, not note bodies. Previously exported
  files are not bulk indexed or rewritten; an encountered legacy same-topic collision also asks
  before creating a separate copy. The separate automatic team archive policy is unchanged.

* **The lead stays in the loop** (`lead.py`): 「对负责人说」 — the user says something while the
  team works or after it finished; the lead reads the team's state and answers, proposing a plan
  change when needed (new members, new tasks that may build on finished ones, cancelling or
  rewriting tasks that have not started, rewriting a failed one → retried). Nothing changes until
  the user applies it; new work on a finished team reopens it and its conclusion is rewritten.
  A task that fails or gets blocked is diagnosed by the lead (cause + one action: retry, retry with
  a note, another runner, skip, ask the user), applied in one click. After the conclusion the
  lead checks the result against the goal; 「让团队补上」 puts tasks for the listed gaps
  on a project team's board at once, and has any other team's lead write them (they start by themselves).
* **Models of Hermes members** (`plan.member_model` / `task_model`): every member carries a
  `model` (one Hermes has configured; the lead recommends one per member from `hermes_models()`
  with a hint each, else Hermes' default; the user can change it before approval, 「恢复推荐」 goes
  back). Every Kanban task is created with its member's model **and provider** pinned
  (`model_override` / `provider_override`), so a Hermes worker — the member's own runner or the
  fallback at the end of a runner chain — runs exactly that model and never depends on the CLI's
  own resolution of the default (which used to land on the first fallback, deepseek-chat).
* **Member activity** (`hooks.py`, inside each Kanban worker of a team board): tool calls,
  native subagent start/stop, and the moment a user's note reached the running member, as
  `halo_*` events in the same `task_events` sequence.

* **Images** (`hooks.py`, `illustrate.py`): a goal that needs pictures gets an `image` member
  (生图 / 插画 / 信息图) — always a Hermes worker, the only executor with `image_generate`
  (gpt-image through `image_gen`'s provider). Its task says how to prompt, and lists the owner's own
  HaloWebUI image templates (sent by HaloWebUI at approval, written to `.halo/image-templates.md`).
  The `post_tool_call` hook copies every generated image out of Hermes' media cache (cleared after a
  day) into `images/<task key>-<n>.png` with its prompt in `.prompt.md`; the conclusion shows the
  images with their prompts. 「为结果配图」 (`POST /{id}/conclusion/illustrate {template?}`): the lead
  condenses the result into title + points, gpt-image draws it in the chosen template's style (else
  Hermes' hand-drawn infographic template), the picture goes under the result's title between
  `<!-- halo:illustration -->` marks (kept when the conclusion is rewritten); stage `illustrating`.
  A picture is drawn on request only (the result page's 「为结果配图」, or 「生成配图」 under the result
  in the chat). With `HALO_TEAMS_AUTO_ILLUSTRATE=1` a freshly written conclusion is drawn on its own
  (`illustrate.auto`) in the template HaloWebUI hands over at approval (`conclusion_template`: the
  owner's 「手绘万能图 · 自动选画风与画幅」), and its hand-over to the chat waits for the picture (up to
  `illustrate.WAIT`).
* **Files given with the goal** (`teams.copy_inputs`): HaloWebUI hands over the uploads of a team
  (the 协作台 composer's attachments, or a chat message dispatched with 派发方式「协作台」) as host
  paths; the lead plans knowing their names, and at approval they are copied into the workspace's
  `inputs/` (`.halo/inputs/` in a project's worktree, never committed); every member's task says
  where they are. `inputs/` is not listed among the team's deliverables.
* **Stage and estimate** (`progress.py`): every snapshot carries `team.stage` — the step
  (计划 → 批准 → 执行 → 整理结果 → 验收), what is happening now (each running member's latest tool
  call / runner event, in words), since when, and about how long is left. Estimates come from this
  machine's own history (cached 10 min): finished attempts on every team board by executor *and*
  task kind (Hermes research ≈ 4× Hermes writing), the lead's conclusions, acceptance checks and
  plans (`~/.hermes/halo-teams/plan-times.json`); the remaining tasks are replayed on their
  dependencies with the parallel cap and one member per runner kind; the high end is ≥ 1.35×.
  While the lead plans, `GET /plan/progress?team_id=` says its current step (which model, retry and
  why); a plan comes with `estimate` (how long it takes once approved). Telegram's `/team` list
  shows the same line.
* **Projects** (`projects.py`): a plan can work in a git repository on this machine (chosen in
  HaloWebUI, or the one the goal names, in any case — HERMES_DISPATCH_PROJECTS, where recent runner
  runs worked, then the repositories that live directly in `~` and `~/work` (their own `.git`
  directory; linked worktrees, hidden folders and the teams' workspace root do not count), most
  recently used first; never the home directory or the Hermes home). Every one of them can be
  named; HaloWebUI's picker offers the first 12. A `/work` goal that names none of them is done in
  a fresh directory instead (see `/work` below). At approval the team gets the branch
  `halo/<board>` from the repository's HEAD as a linked worktree at its usual workspace path;
  every finished task is committed there (`[T2 · member] title`), the conclusion lists the
  changed files and the change set, and merge into the base branch / push / discard are explicit
  user actions (`/changes/*`). Nothing pushes on its own; a merge needs a clean checkout of the
  base branch (fast-forward, else a merge commit, a conflict is aborted and reported; untracked
  files the merge would overwrite are named up front). "Merged" is what git says, so new work after
  a merge can be merged and pushed again. A team that finished without changing anything (no
  commit, no file, not even an ignored one) has its branch and worktree cleaned up by the bridge
  loop once the conclusion and acceptance are done; new work for it starts the branch again from
  the base branch's tip. The conclusion's picture goes to `.halo/images/` in a worktree.
* **Side by side** (`lanes.py`): the steps of a `/work` team are planned one after the other, since
  they share the worktree. Backend and frontend run at the same time when the plan ends with
  `前后端并行：是` (the planner's call: a complete interface contract, real work on both sides, no
  shared file); with a design stage the backend then also starts right after the plan. The two fixers
  do when a review left must-fix items for both sides. The frontend side gets a linked worktree
  `<workspace>--t<n>` on `halo/<board>--t<n>` (`.halo/` is copied over and back), and a `merge` task
  joins them: the bridge merges, completes it without a runner and removes the worktree; a conflict
  starts the backend's member on it, and it cannot complete before the branch is merged. No such
  line, a Hermes frontend, both sides on one runner, one slot only or no worktree: the planned order.
* **Telegram** (`tg.py`, `notify.py`, `link.py`): `/team <目标>` starts a team from Telegram
  (HaloWebUI creates and plans it through its `/api/v1/teams/hermes/*` routes; the plan card comes
  back with 批准 / 取消 buttons, a reply re-plans; code-change goals on git projects auto-promote to
  `/work 快速` — or to the standard `/work`, whose plan another company's model reviews, when the lead judges
  the change big (`workflow.promotion`) — while still waiting for approval unless `直接` is given; `/team 多模型 …` is
  `/work 深度` (the template it once named is retired, `workflow.RETIRED`), `直接` starts without approval — both in either order, see
  `tg.split_team_args`), `/team` lists recent teams; the bridge loop sends
  a notice when a member asks something, a task fails, or the team finishes (with the start of
  the conclusion) — to the chat the team came from, else the owner's linked chat — and holds it
  back while the team's page is open (`events?visible=1`). Replies to notices answer the member /
  add a note and retry. A quiet progress card updates in place with tasks, activity, estimates,
  and release steps. Use 「看进度」, `/team 进度 [编号或 ID]`, or `/work 进度` to open it on demand.
  Set `telegram.progress_updates` to `false` in `~/.hermes/halo-teams.json` to disable automatic
  progress updates. The same file holds the user link (see `link.py`).
  The hook runs before the gateway's auth: only Telegram users listed there are handled.
* **`/work [runner …] <需求>`** (Telegram `tg.py`, QQ `remote.py`, HaloWebUI's chat composer
  `src/lib/utils/work-command.ts`): starts the planning → development → review and fixes → release
  workflow in the git project the goal names. The `/work` strategy in Settings → Hermes Models
  selects each step's runner, the review and fix policy, and whether release includes an independent
  review. See [the strategy reference](../../../docs/work-strategy.md). A plan with a final review
  ships automatically only when that task result records `结论：通过` and any later tasks have been cancelled.
  `/work 只读 …` in a named project delivers the analysis after any configured cross-check, with
  no repository changes, commits, or deployment. A runner named first (`/work cchclaude …`) is used
  for its family and never falls back (`tg.parse_work_args`). A goal
  that names no project is planned free-form in a fresh directory instead (the lead divides the
  work; nothing is committed or deployed), its plan marked `fresh_from: "work"` (set by
  `plan.propose_plan`, never by the lead's text). The /work reply says which: the project and the
  route, or 「没认出项目，在新目录里做」 with the project names it would recognise (`tg.work_place`,
  `projects.known_labels`). Re-planning such a plan reads the feedback for a project name
  (`plan.replan_place`: 「/team 重做 在 HaloWebUI 里做」 moves it into the /work pipeline there; 新目录
  picked on the page stays). Once it is done — conclusion written or failed, no acceptance check,
  picture or knowledge-base archive running — the bridge loop removes its temporary files once per
  completion (`teams.clean_fresh_workspace`, under the workspace lock): dependency and cache folders
  (`node_modules`, `__pycache__`, `.venv`, `venv`, `.cache`, `.pytest_cache`, `.mypy_cache`,
  `.ruff_cache`, `.svelte-kit`, `.npm`, …) at any depth, top-level `inputs/` (copies of the uploads)
  and CLI state (`.ccg/`, `.playwright-cli/`, …), `.halo/image-templates.md`,
  `.claude/settings.local.json`, `*.pyc`, `.DS_Store`, then folders this left empty. Every file the
  conclusion lists, `.halo/` and `.git/` stay; symbolic links are never followed; only the team's own
  directory right under the workspace root is touched. The record keeps `workspace_cleanup` (count,
  bytes, paths); the snapshot says `workspace_cleaned`.
* **精答 / 讨论 / 自动分流 / 链接要点 from Telegram and QQ** (`remote.py`): `/answer <问题>`, `/discuss <问题>`,
  `/auto <问题>`, `/link <链接>` start the user's own HaloWebUI run (`/api/v1/remote/*`, same key and owner header
  as the 协作台 routes; one run per chat message); the bridge loop reads it back and sends the
  result — text, its picture, the page link — to the chat (`~/.hermes/halo-teams/remote-jobs.json`
  holds what is still awaited). 自动分流 says where it went and then follows that run; a team it
  picks is followed by the Telegram notices above. A discussion that asks something before it starts
  (开聊前先问一句, `clarify.py`) asks it in the chat, once, without waiting: Telegram has a button per
  option (or a reply to the message), QQ takes 「答 A」 / 「答 1A 2B」; either also in the user's own
  words. QQ also has `/team` without buttons: the plan
  comes back as text, 「批准」/「取消」 answer it, `/team 重做 <意见>` re-plans, the result comes back
  when the lead has written it; a member's question (a plan's 拍板 too) and a failed task come
  in full and numbered (`【#n】`): 「答 …」 / 「答#n …」 answers it, 「重试 [说明]」 / 「按建议」 settle a
  failure; `/team 停止 [编号]` or 「停止协作」 stops one at work (Telegram too, with a button per team
  when several are, and one to go on), 「接着做」 has it go on;
  a team started from QQ does not notify Telegram. QQ users are linked
  in `qqbot.owners` of `halo-teams.json`. QQ groups task and release milestones into short messages,
  at most one per 20 seconds and ten per team. Use `/team 进度 [编号或 ID]`, `/work 进度`, or the exact
  phrases 「协作进度」「团队进度」「工作流进度」「看协作进度」 for a detailed reply. Set
  `qqbot.progress_updates` to `false` to disable milestone messages. Manual queries still work
  with either platform's automatic updates disabled.
* **A reply to a HaloWebUI push goes on in that chat** (Telegram, `chat_reply.py`): HaloWebUI's away
  push (a finished reply, a runner report, a command approval) carries the chat's link — at the end
  of its heading and on a `🌐` line of every later part and file. A linked user's reply to such a
  message is handed to the chat (`POST /api/v1/remote/chat/{id}/reply`): 「允许」/「拒绝」 answer the
  approval its run waits on, a run still answering takes it as an addition (the page's 「补充」),
  otherwise it is the chat's next message. That answer streams on the page as usual and comes back
  here as a reply, headed `💬 标题 - <link>` so replying to it goes on again (read back from
  `remote-jobs.json` by the bridge loop; HaloWebUI does not push it a second time). Hermes-session
  links (`/c/20261208_…`, runner reports from Telegram) stay with Hermes' own runner fast path.
  QQ gets no HaloWebUI pushes, so this is Telegram only.
* **Acceptance, requirement by requirement** (`acceptance.py`, asked by `lead.check_acceptance`):
  `conclusion.acceptance.items` has one entry per requirement of the goal — `result`
  (pass | fail | unverified), `evidence` (a file is only accepted when it exists; a pass without
  evidence is asked for once, then counts as unverified) and, when it did not pass, a `grade`
  worked out here: `missing`, `unverified` (key), `after_release`, `minor`. The first two put a fix task
  and a re-review on the board by themselves (`refill`, at most `MAX_REFILLS`; the team is reopened
  while the acceptance still says `checking`, so no notice or release sees it finished), then hold
  the automatic release (`release_hold` → `project.deploy = {status: skipped, hold: "acceptance"}`).
  A check that could not be made is tried again once and holds as well. `after_release` items ship;
  `online_check.py` has the release's reviewer look at them, read-only, a minute after it went live.
* **Where the conclusion goes** (`bridge.report_conclusion`, `link.concluded`): once the lead has
  written a conclusion when the team finished (after its acceptance check, bounded wait), the
  bridge tells HaloWebUI (`POST /api/v1/teams/hermes/teams/{id}/concluded`), which posts it as a
  finished reply in the chat the team was started from (one post per written version; a rewrite
  the user asked for is not re-sent; conclusions from before this existed are not sent). The
  finish notice in Telegram has 「存入知识库」 (HaloWebUI saves it in the owner's 「协作结论」
  knowledge base); the conclusion page has the same plus 「在对话里追问」.

## HTTP API (api_server, same key as `/v1/runs`)

HaloWebUI sends `X-Halo-Owner: <user id>`; a team recorded for another owner is a 404.

| Route | |
|---|---|
| `POST /v1/halo-teams/plan` `{goal, feedback?, previous?, team_id?, inputs?: [names]}` | the lead's plan: one `auxiliary.kanban_decomposer` call + deterministic validation (names, executors, references, cycles), one retry with the errors |
| `POST /v1/halo-teams` `{team_id, plan, goal, title?, chat_id?, image_templates?, conclusion_template?, inputs?: [{name, path}]}` | create the board and tasks from an approved plan (idempotent per team id) |
| `GET /v1/halo-teams/{id}` | authoritative snapshot: team, lead, members (status), tasks (status, sub_status, parents, attempts, current run) |
| `GET /v1/halo-teams/{id}/events?after=&limit=` | normalized events after a cursor; each event carries the task status after it, so a replay is a plain fold; `reconcile` lists tasks whose folded history disagrees with the live row |
| `GET /v1/halo-teams/{id}/tasks/{task}?log=1` | attempts, comments, redacted log tail |
| `POST /v1/halo-teams/{id}/tasks/{task}/messages` `{body, author_name}` | a user note on the task (a Kanban comment) |
| `POST /v1/halo-teams/{id}/tasks/{task}/retry` | unblock a failed / blocked task: a new attempt; finished tasks are not touched |
| `POST /v1/halo-teams/{id}/control` `{action: pause|resume|stop|continue}` | pause = board archived (the dispatcher skips it, running members go on); stop: running members reclaimed / runner stopped, tasks blocked, nothing starts by itself again; continue = a stopped team (every member confirmed) goes on: what the stop cut short is queued again, in its runner's conversation when it has one, what is done stays done |
| `POST /v1/halo-teams/{id}/adjust` `{text, actor}` | 对负责人说: the lead proposes a plan change in the background (202; snapshot `team.change`) |
| `POST /v1/halo-teams/{id}/adjust/gaps` | 「让团队补上」: tasks for the acceptance gaps, started without another press |
| `POST /v1/halo-teams/{id}/change/{change}/{apply,discard}` | the user decides on the proposal (apply re-checks it against the board first) |
| `POST /v1/halo-teams/{id}/tasks/{task}/diagnosis/{apply,again}` | do what the lead suggested for a failed task / diagnose again |
| `GET /v1/halo-teams/meta` | the lead's model, runners with availability, task kinds, assistant templates |
| `POST /v1/halo-teams/runners/check` `{names?}` | re-run the availability checks now |
| `POST /v1/halo-teams/plan/resolve` `{plan}` | the plan with every member's runner worked out again (after a user edit), with its `estimate` |
| `GET /v1/halo-teams/plan/progress?team_id=` | while the lead plans: its current step and how long plans take here |
| `GET /v1/halo-teams/{id}/conclusion` | the report (markdown), its status / model, every task's full result, workspace files |
| `POST /v1/halo-teams/{id}/conclusion` | (re)write the report now |
| `POST /v1/halo-teams/{id}/conclusion/illustrate` `{template?: {name, prompt, aspect, size}}` | 为结果配图 (202; `conclusion.illustration` says where it stands) |
| `GET /v1/halo-teams/{id}/files[/{path}]` | the workspace listing / one file (confined to the workspace; HTML served as text) |
| `GET /v1/halo-teams/{id}/changes` | a project team's branch: commits, files (+/−), not yet committed, merged / pushed |
| `GET /v1/halo-teams/{id}/changes/diff?path=` | one file's diff against the base |
| `POST /v1/halo-teams/{id}/changes/{merge,push,discard}` | user actions once the team is completed or stopped; push `{what: branch|base}` |
| `POST /v1/halo-teams/{id}/changes/deploy` `{cleanup?: bool}` | one-click merge → push → CI → deploy → cleanup pipeline (`deploy.py`, 202 async); project recipes in `~/.hermes/halo-teams-deploy.json` (plus built-in host recipes); a project without one is merged and pushed only, and its note says so |
| `POST /v1/halo-teams/{id}/changes/rollback` | take what the team released back out: a revert on the base branch, push, CI, deploy, verify (202 async); a cut-off one goes on from there |
| `POST /v1/halo-teams/{id}/quota/decide` `{action: wait|retry|switch|keep|terminate, holds?: [{task_id, hold_id}], runner?, scope?: task|round, model?, check_minutes?}` | what to do with tasks paused for quota; 409 when decided elsewhere |
| `GET /v1/halo-teams/quota/holds`, `GET /v1/halo-teams/quota/runners` | every quota pause of the owner's teams; what is left on each runner's account |
| `GET /v1/halo-teams/records` | 战绩: per executor and kind of work (`step:<role>` / `kind:<kind>`) over the owner's boards: the last 20, how many a first review let through, how many finished without a failed attempt, the median time, and which ones (track_record.py; only told, nothing is picked by it) |
| `GET|PUT /v1/halo-teams/quota-policy` | what happens when quota runs out |
| `POST /v1/halo-teams/groups/{plan,check,acceptance}` | one plan over several repositories, an edited one checked again, the plan of the joint acceptance (`runner` picks who checks) |
| `POST /v1/halo-teams/{id}/changes/auto-deploy` `{enabled: bool}` | toggle automatic push/deploy/cleanup after completion and acceptance |
| `POST /v1/halo-teams/notify` `{event, team, origin}` | HaloWebUI hands over a finished plan (or why there is none) of a team started from Telegram; the plan card goes to that chat |

`sub_status` values: `queued` (ready, waiting for a slot), `waiting_deps`, `running`,
`quota_ask`, `quota_wait`, `quota_paused`, `waiting_user`, `failed`, `blocked`, `stopped`, `done`.

## Install

```sh
ln -s /root/HaloWebUI/integrations/hermes-plugin/halowebui-teams /root/.hermes/plugins/halowebui-teams
# config.yaml: plugins.enabled += halowebui-teams
#              kanban: {max_in_progress: 3, auto_decompose: false}
hermes gateway restart
```

`kanban.max_in_progress` is host-wide (every board, runner members included); keep it equal to
`common.HOST_PARALLEL`. The third slot opens only at 2816 MiB available memory and normal pressure.
`auto_decompose: false` because a task that keeps getting blocked lands in `triage`, and the
gateway would otherwise ask a model to split it into new tasks on the team's board.

For the built-in HaloWebUI release recipe the gateway records its plugin Git tree when
it loads. The board that actually serves the verified SHA compares that tree with its
release, even when a different board made the plugin change. Before requesting a reload
it checks the live SHA again under the host deploy lock. A dirty plugin checkout or
one already containing a different tree must be reconciled first; the board records a
note and does not reload it. A reload request is not confirmation of loading. On first
upgrade from a gateway without this check, reload the gateway once to start tracking.

Environment knobs: `HALO_TEAMS_BRIDGE=0` (no bridge loop), `HALO_TEAMS_BRIDGE_INTERVAL`
(8 s), `HALO_TEAMS_RUNNER_MAX` (1 concurrent member per runner kind; old name `HALO_TEAMS_RECLAUDE_MAX`), `HALO_TEAMS_WORKSPACE_ROOT`
(`/root/work/agent-teams`), `HALO_TEAMS_NATIVE_MAX_RUNTIME` (3600 s per Hermes attempt),
`HALO_TEAMS_MAX_TOOL_EVENTS` (400 tool events per attempt, then one "truncated" note),
`HALO_TEAMS_AUTO_ILLUSTRATE=1` (a written conclusion is drawn on its own; off by default, pictures are
drawn on request), `HALO_TEAMS_PROJECT_ROOTS` (where repositories that live here are looked for,
`:`/`,`/`;` separated; default `~` and `~/work`, empty: nowhere).

## Model versions (llm-gateway)

`model_versions.py` (POST `/v1/halo-teams/model-sync/versions`, the 模型版本 pages under
Hermes routing) answers every action from llm-gateway's `/admin` API:

* `HALO_GATEWAY_URL` (default `http://127.0.0.1:8081`) and `HALO_GATEWAY_ADMIN_KEY` (the
  gateway's `admin_key`), from Hermes' `.env`; without the key the page says which
  variable to set. `HALO_ROUTER` is no longer read (an old `HALO_ROUTER=llm-gateway`
  line is harmless).
* A global gateway alias (`gpt-chat → gpt-6.1`) is the group rule. Without managed
  aliases the page is in key mode.
* A line is one gateway channel (all its keys). Its own version is the channel's
  `model_map` entry for the alias; 跟随分组 removes that entry. Priority is the channel's.
  The supplier shown is the channel's `group` (falls back to its type). Channels marked
  `needs_key` (no usable upstream key yet) take no requests and are not offered as lines.
* Writes send only `priority`, `model_map` and `version` (the gateway answers 400 to
  unknown channel fields; no `note`, which is becoming a channel field). A 400 is shown
  with the gateway's reason and is not read back. In key mode, a history entry that used
  the config file's own mapping is refused (the gateway does not show that value while
  an override hides it); pick the model from the list instead.
* Every write carries the gateway's state version, so a stale page gets 409, and a write
  whose answer is lost is confirmed by reading back, never sent twice.
* Tests go through `POST /admin/test` with the alias's own protocol (Responses for
  `gpt-chat`, Messages for `claude-chat`, Gemini for `gemini-*`); a line's test is pinned
  to its channel and fails if any attempt went elsewhere or the upstream reported another
  model. Image lines are checked against the channel's model list, with no paid draw.
* History is the gateway's revision list (`/admin/revisions`).

Gemini Live through the gateway: `GEMINI_LIVE_URL=ws://127.0.0.1:8081/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent`
and `GEMINI_LIVE_API_KEY` = a gateway client key. The Live model name in the setup
message is passed through as is.

## Web search: `halo-search`

`bin/halo-search "<question>"` is Hermes' first web route (SOUL.md, the `smart-search-cli` skill and
ace-routing-guard name it): HaloWebUI searches as its chats with search on do
(`POST /api/v1/remote/search`: the task model's keywords, `process_web_search` per keyword, the
same page text) and the command prints the numbered sources with page excerpts, saving the whole
record under `~/.hermes/cache/halo-search/` (`full_json`, kept two days). Exit 1 / `"ok": false`
when HaloWebUI cannot search; Hermes then goes on to `smart-search research`.

```sh
ln -s /root/HaloWebUI/integrations/hermes-plugin/halowebui-teams/bin/halo-search /usr/local/bin/halo-search
```

## Tests

```sh
cd integrations/hermes-plugin/halowebui-teams
/usr/local/lib/hermes-agent/venv/bin/python -m pytest tests -q -p no:cacheprovider
```

They run real Kanban operations against a throwaway `HERMES_KANBAN_HOME` and a fake runner.

## Remove

Drop the name from `plugins.enabled` and restart the gateway. Team boards stay on disk
(`~/.hermes/kanban/boards/halo-*`) and are skipped by nothing else; `hermes kanban boards rm`
archives one.

显式成员来源新增官方 Claude（officlaude）：官网订阅 OAuth、只读 auth status 探测；不进入默认或覆盖配置中的自动回退顺序。

### Automatic Obsidian archiving

When a HaloWebUI admin's team finishes, the team lead can use the host
`vault-archive.py policy` and CLI to decide whether the result belongs in Obsidian.
This also covers linked Telegram and QQ teams and `/work`. Ordinary teams are
evaluated after acceptance. When the team ships automatically, the lead waits
for the deploy result and can cite its commit, CI and verification evidence.
The result appears in the workbench, conclusion and completion or deployment
notices. Run receipts and backups live in the worktree's `.halo/` and survive
branch cleanup.

Long evergreen notes are updated with exact `edits`. Notes with masked credentials cannot be rewritten automatically.
Changes to the plugin defer archiving until the gateway reloads, followed by an archive notice on Telegram or QQ.
Bump `ARCHIVE_LOGIC` when changing archive decisions so recent skips and failures are reconsidered once.

Set `HALO_TEAMS_AUTO_VAULT_ARCHIVE=0` in the Hermes gateway environment to turn it
off. The conclusion page's manual 「存入知识库」 action saves to HaloWebUI's
「协作结论」 knowledge base.

### 个人笔记库：本次协作的引用与写回

管理员在协作台新建任务时可选「个人笔记库」：

- **按原设置**：沿用已有的笔记挂载、召回和归档条件；没有配置的能力不会被打开。
- **只引用，不写回**：从已有的只读笔记挂载匹配至多三篇，附真实摘录和来源；有 Hub 配置时附可打开笔记的链接。找不到匹配或关闭召回时不附材料。团队成员被要求只用这些材料，完成时不触发归档，结论页和团队回调也不允许存入 Obsidian。
- **不用笔记库**：本次协作不召回个人笔记，也不写回。重复和定时执行继承原任务的选择。

该选择不修改其他聊天、宿主机文件系统权限或单独启动的 runner。外部 runner 仍收到已有的 `--no-vault-archive`，无需更改宿主归档脚本。像其他提供给团队的资料一样，选中引用的摘录会随目标发给该团队配置的模型。
