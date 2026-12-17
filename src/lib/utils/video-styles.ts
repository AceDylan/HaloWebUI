// 视频的美术方向（2026-12-06 重构）：页面不再选画风。原来的 12 种固定风格预设、样片和按关键词挑风格的
// 「自动选择」都已退役——画风在剧本定稿后由制作者按技能 video-studio「美术方向」从剧本推导（题材、核心视觉
// 隐喻、情绪起伏、人物与数据、画幅和长度），从技能的参考库 references/art-styles.md 里选、融合或另创一个方向，
// 先做风格小样再批量制作；用户原话里的画风要求和附件参考优先。
//
// 这里只留需求（brief）里共用的措辞：两条制作路线（细则在技能，brief 只给一句）、美术规范、审美自检。路线按场景定：
// - illustrated 插画分镜：人物、动物和复杂物体全部来自 gpt-image 统一画风分镜，Remotion 只做 2.5D 运镜与克制氛围，
//   绝不手写 SVG 人物或在生成图上叠矢量贴纸（「简笔小人」正是之前视频显土的根因）；
// - graphic 图形动效：Remotion 只画几何、图标、UI、图表与排版，不画有五官四肢的人形。

export type VideoMedium = 'illustrated' | 'graphic';

/** The two production routes, worded once for every brief (skill video-studio「制作路线」). */
export const VIDEO_MEDIUMS: Record<VideoMedium, { label: string; short: string }> = {
	illustrated: {
		label: '插画分镜',
		short:
			'人物、动物和复杂物体都来自 gpt-image 统一画风的 5–12 张分镜（锚点句逐字复用、首张作 --ref），人物分层做视差与局部动画（写实、水墨等难抠的整帧运镜），不做只缩放平移的幻灯片，禁止手写 SVG 人物和矢量贴纸'
	},
	graphic: {
		label: '图形动效',
		short: 'Remotion 只画几何、图标、图表与排版，不画人形，必须出现具象人物的镜头整镜改用生成图'
	}
};

/** 美术规范: the shared rules; the numbers come with the art direction the maker picks. */
export const ART_RULES = [
	'一帧一焦点，其余让位（更小更暗更虚）；不为填满画面加箭头、徽章、高光圈、拟声词、满屏粒子',
	'留白按所选方向（人物故事约 25–35%，信息图形约 30–40%，漫格/HUD/花字更紧，水墨/线条更松），主体不贴边',
	'配色 60/30/10（主背景/主体/强调），全片一套 ≤5 色色板，强调色只给当前焦点',
	'同一镜头一种介质（生成图或代码图形，不混贴）；运动缓入缓出，每镜一个主运动，不匀速滑动、不无意义抖动',
	'标题体与正文体各一种（技能字体表，都要有中文字形）；生成图里不写字，标题、标签由 Remotion 叠加；文字动效按方向，信息图形每镜至多一处；字幕默认无黑底条',
	'成片质感按方向：人物故事 film_look: true（或只颗粒），图形信息 false',
	'让文案、运镜、景别和转场服务于所选节奏，不靠堆动效'
];

/** 审美自检: the gate before the full render (skill video-studio「审美自检」). */
export const AESTHETIC_GATE =
	'审美自检：正式渲染前导出 4–6 张原分辨率关键帧和 3–5 秒预览，按技能「审美自检」逐条查（代码人形、堆砌、出色板等），不过就返工，交付写结果';

/** 美术规范 and 审美自检 as the maker brief words them; *compact* names the skill's section instead. */
export const artLines = (compact = false): string[] => [
	'',
	'## 美术规范（数值随所选美术方向，用户明确要求优先，改动写进交付说明）',
	...(compact
		? ['- 按技能 video-studio「美术规范」逐条做（一帧一焦点、留白、60/30/10 配色、一镜一种介质、缓动、生成图里不写字）']
		: ART_RULES.map((rule, i) => `${i + 1}. ${rule}`)),
	`- ${AESTHETIC_GATE}`
];

/** The brief's 美术方向 lines. The maker decides it from the final script (or, for an MV, the song
 * and its lyrics); 提示词增强 only learns that it is left open, so the script describes what is seen
 * and felt instead of locking a rendering style. */
export const artDirectionLines = (
	opts: { forMaker: boolean; mv?: boolean; subtitles?: boolean; sample?: boolean }
): string[] => {
	if (!opts.forMaker)
		return [
			'- 画风：自动（不是已定设置：剧本定稿后由制作者按剧本选；剧本写清每镜看到什么、情绪和光色基调即可，不指定渲染风格；用户原话或修改意见里的画风要求照写）'
		];
	const from = opts.mv
		? '按歌词意象、歌曲情绪和画幅'
		: '剧本定稿后（有「增强后的需求」以它为定稿，否则以「想要的视频」为准；只有一句想法时先写好 board.json 分镜再选）按题材、核心视觉隐喻、情绪起伏、人物与数据、画幅和长度';
	const lines = [
		`- 美术方向：自动——${from}，照技能 video-studio「美术方向」一节选：从 references/art-styles.md 选、融合或另创一个方向（不按固定风格套），写进 STYLE.md，先出角色设定图和一张关键分镜（图形路线出一张关键静帧）做风格小样，合适再批量制作${opts.sample === false ? '（用户选了直接做完：自己把关，不停下等确认）' : ''}；交付说明写选了什么、为什么`,
		`- 制作路线：按场景二选一并写进 STYLE.md（细则见技能「制作路线」，剧本标注的路线可按美术方向调整）。人物、故事、情感走${VIDEO_MEDIUMS.illustrated.label}：${VIDEO_MEDIUMS.illustrated.short}。科普、数据、产品、流程走${VIDEO_MEDIUMS.graphic.label}：${VIDEO_MEDIUMS.graphic.short}；同一镜头不混贴位图与矢量`
	];
	if (!opts.mv)
		lines.push(
			opts.subtitles
				? '- 画面与字幕分工：已有底部烧录字幕，画面不再叠文字动效，每幕给一个贴合字幕的清晰焦点（人物瞬间、物件或图形）。'
				: '- 画面原则：不做纯文字动效或单图干放大，每幕用一个贴合内容的清晰画面焦点讲故事；必要短标题融入构图，不喧宾夺主。'
		);
	lines.push(
		opts.mv
			? '- 画风优先级：用户原话里的画风要求 > 附件参考 > 你的选择；画风只约束动画场景与角色造型，不改变分屏布局、画幅与歌曲设置。'
			: '- 画风优先级：用户原话里的画风要求 > 附件参考 > 你的选择；画风不改变做法、画幅、时长、配音、字幕与配乐设置。',
		'- 参考作品的水印和角色不直接复用。'
	);
	return lines;
};
