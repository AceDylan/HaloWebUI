// 视频工作台的视觉风格（动画优先：不做纯文字动效，也不做单图干放大）：
// - 4 种动画剧情原创风格（日漫卡通、潮酷漫格、国潮插画、治愈绘本），专为贴近字幕/歌词的叙事动画与分屏 MV 设计；
// - 8 种通用动画/MG 风格，取自 mg-styles-15（MIT，github.com/Vincentwei1021/mg-styles-15）。
//
// 每种风格固定一条制作路线（medium，2026-12-05 美术规范重构）：
// - illustrated 插画分镜：人物、动物和复杂物体全部来自 gpt-image 统一画风分镜，Remotion 只做 2.5D 运镜与克制氛围，
//   绝不手写 SVG 人物或在生成图上叠矢量贴纸（「简笔小人」正是之前视频显土的根因）；
// - graphic 图形动效：Remotion 只画几何、图标、UI、图表与排版，不画有五官四肢的人形。
// fonts 的字族名以技能 video-studio「字体」表为准（服务器与家里电脑已装，fc-list 核验）。
//
// 「自动选择」按需求原话里的题材词挑一种（pickVideoStyle），结果写进需求，增强和制作者看到的是同一种。

export type VideoMedium = 'illustrated' | 'graphic';

export const VIDEO_STYLES = [
	{
		key: 'anime-cartoon',
		label: '日漫卡通',
		en: 'Anime Cel Cartoon',
		sub: '日系插画 · 剧情演绎',
		fits: '剧情故事、情感日常、青春校园、人物解说与卡通 MV',
		marks: '日漫 卡通 动漫 二次元 赛璐璐 剧情',
		words: '日常 青春 校园 职场 成长 自律 内耗 认知 心理 朋友 人物 冒险 夏日 阳光 城市 梦想 恋爱 治愈',
		medium: 'illustrated',
		look: '日系动画背景美术风高清分镜：干净线条、通透暖光、大面积天空留白，一帧只讲一个人物瞬间',
		palette: '主背景 晴空蓝 #7FB8D9（60）、主体 奶油米 #F6EBDD（30）、强调 落日橙 #F28C38（10），暗部 暖靛 #243042',
		motion: '同一张分镜内推近、横移和特写裁切换景别，每 1.5–3 秒一次；前景与背景分层轻视差；光束、微尘或水面微光点到为止；切镜卡在台词重音或节拍上',
		route: 'gpt-image 出日系背景美术风分镜，Remotion 做推近、横移、特写裁切与前后景视差',
		still: '日系动画背景美术风插画，干净线条，通透暖阳逆光，人物与完整场景，大面积天空留白，电影构图',
		check: '人物都来自生成图且全片同一张脸同一套衣服；每个镜头一个焦点；没有手画小人、贴纸或满屏粒子',
		fonts: '标题 得意黑 Smiley Sans，正文 思源黑体 Noto Sans CJK SC',
		vertical: true,
		douyin: true,
		source: 'halo'
	},
	{
		key: 'comic-pop',
		label: '潮酷漫格',
		en: 'Pop Comic Motion',
		sub: '漫画分格 · 反差冲击',
		fits: '避坑对比、认知反转、热点拆解、吐槽盘点与强节奏 MV',
		marks: '漫格 美漫 波普 潮酷 漫画 反差 对比',
		words: '避坑 踩坑 智商税 别买 误区 正确 区别 差距 反转 拆解 盘点 TOP 测评 揭秘 吐槽 搞笑 搞钱 职场 效率 狠话',
		medium: 'illustrated',
		look: '波普漫画插画风：格内是统一画风的生成插画（粗轮廓、少量半调网点），斜切分格只在正反对比时出现，一格一个焦点',
		palette: '主背景 深靛 #161827（60）、主体 纯白 #F5F5F0（30）、强调 电光黄 #FFD60A（10），对比色 漫画红 #FF3B5C 只用于「错」的一格',
		motion: '分格按节拍缓出滑入，不回弹乱晃；镜头在单格内推近到表情或物件特写；正反两格同屏时只让当前讲到的一格高亮，另一格压暗',
		route: '格内画面用 gpt-image 生成，分格边框、留白和网点用 Remotion 代码',
		still: '波普美漫风插画，粗轮廓与少量半调网点，一个夸张但清晰的人物瞬间，单一主体，背景简洁',
		check: '分格干净、格内是生成插画；同屏只有一个高亮焦点；没有速度线、爆炸框和拟声字堆满画面',
		fonts: '标题 抖音美好体 DouyinSans，正文 思源黑体 Noto Sans CJK SC',
		vertical: true,
		douyin: true,
		source: 'halo'
	},
	{
		key: 'guochao',
		label: '国潮插画',
		en: 'Guochao Illustrated Anime',
		sub: '东方美学 · 浓彩插画',
		fits: '历史典故、国风故事、文化揭秘、热血励志与国风 MV',
		marks: '国潮 国风 东方 古风 水墨 敦煌 插画',
		words: '历史 典故 传说 古风 东方 文化 诗词 山海 江湖 朝代 真相 秘密 传奇 英雄 热血 传统 节日 城楼',
		medium: 'illustrated',
		look: '新国潮东方插画高清分镜：宣纸肌理、层叠山水与飞檐楼阁，大块留白如水墨构图，人物以剪影或中远景出现，朱砂只点在焦点上',
		palette: '主背景 黛墨 #1A1E2A（60）、主体 宣纸白 #EFE6D5（30）、强调 朱砂 #D64545（10），辅色 石青 #2F8F83、鎏金 #D9B45A',
		motion: '远山、楼阁、云雾分层视差缓慢推进；镜头从全景推到人物剪影或器物特写；云雾与灯火只做缓慢流动；高潮靠景别反差而不是加特效',
		route: 'gpt-image 出国潮分镜（可另生成云雾/楼阁前景层做视差），Remotion 做推近与缓慢云雾流动',
		still: '新国潮东方插画，宣纸纹理，层叠山水楼阁，大面积留白，朱砂红点睛，电影光影',
		check: '东方意象紧扣字幕或歌词；大面积留白；朱砂只用在焦点；没有金尘粒子铺满全屏',
		fonts: '标题 马善政毛笔楷书 Ma Shan Zheng，正文 霞鹜文楷 LXGW WenKai',
		vertical: true,
		douyin: true,
		source: 'halo'
	},
	{
		key: 'storybook',
		label: '治愈绘本',
		en: 'Storybook Watercolor Anime',
		sub: '水彩绘本 · 暖光氛围',
		fits: '情感治愈、生活感悟、书单影评、晚安故事与抒情 MV',
		marks: '绘本 水彩 治愈 童话 温暖 晚霞 氛围',
		words: '孤独 深夜 独白 感悟 人生 遗憾 爱情 风景 晚霞 电影 温柔 慢生活 写给 释怀 走心 情绪 森林 大海 猫 咖啡 书单 担心 焦虑 害怕 烦恼 压力 想太多 想象 心态 和解 安慰',
		medium: 'illustrated',
		look: '温暖水彩绘本高清分镜：柔和纸纹与冷暖光对比，一个超现实童话意象（如巨影缩成纸偶、纸舟驶出乌云）贯穿全片，画面安静留白',
		palette: '主背景 暖暮蓝 #2A3450（60）、主体 奶油纸 #F7EFDF（30）、强调 琥珀暖阳 #F2A65A（10），辅色 鼠尾草绿 #7A9E8E',
		motion: '镜头像翻开立体绘本：由暗角缓慢推向暖光；同一张画内推近到角色表情或小物件；光晕、微风、薄雾轻轻流动；翻页或光晕作转场',
		route: 'gpt-image 出水彩绘本分镜（白边用 --trim 3.5 裁掉），Remotion 做暗角推向暖光的运镜与轻微光晕',
		still: '温暖水彩绘本插画，细腻纸纹，柔和丁达尔暖光，一个可爱角色与安静的生活场景，大面积留白',
		check: '一个核心意象贯穿；画面温柔安静不拥挤；光影只做轻微流动；角色前后一致',
		fonts: '标题 霞鹜文楷 LXGW WenKai（Medium），正文 霞鹜文楷 LXGW WenKai',
		vertical: true,
		douyin: true,
		source: 'halo'
	},
	{
		key: 'flat',
		label: '扁平动画',
		en: 'Flat Vector MG',
		sub: '几何图形 · 弹性叙事',
		fits: '产品介绍、通用科普、生活指南与轻快动画短片',
		marks: '扁平 矢量 MG',
		words: '产品 介绍 宣传 企业 公司 品牌 服务 功能 教程 指南 步骤 方法 营销 推广 招聘 年报 团队',
		medium: 'graphic',
		look: '纯色色块与几何图标的扁平 MG：无渐变无描边，一屏一个主图形，大量留白，人物只用圆头+圆角矩形的图标化符号',
		palette: '主背景 奶油 #FFF6E9（60）、主体 墨 #1D1B3A（30）、强调 珊瑚 #FF5A4E（10），辅色 群青 #3A3AF0',
		motion: '图形入场缓出带轻微回弹（spring damping ≥14），元素错峰 2–4 帧；转场由一个图形放大或滑过带出；同屏只动一个主体',
		route: 'Remotion + SVG 几何图形与图标，spring 与 Easing.bezier 缓动',
		still: '扁平矢量 MG 画面，纯色色块，一个几何图标主体，大量留白，干净明快',
		check: '无渐变无描边；没有画出来的小人；每屏一个主图形；转场由图形带动',
		fonts: '标题 思源黑体 Noto Sans CJK SC（Black），正文 思源黑体 Noto Sans CJK SC，数字 Inter',
		source: 'mg-styles-15'
	},
	{
		key: 'sticker',
		label: '贴纸科普',
		en: 'Sticker Explainer（回形针式）',
		sub: '白描边贴纸 · 大画布运镜',
		fits: '硬核科普、财经原理、历史脉络与数据拆解',
		marks: '回形针 贴纸 硬核',
		words: '科普 知识 原理 为什么 解读 财经 经济 金融 数据 统计 图表 排名 比较 地图 时间线 年代 百科 元素 多少 算法',
		medium: 'graphic',
		look: '冷静蓝灰底上的信息地图：物件图标加粗白描边成「贴纸」，图示与图表严格对齐，杂志式排版，每个区域只讲一个点',
		palette: '主背景 雾蓝灰 #E9EEF2（60）、主体 石板灰 #3A4654（30）、强调 橙红 #FF5A36（10）',
		motion: '一张大画布一镜到底，镜头缓入缓出地平移缩放到下一个区域；柱子生长、路线描边、贴纸零件拼装演示原理；当前区域之外降低不透明度',
		route: 'Remotion 大画布容器整体 transform 当镜头；SVG 图表与白描边物件图标（物件可用生成图抠成贴纸，不做人物贴纸）',
		still: '白描边物件贴纸与精确图示，冷静蓝灰底，杂志式构图，一个区域一个重点',
		check: '镜头连续不硬切；每个区域一个重点；图表单位与数据清楚；没有人形贴纸堆在画面里',
		fonts: '标题 思源黑体 Noto Sans CJK SC（Black），正文 思源黑体 Noto Sans CJK SC，数字 Inter',
		douyin: true,
		source: 'mg-styles-15'
	},
	{
		key: 'isometric',
		label: '等轴 2.5D',
		en: 'Isometric 2.5D',
		sub: '微缩世界 · 生长搭建',
		fits: '流程拆解、系统架构、城市物流与微缩场景动画',
		marks: '等距 等轴 2.5D 微缩',
		words: '流程 架构 系统 运作 工作原理 物流 快递 工厂 生产 城市 网络 数据中心 机房 服务器 供应链 部署 管道 微服务 云计算 园区',
		medium: 'graphic',
		look: '真等轴投影（无透视灭点）的微缩沙盘：建筑、车辆与管道是几何体块，柔和阴影，粉彩配色，留出干净的地面',
		palette: '主背景 薰衣草 #ECE8FF（60）、主体 白与浅灰体块 #FFFFFF（30）、强调 蜜桃 #FF9F7A（10），辅色 薄荷 #9EE6C9',
		motion: '地砖由中心落下、建筑由底面生长；数据流或车辆沿网格匀称移动（缓入缓出）；镜头整组平移，只高亮正在讲的那一段流程',
		route: 'Remotion + SVG 等轴三面体块，按 y 排层级，沿 2:1 网格运动；人用小圆柱或圆点代表',
		still: '等轴测微缩沙盘，正交视角，粉彩几何体块，柔和阴影，大面积干净地面',
		check: '全片同一投影角度；只高亮当前流程；没有画出来的小人和满屏小动画',
		fonts: '标题 思源黑体 Noto Sans CJK SC（Bold），正文 思源黑体 Noto Sans CJK SC，数字 Inter',
		source: 'mg-styles-15'
	},
	{
		key: 'line',
		label: '一笔线条',
		en: 'Line Art',
		sub: '连续描绘 · 线转面',
		fits: '品牌故事、建筑人文、诗意抒情与高级感动画',
		marks: '线条 一笔 线描 极简',
		words: '建筑 艺术 设计 奢侈 高端 高级 诗 人文 哲学 优雅 标志 logo 品牌故事 珠宝 香水 地产 纪念',
		medium: 'graphic',
		look: '一根细线在负空间里连续勾勒建筑、物件与意象轮廓，上一图形的尾线化成下一场景的起线，大量留白，高潮处线转面点亮一处色彩',
		palette: '主背景 午夜蓝 #0B1320（60）、主体 香槟金线 #E9D7A5（30）、强调 暖白高光 #FFF4DE（10）',
		motion: '线宽恒定 2–4px 圆头，笔尖领跑缓入缓出地绘制；镜头跟随笔尖平移；旧线段淡到约 35%；关键帧线转面',
		route: 'Remotion + SVG path，按路径总长驱动 strokeDashoffset；人物只用一笔侧影轮廓',
		still: '深色底香槟金单线勾勒的建筑与物件，大量留白，极简高级',
		check: '一笔连续；线宽恒定；大量留白；只有一处线转面高潮',
		fonts: '标题 思源宋体 Noto Serif CJK SC，正文 思源宋体 Noto Serif CJK SC，拉丁 Inter',
		source: 'mg-styles-15'
	},
	{
		key: 'handdrawn',
		label: '手绘逐帧',
		en: 'Cel Animation & Line Boil',
		sub: '手绘插画 · 纸纹手作',
		fits: '寓言故事、童趣动画、生活小剧场与温暖手作 MV',
		marks: '手绘 手作 逐帧 涂鸦 蜡笔',
		words: '故事 童话 寓言 成语 神话 儿童 孩子 小朋友 温暖 可爱 亲子 动物 宠物 涂鸦 脑洞 小剧场',
		medium: 'illustrated',
		look: '手绘墨线与蜡笔质感的绘本插画分镜：纸纹底、填色略出边、角色可爱，构图简单留白',
		palette: '主背景 奶油纸 #F6EEDC（60）、主体 墨黑 #2A2622（30）、强调 番茄红 #E4572E（10），辅色 向日葵黄 #F2C14E',
		motion: '同一张手绘分镜里推近与裁切换景别；画面叠极轻的线条呼吸（纸纹轻微抖动，12fps 一拍二节奏）；翻页或纸片滑入作转场',
		route: 'gpt-image 出手绘蜡笔分镜，Remotion 做运镜、一拍二的纸纹抖动与翻页转场',
		still: '手绘墨线蜡笔绘本插画，纸张纹理，填色略出边，一个可爱角色与简单场景，大面积留白',
		check: '手作质感统一；角色前后一致；动作靠运镜与景别，不是代码小人在晃',
		fonts: '标题 站酷快乐体 ZCOOL KuaiLe，正文 霞鹜文楷 LXGW WenKai',
		douyin: true,
		source: 'mg-styles-15'
	},
	{
		key: 'glass',
		label: '弥散玻璃',
		en: 'Aurora & Glassmorphism',
		sub: '极光场景 · 立体玻璃',
		fits: 'AI 与 App 产品、科技演进、未来感短片与电子 MV',
		marks: '玻璃 毛玻璃 极光 弥散',
		words: 'AI 人工智能 大模型 LLM GPT App 应用 软件 发布会 新品 手机 智能 助手 Agent 未来 互联网',
		medium: 'graphic',
		look: '深靛黑底上缓慢流动的极光色斑，前景一张悬浮磨砂玻璃卡片或界面是唯一主体，1px 高光描边，克制高级',
		palette: '主背景 深靛黑 #0B0A1F（60）、主体 磨砂白 rgba(255,255,255,.10) 与紫 #7B5CFF（30）、强调 青 #3FE0E8（10），叠 2–3% 噪点防色带',
		motion: '极光云团沿贝塞尔慢漂；玻璃卡片带轻微视差与 3D 倾斜浮入（缓出）；一次只有一张卡片在焦点，其余后退变暗',
		route: 'Remotion + CSS（blur、backdrop-filter）与 SVG 图标/界面',
		still: '极光弥散渐变背景，一张悬浮磨砂玻璃界面卡片，柔光高光描边，深色高级质感',
		check: '一张卡片一个焦点；无色带；没有满屏光流粒子',
		fonts: '标题 思源黑体 Noto Sans CJK SC（Bold），正文 思源黑体 Noto Sans CJK SC，数字与拉丁 Inter',
		source: 'mg-styles-15'
	},
	{
		key: 'hud',
		label: '科幻 HUD',
		en: 'Cyberpunk HUD / FUI',
		sub: '全息蓝图 · 战术推演',
		fits: '科技数码、网络安全、航天军事、机甲与赛博 MV',
		marks: 'HUD 赛博 科幻 霓虹',
		words: '黑客 安全 攻击 漏洞 游戏 电竞 航天 火箭 卫星 太空 军事 雷达 无人机 芯片 监控 数码 汽车 自动驾驶 机器人',
		medium: 'graphic',
		look: '深青黑底上一个悬浮的全息线框主体（芯片、飞船、地图等），周围只留必要的环形仪表与读数，信息分层清楚，关键时刻才切橙红',
		palette: '主背景 深青黑 #04141A（60）、主体 青 #00E5FF（30）、强调 警示橙 #FF6A00（10）',
		motion: '全息主体线框缓慢旋转或分层拆解；扫描线与锁定框缓入缓出；锁定瞬间才出现一次橙红警示，不整屏闪烁',
		route: 'Remotion + SVG（strokeDashoffset 描线、线框主体、雷达扇区）',
		still: '深色底一个青色全息三维线框主体，少量环形仪表读数，信息分层清楚',
		check: '一个全息主体；读数不堆砌；警示色只出现在锁定瞬间',
		fonts: '标题 思源黑体 Noto Sans CJK SC（Bold），正文与读数 JetBrains Mono',
		source: 'mg-styles-15'
	},
	{
		key: 'hanazi',
		label: '轻漫综艺',
		en: 'Variety Comic Stickers',
		sub: '素材包装 · 克制贴纸',
		fits: 'vlog 素材剪辑、萌宠日常、探店旅行与搞笑短视频',
		marks: '花字 综艺 轻漫',
		words: 'vlog 萌宠 猫 狗 探店 旅行 开箱 段子 记录 聚会 美食',
		medium: 'graphic',
		look: '在原素材上做轻量综艺包装：只在笑点或重点处出现一枚手绘感贴纸或花字，同屏最多两枚，不遮挡主角',
		palette: '素材本色为主（60+30），贴纸强调色 粉 #FF5FA2 或 黄 #FFD23F（10），粗白描边与轻投影',
		motion: '贴纸对准笑点弹出（0→1.1→1.0，缓出），停留约 1 秒后淡出；配合素材推近、变速与卡点转场',
		route: 'Remotion SVG 贴纸叠层 + 素材推拉与卡点转场',
		still: '生活素材画面上一枚可爱手绘贴纸点睛，不遮挡主角',
		check: '每个笑点一枚贴纸，同屏不超过两枚；不遮挡主角；有字幕时不加大花字',
		fonts: '花字 得意黑 Smiley Sans，正文 思源黑体 Noto Sans CJK SC',
		vertical: true,
		source: 'mg-styles-15'
	}
] as const;

/** The two production routes, worded once for every brief (skill video-studio「制作路线」). */
export const VIDEO_MEDIUMS: Record<VideoMedium, { label: string; short: string; rule: string }> = {
	illustrated: {
		label: '插画分镜',
		short: '人物场景用 gpt-image 分镜并分层，做视差与局部动画',
		rule: '插画分镜——人物、动物和复杂物体都来自 gpt-image 统一画风（锚点句与角色设定逐字复用，后续以首张作 --ref）；5–12 张关键分镜，人物用 --cutout 出透明层、背景另出无人板，做 2–3 层视差与局部动画（呼吸、发丝衣角、雨雾光影，换同一角色的表情或姿势图），景别靠推近裁切；不做只缩放平移的幻灯片；禁止手写 SVG 人物和矢量贴纸'
	},
	graphic: {
		label: '图形动效',
		short: '只画几何、图标、图表与排版，不画人形',
		rule: '图形动效——Remotion 只画几何、图标、UI、图表、排版与大画布运镜（spring/贝塞尔缓动）；不画有五官四肢的人形，人用图标化符号，必须出现具象人物的镜头整镜改用生成图，同一镜头不混贴位图与矢量'
	}
};

/** Finish film.py adds (board "film_look"): grain + vignette, grain only, or none. */
export type FilmLook = 'grain-vignette' | 'grain' | 'none';
export type VideoArt = { space: string; film: FilmLook; text: string };

const FILM_LOOK_TEXT: Record<FilmLook, string> = {
	'grain-vignette': 'film_look: true（轻颗粒+暗角）',
	grain: 'film_look: "grain"（只轻颗粒）',
	none: 'film_look: false（不加颗粒暗角）'
};

/** 美术规范 defaults per route; a style overrides what suits it (STYLE_ART). Defaults, not laws:
 * the user's explicit wishes win and the maker may adjust with a reason. */
const MEDIUM_ART: Record<VideoMedium, VideoArt> = {
	illustrated: { space: '25–35%', film: 'grain-vignette', text: '画面不加文字特效，信息交给字幕' },
	graphic: { space: '30–40%', film: 'none', text: '标题与关键数字可做简洁排版动效，每镜至多一处' }
};
const STYLE_ART: Partial<Record<VideoPresetKey, Partial<VideoArt>>> = {
	'comic-pop': { space: '15–25%', film: 'grain', text: '正反对比格可加一个短标签' },
	guochao: { space: '30–40%' },
	storybook: { space: '30–40%' },
	handdrawn: { film: 'grain' },
	line: { space: '35–45%' },
	hud: { space: '20–30%' },
	hanazi: { space: '20–30%', text: '花字是主角：每句一个关键词，同屏一处' }
};
/** Footage, custom and reference styles: no route of their own, so the defaults say how to pick. */
const OPEN_ART: VideoArt = { space: '25–35%', film: 'grain-vignette', text: '文字特效克制，信息交给字幕' };

/** The 美术规范 defaults for a style and recipe (the route decides, the style fine-tunes). */
export const videoArt = (key: VideoStyleKey | 'reference', recipe = ''): VideoArt => {
	const medium = recipe === 'footage' ? null : videoMedium(key, recipe);
	if (!medium) return OPEN_ART;
	const own = VIDEO_STYLES.find((s) => s.key === key);
	return { ...MEDIUM_ART[medium], ...(own?.medium === medium ? STYLE_ART[own.key] : {}) };
};

/** 美术规范 as the maker brief words them: shared rules with this style's defaults filled in. */
export const artRules = (art: VideoArt, open = false): string[] => [
	'一帧一焦点，其余让位（更小更暗更虚）；不为填满画面加箭头、徽章、高光圈、拟声词、满屏粒子',
	`留白 ${art.space}，主体不贴边`,
	'配色 60/30/10（主背景/主体/强调），全片一套 ≤5 色色板，强调色只给当前焦点',
	'同一镜头一种介质（生成图或代码图形，不混贴）；运动缓入缓出，每镜一个主运动，不匀速滑动、不无意义抖动',
	`标题体与正文体各一种；文字动效：${art.text}；字幕默认无黑底条`,
	`成片质感：${open ? '人物故事 film_look: true，科技产品数据 false' : FILM_LOOK_TEXT[art.film]}`,
	'节奏靠文案、卡点切镜和景别反差，不靠堆动效'
];

/** 审美自检: the gate before the full render (skill video-studio「审美自检」). */
export const AESTHETIC_GATE =
	'审美自检：正式渲染前导出 4–6 张原分辨率关键帧和 3–5 秒预览，按技能「审美自检」逐条查（代码人形、堆砌、出色板等），不过就返工，交付写结果';

export type VideoStyle = (typeof VIDEO_STYLES)[number];
export type VideoPresetKey = VideoStyle['key'];
export type VideoStyleKey = 'auto' | 'reference' | 'custom' | VideoPresetKey;
export const VIDEO_STYLE_CUSTOM_MAX = 300;
export const VIDEO_APPEARANCE_MAX = 160;

export const videoSamplePath = (key: VideoPresetKey, extension: 'mp4' | 'jpg') =>
	`/video-presets/v2/${key}.${extension}`;

/** Unknown keys (retired text-only or earlier presets) fall back to 自动选择. */
export const normalizeVideoStyle = (value: unknown): VideoStyleKey =>
	value === 'reference' || value === 'custom' || VIDEO_STYLES.some((s) => s.key === value)
		? (value as VideoStyleKey)
		: 'auto';

const cleanLine = (value: unknown, max: number): string =>
	typeof value === 'string'
		? value
				.replace(/[\u0000-\u001f\u007f]+/g, ' ')
				.replace(/MEDIA:/gi, 'MEDIA：')
				.trim()
				.slice(0, max)
		: '';
export const cleanCustomStyle = (value: unknown) => cleanLine(value, VIDEO_STYLE_CUSTOM_MAX);
export const cleanVideoAppearance = (value: unknown) => cleanLine(value, VIDEO_APPEARANCE_MAX);

/** Latin words match whole (「AI」 is not in 「detail」); Chinese ones anywhere in the text. */
const mentions = (text: string, word: string) =>
	/[a-z0-9]/i.test(word)
		? new RegExp(`(?<![a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`, 'i').test(
				text
			)
		: text.includes(word);

export type VideoStylePick = {
	key: VideoPresetKey | 'reference';
	/** the words in the request that decided it (at most three), none for the fallback */
	words: string[];
};

/** 自动选择: the animation style the request points at. A style's own name counts three times a
 * topic word; 数据/动态图解 leans to 贴纸科普, 素材精剪 to 轻漫综艺, and fallback defaults to
 * 日漫卡通 (when Douyin/animation mode or MV is active) or 扁平动画. */
export const pickVideoStyle = (
	topic: string,
	opts: { recipe?: string; attachments?: { kind: string }[]; douyin?: boolean; kind?: string } = {}
): VideoStylePick => {
	if (opts.recipe !== 'footage' && (opts.attachments ?? []).some((a) => a.kind === 'video'))
		return { key: 'reference', words: [] };
	let best: VideoStylePick = {
		key: opts.douyin || opts.kind === 'mv' || opts.recipe === 'split-jizura' ? 'anime-cartoon' : 'flat',
		words: []
	};
	let bestScore = 0;
	for (const style of VIDEO_STYLES) {
		const marks = style.marks.split(' ').filter((w) => mentions(topic, w));
		const words = style.words.split(' ').filter((w) => mentions(topic, w));
		const score =
			marks.length * 3 +
			words.length +
			(opts.recipe === 'data' && style.key === 'sticker' ? 2 : 0) +
			(opts.recipe === 'footage' && style.key === 'hanazi' ? 1 : 0);
		if (score > bestScore) {
			bestScore = score;
			best = { key: style.key, words: [...marks, ...words].slice(0, 3) };
		}
	}
	return best;
};

const REFERENCE_DIRECTION =
	'跟随参考：制作前读取参考图片或视频，提取场景结构、主体动作、镜头、节奏及外观。合集须按用户指定的片段；未指定则选最贴合主题的一类并说明，不混合全部示例。';

/** Words that make a request about people (a graphic style then says how people are shown). */
const PEOPLE_WORDS =
	'人物 主角 角色 女孩 男孩 女生 男生 小孩 孩子 老人 妈妈 爸爸 父母 朋友 恋爱 爱情 情侣 故事 剧情 情感 心理 内耗 成长 青春 校园 职场 打工人 他 她';

/** The route a brief follows: the style's own, except 绘本动画 (always generated pictures) and
 * 动态图解 (always charts in code). Custom / reference styles have none: the maker decides. */
export const videoMedium = (
	key: VideoStyleKey | 'reference',
	recipe = ''
): VideoMedium | null => {
	if (recipe === 'data') return 'graphic';
	if (recipe === 'story') return 'illustrated';
	return VIDEO_STYLES.find((s) => s.key === key)?.medium ?? null;
};

const mediumLines = (
	medium: VideoMedium | null,
	preset: VideoStyle | undefined,
	opts: { recipe: string; topic: string },
	forMaker: boolean
): string[] => {
	if (opts.recipe === 'footage') return [];
	if (!medium) {
		return [
			forMaker
				? `- 制作路线：按题材二选一并在交付说明写明。人物、故事、情感走${VIDEO_MEDIUMS.illustrated.rule}。科普、数据、产品、流程走${VIDEO_MEDIUMS.graphic.rule}`
				: '- 制作路线：按题材选插画分镜（人物故事）或图形动效（科普数据），同一镜头不混用'
		];
	}
	const lines = [
		forMaker
			? `- 制作路线：${VIDEO_MEDIUMS[medium].rule}`
			: `- 制作路线：${VIDEO_MEDIUMS[medium].label}（${VIDEO_MEDIUMS[medium].short}）`
	];
	if (opts.recipe === 'data' && preset?.medium === 'illustrated')
		lines.push('- 动态图解按图形动效路线画图表，所选插画风格只提供配色和底图');
	else if (medium === 'graphic' && opts.recipe !== 'data') {
		const people = PEOPLE_WORDS.split(' ').some((w) => mentions(opts.topic, w));
		if (people)
			lines.push(
				'- 人物怎么出现：需求涉及人物，但所选风格走图形动效——人物用图标化符号表示；必须出现具象人物的镜头整镜改用统一画风的生成图'
			);
	}
	return lines;
};

/** 美术规范 and 审美自检 as the maker brief words them, with the resolved style's defaults. */
export const artLines = (opts: VideoStyleOptions): string[] => {
	const { key } = resolveStyle(opts);
	const art = videoArt(key, opts.recipe ?? '');
	return [
		'',
		'## 美术规范（本风格默认值，用户明确要求优先，改动写进交付说明）',
		...artRules(art, art === OPEN_ART).map((rule, i) => `${i + 1}. ${rule}`),
		`- ${AESTHETIC_GATE}`
	];
};

export type VideoStyleOptions = {
	style: VideoStyleKey;
	customStyle?: string;
	recipe?: string;
	appearance?: string;
	douyin?: boolean;
	subtitles?: boolean;
	kind?: string;
	/** the request the auto choice reads (the user's own words, before any enhancement) */
	topic?: string;
	attachments?: { kind: string }[];
};

/** The style a brief follows: the user's pick, or what 自动选择 reads from the request. */
const resolveStyle = (opts: VideoStyleOptions) => {
	const pick =
		opts.style === 'auto'
			? pickVideoStyle(opts.topic ?? '', {
					recipe: opts.recipe ?? '',
					attachments: opts.attachments,
					douyin: opts.douyin,
					kind: opts.kind
				})
			: null;
	return { pick, key: pick ? pick.key : opts.style };
};

/** The brief's style lines. *forMaker* adds what only the maker needs (the technical route, the
 * fonts); 提示词增强 gets the rest, within its 1500-character settings budget. */
export const videoStyleLines = (opts: VideoStyleOptions, forMaker = false): string[] => {
	const recipe = opts.recipe ?? '';
	const isMv = opts.kind === 'mv';
	const { pick, key } = resolveStyle(opts);
	const preset = VIDEO_STYLES.find((s) => s.key === key);
	const why = pick
		? pick.key === 'reference'
			? '自动选择 → 附件里有参考视频，'
			: `自动选择 → ${pick.words.length ? `需求提到「${pick.words.join('」「')}」，选` : opts.douyin || isMv || recipe === 'split-jizura' ? '动画叙事默认推荐，选' : '需求没有明显的题材线索，选最通用的'}`
		: '';
	const lines: string[] = [];
	if (preset) {
		lines.push(
			`- 视觉风格：${why}${preset.label}（${preset.en}，适合${preset.fits}）`,
			`- 风格特征：${preset.look}`,
			`- 配色：${preset.palette}`
		);
		if (recipe === 'footage')
			lines.push(
				'- 素材精剪保持原素材主体，只把该风格用于克制的包装：卡点转场、重点标注，每个笑点最多一枚贴纸，不重绘原素材。'
			);
		else if (recipe === 'story')
			lines.push(
				`- 绘本动画：每张分镜用同一风格锚点句「${preset.still}」；画面必须动起来（分层视差、局部动画、推近裁切，叠一层克制的光雾），同构图不超 4 秒就换景别或特写。`
			);
		else {
			lines.push(`- 关键技法：${preset.motion}`);
			if (forMaker)
				lines.push(`- 实现路线：${preset.route}（可换更好的做法，说明理由）`);
		}
		lines.push(`- 验收：${preset.check}`);
		if (forMaker)
			lines.push(
				`- 字体：${preset.fonts}（字族名见技能字体表）`
			);
	} else
		lines.push(
			`- 视觉风格：${why}${
				key === 'reference'
					? REFERENCE_DIRECTION
					: `自定义。${cleanCustomStyle(opts.customStyle) || '根据用户描述确定动画风格。'}`
			}`
		);
	lines.push(...mediumLines(videoMedium(key, recipe), preset, { recipe, topic: opts.topic ?? '' }, forMaker));
	if (cleanVideoAppearance(opts.appearance))
		lines.push(
			`- 配色与外观偏好：${cleanVideoAppearance(opts.appearance)}（只调外观，不替换动画技法）`
		);
	if (!isMv) {
		lines.push(
			opts.subtitles
				? '- 画面与字幕分工：已有底部烧录字幕，画面不再叠文字动效，每幕给一个贴合字幕的清晰焦点（人物瞬间、物件或图形）。'
				: '- 画面原则：不做纯文字动效或单图干放大，每幕用一个贴合内容的清晰画面焦点讲故事；必要短标题融入构图，不喧宾夺主。'
		);
	}
	lines.push(
		isMv
			? '- 风格优先级：用户明确视觉要求优先；所选画风约束动画场景与角色造型，不改变分屏布局、画幅与歌曲设置。'
			: '- 风格优先级：用户明确视觉要求优先；所选风格约束画风与动作，不改变做法、画幅、时长、配音、字幕与配乐设置。',
		recipe === 'footage'
			? '- 参考作品的水印和角色不直接复用。'
			: preset || key === 'custom'
				? '- 参考处理：以所选动画风格为准；附件仅作内容/构图参考，不覆盖风格，不复用水印与原角色。'
				: '- 参考作品的水印和角色不直接复用。'
	);
	return lines;
};
