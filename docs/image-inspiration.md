# 生图工作台「灵感库」

`/workspace/images` 里「提示词管理」旁边的标签页：看图挑提示词，点一张就把提示词和画幅填进工作台。图和提示词来自
[lukaizj/prompt-gallery](https://github.com/lukaizj/prompt-gallery) 作者精选的那部分，不含从别处导入的 1.9 万条。

那些图和提示词是别人的作品（对方 README 写明是收集来的，商用或再分发前要自己查版权），所以**不放进本仓库和镜像**，由管理员导入到数据卷，
只给登录的账号看。没导入时标签页显示「灵感库还是空的」，生图工作台其余部分不受影响。

## 导入、更新、移除

容器里自带 git 和 Python，不用装东西，也不用重启：

```bash
# 看空间够不够，什么都不改
docker exec halowebui python -m open_webui.utils.image_inspiration_import --check
# 导入（约 4,400 条，占约 250 MB；断了再跑一次会接着下）
docker exec halowebui python -m open_webui.utils.image_inspiration_import
# 以后想要仓库里新加的
docker exec halowebui python -m open_webui.utils.image_inspiration_import --latest
# 不要了：删掉图和数据，标签页回到空的样子
docker exec halowebui python -m open_webui.utils.image_inspiration_import --remove
```

- 默认取**看过图的那一版**（`REVIEWED_COMMIT`）。`--latest` 取最新的，规则一样，但新加的图没有人逐张看过。
- 导入后剩余空间不足 1.5 GB 就不开始：发版要先备份数据库，磁盘不能满（见 `scripts/deploy.sh`）。
- 先写好新库再整体替换；中途失败，原来的灵感库不变。
- 容器连不上 GitHub 时，在宿主机的仓库目录里运行（只用标准库和 git）：
  `python3 backend/open_webui/utils/image_inspiration_import.py --data-dir /var/lib/docker/volumes/open-webui/_data`

对方仓库的内容一律当数据：不检出、不运行里面的任何东西，只按固定路径读 `data/works.json` 和 `images/thumbs/*.webp`，
编号、路径、尺寸、图片格式都检查，标题和提示词去掉控制字符，页面按纯文本显示。

## 哪些不收

家里人的账号也会看到这一页，所以除了作者自己分的「性感写真」，还去掉：

- 「人像写真 / 时尚人像」和「动漫二次元 / 动漫插画」两个小类：名字普通，图几乎都是同一类；
- 标题或提示词里有这类词的（「不要性感」「非色情」这种说法不算）；
- 逐张看缩略图后挑出来的一批（`HELD_BACK_IDS`）；
- 写到未成年人身材的，任何选项都不会收。

`--include-suggestive` 只去掉「性感写真」和最后一条，其余都留。管理员看到漏网的，打开大图点「不再显示」，对所有账号隐藏，
重新导入后仍然有效（`--remove` 会一并清掉）。

## 提示词怎么处理

- `{argument name="发色" default="黑色"}` 换成默认值「黑色」：这是来源网站的填空写法，直接发给模型会画乱。
- 「画风图鉴」只取画面那一段，不带视频提示词；负面提示词单独放。
- 提到参考图、上传照片的标「要参考图」，填进工作台时会提醒先加图。

画幅取最接近的一种（3:4、4:5 归到竖版 2:3；模型自己支持 3:4 就用 3:4），差得太远的长条图用「自动」。
开着「提示词先确认」时，灵感库的提示词原样直接出图，改了字才先增强。

## 存在哪里

数据卷的 `image_inspiration/`：`library.db`（单独的 SQLite，不是 `webui.db`，没有数据库迁移）、`thumbs/`、`hidden.json`。
不进数据库备份和完整备份，丢了重新导入即可。回退到没有这个功能的旧版本时，这个目录没人读，留着或删掉都行。

接口在 `routers/image_studio.py` 的 `/api/v1/image-studio/inspiration…`，读取在 `utils/image_inspiration.py`，
页面是 `InspirationLibrary.svelte`。测试：`test_image_inspiration.py`、`image-inspiration.test.ts`、`Images.inspiration.mount-test.ts`。
