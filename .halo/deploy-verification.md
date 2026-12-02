# T5 部署重试复核与门槛

结论：**可重试**。原失败步骤已在隔离环境复跑通过；CI 其余门禁和后端启动冒烟也已通过。镜像构建按规定不在本机或 PC 上执行，仍由 CI 的 `build` 作业把关。没有 digest 时，`deploy.sh` 不会切换，所以构建失败不会影响线上服务。

## 建议重试的提交

- 必须包含的代码修复提交是 `5496624771dc50e0e2d8267506e50fb306d40c36`。
- 实际验证的工作树是团队分支 `b5310470079aefd05b0896b3afc2a6c7e5398691`。`git diff 54966247 b5310470 -- . ':!.halo'` 为空，两者的代码完全相同。之后的团队提交只改 `.halo/` 文档，可以直接发布分支 HEAD。
- 当前状态：`origin/main` 仍是失败提交 `1babd813`，在执行 `git fetch` 后核对过。线上容器 `WEBUI_BUILD_VERSION=4d7d1115…` 是目标提交的祖先，`deploy.sh` 只前进的约束允许这次切换。
- 发布时应快进推送到 `main`。CI 的 `github.event.before` 会是 `1babd813`，下表已经按这个基线复跑过。

## 失败证据复核

T4 匿名读取日志时得到 403。本次改用已认证的 `gh` 读取原运行，`gh api …/runs/46822818420/jobs` 和 `gh run view --log-failed` 都能正常返回。

- `frontend-test` 作业中，安装依赖、单测、挂载测试和类型基线均为 success，只有 `Lint what this push changed` 失败。`backend-test` 作业全部 success，`build` 为 skipped。
- 失败日志原文中的两条错误与 T4 记录完全一致：`Schedules.mount-test.ts:217:18 no-explicit-any`，以及 `Schedules.svelte:304:17 '_old' … no-unused-vars`。日志汇总为 `2 new problem(s) in 9 changed file(s) since 4d7d1115…`，进程以 exit 1 结束。
- 修复差异只有 2 个文件、4 增 3 删：
  - 测试里的 `new (window as any).Event` 改为 `new Event`，挂载环境本身提供全局 `Event`。
  - 解构 `_old` 的写法改为“复制对象，删除对应键，再重新赋值”。重新赋值仍会触发 Svelte 响应式更新，`open[id]` 时也照旧立即刷新。
  - 未发现语义回退。

## 检查结果

| # | 检查（对应 CI 步骤） | 环境 | 结果 |
| --- | --- | --- | --- |
| 1 | **原失败步骤** `npm run lint:changed -- --base 1babd813` | 本机隔离 worktree，代码为 `b5310470`；依赖链接主检出的 node_modules，两边 lock 文件一致；Node 22.23.1 | 共 2 个文件，没有新增问题，exit 0 |
| 2 | 同上，改用基线 `--base 4d7d1115`，覆盖原发布范围 | 同上 | 共 9 个文件，没有新增问题，exit 0 |
| 3 | 反向对照：在 `1babd813` 上用 `--base 4d7d1115` 运行 | 同上 | 复现出与 CI 日志完全相同的 2 条错误，exit 1，说明复现环境有效 |
| 4 | Unit tests `npx vitest run` | 家里 PC，经 `pc-repo`，执行了 `npm ci` | 148 个文件、1174 项测试全部通过，exit 0 |
| 5 | Component mount tests `npm run test:frontend:mount` | 家里 PC | 81 个文件、488 项测试全部通过，exit 0 |
| 6 | Type check `npm run check:baseline` | 家里 PC | 6044 个错误，基线为 6045，没有超出基线，exit 0 |
| 7 | `ruff check backend scripts integrations`（ruff 0.16.7，与 CI 同版本） | 本机 | All checks passed |
| 8 | Backend unit tests `pytest open_webui/test/unit`（pytest 8.3.5，环境变量与 CI 相同） | 线上镜像 `e083868e` 启动的一次性容器：只读挂载待发布代码，使用临时 SQLite，限制 1.4 GB 内存 | 2416 passed、5 skipped、4 deselected（即 known_failures），0 failed |
| 9 | Release consistency：`test_host_deploy.py` 和 `test_deploy_recovery.py` | 同上 | 16 passed |
| 10 | **启动检查**：用待发布后端代码启动真实的 `uvicorn open_webui.main:app` | 同上，使用临时 DATA_DIR | 16 秒内启动；`/health` 返回 200；`/health/ready` 中 `database=ok`，`hermes=error` 是因为没有真实 Hermes，符合预期 |
| 11 | **受影响路径冒烟**：走完整 HTTP 链路（鉴权、路由、`hermes_admin`/`hermes_jobs`、aiohttp），连到容器内的模拟 Hermes | 同上 | 16 项全部通过，明细见下 |
| 12 | 镜像构建：CI `build` 作业，含前端 `vite build` | 未执行，按规定本机和 PC 都禁止构建 | 由 CI 把关，见“尚未验证的条件” |

第 11 项冒烟覆盖以下内容：

- 未登录访问 `/api/v1/hermes/status` 返回 403，说明路由已挂载且需要鉴权。
- 首个注册用户获得 admin 身份。
- `GET /hermes/status` 能正常返回，`pid` 和路径类私有字段被过滤，版本号正常透出。
- `GET /hermes/skills` 和 `GET /hermes/toolsets` 能正常返回。
- `POST /hermes/runners/check` 对合法名称返回 200，对 `../bad` 返回 400。
- `GET /hermes/jobs` 正常。
- `POST /hermes/jobs` 带上 `skills:[" notes ","notes",""]` 和 `repeat:3` 时，上游收到的是 `skills:["notes"]`、`repeat:3`，name 和 schedule 已去掉首尾空格。
- `skills:[]` 时，上游请求里不出现 `skills` 字段。
- `PATCH /hermes/jobs/{id}` 显式传 `{"repeat":null}` 时，上游收到 `repeat:null`。

冒烟中有一处插曲：第一次运行时 toolsets 返回 502。对照线上 Hermes 源码 `gateway/platforms/api_server.py::_handle_toolsets` 后确认，真实接口返回的是 `{"object":"list","platform":"api_server","data":[…]}`。我写的模拟数据用错了键名，代码本身没有问题；按真实结构改正模拟数据后，该项通过。

### 冒烟验证范围

- 模拟 Hermes 只实现了本次改动调用的接口：`/health/detailed`、`/v1/skills`、`/v1/toolsets`、`/v1/halo-teams/runners/check`，以及 `/api/jobs` 的 GET、POST、PATCH。启动脚本只替换了 `resolve_hermes_model` 和 `_connection`，让它们指向模拟服务；其余代码都是真实执行。
- 我只读核对了线上 Hermes 源码，提交为 `bd7e895be2`：
  - 上述接口都存在，包括 `~/.hermes/plugins/halowebui-teams` 中的 `runners/check`。
  - `_UPDATE_ALLOWED_FIELDS` 包含 `skills` 和 `repeat`。
  - `cron/jobs.py` 收到 `repeat:None` 时会把它规范为 `times=None`，即不限次数。
  - 以上只是阅读源码得出的结论，没有对真实网关发过请求。
- 没有使用任何生产密钥。冒烟使用的 `WEBUI_SECRET_KEY=smoke-only`、模拟令牌和测试账号都只存在于一次性容器内，容器用 `--rm` 运行，结束即删除。

## 尚未验证的条件

1. **前端生产构建（`vite build`）和镜像构建**：按规定不在本机或 PC 上执行。以下几点降低了构建风险，但它们不能替代构建本身：
   - 类型基线通过；
   - 全部挂载测试都编译并运行了改动后的 `.svelte`；
   - `Dockerfile` 和依赖锁文件都没有改动；
   - 上一个成功构建的提交 `4d7d1115` 与本次相比只改了 14 个源码文件。
   
   重试时必须等 CI 的 `build` 作业成功，并产出 `image-<完整sha>` artifact。
2. **CI 中运行的 lint 结果**：本机复跑使用的是相同的 lock 文件、ESLint 8.57.0 和 Node 22，与 CI 等价，但不是 CI 本身。如果最终推送不是快进（例如压缩合并或变基），CI 的基线会回退到 `HEAD~1`。这种情况下仍应通过，因为表中两个基线都已经通过。
3. **真实 Hermes 网关联调**：未执行。上线后在诊断页做一次只读检查即可，见下一节。
4. **前端页面在真实浏览器中的效果**：管理端 Hermes 诊断页和定时任务表单没有做浏览器端到端测试，挂载测试已覆盖相关交互。

## 上线后的健康检查（按 AGENTS.md 发布流程）

1. 运行 `gh run watch -R AceDylan/HaloWebUI <RUN_ID> --exit-status --interval 15`，`frontend-test`、`backend-test` 和 `build` 三个作业都要成功，且 `image-<完整sha>` artifact 存在。
2. 执行 `sh /root/halowebui/deploy.sh <short_sha>`。本次没有改动 `scripts/deploy.sh`，T4 已确认它与宿主入口的 SHA-256 一致，不需要先安装脚本。脚本退出码必须是 0。
3. 核验以下各项：
   - 容器状态为 `health=healthy`；
   - `WEBUI_BUILD_VERSION` 等于新的完整 SHA；
   - `/health` 返回 200；
   - `/health/ready` 中 `database=ok`。Hermes 一项只作参考，不通也不算部署失败。
4. 用管理员账号做只读冒烟，只做 GET 请求，不创建任务：
   - `GET /api/v1/hermes/status`、`/skills`、`/toolsets` 都返回 200，诊断页能看到网关状态和技能列表；
   - `GET /api/v1/hermes/jobs` 返回 200；
   - 定时任务页能打开，表单里能看到技能选择。
5. 确认 `backups/db/webui-4d7d1115….db` 快照已经生成，并确认 `git status` 是干净的。

## 回滚触发条件

- **自动处理**：`deploy.sh` 在以下情况自动回到原镜像：切换后不健康、版本号不匹配，或 `/health/ready` 的 `database` 不是 ok。此时退出码为 2；如果回滚本身也失败，退出码为 4，需要人工按 AGENTS.md 的“紧急回退”处理。
- **建议手动回退到 `4d7d1115`**：在 CI digest 指定的镜像上发生以下任一情况时回退：
  - 上线后 `/health` 或 `/health/ready` 的 database 持续不正常；
  - 聊天主路径出现 5xx；
  - `/api/v1/hermes/jobs` 原本能用的接口变成 5xx，也就是定时任务的列表、新建或编辑出现回归。

  回退时，从运行 `46806110861` 的 `image-4d7d1115…` artifact 中取出 digest 再执行。本次没有数据库迁移，回退不需要还原快照。
- **不需要回退的情况**：诊断页的 status、skills、toolsets 只返回 501（“当前 Hermes 版本未提供此接口”）或 502，而 Hermes 本身不通。这些功能是新增的，不影响原有路径，排查 Hermes 一侧即可。
