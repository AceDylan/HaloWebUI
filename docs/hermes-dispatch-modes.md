# 方式：精答 · 讨论 · 协作 · 自动

输入框底部工具行有两个控件，共用同一个 `hermes_options.dispatch`（互斥：选了方式就没有执行者，选了执行者方式回到「直接」）：

- **方式**（`MessageInput/ModePicker.svelte`，所有模型都有）：直接（当前模型回答；Hermes 下是「Hermes 回答」）、精答、讨论、协作（开了协作台才有）、自动（只在选的是 Hermes 时有）。选了精答 / 讨论 / 协作，这条消息不经过所选模型，交给对应的模式，结果发回这个对话。每项旁边的「记录」去 `/answer`、`/discuss`、`/teams` 看历史和设置。临时对话、并排多个模型时不能选（面板里写明原因）。
- **谁来执行**（`MessageInput/HermesRunOptions.svelte`，只在 Hermes 下）：直接（Hermes 自己）、官方 Claude（officlaude）、codex、offiagy 排在前面，reclaude、cchclaude、anyclaude、agy 收在「更多」里（选中其中之一时自动展开）。选了某个方式时按钮变灰并写「不适用」（自动时写「自动决定」）。

**自动**：按问题在 Hermes、精答、讨论、协作里选一个（什么时候交给谁见 [auto-routing-workbench.md](auto-routing-workbench.md#什么时候交给谁)），选中 Hermes 时同一条回复直接变成 Hermes 的回答。它可能由 Hermes 自己回答，所以只对 Hermes 开放，和 runner 一样。新对话默认「直接」。

都只对下一条消息生效，发出后回到「直接」；消息自己以 `/命令` 开头时以消息为准（Hermes 下交给 Hermes，其他模型照常回答）。

**非 Hermes 模型**：请求只带 `hermes_options: {dispatch}`（不带 model / provider / continue_run，绝不带 runner 或 `auto`）。`main.py` 的 `/api/chat/completions` 在 `process_chat_payload` 之前调用 `mode_dispatch.run_chat_mode_dispatch`，所以不会先做联网搜索、知识库检索、生图；同时开了多模型讨论（`discussion`）也以方式为准。返回值、`chat:completion` 结束事件和卡片字段（`mode_dispatch` / `team_dispatch`）与 Hermes 路径一致。从 Hermes 切到其他模型时，已选的执行者或「自动」回到「直接」。

以前对话页还有 4 处「交给工作台」跳转（顶栏「工作台」、新对话输入框下的快捷入口、`+` 菜单、回答的「更多」菜单），只预填不开跑，和这里同名不同行为，已经删掉；回答「更多」里只留「做成视频」（跳到视频工作台预填）。

## 精答

- 这条消息成为一个精答：调度器（最强的文本模型）从助手库挑最合适的助手（没有就写一个），需要时先联网查资料，再由这个助手回答。
- 对话里这条消息之前说过的话（最近 10 轮，每轮最多 2000 字，合计 8000 字）作为背景交给调度器和助手；问题本身不算背景。
- 精答在自己的对话里进行，来源对话记在 run 的 `origin` 上；精答页显示「回到那个对话」。
- **参考你的记忆**（`run.memories`）：和讨论台同一套（见下面「讨论」），给回答的助手看，不给调度器（它写的助手会反复用）；深度研究不带。新建精答时可以关「参考我的记忆」，从对话、Telegram / QQ 发起的跟随记忆总开关。
- 侧栏历史里只有**派发它的那个对话**（名字后面带「精答」标记），和协作台一样一件事一条：精答自己的对话带 `meta.dispatched_from`（来源对话 id），不进历史列表、文件夹和历史搜索，也不再自动归组，只在精答页列出；来源对话带 `meta.mode_dispatch: ["answer"]`，侧栏据此标「精答」（`chat_kinds` 的 `answer_dispatch`），点开是这个对话本身。
- 精答支持附件：当前仍选中的文档和请求历史中的用户图片会一起交给调度器及助手；图片传给支持看图的模型，文档优先使用已有提取文字。Hermes 原文件上传没有正文时，在后台线程中用本地文档解析器读取（原文件最多 20 MiB，每份最多 12000 字符，不建向量索引）；解析不了则明确告诉模型内容不可读。精答首页也支持选择、粘贴和拖入附件（与讨论台一样最多 4 个），详情和后续对话保留附件。上传中或失败时不能提交，失败附件可移除后重新上传。

## 讨论

- 这条消息成为讨论台的一个讨论，**由主持人按这个问题安排**讨论方式、轮数、席位和助手，默认联网查资料；上一次讨论的形式和席位不会带过来，只沿用上次的主持人（那个模型不在了就用默认的 Claude/GPT）。主持人的安排用不了时，挑三个不同家族的文本模型圆桌讨论。
- **开聊前先问一句**（一次很短的模型调用，和查资料、安排席位同时进行，`ask.clarify`）：只有答案真会改变结论时才问，最多两个问题，都带 2–4 个选项。谁都不等它：点了（`POST /api/v1/discussions/{id}/clarify`），之后的发言和结论就按你的条件；没点，按标着「常见」的那项谈，结论里用「按这样的情况说的」一行写明。讨论台和对话里的卡片都能点，卡片上还能补一句话；从 Telegram / QQ 发起的讨论把问题发到那个聊天，Telegram 点按钮或回复那条消息，QQ 回「答 A」。挑毛病不问；环境变量 `HALO_DISCUSS_CLARIFY=0` 关掉。
- **主持人安排时，席位和助手一次定好**：主持人回一份 JSON，里面有讨论方式、轮数、席位，和每个席位用哪个助手（`assistant_library.staffing_brief`，规则、数量上限、权限检查和单独匹配时是同一套，写库只有一次）。以前是安排席位、匹配助手两次调用；设了辅助决策模型时又各多问一次，现在只在安排席位时问一次，最多等 30 秒。主持人给的助手全都用不了时，才再单独匹配一次。自己选席位的讨论和追问还是只匹配一次助手。
- **追问的结论也能发回原对话**：从对话派的讨论，在讨论台里接着追问，新结论不会自动发回；写好后结论上方有「发回原对话」（`POST /api/v1/discussions/{id}/report-back {ask_id}`），点了就作为一条新回复放进原对话。
- **讨论好了会推送**：直接在讨论台开的讨论写好结论时，和普通回复一样推送（没有任何标签页开着时才发，链接到讨论页）；从对话派的由发回的那条回复来推。讨论出错停下时，两种都会说一声，并说明可以从停下的地方继续；自己点停止的不说。Telegram / QQ 里发起的由机器人在原处回，不重复推送。精答还没有这一条，等深度研究那条线合并后再补。
- **后来怎么样**：打开讨论台首页时，如果两周到四个月前有一次在选东西的讨论（问题里有「还是、哪个、要不要、选型」这类说法）还没有后续，就问一句「后来怎么样」：照做了挺好 / 照做了不理想 / 没照它做 / 还没定（一个月后再问）/ 不用问这条。一次只问一条，不推送，也不拿它给模型排名；记下的话显示在那次结论旁边。存在对话的 `meta.discussion_outcomes`，不改动列表顺序（`utils/discussion_outcomes.py`，`GET /api/v1/discussions/look-back`、`POST /{id}/outcome`）。
- 结论旁边只留「复制」「存进笔记库」「带去协作」；带去新对话、带去精答、生图、交给 Hermes 核查、HTML 卡片、配图和朗读收在「更多」里。卡片或配图没做成，会在结论那行小字里说明，重试也在「更多」里。
- **结论先送到，复核随后补**：结论一写好就发回原对话（或推送「讨论好了」），参与者复核接着在后面跑，最多 90 秒。有异议时，在已发出的那条回复里、结论正文下面补一节「参与者复核」（`mode_dispatch.amend_report`）；你改过那条回复就补在最后，删掉了就不补，补写不会再推送，也不会把对话拉回去。没有异议就什么都不改。
- **参考你的记忆**（`utils/memory_index.memories_for_run`，`ask.memories`）：跟随「设置 → 记忆」的开关。开着时，管理员的 Hermes 画像（`~/.hermes/memories/USER.md`，每周自动更新），加上置顶的和跟问题最相关的最多 4 条，会给主持人和每个参与的模型（可能来自不同公司）。页面列出用了哪几条；新建讨论时可以关「参考我的记忆」，记忆总开关关着就都不带。每个人只用自己账号里的记忆，分享链接里不含这些内容。
- **圆桌讨论第一轮后主持人先看一眼**（一次模型调用，`ask.glance`）：说法一致就直接写结论，页面写明为什么没有第二轮（`ask.adapt.kind = "agreed"`），想多听一轮照样点「再讨论一轮」；不一致就列出最多 3 个分歧点，第二轮只谈这些。你在第一轮里插过话时不看，照常开第二轮。看失败了按原计划继续。
- 背景和附件收集同精答；历史用户图片也放上讨论桌。只沿用本次请求中的会话历史，不扫描其他分支或恢复已移除的文档。
- 只有从对话派发来的那一问会发回对话；之后在讨论台里追问的内容保存在同一讨论。结论送达后，原对话输入框提供「继续这场讨论」和「让 Hermes 按结论执行」。前者打开原讨论的追问框；后者读取该讨论最新一轮的问题和完整结论，放进原对话草稿并选中 Hermes 直接处理，可补充要求后发送。如果最新一轮尚无结论，会提示查看讨论进度。
- 历史同精答：只列派发它的那个对话，标「讨论」（`discuss_dispatch`，一个对话既交过精答又交过讨论时标「讨论」）；讨论自己的对话只在讨论台列出。

### 挑毛病

- 对话里任何一条写完的回答，「更多」菜单里有「挑毛病」（`POST /api/v1/discussions/critique {chat_id, message_id}`）：两个和它不同家族的模型只找**会影响结果的错误和遗漏**，不重写回答、不挑措辞，可以说没有问题；主持人合并成「哪里错了 / 漏了什么 / 可以不管」三段，发回这个对话。固定三次模型调用，不联网、不匹配助手、没有参与者复核。
- 它是讨论台里的一个单轮讨论（`ask.mode = "critique"`，被检查的回答在 `ask.critique`），不出现在讨论方式里；原回答上只记 `critique: {chat_id}`，下面显示同一张进度卡。临时对话、还没写完的回答、派发卡片本身没有这个入口；只能挑自己对话里的回答。
- 挑谁、按什么标准挑在 `utils/critique.py`。

## 回复卡片和发回来的结果

- 那条消息的回复立即写好（没有模型调用），带 `mode_dispatch: {kind, chat_id}`，页面显示成实时卡片（`ModeDispatchCard`），样式和协作台卡片一致：头部是助手头像 / 🎯 / 💬、问题、状态和一行概要（助手、来源数；讨论的形式、几个模型、几轮、谁主持）；下面一张阶段卡，进行中带流光边框：
  - 步骤条：精答「挑助手 → (查资料) → 作答 → 发回对话」，讨论「(匹配助手) → (查资料) → 讨论 n/m → 写结论 → 发回对话」；出错或停下时停在的那一步标出来；
  - 当前在做什么（GPT-5 在从助手库挑最合适的助手 / 合同审查 在回答 / GPT-5 在发言 / Claude 在写结论；出错时是出错原因）和「已用 / 用时」；
  - 精答作答时显示回答最新写出的三行（带光标）；讨论显示每个席位和主持人在做什么（第 2 轮已发言 / 发言中 / 等待发言 / 在写结论）；
  - 写好后卡片底部是「已发回这个对话 · 看结果 ↓」/「正在发回这个对话…」/「把结果放进这个对话」；
  - 操作都在卡片里：进行中右下角「停止」；出错 / 停下时「从停下的地方继续」（精答 `retry`、讨论 `resume`），讨论已有人发言时还有「用已有发言写结论」（`conclude`），结果照样发回这个对话。讨论台里后来又问了别的问题时，继续会接着那个新问题，所以卡片改为提示到讨论台处理。右侧「在精答看 / 打开讨论台 ↗」只用来看细节；删掉了只留一行说明。
- 答完 / 结论写好后，结果作为一条完整回复发回这个对话，上面一行通知（`[精答结果] 「问题」由「助手」回答…` / `[讨论结论] 「问题」：3 个模型圆桌讨论（…）…`），点开「详情」可以去精答页 / 讨论台。之后的 Hermes 回合能读到它，可以接着追问。
- 正文写好就开始回填，子任务标题和归组独立完成。原对话正在回答别的消息时，每 15 秒再试一次，最多约 10 分钟；运行详情和聊天卡片用送达回执区分「已完成 · 待送达」和「已完成 · 已送达」；离开网页的结果推送在结果写入原对话后标明已送达。卡片在结束后 45 秒内显示「正在发回这个对话…」，之后还没到就给「把结果放进这个对话」（`POST /api/v1/answers/{id}/report-back`、`/api/v1/discussions/{id}/report-back`，同一个结果只放一次）。
- 新对话以问题命名（没有模型回合给它起名），并按普通对话的规则归组。临时对话不能派发（结果没处发回）。

## 结果在对话页上，就不推送到 Telegram

- 精答、讨论、协作的结果发回对话时，只在你**一个网页都没开**时才推送到 Telegram（和其他回复的离开推送一样）。开着对话页（哪怕不在精答页 / 讨论台 / 协作台），就不推送。精答、讨论记下派发那一刻的网页连接，那个标签页还开着也算在看。
- 协作台的 Telegram 通知（成员提问、任务失败、完成）由 Hermes 发，以前只有协作台工作台页开着时才不发。现在对话里的团队卡片在屏幕上（页面没切到后台）时，每 12 秒告诉 Hermes「在看」（它的判断窗口是 25 秒），一直到团队完成后 15 分钟（完成通知要等结论和验收）。
- 生图：生图工作台和对话里的生图本来就不会单独推 Telegram；对话里的生图回复和其他回复一样，只在没开网页时走离开推送。

## 侧栏入口

发起只走输入框的「方式」，侧栏只留需要独立页面的入口（目的地清单在 `utils/destinations.ts`，⌘K 也用它）：

- 展开：第一行「新对话」+「协作」（`Sidebar/SidebarTeamsLink.svelte`，带 `TeamsBadge` 的进行中数字 / 待批准紫点；没开协作台时新对话占满整行）。第二行是资料库（`Sidebar/SidebarLibrary.svelte`），五格等宽磁贴：图库（`/workspace/images?tab=gallery`，要能生图）、视频库（`/workspace/videos?tab=library`）、助手、提示词、定时（管理员）；少几格时其余等分。
- 收起：新对话、搜索（⌘K）、分隔、协作、资料库（一个按钮，点开弹出上面五项）、历史、运行中。
- 去掉了：自动分流工作台的链接，精答 / 讨论 / 生图 / 视频四个磁贴，以及精答、讨论的角标（进行中的都在「运行中」里）。精答、讨论的记录从输入框「方式」各行的「记录」或 ⌘K（精答记录 / 讨论记录）进去；生图、视频页里的「工作台」标签还在，页面里照常切换。`/auto` 地址仍可打开。
- ⌘K 列：精答记录、讨论记录、协作、图库、视频库、助手、提示词、定时，外加原有的任务收件箱、收藏、已归档、设置。

## 侧栏历史的标记

- 历史列表、文件夹（对话分组）里的对话、置顶对话、搜索结果都带同一个 `kind`，名字后面标「精答 / 讨论 / 协作 / 生图」。以前文件夹和置顶列表没有带，归进文件夹的协作对话就看不到「协作」。
- **按类型筛选**：历史列表上方一排 chip：全部 · 精答 · 讨论 · 协作（开了协作台才有）· 生图 · 视频（`data-sidebar-kind-filter`，每个 chip `data-sidebar-kind-chip="all|answer|discuss|team|image|video"`，选中的 `aria-pressed="true"`）。选了某一类，列表由服务器筛：`GET /api/v1/chats/?kind=answer|discuss|team|image|video`（可和 `page` 一起用），跨分组、含置顶，不含归档和派发出去的精答 / 讨论自己的对话，按更新时间倒序照常分页；筛选时分组区、置顶区、助手、运行中都不显示，和搜索结果一样平铺。口径和行上的标记相同（`chat_kinds.KIND_GROUPS`，同一套优先级，一个对话只算一类）：精答 = `answer` / `answer_dispatch` / `auto_answer`，讨论 = `discuss` / `discuss_dispatch` / `auto_discuss`，协作 = `team` / `auto_team`，生图 = `image`，视频 = `video`。没有这一类时列表里写一句怎么会出现（`data-sidebar-kind-empty`）。
- 有搜索词、或在看某个助手的对话时，筛选条隐藏、不生效（那两种列表各有自己的范围）；清空搜索 / 离开助手后回到原来选的那一类。筛选只记在内存里（`utils/chat-kind.ts` 的 `chatListKind`；`getChatList` 不指定 `kind` 时跟随它，所以新建、改名、删除、socket 事件刷新列表后仍是筛选后的），刷新页面回到「全部」。「对话历史」弹窗始终列全部。
- 交给精答、讨论、协作台后，回复写好时再发一次 `chat:title`，侧栏马上重读列表，新对话的名字和标记一起出来。
- 这个改动之前派发出去的精答 / 讨论（历史里多出来的那一条）：列表第一次读取时补上标记（每个用户每个进程一次，`mode_dispatch.backfill`），来源对话已经删掉的不动，仍留在历史里。

## 协作台（这次的调整）

- 与精答、讨论共用附件 ID 收集：当前文档及请求历史中的用户图片均经归属校验后转换为 Hermes 主机原文件路径；不依赖文档是否已提取正文。

- 选中「协作」后，芯片旁边写着做完怎么办，点它可以换：「做完自动发布」（默认，和以前一样）/「我来发布」（改动留在分支上等你发布）/「只分析」。上次选的会记住（按账号存在本机）。请求里是 `hermes_options.delivery`，落到团队的 `delivery_policy`；目标开头手写的【仅分析】【手动发布】【自动发布】优先。
- 消息以 `/命令` 开头时不再建团队，交给 Hermes（提示里一直这么写，以前没做到）。
- 回复头部只写「协作」，不再带上给 Hermes 选的模型（团队用不到它），也不再有「模型只管 Hermes 这一轮」这行。
- 临时对话不能交给协作台（结果没处发回）。
- 卡片文字和协作台其他地方建的卡片用同一份（`team_chats.card_text`）。
- 对话里的团队卡片：阶段在动时每 5 秒读一次；一分钟没变化改为 10 秒，五分钟没变化改为 20 秒，一有变化回到 5 秒；切回页面立即读。

## 代码

- 历史：`models/chats.py` 的 `DISPATCHED_FROM_META_KEY` / `_not_dispatched`（列表、文件夹、搜索）和 `get_chat_title_id_list_by_user_id(chat_ids=, include_pinned=)`（筛选：id 每 500 个一批查，SQLite 一条语句的变量有上限）、`utils/chat_kinds.py`（`answer_dispatch` / `discuss_dispatch`；`KIND_GROUPS`、`chat_ids_of_kind` 给筛选用）、`routers/chats.py` 的 `GET /api/v1/chats/?kind=`、`routers/folders.py`（文件夹里的对话带 `kind`）、`ChatItem.svelte`、`Sidebar.svelte`（筛选条）。测试 `test_chat_list_kind_filter.py`、`Sidebar.mount-test.ts`。
- 后端：`utils/hermes_agent.py` 的 `_mode_dispatch`（`team` → `agent_team_dispatch.run_team_dispatch`，`answer` / `discuss` → `utils/mode_dispatch.run_mode_dispatch`）；非 Hermes 模型走 `utils/mode_dispatch.run_chat_mode_dispatch`（`main.py` 的 `chat_completion`，在 `process_chat_payload` 之前）；`routers/answers.py` 的 `open_for_chat`、`routers/discussions.py` 的 `open_for_chat` / `dispatch_setup`；两边的 `_after_done` 在有 `origin` 时调用 `mode_dispatch.report_back_later`。对话前文的切分和协作台共用 `agent_team_dispatch.split_conversation`。
- 前端：`MessageInput/ModePicker.svelte`（方式）、`MessageInput/HermesRunOptions.svelte`（谁来执行）、`MessageInput/composer-panel.ts`（两个弹窗共用的定位）、`utils/hermes.ts`（`isModeDispatch`、`isPortableModeDispatch`、`modeOptionsForMessage` / `modeOptionsForRequest`、`dispatchForModel`、`describeModeNotice`、`/命令` 规则、回复头部）、`Messages/ModeDispatchCard.svelte`、`Messages/HermesRunNotice.svelte`、`Chat.svelte`（`mode_dispatch` 事件）。
- 测试：`test_answer_desk.py`、`test_discussions_router.py`、`test_chat_kinds.py`、`test_hermes_agent_payload.py`、`test_chat_mode_dispatch.py`、`hermes.test.ts`、`Chat.composerMode.test.ts`、`ModePicker.mount-test.ts`、`HermesRunOptions.mount-test.ts`、`ModeDispatchCard.mount-test.ts`。

新增「官方 Claude」（officlaude）：仅用户点名或手动选择时，通过 /officlaude 使用 claude.ai 订阅 OAuth；默认路由和回退链不变。未登录或额度用尽不自动重试/等待，用户处理后用 answer 继续。快速派发同时发送 dispatch.runner=officlaude 和 /officlaude 开头的正文。
