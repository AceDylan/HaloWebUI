# 后台任务费用口径

数据分析的后台任务页由 Hermes `/v1/runners/stats` 提供费用。HaloWebUI 只汇总，不重新定价。
所有金额均为美元 API 折算值，不能视为订阅账单或含中转折扣的实际扣费。

- 上报费用：读取执行器结果。旧 Claude 续跑的会话累计费用减去同会话父任务基线；新版已经记录本次增量，不再重复相减。无法核对基线时显示缺失。
- 模型估算：Hermes `gateway/runner_costs.py` 读取实际记录的模型与用量，再查询 `$HERMES_HOME/runner-prices.json`。不按执行器名称固定单价，也不使用今天的默认模型推测历史模型。
- Codex：从 native rollout 的逐请求用量、模型和时间确定任务归属；对缓存、优先级（记录存在时）和长上下文档位计价。续跑和失败任务不依赖最终 result 文件。
- AGY：保留启动/事件中的模型；历史累计用量减同会话父任务用量。只有总用量、而模型价格存在长上下文档位时，不猜测请求大小。
- Claude 中断：对已写入事件的消息用量按消息 ID 去重；已有 result 费用与其后的消息用量分别处理。已恢复金额标记为部分费用。
- 没有模型、价格、用量或可靠续跑基线时，保留缺失原因，不能当作免费。部分请求可计价时仅汇总已知部分并标明不完整。

价格快照通过只读同步更新，修改后下次查询生效，无需重新编译。Hermes 定时任务「模型价格每日同步」每天 04:00 运行 `runner-prices-daily.sh`，也可以手动执行：

```sh
python3 /root/.hermes/scripts/runner-prices-sync.py
```

唯一的价格来源是本机 llm-gateway 的 `GET /admin/prices/export`：网关已同步的 LiteLLM 格式价目表，叠加了配置文件和管理页为具体型号设的价格，即网关自己计费用的那份。地址和管理密钥取 `HALO_GATEWAY_URL`（默认 `http://127.0.0.1:8081`）与 `HALO_GATEWAY_ADMIN_KEY`（环境变量，否则读 `$HERMES_HOME/.env`），密钥只放在请求头里。只保留同时有输入和输出单价的型号（含缓存读写、1 小时缓存写、长上下文档位和优先档），不展开 `prefix*` 价格；价目表里没有的客户端别名，由 `GET /admin/export` 里的网关别名和渠道 `model_map`（各处指向一致的字面名称）补上映射。任何失败，或新表型号数不到现有快照的一半，都保留原快照并以非零退出；只有价格或别名变化时才重写文件，所以 `updated_at` 是最近一次价格变化的时间。快照不包含凭据；历史用量按当前快照折算，UI 提供更新时间。它不是历史账单价格版本库，也不保证恢复没有上报的请求。

验证使用定向 `runner-stats.test.ts`、`RunnerUsage.mount-test.ts` 及 Hermes `test_runner_costs_local.py`。发布通过 GitHub Actions 镜像构建；6GB 运行主机不进行本地全量构建。

回滚时同时恢复前端镜像及 Hermes `runner_dispatch.py`/`runner_costs.py`；历史任务文件未被改写。运行前备份位于 `/root/.hermes/backups/runner-costs-20261013/`。
