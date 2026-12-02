# T4 部署失败排查记录

团队分支 `halo/halo-dcbb95a6c90847e0`。失败版本为 T3 提交 `1babd813`，修复提交为 `5496624771dc50e0e2d8267506e50fb306d40c36`。

## 失败位置与证据

2026-12-02 14:15:52（北京时间），协作台日志记录该团队发布在 `ci` 阶段失败，报错为 `GitHub CI 未通过（failure）`。GitHub 公开的作业记录确认，`main` 上的 `1babd813` 在 `frontend-test → Lint what this push changed` 首次失败，检查注解为 `Process completed with exit code 1.`。此前的前端单测、挂载测试、类型基线检查和并行的后端作业均成功。[失败作业](https://github.com/AceDylan/HaloWebUI/actions/runs/46822818420/job/143260473834)

工作流 `.github/workflows/docker-image.yml` 要求前后端作业都通过才构建镜像。该次 `build` 状态为 `skipped`，运行产物数为 0，未生成供宿主脚本读取的 `image-<sha>` digest。发布流程在等待 CI 时终止，尚未执行宿主切换步骤。只读校验确认仓库 `scripts/deploy.sh` 与宿主入口的 SHA-256 一致。

## 隔离复现

匿名读取原始 GitHub 作业日志返回 HTTP 403。以下两条文件级诊断来自本机隔离复现。CI 失败步骤从 `github.event.before` 取基线，`origin/main` 的本地 reflog 记录了从 `4d7d1115` 到 `1babd813` 的推送。复现在该版本的临时 Git 副本中运行，使用 Node 22 和锁文件对应的 ESLint 8.57.0。

```sh
# 在 1babd813 的干净副本中，前端依赖就绪后执行
NODE_OPTIONS=--max-old-space-size=480 npm run lint:changed -- --base 4d7d1115
```

```text
src/lib/components/workspace/Schedules.mount-test.ts:217:18  error  Unexpected any. Specify a different type.  (@typescript-eslint/no-explicit-any)
src/lib/components/workspace/Schedules.svelte:304:17  error  '_old' is assigned a value but never used.  (@typescript-eslint/no-unused-vars)
lint:changed: 2 new problem(s) in 9 changed file(s) since 4d7d1115.
```

命令退出 1。增量检查按文件和诊断种类统计新增项，测试中新增的 `(window as any)` 和清理产出缓存时未使用的 `_old` 各触发一项。

## 修复与验证

- `src/lib/components/workspace/Schedules.mount-test.ts` 使用挂载环境已安装的全局 `Event` 创建提交事件。
- `src/lib/components/workspace/Schedules.svelte` 复制缓存后删除目标任务的条目并重新赋值，保留 Svelte 响应式更新，以及面板展开时立即刷新的行为。

| 检查 | 环境 | 修复后结果 |
| --- | --- | --- |
| `npm run lint:changed -- --base 4d7d1115` | 本机隔离副本 | 原发布范围 9 个前端文件，新增诊断 0，退出 0 |
| `npm run lint:changed -- --base 1babd813` | 本机隔离副本 | 修复范围 2 个前端文件，新增诊断 0，退出 0 |
| `npx --no-install vitest run --maxWorkers=1 --minWorkers=1 --config vitest.dom-mount.config.ts src/lib/components/workspace/Schedules.mount-test.ts` | 家里 PC，经 `pc-repo` | 10 项通过，覆盖表单提交、面板开关时缓存失效及旧响应晚到 |
| `git diff --check` | 本机团队工作区 | 通过 |

## 发布交接

修复仅提交到本地团队分支。后续由协作台按授权发布包含 `54966247` 的新提交，核对新 SHA 的 CI、镜像 digest 及上线健康状态。旧运行对应的代码仍会触发上述错误，重跑旧提交无法验证修复。
