---
name: douyin-research
description: 在抖音站内做调研：用 douyin-research 命令搜抖音视频、图文和博主（官方 douyin-open-cli，只读），整理成带链接和数据的报告。用户要找抖音上的作品、博主/达人、热门或爆款内容、某个话题在抖音上的讨论、对标账号时使用；抖音登录过期时也用它发起扫码。不用于发布作品、评论、改资料等写操作（那些走 douyin-open-cli 技能且要用户确认），也不用于抖音以外的网页搜索（用 halo-search / smart-search）。
---

# 抖音调研（douyin-research）

`douyin-research` 是本机对官方 `douyin-open-cli` 搜索的封装：一次只跑一个（文件锁，避免令牌刷新冲突），同样的搜索 30 分钟内直接用缓存，输出一条 JSON。HaloWebUI 的精答 / 讨论台 / 对话里的「抖音」来源、Telegram / QQ 的 `/douyin` 用的都是它。

## 用法

```bash
douyin-research "AI Agent"                                  # 视频 + 图文，各 10 条
douyin-research --kinds video,image-text,users "露营装备" "露营好物"   # 最多 3 个关键词
douyin-research --sort likes --days 7 "Claude"              # 近 7 天、按点赞排
douyin-research --count 20 --pages 2 "咖啡探店"              # 每页最多 20 条，最多 3 页
douyin-research --images --download "咖啡探店"                # 拉取代表性图文原图/封面并下载到本地（默认最多 6 张，WebP 自动转 JPEG）
douyin-research images --download --max-images 6 <作品ID或链接>  # 拉取指定抖音作品的完整图文组图/封面
douyin-research status                                      # 登录是否有效（只读本地）
```

- `--kinds`：`video`、`image-text`、`users`（博主），默认 `video,image-text`。
- `--sort`：`relevance`（默认）/ `likes` / `newest`；`--days`：`0`（不限）/ `1` / `7` / `180`。
- `--images`：批量调用 `video get` 补充图文作品原图（`Images[].UrlList`）和视频封面（`Cover.UrlList`），缓存 10 分钟（CDN 签名有时效）。`--max-images N` 最多 12 张；`--item-ids ID1,ID2` 可同时指定作品 ID 或链接。
- `--download` / `--download-dir DIR`：把图片下载到本地并校验、去重、将 WebP 转为 JPEG（适配 Telegram / QQ）；默认存 `~/.hermes/cache/douyin-research/images/`（2 天后自动清理）。
- 关键词要短（2–8 个字的话题词或名字），不要整句、不要加「抖音」「视频」「返回图片」这类词：抖音站内搜索按关键词匹配。

## 输出

`status`：`ok`（有结果，退出码 0）、`empty`（这次没结果，搜索接口偶尔会空，稍后重试或换词）、`token_expired`（仅 `status` 子命令：本地访问令牌已过期，下次业务命令会自动尝试续期，不必提前扫码）、`auth_required`（确实需要重新扫码授权）、`error`（若 `code` 为 `API_OFFLINE` 表示官方接口已下线或 CLI 已移除对应命令，重新扫码无法解决）。

- `items[]` 按「关键词 × 类型」轮流排列（每个词的第 1 条、再第 2 条……），只看前几条也能覆盖所有关键词；换了 ID 的搬运重复（标题相同）已去掉。统一形状 `{kind, title, author, url, published, duration_s, likes, text, keyword}`，博主多了 `followers`、`verified`、`live`；有封面/头像时附带 `cover`、`cover_urls` 与数字 `item_id`。
- `images[]`（仅带 `--images` / `images` 子命令）：`{item_id, work_kind, image_kind, index, total, title, author, work_url, url_list}`，带 `--download` 时额外含 `local_path`、`content_type`、`size`。需要直接给用户看图时，逐行附 `MEDIA:<local_path>`（或按当前宿主通道发图），同时注明原作品链接。
- `evidence_items[]`：按 `n` 编号，含 `url`、`title`、`content`（标题、作者、发布时间、时长、点赞、内容摘要）；引用写 `[n]` + 链接。
- `full_json`：完整原始结果文件，要细看时用 `read_file` 读。

## 边界说明（图片 vs 视频）

- **支持图片**（图文组图原图、视频封面、博主头像）；**不支持原视频下载**（官方 `douyin-open-cli` 不返回 `.mp4` 流直链，只提供 `iesdouyin.com` 分享链接）。
- 在 Telegram / QQ 里发 `/douyin 图 主题` 或 `/douyin 主题 返回图片`，会自动把拉到的图片发回聊天并在 HaloWebUI 网页保留展示。

## 调研流程

1. 从用户的问题里拆出 1–3 个短关键词，先跑一次默认搜索；要找博主 / 对标账号时加 `users`，问「最近」「热门」时加 `--days 7` 或 `--sort likes`。
2. 结果少或跑偏时换近义词再搜一次，最多再追一轮，别反复刷。
3. 需要抖音以外的背景（新闻、官网、行业数据）时，再用 `halo-search "<用户原问题>"` 补网页资料，抖音结果和网页结果分开标注来源。
4. 写报告：先给结论，再列代表作品 / 博主（标题、作者、发布时间、点赞、链接），最后写观察到的选题、形式和数据规律。数据只来自结果里的字段，不要编造播放量等没有返回的数据。

## 登录过期（auth_required）

1. 运行 `douyin-research login`，输出里有 `qr_image_path`（二维码图片）和 `expires_at`。
2. 把二维码图片发给用户，请他用抖音「扫一扫」扫码确认。
3. 用户扫完后运行 `douyin-research login --complete`，`status` 为 `success` 即登录完成，再重跑刚才的搜索。

在 Telegram / QQ 里发 `/douyin 登录` 也能拿到二维码，扫完会自动完成，不用回复。

## 边界

- 只读：这个命令只搜索。发布、评论、私信、改资料等写操作不在这里做，需要时走 `douyin-open-cli` 技能并先征得用户确认。
- 不要直接调用 `douyin-open-cli search ...` 绕过它（会失去锁和缓存，并发时可能把登录令牌刷坏）。
