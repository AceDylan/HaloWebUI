# HaloWebUI Agent 协作与发布约定

## 严禁在 6 GB 本机服务器执行构建

- **禁止在本机运行** `npm run build`、`npm run build:full`、`npm run build:debug`、`npx vite build`、`docker build`、`docker buildx build`、`docker compose build`、`docker compose up --build`、`make startAndBuild`、`make update`。
- 原因：本机仅 4 核 / 6 GB 内存，且 runner 进程受限在约 1.5 GB 内存 cgroup 内；前端 `vite build` 峰值约 4 GB，会卡死/OOM 并污染 `backend/open_webui/static/`。
- 仓库已在 `package.json`（`scripts/check-build-env.mjs`）和 `vite.config.ts` 中加入低内存硬拦截；**禁止私自加 `ALLOW_LOCAL_BUILD=1` 绕过**（该变量仅供 `Dockerfile` 与 GitHub Actions 使用）。

## 正确的验证与发布流程

1. **本地验证（轻量定向）**：
   - 前端单测：`npx vitest run <受影响的 .test.ts>`
   - 前端组件挂载测试：`npx vitest run --config vitest.dom-mount.config.ts <受影响的 .mount-test.ts>`
   - 类型检查：`npx svelte-check --tsconfig ./tsconfig.json --threshold error`（仅在需要时）
   - 后端单测：使用隔离临时目录 / 隔离容器跑受影响的 `pytest` 文件，禁止直连生产数据库。CI 跑后端全量单测（`backend/open_webui/test/unit`，pytest 8.3.5）和 `ruff check backend scripts integrations`（只查语法错误与未定义名，配置在 `pyproject.toml`）；已知失败写在 `backend/open_webui/test/known_failures.txt`（每条带原因，由 `test/conftest.py` 取消选择），修好就删掉那一行，新增失败会让 CI 挂。
   - 分支检查（`branch-checks.yml`）按改动范围选测试（`scripts/ci_scope.py`，规则见 `docs/branch-checks.md`）；登录、权限、数据库、依赖、脚本和认不出的文件跑完整检查，推到 `main` 的发布始终跑完整检查。新增这类敏感模块时要加进脚本的 `SENSITIVE`。
   - Hermes 插件（`integrations/hermes-plugin/halowebui-teams`）：改了插件就在本机用 Hermes 的 venv 跑全量 `cd integrations/hermes-plugin/halowebui-teams && /usr/local/lib/hermes-agent/venv/bin/python -m pytest tests -q -p no:cacheprovider`（约 2 分钟）。CI 拿不到 Hermes 定制源码，只跑 `scripts/test-release-offline.sh` 列出的离线插件测试，其余要靠这一步把关。
   - **推送前检查**：`.githooks/pre-push` 在推送 main 前对本次推送的提交跑 `npm run lint:changed`（与 CI 同一条，只看新增的问题，不看工作区里没提交的改动），不通过就不推；缺依赖或跑不起来只提醒，仍由 CI 把关。每个克隆启用一次：`git config core.hooksPath .githooks`（worktree 共用）。协作台自动发布被拦时会加任务自动修复，回滚推送不受限。
   - 若确实需要发布前完整试编且家里电脑在线（`pc status` 为 `ready`），通过 `pc-repo` 分流到 PC，不在本机跑。
2. **构建镜像**：推送到 `origin/main`，由 GitHub Actions `Docker Image CI`（`.github/workflows/docker-image.yml`）同时跑测试和镜像构建，推送完整提交 SHA 标签并上传镜像 digest。测试没过时镜像可能已经推送，但整次运行算失败，`deploy.sh` 只取成功运行的 digest，不会上线。浮动标签 `custom` 和 `latest` 在单独的串行步骤中，等测试和构建都通过、且远端 main 仍是该提交时才按 digest 更新；晚完成的旧提交保留自己的镜像和 digest，不覆盖浮动标签。首次切换此工作流前，应等仍使用旧工作流的 main 构建结束，避免它们绕过新的发布锁。
3. **部署上线**（仅在用户明确要求「按发布流程做」或明确授权部署时）：
   - `gh run watch -R AceDylan/HaloWebUI <RUN_ID> --exit-status --interval 15` 等待 CI 全绿；
   - 手工发布若改了 `scripts/deploy.sh`，只在确认目标是向前发布时，才把 CI 通过的同一提交脚本原子安装到宿主入口。协作台自动发布会在宿主部署锁内核对线上 SHA，从目标提交暂存脚本并在成功后原子更新入口；旧发布已被线上包含时只核验健康、数据库就绪，不安装旧入口、不重启。既有旧入口可直接升级到支持锁交接的新目标；若目标和宿主脚本均不支持锁交接，且仍需同版或向前部署，需先手工安装经审查的兼容入口。无法识别线上 SHA 时不自动切换。执行 `sh /root/halowebui/deploy.sh <short_sha>` 按 CI digest 拉取，切换前核对完整 SHA，切换失败自动恢复原镜像，并核验 `health=healthy`、`WEBUI_BUILD_VERSION` 与 `/health/ready` 的 `database` 为 `ok`（就绪检查也报告 Hermes，但 Hermes 不通不算部署失败；该脚本在 cold-archive 保护名单里；不要把部署入口放进 `/root/work/*`，那里超过 14 天未改会被冷归档删除）；
   - 核验 `/health` 与目标路由返回 HTTP 200 及容器内构建产物，清理本次临时产物并确保 `git status` 干净。
   - `deploy.sh` 只前进不后退：若线上已是目标 SHA 和同一 CI digest，只核验健康与数据库就绪，不重启、不覆盖上一次回滚快照；目标已包含在更新的线上版本里时也只核验不切换，与线上无祖先关系的提交拒绝（exit 3）。部署成功后自动删除线上那份以外的所有 `dylanha009/halowebui` 镜像（含 `rollback-*`；切换失败时保留），不碰其他服务的镜像，所以不要用 `docker system prune -a`（会删掉 CPAMP 等固定的回滚镜像）。
   - 协作台不论首次或恢复发布，只清理仍在目标提交范围内的团队分支和干净工作区。等待 CI 时若新增了提交、未提交文件或未跟踪文件，发布仍记成功，跳过清理并保留现场，不必重新发布；测试和安装留下的缓存（`__pycache__`、`.pytest_cache`、`node_modules`、`.venv` 等）不算改动。
   - **切换前等回复写完**：`deploy.sh` 轮询线上 `/health/busy`（只对本机和内网开放，公网 404），等普通回复、精答、讨论和生图归零再切换，最多 `HALO_BUSY_WAIT_SECONDS`（默认 300 秒），到点照常切换；线上版本没有这个接口时不等。Hermes 任务不计入，重启后会自动接回。
   - **切换前数据库快照**：`deploy.sh` 在切换前用线上容器自己的 Python 做 SQLite 在线备份（`sqlite3.Connection.backup`，带 `quick_check`），存到 `/root/halowebui/backups/db/webui-<旧版本完整sha>.db`，当时的 alembic 版本写在同名 `.alembic` 文件。先检查数据卷与 `backups/db` 所在磁盘的剩余空间（至少库大小 ×2 + 200 MB），不够或快照失败就不切换（exit 5）。成功部署后 `backups/db` 只保留这一份快照，更旧的快照和 `failed-*` 一并删掉。
   - **登录密钥要跟着数据卷走**：`backend/start.sh` 在没设 `WEBUI_SECRET_KEY` 时从数据卷的 `/app/backend/data/.webui_secret_key` 读（旧版放在容器自身的 `/app/backend/.webui_secret_key`，换容器就丢，所有人被登出、两步验证解不开）。库已存在却找不到密钥时容器拒绝启动，不会悄悄换新密钥。`deploy.sh` 在拉镜像、快照和切换之前先检查线上容器里有这个文件（或 compose 传了 `WEBUI_SECRET_KEY`），没有就什么都不动、直接退出。从旧版升级前在服务器执行一次：`docker exec halowebui sh -c 'umask 077 && test -s /app/backend/data/.webui_secret_key || cp /app/backend/.webui_secret_key /app/backend/data/.webui_secret_key'`。
   - **切换失败的回滚**：先停容器；比对当前库与快照的 Alembic 版本和 SQLite 表、索引、视图、触发器定义；版本或结构改变（包括迁移未写入版本号就中断）或当前库不可读时还原快照——失败现场的库连同 `-wal`/`-shm` 另存为 `backups/db/failed-<目标sha>-<UTC时间>.db*`（下次成功部署时清掉），快照按原文件的属主和权限放回；版本和结构均未改变就保留现库，不丢部署窗口内写入的对话。然后切回旧镜像并核验健康和数据库就绪（exit 2，Hermes 可暂时不可用）。不能确认容器已停止时不动库；还原失败时不启动旧镜像；两者或回滚就绪检查失败均报 exit 4，保留快照供人工处理。
   - **紧急回退到旧版本**：从旧提交**成功的** CI 运行（`conclusion=success`；测试失败的运行也可能有镜像）的 `image-<完整sha>` artifact 取 digest（`gh run download <RUN_ID> -R AceDylan/HaloWebUI -n image-<sha>`），把 `/root/halowebui/docker-compose.override.yaml` 的 `image:` 改成 `dylanha009/halowebui@<digest>`（第一行管理标记保留），再 `docker compose up -d --no-deps --no-build halowebui` 并核验健康与 `WEBUI_BUILD_VERSION`；之后再用 `deploy.sh` 只能发布该旧版本的后续提交。若回退跨过了数据库迁移（`.alembic` 里的版本与现库 `select version_num from alembic_version` 不同，旧镜像日志报找不到 revision），先 `docker compose stop halowebui`，把 `/var/lib/docker/volumes/open-webui/_data/webui.db`（及 `-wal`/`-shm`）挪到 `backups/db/` 另存，再把 `backups/db/webui-<sha>.db` 拷回该位置（`chown --reference`/`chmod --reference` 对齐原文件），然后再启动旧镜像；这会丢掉快照之后的写入。

## 星港：能摆的都要能玩（2027-01-02 用户要求）

星港建设（甲板 + 数字城区）里，以后新增任何建筑、装饰、民居或城区楼，必须同时让小人能跟它互动：

- 在 `src/lib/components/orbit/acts.ts` 登记：动作名、时长、姿势、几个位子、物件自己怎么动、特效、至少三句话。没登记的 `yard.test.ts` 直接不过。
- 图放 `static/static/port/`：`deco-<id>` / `bld-<id>-0|1` / `city-<id>-1|2|3`；坐在上面的用 `at`（占图宽高的比例）定位，会转会荡的拆成 `part-*`。
- 新增伙伴要配齐 `pose-<hero>-sit|crouch|hands|sleep` 四张，同一伙伴统一比例（站姿 300px 高）。
- 「舰桥值班」的牌写在 `bridge-data.ts`：每个答案都要有涨有跌，连环牌标 `chained` 并由前一张的 `+编号@几张后` 带出；插图 `be-*`，结局徽章 `bend-*`。`bridge.test.ts` 会检查图、断头的连环牌和难度（乱按撑 10–26 张，认真看多数能到 30 张交班）。每六张出一张真事，入口在 `Bridge.svelte` 的 `liveOf`。
- 指挥台（`PortOpsSheet.svelte`）只放能当场办完、能撤回或要再确认一次的真操作；插件和技能开关这类一按就影响整机的，只给去设置页的入口。
- 数字城市只在这里做，Hub 首页只放预览卡片和入口，不再两边各写一套。
- Hub 首页「进城 / 开荒」是把聊天框盖在首页上当窗口（`hub-embed.ts` 的 `port` / `port-leave` 消息，`ui.ts` 的 `hubWindow`）；从星港去别的页面要走 `portGo` 或 `Panel.svelte` 的 `closeFor`，Hub 才知道该切到聊天页。Hub 的「收星币」走 `POST /api/v1/hermes/orbit-collect`（`utils/orbit_state.py` 的 `collect`）：改了收入上限（`SAFE_HOURS`）或礼包单价（`GIFT_COINS`）要两边一起改。

## 知识库目录同步与版本回退

- 目录同步先把新文件写入临时向量索引，确认可检索后才切换同一知识库 ID 的成员和索引指向。混合版本的 WebUI 实例不能同时服务同一份数据库和向量存储；先升级全部实例，再执行目录同步。
- 此改动不新增数据库迁移，但首次成功同步后，旧程序不认识新的索引指向。需要降级时，在隔离环境先用发布前的配对数据库和向量存储快照验证恢复，或在旧版按当前文件重新建索引；不要指望发布脚本的 SQLite 快照单独还原知识检索。

## 折叠屏 / 小平板（vivo X Fold6 内屏）适配

- 内屏接近正方形（物理 2312×2504），按 **小平板** 设计：不要当放大的手机，也不要直接套 PC 横屏布局。以 CSS px 布局，按**可用宽度**判断，不按横竖屏判断（Hub 内嵌、分屏和小窗时可用宽度可能只有手机那么宽）。
- 断点参考：`<600` 手机单栏；`600–899` 折叠屏 / 小平板（双列）；`900–1199` 平板 / 紧凑桌面；`≥1200` 完整桌面（侧栏 + 多列）。600–900 是最容易被忽略、最值得专门优化的区间；折叠屏上不要同时摆宽侧栏、多列表格和详情面板。
- 用 Grid / Flex / 百分比 / `minmax()`，避免固定宽高；移动端高度优先 `100dvh`；关键操作不能只靠 hover。
- **动效按指针判断，不只按宽度**：内屏 ≥768px 会进桌面布局，但它是触屏。无限循环的 SVG 描边 / 渐变 / `stroke-dashoffset` / `background-position` / `drop-shadow` 动画每帧都要重绘，在 Fold6 上会拖垮外层 Hub（侧栏闪烁，见协作台泳道 2026-11-28 修复）。这类动效在 `(prefers-reduced-motion: reduce), (max-width: 767px), (hover: none) and (pointer: coarse)` 下一律关闭。
- 测试视口：手机 390×844、Fold6 外屏 373×843、内屏 771×835、内屏横屏 835×771、平板 1024×768、PC 1440×900（Fold6 的 DPR 3 是假设，真机用 `innerWidth/innerHeight/devicePixelRatio` 校正）。Playwright 里折叠屏要开 `has_touch` / `is_mobile`。
- 详细规范：Obsidian `知识库/折叠屏与小平板 Web 适配规范（2026-11-28）.md`。
