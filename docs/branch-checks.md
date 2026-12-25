# 合并前验证，不发布

`Branch checks` 在新建、重新打开或更新 PR 时验证 GitHub 为 PR 生成的合并提交。看 Checks 中的 `frontend` 和 `backend`：摘要里的完整 SHA 是实际被测试的提交，**不是** Docker 镜像版本。源分支有新提交时，旧一轮检查会取消。

也可在 **Actions → Branch checks → Run workflow** 选择要验证的分支。手动运行验证所选 ref 的提交。首次引入时，这个手动入口通常要等工作流进入默认分支后才可见；可先开 PR 测试。仅推送普通功能分支而不开 PR，不会自动开始此工作流。

先由 `scope` 按改动范围决定跑什么（`scripts/ci_scope.py`，摘要里写明判断和测试数）：

| 改动 | 分支检查跑什么 |
| --- | --- |
| 只有文档（`docs/`、`README.md`、`AGENTS.md`、`integrations/**/*.md`） | 都跳过 |
| `src/` | 直接或间接导入了改动文件的单元和挂载测试、读源码的检查、类型基线、改动文件 lint；后端跳过 |
| `integrations/hermes-plugin/` | 插件离线回归、后端里协作台 / Hermes 接口的测试；前端跳过 |
| `backend/open_webui/` 普通模块 | 导入了改动模块的后端单测（函数里的延迟导入只追一层）、`ruff`；前端跳过 |
| 登录、权限、数据库、依赖锁文件、配置、脚本、工作流，或上面没列到的文件 | 完整检查 |

判断出错或比不出改动时一律跑完整检查。手动运行时 `scope` 选 `full` 也是完整检查。想先看某个改动会选中什么：`python3 scripts/ci_scope.py`，或 `python3 scripts/ci_scope.py --files <文件…>`。新增了和登录、权限、数据有关的模块，要加进脚本里的 `SENSITIVE`。

完整检查：前端跑单元、组件挂载、类型基线和改动文件 lint；后端用临时 SQLite 跑单元、静态检查以及可脱离 Hermes 宿主运行的回归。全部使用 GitHub 托管 runner，令牌只允许读取仓库，不使用发布凭据，不构建/推送镜像，不连接生产环境。

进入 `main` 后仍由原有 `Docker Image CI` 跑全部检查并发布镜像，不按范围裁剪；PR 绿灯不能代替那次流程。此改动不自动设为分支保护必选检查。
