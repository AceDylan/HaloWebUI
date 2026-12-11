<div align="center">
  <img src="./static/favicon.png" alt="HaloWebUI" width="120" height="120" />
  <h1>HaloWebUI</h1>
  <p><strong>自用的 AI 工作台 · 给自己和家人用</strong></p>
  <p>
    基于 Open WebUI 深度定制：对话、精答、讨论台、生图、视频、协作台都在一个页面里，<br/>
    并接入 Hermes（Telegram / QQ 机器人与各类 runner）。
  </p>
  <p>
    仓库 <a href="https://github.com/AceDylan/HaloWebUI">AceDylan/HaloWebUI</a> ·
    镜像 <a href="https://hub.docker.com/r/dylanha009/halowebui"><code>dylanha009/halowebui</code></a>
  </p>
</div>

> 这是个人与家庭自用的私有部署，不面向公众发布，也不接收外部 issue / PR。线上版本以提交 SHA 为准（设置 → 通用 页头显示，点开即对应提交）。

## ✨ 主要功能

- **对话**：OpenAI 兼容 / Claude / Gemini / Grok 等多家模型统一接入，支持 Hermes 作为模型直接对话（审批、steer、换模型重试）。
- **精答 / 讨论台**：多模型并行回答、主持人汇总；辅助决策模型可帮你挑选。
- **生图 / 视频工作台**：gpt-image 等生图模型、视频剧本与成片流程，作品进图库 / 视频库。
- **协作台**：把任务交给 Hermes Kanban 团队执行，结论可存进笔记库。
- **HaloClaw 消息网关**：网页、Telegram、QQ 共用的默认模型与思考强度。
- **资料库**：助手、提示词、定时任务；笔记、知识库、技能和工具在搜索（Ctrl/⌘ K）里打开。

## 🚀 快速开始

> [!IMPORTANT]
> 必须挂载 `-v open-webui:/app/backend/data` 以持久化数据库与上传文件。

### Docker 运行

```bash
docker run -d -p 3000:8080 \
  --add-host=host.docker.internal:host-gateway \
  -v open-webui:/app/backend/data \
  --name halowebui \
  --restart always \
  dylanha009/halowebui:latest
```

### Docker Compose（默认推荐）

```bash
docker compose up -d
```

启动完成后访问 **http://localhost:3000** ，首次注册的用户自动成为管理员。之后在「设置 → 家庭成员」给家人建账号，并在「设置 → 通用」关掉公开注册。

### 发布与更新

- 不在服务器本机构建（内存不够）：改动推到 `main`，GitHub Actions（`.github/workflows/docker-image.yml`）跑测试并构建镜像，推送 `dylanha009/halowebui:<完整提交 SHA>`、`custom`、`latest` 三个标签。
- CI 通过后在服务器执行 `sh /root/halowebui/deploy.sh <短 SHA>`：按 CI 记录的 digest 拉取、切换前自动快照数据库、失败自动回滚，详见 [AGENTS.md](AGENTS.md)。

### Hermes 联动升级

使用 Hermes 后台任务通知时，在 Hermes 宿主机切到目标发布提交，运行 `bash integrations/hermes-runner/install.sh --check-release`。它只读核对运行中镜像的提交和两个宿主通知脚本，全部一致返回 0。容器名默认是 `halowebui`，可通过 `HALOWEBUI_CONTAINER` 指定。镜像由原部署流程更新，通知脚本有差异时可先用 `--dry-run` 查看，再运行安装脚本同步。[宿主通知脚本说明](integrations/hermes-runner/README.md#安装)

### AGY OAuth（可选）

AGY 前置设计链需要 OAuth 时，只挂载 token 文件，不要挂载整个主机 `.gemini` 目录。通过可选 Compose override 启用：

```bash
HALOWEBUI_AGY_OAUTH_TOKEN_HOST_FILE=/root/.gemini/antigravity-cli/antigravity-oauth-token \
  docker compose -f docker-compose.yaml -f docker-compose.agy-oauth.yaml up -d
```

该 override 将主机文件作为只读 Docker secret 提供到后端的 `/run/secrets/halowebui_agy_oauth_token`。源必须是非空的普通文件（不接受符号链接、目录、FIFO 或设备），且不得超过 16 KiB。后端仅在每次 AGY 运行的隔离临时 `HOME` 中以 `0600` 暂存 token，并在运行结束后清理；无效源会安全回退且不会记录 token 内容。未使用 override 的默认 `docker compose up -d` 保持不变。

### 首屏加载优化

如果后端服务器带宽较低，首屏加载可能会变慢。推荐把浏览器访问入口放在 Nginx 或 CDN 后面，让前端静态资源就近缓存，接口和实时聊天仍然转发到后端服务。

- 保持用户访问地址不变，不需要单独配置前端后端地址。
- `/api`、`/ws`、`/openai`、`/ollama`、`/gemini`、`/anthropic`、`/grok` 等路径继续反向代理到后端。
- `/_app/immutable/` 是带版本指纹的前端构建文件，可以设置一年长缓存。
- `/assets/`、`/wasm/`、`/static/` 可以设置较短缓存，例如一天；`/cache/`、上传文件、接口响应不建议套用长缓存。
- 如果要把前端和后端放到不同域名，需要单独处理跨域、登录态、WebSocket、上传下载等链路，不建议只改一个后端 API 地址。

Nginx 示例：

```nginx
location /_app/immutable/ {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    expires 1y;
    add_header Cache-Control "public, max-age=31536000, immutable" always;
}

location /static/ {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    expires 1d;
    add_header Cache-Control "public, max-age=86400" always;
}

location ~ ^/(assets|wasm)/ {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    expires 1d;
    add_header Cache-Control "public, max-age=86400" always;
}

location /ws {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
}

location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

### MCP stdio 说明

- 镜像内置了 `uv/uvx`、`node/npx` 与 `git`，可直接使用常见的 stdio MCP 预设，也兼容一部分通过 `uvx --from git+...` 安装的 MCP。
- stdio MCP 命令运行在 HaloWebUI 服务端容器内，不是在浏览器或你的本机 shell 里执行。
- 某些自定义 stdio MCP 会通过 Git 源安装（例如 `uvx --from git+https://...`）；这类配置除了 `uv/uvx` 之外还依赖 `git`。
- MCP 配置保存后不会自动验证，需要进入对应配置并手动点击 `验证连接` / `重新验证`。
- `docker exec` 进入容器后能运行某个命令，不代表临时 shell 路径一定适合长期配置为 MCP command；请优先使用镜像内稳定安装路径或服务主进程可见的常规 `PATH`，避免依赖 `fnm_multishells/...` 这类临时路径。
- stdio MCP 本身不会长期常驻占用额外内存；额外内存主要来自实际启动的 MCP 子进程，空闲后会按系统配置自动回收。

<details>
<summary><strong>⚙️ 常用环境变量</strong></summary>

| 变量 | 说明 | 默认值 |
|------|------|--------|
| `OPENAI_API_KEY` | OpenAI 兼容 API 密钥 | — |
| `OPENAI_API_BASE_URL` | OpenAI 兼容 API 地址 | `https://api.openai.com/v1` |
| `REQUESTS_VERIFY` | 后端通过 `requests` 发起 HTTPS 请求时是否校验证书 | `true` |
| `AIOHTTP_CLIENT_SESSION_SSL` | 后端通过 `aiohttp` 发起 HTTPS 请求时是否校验证书 | `true` |
| `ANTHROPIC_API_KEY` | Anthropic Claude API 密钥 | — |
| `GEMINI_API_KEY` | Google Gemini API 密钥 | — |
| `OLLAMA_BASE_URL` | Ollama 服务地址 | `http://host.docker.internal:11434` |
| `WEBUI_SECRET_KEY` | JWT 签名密钥（生产环境必须设置） | 随机生成 |
| `DATABASE_URL` | 数据库连接串（PostgreSQL） | SQLite 本地文件 |
| `REDIS_URL` | Redis 缓存地址 | — |

使用自签证书时，优先把 CA 证书导入容器信任链；只有临时排障时才建议把上面两个开关设为 `false`。

</details>

## 🏗️ 技术架构

```
┌─────────────────────────────────────────────┐
│                  浏览器 / PWA                │
│         Svelte 4 · TypeScript · Tailwind    │
├─────────────────────────────────────────────┤
│               FastAPI 后端                   │
│   AnyRouter · HaloClaw · RAG · Pipeline     │
├──────────┬──────────┬──────────┬────────────┤
│  Claude  │  Gemini  │  OpenAI  │   Ollama   │
│  (原生)  │  (原生)  │ (兼容层) │   (本地)   │
├──────────┴──────────┴──────────┴────────────┤
│  SQLite / PostgreSQL  ·  Redis  ·  向量 DB  │
└─────────────────────────────────────────────┘
```

## 🙏 致谢

HaloWebUI 基于 [Open WebUI](https://github.com/open-webui/open-webui) 深度定制开发。感谢 Open WebUI 社区的卓越贡献。

## 📄 许可证

本项目遵循 [BSD-3-Clause](LICENSE) 许可协议。
