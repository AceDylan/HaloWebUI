# 链接工具（`/workspace/links`）

侧栏「链接」，两个标签，两个输入框。不做成一个自动识别的框：阅后即焚的内容不能交给模型。

## 链接要点（`?tab=digest`）

`utils/link_digest.py` + `routers/links.py`（`/api/v1/links/digest`）。任务只在进程内存里，前端轮询；重启会丢，页面会提示重新提交。`/health/busy` 计入 `digests`，部署会等它写完。

| 来源 | 怎么读 |
| --- | --- |
| 公众号 | 直接取页面里的 `#js_content`（通用读取器会截断），不行再用通用读取器 |
| 抖音视频 | 分享页 `_ROUTER_DATA` → 下载无水印视频 → ffmpeg 压小 → Gemini |
| YouTube | 链接以 `fileData` 交给 Gemini，自己不下载 |
| 其他网页 | `smart-search fetch`，和聊天读网页一样 |
| B 站、快手等视频站 | 直接报读不到，请用户粘贴正文或上传视频 |

- 登录页、安全验证页、正文不足 120 字都算读不到，不会让模型凭标题写。
- 看视频用用户 Gemini 连接里的 `gemini-flash`，没有再用 `gemini-chat`；在模型菜单里隐藏了也能用。文字用 `gpt-chat`（同提示词增强）。
- 上传视频上限 95 MB（nginx 是 100 MB）；最多看前 20 分钟；压缩后不超过 14 MB（Gemini 单次请求 20 MB）。ffmpeg 指定了格式，不会把播放列表当视频打开。
- 抖音图文作品暂不支持。

## 阅后即焚（`?tab=burn`，查看页 `/burn/<id>#<密钥>`）

`src/lib/utils/burn-crypto.ts` + `utils/burn_notes.py` + `routers/burn.py`（`/api/v1/burn`）。

- 浏览器用 AES-256-GCM 加密，密钥在 `#` 后面，不会发给服务器。填了口令时，密钥由链接和口令一起推导（PBKDF2，60 万轮）。
- 服务器只在进程内存里放密文，不进数据库、快照和备份。打开一次就删，10 分钟到点由定时器删。重启会提前失效；不支持多进程部署。
- 打开页面只查询还在不在，点「查看」才取走，所以聊天软件的链接预览不会用掉它。
- 链接被截断时先提示，不会用掉内容；看到内容后页面不自动刷新，地址栏里的密钥也会去掉。
