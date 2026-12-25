// The video studio (/workspace/videos): what you want, how it should look and who makes it,
// written as one brief for Hermes or a runner. The page asks only what the user alone knows —
// the request, files and music, frame, an optional pacing override, length, voice, subtitles, who makes it and where
// (2026-12-05). Everything a model judges better from the content is written as 自动 and decided by
// 提示词增强 or the maker: 做法, pace, the opening hook, the choreography, JIZURA, the MV's layout and
// — since 2026-12-06 — the art direction, which the maker picks from the final script (no style
// options on the page any more). Animation-first (never pure kinetic text or a single still
// zooming), made by two routes under one set of art rules (美术规范: one focus, breathing room,
// 60/30/10 colour).

import { artDirectionLines, artLines } from './video-styles';
import { buildVideoAssetLines, type StudioAssetCard } from './studio-assets';

export type VideoSubtitleStyle = 'cinema' | 'box';
export const VIDEO_SUBTITLE_STYLES: { key: VideoSubtitleStyle; label: string }[] = [
	{ key: 'cinema', label: '影视描边' },
	{ key: 'box', label: '黑底条' }
];

export type VideoFrameKey = '16:9' | '9:16' | '1:1';
export type VideoRhythm = 'auto' | 'brisk' | 'calm';
export const VIDEO_RHYTHMS: { key: VideoRhythm; label: string; hint: string }[] = [
	{ key: 'auto', label: '沿用默认', hint: '保持原有制作规则：竖屏按短视频包装，其他画幅按内容选节奏' },
	{ key: 'brisk', label: '短视频快剪', hint: '任何画幅都用快剪节奏：开场钩子、紧凑转场' },
	{ key: 'calm', label: '舒缓', hint: '任何画幅都允许长镜头、慢运镜和自然留白' }
];
type RhythmSelection = { rhythm?: VideoRhythm; frame: VideoFrameKey };
export const usesShortFormPacing = ({ rhythm = 'auto', frame }: RhythmSelection) =>
	rhythm === 'brisk' || (rhythm === 'auto' && frame === '9:16');
/** 配音: 自动 (the maker picks the voice from the content), a male or a female voice, none. */
export type VideoVoice = 'auto' | 'male' | 'female' | '';
/** '' is Hermes itself; the rest are runners, started by the command in front of the brief. */
export type VideoMaker =
	| ''
	| 'codex'
	| 'reclaude'
	| 'cchclaude'
	| 'officlaude'
	| 'anyclaude'
	| 'agy'
	| 'offiagy';
/** With background music: the video as long as the music, or the music cut to the chosen length. */
export type VideoMusicFit = 'full' | 'trim';
/** Where the rendering runs: the home PC (RTX 3070; back to the server by itself when the PC is
 * off — the skill's `pc-video`), or the server. Pictures, narration and the chat stay on the server. */
export type VideoPlace = 'pc' | 'server';

export const VIDEO_FRAMES: { key: VideoFrameKey; label: string; size: string }[] = [
	{ key: '9:16', label: '竖屏', size: '1080×1920' },
	{ key: '16:9', label: '横屏', size: '1920×1080' },
	{ key: '1:1', label: '方形', size: '1080×1080' }
];

export const VIDEO_LENGTHS = [15, 30, 45, 60, 90, 180];

export const VIDEO_VOICES: { key: VideoVoice; label: string }[] = [
	{ key: 'auto', label: '自动' },
	{ key: 'male', label: '男声' },
	{ key: 'female', label: '女声' },
	{ key: '', label: '不配音' }
];
/** board.json keeps the edge-tts names; film.py speaks them with Gemini TTS (male Charon,
 * female Kore) and falls back to CosyVoice (alex / claire) then edge-tts for the whole film
 * (skill video-studio「Tools」, 2026-12-08). */
const VOICE_TEXT: Record<Exclude<VideoVoice, ''>, string> = {
	auto: '按内容选男声（board.json 写 zh-CN-YunxiNeural）或女声（zh-CN-XiaoxiaoNeural），film.py 优先用 Gemini TTS 合成，失败依次回退 CosyVoice 与 edge-tts',
	male: '男声（board.json 写 zh-CN-YunxiNeural，film.py 优先用 Gemini Charon，失败依次回退 CosyVoice alex 与 edge-tts）',
	female: '女声（board.json 写 zh-CN-XiaoxiaoNeural，film.py 优先用 Gemini Kore，失败依次回退 CosyVoice claire 与 edge-tts）'
};
/** Voices remembered before 2026-12-05 were edge-tts names: they keep their gender. */
const LEGACY_VOICES: Record<string, VideoVoice> = {
	'zh-CN-YunxiNeural': 'male',
	'zh-CN-YunyangNeural': 'male',
	'zh-CN-XiaoxiaoNeural': 'female',
	'zh-CN-XiaoyiNeural': 'female'
};

export const VIDEO_MAKERS: { key: VideoMaker; label: string; sub: string }[] = [
	{ key: '', label: 'Hermes', sub: '直接做' },
	{ key: 'codex', label: 'codex', sub: 'OpenAI Codex' },
	{ key: 'reclaude', label: 'reclaude', sub: 'Claude · 拼车' },
	{ key: 'cchclaude', label: 'cchclaude', sub: 'Claude · 自有中转' },
	{ key: 'officlaude', label: '官方 Claude', sub: 'Claude · 官网订阅' },
	{ key: 'anyclaude', label: 'anyclaude', sub: 'Claude · 免费较慢' },
	{ key: 'agy', label: 'agy', sub: 'Gemini · 快' },
	{ key: 'offiagy', label: 'offiagy', sub: 'AGY · Google 官方登录' }
];

/** 两类视频: an ordinary animated video, or an MP3 made into an animated MV. */
export type VideoKind = 'normal' | 'mv';
export const VIDEO_KINDS: { key: VideoKind; label: string; sub: string }[] = [
	{ key: 'normal', label: '普通视频', sub: '动画短片、科普、剧情、素材精剪…' },
	{ key: 'mv', label: 'MP3 做 MV', sub: '给一首歌或一段诗词朗诵做动画' }
];
/** What an MV is made from (2026-12-17): a song, or a poem read (or chanted) aloud. */
export type MvContent = 'song' | 'poem';
export const MV_CONTENTS: { key: MvContent; label: string }[] = [
	{ key: 'song', label: '歌曲' },
	{ key: 'poem', label: '诗词' }
];

/** Lyrics pasted for an MV (a whole song's lines, LRC times included). */
export const MV_LYRICS_MAX = 4000;

/** 发布标准: every video is animation-first and made to be published — never pure text motion,
 * never simplistic stills, holding people from frame 0 to the end. */
const coverLine = (place: VideoPlace) => place === 'server'
		? '- 封面：交付前按技能 video-studio「封面」一节运行 scripts/cover.py all，依据首帧画好与本片画风一致的封面并放进视频第 0 帧'
		: '- 封面：交付前按技能 video-studio「封面」一节，依据首帧画好与本片画风一致的封面并放进视频第 0 帧（pc-video deliver 会自动做；改在服务器做时运行 scripts/cover.py all，技能「生成位置」说明怎样再同步到电脑）';

export const publishLines = (place: VideoPlace, compact = false, calm = false) => calm ? [
	'',
	'## 发布标准（舒缓）',
	'- 从一个明确、缓慢变化的画面起笔，允许呼吸与停留；镜头和声音随主题自然过渡、收束，不以切镜频率、互动引导或台词密度验收。技能中默认的快节奏与此设置冲突时以本次舒缓为准；画质、可读性、封面和交付规范照常。',
	coverLine(place)
] : compact ? [
	'',
	'## 发布标准（默认要求，每个视频都要做到）',
	'- 按技能 video-studio「发布标准」逐条做到：动画优先、不做纯文字动效或单图干放大、0.5 秒内钩人、旁白写足、快节奏变景别、高潮与利落收尾；交付前按技能「封面」把封面放进视频第 0 帧'
] : [
	'',
	'## 发布标准（默认要求，每个视频都要做到）',
	'- 拒绝纯文字动效与简陋画面：无论普通视频还是 MV，画面都要贴近字幕或歌词意境并持续有运动，绝不做纯黑底飞大字或单图干放大',
	'- 动画导演级创意与转场：用一个只有动画才演得出的核心视觉隐喻、尺度反差与冷暖光影外化主题，严禁平淡写实流水账；幕间优先使用匹配剪辑（Match Cut）、图形变形（Morph）、前景遮挡擦除或穿门/穿镜转场，少用生硬硬切',
	'- 零前奏 0.5 秒钩人：第 0.5 秒内画面同步进入动态（绝不做黑场、静止片名卡或 3–10 秒纯空等）',
	'- 快节奏饱满推进（拒绝慢拖与注水）：除非按题材改用舒缓节奏，否则按时长把旁白与内容写足，任何画面静止不超过 1.5 秒、同一构图停留不超过 3 秒（舒缓模式不超过 4 秒），严禁 >1.5 秒冷场空白或机械均分等长镜头',
	'- 动画要贴内容与景别跳跃：每 1.5–3 秒通过特写/中景/全景切换、双世界反差或物件运转推进叙事，每 10–15 秒给一个小反转或新场景，中段（35–45%）埋防划走微悬念',
	'- 高潮与利落收尾：节奏紧咬音乐鼓点或旁白，约 60–75% 处放最有冲击力的动画反转高潮；结尾 2–3 秒内回扣开场意象并收在一个仍有微动的完整构图上（带一句自然评论/收藏引导，戛然而止不拖泥带水）',
	coverLine(place)
];

/** 做法, decided from the content (提示词增强 or the maker) and named in the delivery. */
const recipeLine = (forMaker: boolean) =>
	forMaker
		? '- 做法：自动——按技能「Recipes」选一种并在交付说明写明：剧情动画（默认）、绘本动画、动态图解（原理与数据）、素材精剪（要剪进成片的视频）、分屏混搭（强节奏短片）'
		: '- 做法：自动（剧情动画、绘本动画、动态图解、素材精剪或分屏混搭，按内容选）';

/** Explicit rhythm applies to every frame; auto retains the previous content/portrait defaults. */
export const paceLines = (forMaker = false, douyin = false, rhythm: VideoRhythm = 'auto'): string[] => {
	// This settings label also selects the matching writer/reviewer policy in studio_prep.py.
	if (rhythm === 'calm') return ['- 节奏密度：舒缓（已指定）。用长镜头、慢运镜和有意的留白，按情绪而非固定秒数换景；不按画幅改变节奏。'];
	if (rhythm === 'brisk') return ['- 节奏密度：短视频快剪（已指定）。以紧凑的镜头和清晰的开场推动内容，所有画幅执行相同节奏。'];
	return forMaker
		? [
				`- 节奏密度（自动，默认快节奏 · 爆款高密）：${douyin ? '' : '① 零前奏空等：0.3–0.8 秒内第一句钩子台词与动态画面同步爆发，严禁 3–10 秒无台词空开场；'}② 旁白写足不注水：配音密度约 3.8–4.8 字/秒（30秒约120–145字、60秒约230–280字、2分40秒约580–720字），语速 "+0%"（最多 "+5%"，Gemini TTS / CosyVoice 本身约 5 字/秒，再提速会变平），每个场景的 say 写成以。？！结尾的完整句，film.py 启用 "tight": true（保留句间自然停顿、不额外加空白），句间停顿 ≤ 0.4 秒、全片严禁 >1.5 秒无声空白段；${douyin ? '' : '③ 每 1.5–3 秒切换景别，每 10–15 秒一个小案例/小反转，中段（35–45%）埋防划走微悬念；'}只有题材明显是抒情、治愈或睡前时才改舒缓（3–5 秒运镜、语速 "+0%"、允许 1.5–2.5 秒留白），并写明`
			]
		: ['- 节奏密度：自动（默认快节奏：0.5s开声、1.5–3s换景、约4字/秒无>1.5s空白；抒情治愈题材可舒缓）'];
};

/** Choreography: the director picks the device that fits the subject. */
export const creativeLines = (forMaker = false): string[] =>
	forMaker
		? [
				'- 动画编排（智能导演）：按题材选一种主手法贯穿全片——视觉隐喻、反差双世界、多幕共鸣或一镜变形；景别在特写、中景与全景间拉开反差，高潮给一个强轮廓大光影的标志性镜头；严禁把琐碎日常平摊成等长流水账'
			]
		: ['- 动画编排：自动（视觉隐喻、反差双世界、多幕共鸣或一镜变形，按题材选）'];

/** 抖音爆款规格 for a selected short-form edit (also the legacy automatic portrait default): the hook is chosen from the content;
 * burned-in subtitles keep on-screen text minimal. */
export const douyinLines = (
	opts: Pick<VideoBriefOptions, 'frame' | 'subtitles' | 'rhythm'>,
	forMaker = false
): string[] => {
	if (!usesShortFormPacing(opts)) return opts.frame === '9:16' ? ['- 竖屏安全区：主体、字幕避开右侧按钮和底部操作栏。'] : [];
	const portrait = opts.frame === '9:16';
	if (!forMaker) {
		return [
			`- 抖音爆款优化：${opts.rhythm === 'brisk' ? '用户选短视频快剪' : '竖屏自动开启'}（0–3秒双钩子按题材自动选；1.5–3秒快切、旁白饱满；中段防流失悬念；${portrait ? '9:16 安全区；' : ''}${opts.subtitles ? '已有字幕不堆文字动效；' : '动画为主短标题克制；'}拟 6–10 字动画封面标题）`
		];
	}
	return [
		'',
		'## 抖音爆款规格（快节奏高密动画叙事，按高完播、高收藏与高复播标准执行）',
		'- 黄金 3 秒双钩子（按题材自动选：反差反转、情景代入、高能前置或视觉清单）：0.5 秒内画面与第一句钩子台词同步砸出（好奇缺口、反常识反转或高能冲突）；严禁“大家好/今天聊聊”式慢热开场、纯黑底大字卡或 3–10 秒纯音乐空前奏',
		'- 快切与信息饱满：旁白短句口语化（每句 ≤ 14 字，语速轻快不拖音），每 1.5–3 秒必有一次画面演进与景别跳跃（特写↔中景↔全景或切到下一个画面），每 10–15 秒给一个小案例/小反转；中段（35–45%）埋一句防划走微悬念（如“但最扎心的还不是这个…”），约 60–75% 处引爆最强视觉反转高潮',
		...(opts.subtitles
			? [
					'- 有字幕不凸显文字动效：视频已开启底部烧录字幕，画面不再叠满屏弹跳大字、花字或繁复文字动效；视觉焦点留给贴合字幕的一个清晰画面主体，仅在章节转场或关键数据时点缀极简标签'
				]
			: [
					'- 无字幕轻排版：未开烧录字幕时，仅把极少量关键短句克制融入动画构图，画面主体仍必须是生动动画场景，绝不退化成纯文字视频'
				]),
		...(portrait ? ['- 抖音 9:16 安全区（硬规范）：顶部留 12%（状态/搜索栏）、右侧留 14%（点赞/评论/收藏/转发按钮列）、底部留 22%（作者名/标题/进度条）；动画主角焦点与字幕严格放在安全区内（X: 6%–84%，Y: 14%–76%），字幕清晰易读不挡角色表情'] : []),
		'- 闭环收尾与高点击封面：结尾 2–3 秒用一组回扣开场意象的动画画面利落收束（鼓励首尾呼应提升复播，配一句自然评论/收藏提问，不做丑陋文字墙）；第 0 帧封面延用本片动画画风，构图集中、配 6–10 字高反差短标题'
	];
};

export const VIDEO_PLACES: { key: VideoPlace; label: string; sub: string }[] = [
	{ key: 'pc', label: '家里电脑', sub: 'RTX 3070 · 支持 JIZURA · 存 D 盘' },
	{ key: 'server', label: '服务器', sub: '一直在线 · 渲染较慢' }
];

export const VIDEO_SKILL_PATH = '/root/.hermes/skills/creative/video-studio/SKILL.md';
export const VIDEO_FILM_SCRIPT = '/root/.hermes/skills/creative/video-studio/scripts/film.py';

/** The longest music a video follows (「跟随音乐」, e.g. an MP3 made into an MP4). An hour still fits
 * HaloWebUI's 500 MB limit for a delivered video at 720p; longer music is cut to the chosen length. */
export const MUSIC_MAX_SECONDS = 60 * 60;
/** nginx in front of HaloWebUI takes uploads up to 100 MB (an hour of MP3 at ~200 kbps). */
export const MUSIC_MAX_BYTES = 100 * 1024 * 1024;
/** Beyond this a video following its music gets the long-video guidance (light pictures, 720p, ≤ 500 MB). */
export const LONG_VIDEO_SECONDS = 10 * 60;
/** HaloWebUI fetches a delivered file of at most 500 MB (utils/hermes_media.py MEDIA_FETCH_MAX_BYTES). */
const DELIVERY_MAX_MB = 500;
/** The audio the workbench takes (music, a song, a poem read aloud), by extension and the MIME
 * types browsers give it ('' when they give none). */
export type MusicFormat = 'mp3' | 'm4a' | 'wav';
const MUSIC_TYPES: Record<MusicFormat, string[]> = {
	mp3: ['', 'audio/mpeg', 'audio/mp3', 'audio/mpeg3', 'audio/x-mpeg-3', 'audio/x-mp3'],
	m4a: ['', 'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac', 'audio/mp4a-latm'],
	wav: ['', 'audio/wav', 'audio/x-wav', 'audio/vnd.wave', 'audio/wave']
};
/** The file picker's accept list. */
export const MUSIC_ACCEPT = '.mp3,.m4a,.wav,audio/mpeg,audio/mp4,audio/x-m4a,audio/m4a,audio/wav,audio/x-wav,audio/vnd.wave';
/** How many first bytes musicFileProblem needs to tell the formats apart (RIFF…WAVE). */
export const MUSIC_HEAD_BYTES = 12;
export const musicFormat = (name: string): MusicFormat | null => {
	const ext = /\.(mp3|m4a|wav)$/i.exec(name || '')?.[1]?.toLowerCase();
	return (ext as MusicFormat | undefined) ?? null;
};

/** The background music the brief names: its file name and length (null: not known yet). */
export type VideoMusic = { name: string; seconds: number | null };

/** What 提示词增强 brought (utils/studio-prep.ts): the request as the user wrote it, the key facts
 * from the web or the 精答 / 讨论 it asked first, and where they come from. */
export type VideoPrep = {
	original: string;
	/** The draft predates the current settings; only its content remains useful. */
	stale?: boolean;
	notes: string;
	sources: { title: string; url: string }[];
	run?: { label: string; href: string } | null;
};

export type VideoBriefOptions = {
	idea: string;
	frame: VideoFrameKey;
	rhythm?: VideoRhythm;
	seconds: number;
	voice: VideoVoice;
	subtitles: boolean;
	/** cinema (default): outline + soft shadow, no box; box: the earlier translucent black box. */
	subtitleStyle?: VideoSubtitleStyle;
	maker: VideoMaker;
	musicFit: VideoMusicFit;
	place: VideoPlace;
	attachments?: { name: string; kind: 'image' | 'video' | 'audio' | 'file' }[];
	assetCards?: StudioAssetCard[];
	music?: VideoMusic | null;
	prep?: VideoPrep | null;
	/** This submission intentionally uses the script as written, without a writer pass. */
	scriptSource?: 'original';
	/** 提示词增强 still going on the server: the chat's Hermes turn waits for it and puts its result
	 * in place of this line (backend utils/studio_prep.py PREP_MARK). */
	prepJob?: string | null;
	/** 普通视频 (default) or MP3 做 MV. */
	kind?: VideoKind;
	/** MP3 做 MV: the lyrics (or the poem) the user pasted ('' = none: they are transcribed). */
	lyrics?: string;
	/** MP3 做 MV: a song (default) or a poem read aloud. */
	mvContent?: MvContent;
	/** 画面小样 (default on): the maker shows its character art and key frames and waits for the
	 * user's go-ahead before the batch (skill video-studio「画面小样」); off: it makes the whole video. */
	sample?: boolean;
};

export type VideoSettings = Omit<
	VideoBriefOptions,
	'idea' | 'attachments' | 'music' | 'prep' | 'prepJob' | 'lyrics' | 'scriptSource'
>;

/** The brief's line for an enhancement still going (backend utils/studio_prep.py PREP_MARK). */
export const prepMarkLine = (id: string) => `（制作前准备：HaloWebUI 正在增强需求，编号 ${id}）`;

export const DEFAULT_VIDEO_SETTINGS: VideoSettings = {
	frame: '9:16',
	rhythm: 'auto',
	seconds: 30,
	voice: 'auto',
	subtitles: true,
	subtitleStyle: 'cinema',
	maker: '',
	musicFit: 'full',
	place: 'pc',
	kind: 'normal',
	mvContent: 'song',
	sample: true
};

const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
	allowed.includes(value as T) ? (value as T) : fallback;

/** Version of the remembered choices. 3 (2026-12-05): only what the page still asks is kept; the
 * choices the model now makes (做法, pace, hook, choreography, JIZURA, MV layout) are dropped.
 * 4 (2026-12-06): the art style, custom style and appearance went too (the maker picks the look). */
export const VIDEO_SETTINGS_VERSION = 4;

/** The choices as remembered (localStorage), with their version. */
export const serializeVideoSettings = (settings: VideoSettings): string =>
	JSON.stringify({ ...settings, v: VIDEO_SETTINGS_VERSION });

/** The choices remembered between visits (localStorage), whatever shape they were stored in:
 * unknown or retired fields are dropped, an edge-tts voice name becomes its gender. */
export const normalizeVideoSettings = (value: unknown): VideoSettings => {
	const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
	const seconds = Number(raw.seconds);
	const voice = typeof raw.voice === 'string' ? raw.voice : null;
	return {
		rhythm: pick(raw.rhythm, VIDEO_RHYTHMS.map((r) => r.key), 'auto'),
		frame: pick(
			raw.frame,
			VIDEO_FRAMES.map((f) => f.key),
			DEFAULT_VIDEO_SETTINGS.frame
		),
		seconds:
			Number.isFinite(seconds) && seconds >= 5 && seconds <= 600
				? Math.round(seconds)
				: DEFAULT_VIDEO_SETTINGS.seconds,
		voice:
			voice !== null && VIDEO_VOICES.some((v) => v.key === voice)
				? (voice as VideoVoice)
				: (LEGACY_VOICES[voice ?? ''] ?? DEFAULT_VIDEO_SETTINGS.voice),
		subtitles:
			typeof raw.subtitles === 'boolean' ? raw.subtitles : DEFAULT_VIDEO_SETTINGS.subtitles,
		subtitleStyle: pick(
			raw.subtitleStyle,
			VIDEO_SUBTITLE_STYLES.map((s) => s.key),
			'cinema'
		),
		maker: pick(
			raw.maker,
			VIDEO_MAKERS.map((m) => m.key),
			DEFAULT_VIDEO_SETTINGS.maker
		),
		musicFit: pick(raw.musicFit, ['full', 'trim'] as const, DEFAULT_VIDEO_SETTINGS.musicFit),
		place: pick(
			raw.place,
			VIDEO_PLACES.map((p) => p.key),
			DEFAULT_VIDEO_SETTINGS.place
		),
		kind: pick(
			raw.kind,
			VIDEO_KINDS.map((k) => k.key),
			'normal'
		),
		// added 2026-12-17 without a new version: choices remembered before them show the samples
		// and make an MV of a song
		mvContent: pick(raw.mvContent, MV_CONTENTS.map((c) => c.key), 'song'),
		sample: typeof raw.sample === 'boolean' ? raw.sample : true
	};
};

/** Why *file* cannot be the music (or the song, the poem read aloud; '' when it can): an MP3,
 * M4A or WAV by name and type, not empty, not over 100 MB. Its first bytes (*head*, when read)
 * must look like that format too. */
export const musicFileProblem = (
	file: { name: string; type: string; size: number },
	head?: Uint8Array
): string => {
	const format = musicFormat(file.name);
	if (!format || !MUSIC_TYPES[format].includes((file.type || '').toLowerCase())) {
		return '音频只支持 MP3、M4A、WAV 文件';
	}
	const label = format.toUpperCase();
	if (!file.size) return `这个 ${label} 是空的`;
	if (file.size > MUSIC_MAX_BYTES) return `音频不能超过 ${MUSIC_MAX_BYTES / 1024 / 1024} MB`;
	if (head && !audioHeadFits(format, head)) return `文件内容不是 ${label}`;
	return '';
};

const ascii = (head: Uint8Array, from: number, text: string) =>
	head.length >= from + text.length && [...text].every((c, i) => head[from + i] === c.charCodeAt(0));

/** The first bytes fit the format: MP3 an ID3 tag or a frame sync (checked from 3 bytes on, as
 * before), M4A an ISO box `ftyp`, WAV `RIFF`…`WAVE`. An empty head (not read) passes. */
export const audioHeadFits = (format: MusicFormat, head: Uint8Array): boolean => {
	if (format === 'mp3') return head.length < 3 || isMp3Head(head);
	if (!head.length) return true;
	return format === 'm4a' ? ascii(head, 4, 'ftyp') : ascii(head, 0, 'RIFF') && ascii(head, 8, 'WAVE');
};

/** The brief's line for audio that is not an MP3: the tools that read only MP3 (JIZURA and the
 * like) get a converted copy, the video keeps the original sound. */
const audioCopyLines = (name: string | undefined, jizura = true): string[] => {
	const format = musicFormat(name ?? '');
	return format && format !== 'mp3'
		? [`- 音频格式：原文件是 ${format.toUpperCase()}，先用 ffmpeg 转一份 mp3 副本给${jizura ? ' JIZURA 等' : ''}只认 mp3 的工具用；成片的声音仍取原文件`]
		: [];
};

/** An ID3 tag or an MPEG audio frame (11 sync bits) at the start. */
export const isMp3Head = (head: Uint8Array): boolean =>
	(head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) ||
	(head[0] === 0xff && (head[1] & 0xe0) === 0xe0);

/** m:ss for a music length, as an audio player shows it (whole seconds, rounded down). */
export const clockLabel = (seconds: number) => {
	const s = Math.max(0, Math.floor(seconds));
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** A file name as plain text inside one line of the brief: it cannot add lines or headings, nor
 * a `MEDIA:` tag that an echoing reply would hand over as a file. */
const plainName = (name: string) =>
	(name || '')
		.replace(/[\u0000-\u001f\u007f]+/g, ' ')
		.replace(/\s+/g, ' ')
		.replace(/MEDIA:/gi, 'MEDIA：')
		.trim()
		.slice(0, 120) || '未命名';

const ATTACHMENT_KIND: Record<string, string> = {
	image: '图片',
	video: '视频',
	audio: '音频',
	file: '文件'
};

export const attachmentKind = (type: string, name = ''): 'image' | 'video' | 'audio' | 'file' => {
	const t = (type || '').toLowerCase();
	if (t.startsWith('image/')) return 'image';
	if (t.startsWith('video/') || /\.(mp4|m4v|mov|webm|mkv)$/i.test(name)) return 'video';
	if (t.startsWith('audio/') || /\.(mp3|m4a|wav|ogg|opus|flac|aac)$/i.test(name)) return 'audio';
	return 'file';
};

const lengthLabel = (seconds: number) =>
	seconds >= 60 && seconds % 60 === 0 ? `${seconds / 60} 分钟` : `${seconds} 秒`;

/** The video follows the music's length: chosen, and the music not longer than a video can be. */
export const musicSetsLength = (music: VideoMusic | null | undefined, fit: VideoMusicFit) =>
	!!music && fit === 'full' && (music.seconds == null || music.seconds <= MUSIC_MAX_SECONDS);

const attachmentCounts = (attachments: NonNullable<VideoBriefOptions['attachments']>) =>
	Object.entries(
		attachments.reduce<Record<string, number>>(
			(acc, a) => ({ ...acc, [a.kind]: (acc[a.kind] ?? 0) + 1 }),
			{}
		)
	)
		.map(([kind, n]) => `${n} 个${ATTACHMENT_KIND[kind] ?? '文件'}`)
		.join('、');

/** How the two halves of a split screen become one design (skill video-studio 「歌曲 MV」). */
export const SPLIT_UNITY =
	'- 分屏统一：两半同一套 60/30/10 色板（先定 JIZURA 样式，再让动画半屏取它的主色，或按动画色板选最接近的 JIZURA 样式）、同一标题字体气质；分割处用等宽留白或一条静态细线，不用随节拍闪动的分割条；两半不同时抢焦点（一半承担主体时另一半降低对比）；抒情歌的 JIZURA 半屏选安静样式（paper / mint / ballad）';

/** PC JIZURA on an ordinary video: off unless 分屏混搭 is chosen or the user asks for it (the skill's
 * 「Recipes」 and 「PC JIZURA 引擎参考」 say how, the split rules under 「歌曲 MV」 keep both halves one design). */
const jizuraLines = (place: VideoPlace, forMaker = false): string[] => [
	forMaker
		? `- PC JIZURA 动效：默认不用；选分屏混搭或用户要求时才用（${
				place === 'server' ? '服务器上改用 Remotion 做同等动效' : 'pc-video jizura，不在线改用 Remotion'
			}；分屏按技能「歌曲 MV」的分屏规则统一色板），点缀单次 ≤ 1.5 秒`
		: '- PC JIZURA 动效：自动（默认不用；分屏混搭或用户要求时才用，同一色板）'
];

const voiceLine = (voice: VideoVoice, forMaker: boolean) =>
	!voice
		? '- 配音：不要配音'
		: `- 配音：中文配音，${forMaker ? VOICE_TEXT[voice] : voice === 'auto' ? '自动（按内容选男/女声）' : voice === 'male' ? '男声' : '女声'}`;

/** The settings as the brief words them (做法, 画幅, 时长, 配音, 字幕 and the automatic choices). */
const requirementLines = (opts: Omit<VideoBriefOptions, 'idea'>, forMaker = false) => {
	const frame = VIDEO_FRAMES.find((f) => f.key === opts.frame) ?? VIDEO_FRAMES[0];
	const music = opts.music ?? null;
	const musicClock = music?.seconds ? clockLabel(music.seconds) : '';
	return [
		recipeLine(forMaker),
		`- 画幅：${frame.label} ${frame.key}（${frame.size}，30fps）`,
		musicSetsLength(music, opts.musicFit)
			? `- 时长：跟背景音乐一样长${musicClock ? `（${musicClock}）` : ''}`
			: `- 时长：约 ${lengthLabel(opts.seconds)}`,
		voiceLine(opts.voice, forMaker),
		`- 字幕：${opts.subtitles ? `烧录中文字幕（${opts.subtitleStyle === 'box' ? (forMaker ? '用户选黑底条样式，film.py subtitle_style: "box"；' : '黑底条；') : ''}已有字幕，画面不必凸显文字动效）` : '不要字幕'}`,
		...paceLines(forMaker, usesShortFormPacing(opts), opts.rhythm),
		...(opts.rhythm === 'calm' ? ['- 动画编排：用一个清晰的主体和连续动作承接情绪，景别和转场自然变化。'] : creativeLines(forMaker)),
		...jizuraLines(opts.place, forMaker)
	];
};

/** The brief's line on where to render (the skill's 「生成位置」 section acts on it). */
export const placeLine = (place: VideoPlace) =>
	place === 'server'
		? '- 生成位置：服务器（直接在服务器渲染，不用家里电脑）'
		: '- 生成位置：家里电脑（按技能 video-studio「生成位置」一节，渲染都用 pc-video；成片用 pc-video deliver 留在家里电脑 D:\\HermesWork\\视频\\，回复只写 Windows 路径；家里电脑不在线或 WSL 无响应时自动改在服务器渲染并照常交付，交付时说明实际在哪渲染）';

/** The brief's 画面小样 line (the skill's 「画面小样」 section acts on it); none when the user wants
 * the whole video straight away. */
export const sampleLines = (sample: boolean | undefined, mv = false): string[] =>
	sample === false
		? []
		: [
				mv
					? '- 画面小样：先给我看——美术方向定好后先出角色图（图形路线不用）和 2–3 张带歌词的副歌关键画面，按技能 video-studio「画面小样」一节交给我并停下等我回复，我确认后再做整首'
					: '- 画面小样：先给我看——美术方向定好后先出角色图（图形路线不用）和 2–3 张成片关键画面，按技能 video-studio「画面小样」一节交给我并停下等我回复，我确认后再批量制作'
			];

/** The settings for 提示词增强 to size the content to (it never changes them). */
export const videoSettingsText = (opts: Omit<VideoBriefOptions, 'idea'>): string => {
	const lines = requirementLines(opts, false);
	const attachments = opts.attachments ?? [];
	lines.push(...douyinLines(opts, false));
	lines.push(...artDirectionLines({ forMaker: false }));
	if (opts.music)
		lines.push(`- 背景音乐：用户指定（${plainName(opts.music.name)}），${opts.rhythm === 'calm' ? '画面随音乐情绪自然推进' : '视频按音乐的节拍和长度做'}`);
	// The server accepts 1500 characters. Bound names after the essential constraints.
	if (attachments.length)
		lines.push(
			`- 参考附件：${attachmentCounts(attachments)}（${attachments.map((a) => plainName(a.name).slice(0, 14)).join('、')}）`
		);
	if (opts.assetCards?.length)
		lines.push(
			`- 复用资产卡：${opts.assetCards.map((c) => `${c.name}${c.voiceNote ? `（音色：${c.voiceNote}）` : ''}`).join('、')}`
		);
	return lines.join('\n');
};

const PREP_ORIGINAL_MAX = 1500;

/** The brief's part from 提示词增强: the user's own words, the key facts and their sources. */
const prepLines = (prep: VideoPrep, idea: string): string[] => {
	const lines: string[] = [];
	if (prep.stale)
		lines.push(
			'',
			'## 设置已更新',
			'“待更新的增强草稿”段基于旧设置；如有“增强后的需求”段，以该段为更新结果。保留内容与用户文字修改，按下方当前制作设置协调分镜和视觉；旧增强补充的风格、节奏不得覆盖当前设置。用户原话中明确的视觉要求仍优先。'
		);
	const original = prep.original.trim();
	if (original && original !== idea.trim()) {
		lines.push(
			'',
			'## 用户原话（上面是据此增强的需求；两者冲突时以原话为准）',
			original.length > PREP_ORIGINAL_MAX ? `${original.slice(0, PREP_ORIGINAL_MAX)}…` : original
		);
	}
	const sources = prep.sources.filter((s) => /^https?:\/\//i.test(s.url));
	if (prep.notes.trim() || sources.length || prep.run) {
		lines.push('', '## 资料与依据（制作前已查好：事实和数字以此为准，不要编造）');
		if (prep.notes.trim()) lines.push(prep.notes.trim());
		if (prep.run)
			lines.push(`- ${prep.run.label}结论：HaloWebUI ${prep.run.href}（完整内容在那里）`);
		if (sources.length) {
			lines.push('- 来源：');
			sources.forEach((s, i) =>
				lines.push(`  ${i + 1}. ${plainName(s.title)} ${s.url.replace(/\s/g, '')}`)
			);
		}
	}
	return lines;
};

/** The delivery paragraph's last instruction: where the finished video goes. */
const MEDIA_DELIVERY = '最后单独一行写「MEDIA:」紧跟成片 mp4 的绝对路径（这一行不要放进代码块）';
const deliveryLine = (place: VideoPlace, rhythm: VideoRhythm = 'auto', what?: string) =>
	place === 'server'
		? `完成后用一小段话说明${what ?? (rhythm === 'auto' ? '自动选定的做法与节奏' : '做法与所选节奏')}、美术方向（选了什么、为什么）、时长、分镜和审美自检结果；先用 scripts/cover.py all 放好封面，${MEDIA_DELIVERY}。`
		: `完成后用一小段话说明${what ?? (rhythm === 'auto' ? '自动选定的做法与节奏' : '做法与所选节奏')}、美术方向（选了什么、为什么）、${what ? '' : '是否联动 JIZURA、'}时长、分镜和审美自检结果。在家里电脑做的：按技能用 pc-video deliver 交付（自动放封面、存到 D:\\HermesWork\\视频\\），回复里只写 Windows 路径，不写 MEDIA；家里电脑不在线、改在服务器做的：先用 scripts/cover.py all 放好封面，${MEDIA_DELIVERY}。`;

const REFERENCE_VIDEO_LINE =
	'- 附件里的视频：描述说要剪进成片时按素材精剪；否则只当风格参考——抽帧看构图、配色、字体、节奏和转场，用自己做的动画重现这种风格（技能「A reference video」），不要直接使用原片画面、水印或角色形象';

/** The MV's form and making: the layout is chosen from the song and the frame. */
const mvLines = (place: VideoPlace, frame: VideoFrameKey) => [
	`- 做法：动画 MV，形式自动——按歌曲情绪和画幅选一种并在交付说明写明：分屏（${
		frame === '9:16'
			? '竖屏上下分：上半屏约 56% 动画画面、下半屏约 44% 动效'
			: '横屏左右分：左半屏约 56% 动画画面、右半屏约 44% 动效'
	}）或全屏动画融字（慢歌、抒情更合适）；严禁纯文字 PV 或单图慢放，无旁白、不另加底部字幕条`,
	`- 动画画面：用 Remotion${place === 'server' ? '（服务器）' : '（pc-video remotion render）'}按歌曲段落（前奏、主歌、副歌、间奏、尾奏）和你选定的美术方向与制作路线做紧贴歌词意象与情绪的多场景画面（插画分镜加分层运镜与景别裁切，或图形动效），切镜卡在鼓点上，副歌靠更强的画面和景别反差推高，不靠堆元素`,
	place === 'server'
		? '- 动效与歌词：分屏时动效半屏在服务器用 Remotion 做随节拍的歌词动态排版与简洁律动图形，用 Remotion 或 FFmpeg vstack（上下）/ hstack（左右）合成；全屏时歌词做成贴合画面的动态排版（细描边加轻阴影，不用黑底条），重点词随鼓点出现，不遮挡主角'
		: '- 动效与歌词：分屏时动效半屏调用家里电脑 pc-video jizura（--theme 按歌曲选 kinetic 动感 / pop 明快 / ballad 抒情 / lyricpv 排版 / wa 和风，--style 选与动画色板最接近的或不指定让它自动配对，--aspect 按半屏比例），再用 Remotion 或 FFmpeg vstack（上下）/ hstack（左右）拼成完整 MV，家里电脑不在线时改用 Remotion 做同等动效半屏并说明；全屏时歌词做成贴合画面的动态排版（细描边加轻阴影，不用黑底条），前奏、间奏、副歌转场可借 JIZURA 做短暂动效（同一色板）',
	SPLIT_UNITY,
	'- 样片核验：先选副歌渲 15–20 秒样片，导出原分辨率关键帧做审美自检，确认画面和歌词贴合旋律拍点、分屏两半同步统一、都不静止，再出整首'
];

/** Lyrics recognition / alignment (skill video-studio「歌词识别与对齐」): the home PC's GPU by
 * default, back to the server's CPU by itself; the server when the brief chose it. */
const asrTool = (place: VideoPlace) =>
	place === 'server'
		? '识别与对齐在服务器 CPU 上跑，见技能「歌词识别与对齐」'
		: '识别与对齐用 pc-video asr，在家里电脑显卡上跑，不在线自动回服务器，见技能「歌词识别与对齐」';

/** The skill's section a poem is made by (skill video-studio, references/poetry.md and
 * references/poem-motion.md), and the heading of the table the maker writes first (the chat's
 * card shows it above the samples: backend utils/video_tasks.py POEM_TABLE). */
export const POEM_SECTION = '诗词朗诵片';
export const POEM_TABLE = '诗画对照';

/** 诗词: the recitation is the film; read the poem first, then one or two moving shots a line. */
const poemLines = (opts: VideoBriefOptions, frame: (typeof VIDEO_FRAMES)[number], poem: string): string[] => {
	const music = opts.music ?? null;
	return [
		music
			? `- 声音：朗诵音频 ${plainName(music.name)}${music.seconds ? `（${clockLabel(music.seconds)}）` : ''}，随消息附上，原文件路径见消息末尾的附件原文件；它是成片唯一的声音，从 0 秒开始，成片和它一样长；不加旁白、不换声、不加配乐`
			: '- 声音：朗诵音频（还没选）',
		...audioCopyLines(music?.name, false),
		poem
			? `- 诗文：以用户贴的为准（见下面「## 诗文」）；先和人声对齐出每句的起止时间（${asrTool(opts.place)}）`
			: `- 诗文：用户没贴。先识别朗诵并和人声对齐出每句的起止时间（${asrTool(opts.place)}）；听不清、拿不准的字不要猜，列出来交给用户确认`,
		`- 先读懂再画：逐句弄清诗意、典故、情绪和全诗起伏，写「## ${POEM_TABLE}」（每句一条：诗句｜意思｜画面｜动作）；画面表达意境，不只画字面；拿不准的典故查可靠来源，查不到就标明`,
		'- 分镜：按诗句和朗诵停顿切镜，每句 1–2 个镜头，情绪重的句子可以多停留；不按副歌、鼓点切，不套短视频快剪、开场钩子和评论引导',
		'- 画面：全屏动画，不分屏、不用 JIZURA；画风按这首诗的时代、情绪和意象选一种（照技能「美术方向」，写进 STYLE.md），全片统一；用户原话或附件里的画风要求优先，参考作品的水印和角色不直接复用',
		`- 动作：每个镜头至少一个真实动作（水流、风雪、衣袂旗帜、人马行走、光影变化），不能只缩放或平移整张图；人和马用生成图切成部件、按关节活动，用技能「${POEM_SECTION}」的动作模板`,
		'- 诗句文字：诗句小字随人声逐句出现（细描边加轻阴影，不用黑底条）；全片最重的 1–2 句用书法大字逐笔写出，这时不再重复小字；生图里不让模型写字，文字一律后期叠加',
		`- 画幅：${frame.label} ${frame.key}（${frame.size}）`,
		...(frame.key === '9:16'
			? ['- 抖音 9:16 安全区：画面焦点与诗句避开顶部 12%、右侧 14% 互动按钮列与底部 22% 文案栏']
			: []),
		placeLine(opts.place),
		opts.sample === false
			? `- ${POEM_TABLE}：不停下等确认，写好后放进交付说明`
			: `- 画面小样：先给我看——先给「## ${POEM_TABLE}」、2–3 张关键画面和动作最难的一个镜头约 3 秒的动画短片，按技能 video-studio「画面小样」一节交给我并停下等我回复，我确认后再做全片`
	];
};

/** MP3 做 MV: an animated MV (split screen with JIZURA, or full-frame animation) to the user's
 * song, or (诗词) an animated film of a poem read aloud. */
export const buildMvBrief = (opts: VideoBriefOptions, compact = false): string => {
	if (opts.mvContent === 'poem') return buildPoemBrief(opts, compact);
	const music = opts.music ?? null;
	const frame = VIDEO_FRAMES.find((f) => f.key === opts.frame) ?? VIDEO_FRAMES[0];
	const lyrics = (opts.lyrics ?? '').trim().slice(0, MV_LYRICS_MAX);
	const timed = /^\s*\[\d+:\d+(?:[.:]\d+)?\]/m.test(lyrics);
	const attachments = opts.attachments ?? [];
	const lines = [
		'请制作一个视频（来自 HaloWebUI 视频工作台）。',
		'',
		'## 想要的视频',
		`把这首歌做成动画 MV（MP4）。${opts.idea.trim() ? `\n${opts.idea.trim()}` : ''}`,
		'',
		'## 要求',
		...mvLines(opts.place, frame.key),
		...artDirectionLines({ forMaker: true, mv: true, sample: opts.sample }),
		music
			? `- 歌曲：${plainName(music.name)}${music.seconds ? `（${clockLabel(music.seconds)}）` : ''}，随消息附上，原文件路径见消息末尾的附件原文件；成片和这首歌一样长，音乐从 0 秒开始，不换、不加别的配乐`
			: '- 歌曲：（还没选）',
		...audioCopyLines(music?.name),
		`- 画幅：${frame.label} ${frame.key}（${frame.size}）`,
		...(frame.key === '9:16'
			? ['- 抖音 9:16 安全区：主角或画面焦点与动态歌词避开顶部 12%、右侧 14% 互动按钮列与底部 22% 文案栏']
			: []),
		lyrics
			? `- 歌词：用户已提供（见下面「## 歌词」）${timed ? '，带时间轴，直接用' : `，没有时间轴：先与人声对齐成 LRC 再做，对不上的地方以人声为准（${asrTool(opts.place)}）`}`
			: `- 歌词：用户没给。先识别歌词并与人声对齐成 LRC（${asrTool(opts.place)}）；听不清、拿不准的词不要猜，列出来交给用户确认后再做整首`,
		placeLine(opts.place),
		...sampleLines(opts.sample, true)
	];
	if (attachments.length) {
		lines.push(
			`- 参考附件：${attachmentCounts(attachments)}（${attachments.map((a) => plainName(a.name)).join('、')}），先看完；LRC/SRT 歌词文件优先于下面贴的歌词；图片当动画画风、角色或场景参考`
		);
		if (attachments.some((a) => a.kind === 'video')) lines.push(REFERENCE_VIDEO_LINE);
	}
	if (lyrics) lines.push('', '## 歌词', lyrics);
	if (opts.assetCards?.length) lines.push(...buildVideoAssetLines(opts.assetCards));
	lines.push(...artLines(compact), ...publishLines(opts.place, compact), '', '## 怎么做', `先读技能 video-studio（${VIDEO_SKILL_PATH}）。`, deliveryLine(opts.place));
	const brief = lines.join('\n');
	return opts.maker ? `/${opts.maker} ${brief}` : brief;
};

const buildPoemBrief = (opts: VideoBriefOptions, compact: boolean): string => {
	const frame = VIDEO_FRAMES.find((f) => f.key === opts.frame) ?? VIDEO_FRAMES[0];
	const poem = (opts.lyrics ?? '').trim().slice(0, MV_LYRICS_MAX);
	const attachments = opts.attachments ?? [];
	const lines = [
		'请制作一个视频（来自 HaloWebUI 视频工作台）。',
		'',
		'## 想要的视频',
		`把这段诗词朗诵做成动画短片（MP4）。${opts.idea.trim() ? `\n${opts.idea.trim()}` : ''}`,
		'',
		'## 要求',
		...poemLines(opts, frame, poem)
	];
	if (attachments.length) {
		lines.push(
			`- 参考附件：${attachmentCounts(attachments)}（${attachments.map((a) => plainName(a.name)).join('、')}），先看完；带时间的 LRC/SRT 诗文文件优先于下面贴的诗文；图片当画风、人物或场景参考`
		);
		if (attachments.some((a) => a.kind === 'video')) lines.push(REFERENCE_VIDEO_LINE);
	}
	if (poem) lines.push('', '## 诗文', poem);
	if (opts.assetCards?.length) lines.push(...buildVideoAssetLines(opts.assetCards));
	lines.push(
		...artLines(compact),
		...publishLines(opts.place, compact, true),
		'',
		'## 怎么做',
		`先读技能 video-studio（${VIDEO_SKILL_PATH}），按「${POEM_SECTION}」一节制作。`,
		deliveryLine(opts.place, 'calm', '对诗意的理解（附上「## 诗画对照」）')
	);
	const brief = lines.join('\n');
	return opts.maker ? `/${opts.maker} ${brief}` : brief;
};

/** *compact*: 美术规范 and 发布标准 name the skill's sections instead of repeating them (fitVideoBrief's
 * last resort, so a long script and the user's own words still fit). */
export const buildVideoBrief = (opts: VideoBriefOptions, compact = false): string => {
	if (opts.kind === 'mv') return buildMvBrief(opts, compact);
	const attachments = opts.attachments ?? [];
	const music = opts.music ?? null;
	const fullLength = musicSetsLength(music, opts.musicFit);
	const musicClock = music?.seconds ? clockLabel(music.seconds) : '';
	const lines = [
		'请制作一个视频（来自 HaloWebUI 视频工作台）。',
		'',
		opts.prep?.stale ? '## 待更新的增强草稿（旧视觉与节奏须按当前设置调整）' : '## 想要的视频',
		opts.idea.trim(),
		...(opts.scriptSource === 'original' ? ['', '剧本选择：按本次确认的原稿制作，保留原有分镜顺序与台词，不再增强或改写剧本。'] : []),
		...(opts.prepJob && /^[0-9a-f]{32}$/.test(opts.prepJob)
			? ['', prepMarkLine(opts.prepJob)]
			: []),
		...(opts.prep ? prepLines(opts.prep, opts.idea) : []),
		'',
		'## 要求',
		...requirementLines(opts, true),
		...artDirectionLines({ forMaker: true, subtitles: opts.subtitles, sample: opts.sample }),
		placeLine(opts.place),
		...sampleLines(opts.sample)
	];
	if (attachments.length) {
		const counts = attachmentCounts(attachments);
		lines.push(
			`- 参考附件：${counts}（${attachments.map((a) => plainName(a.name)).join('、')}），随消息附上，原文件路径见消息末尾；先看完再动手，是素材还是风格参考以上面的描述为准`
		);
		if (attachments.some((a) => a.kind === 'video')) {
			lines.push(
				REFERENCE_VIDEO_LINE
			);
		}
	}
	if (music) {
		const loops = !fullLength && music.seconds != null && music.seconds < opts.seconds;
		lines.push(
			'',
			'## 背景音乐（用户指定：先定音乐，再按音乐做视频）',
			`- 音乐文件：${plainName(music.name)}${musicClock ? `（${musicClock}）` : ''}，随消息附上，原文件路径见消息末尾的附件原文件；这是成片唯一的背景音乐，不要换、不要另加配乐或合成音`,
			...audioCopyLines(music.name),
			fullLength
				? opts.rhythm === 'calm'
					? '- 长度：视频和这首音乐一样长（film.py 用 "music_fit": "full"），让音乐和画面自然呼吸，不要求用旁白填满每秒。'
					: '- 长度与内容饱满度：视频和这首音乐一样长（film.py 用 "music_fit": "full"），旁白必须放得进并写足整段音乐（严禁用十几句稀疏台词拉长注水或留大段无声空白，快节奏按约 4 字/秒写足多组案例/反转与递进内容）'
				: `- 长度：视频约 ${lengthLabel(opts.seconds)}，音乐从开头截取、结尾淡出（film.py 用 "music_fit": "trim", "seconds": ${opts.seconds}）${loops ? '；音乐比视频短，会循环播放' : ''}`,
			`- 先听音乐再分镜：python3 ${VIDEO_FILM_SCRIPT} --music-info <音乐路径>，得到时长、节拍（beats）、每秒能量和高潮位置；${opts.rhythm === 'calm' ? '让运镜和音乐情绪相合，不必逐拍转场' : '转场卡在节拍上，最有冲击力的动画画面放在高潮'}，结尾落在音乐结尾`,
			'- 用 film.py 出片（"music" 写这首音乐的路径；Remotion 画面用 --picture 交给它混音）：音乐从 0 秒开始，有配音时自动压低',
			`- 交付前核验：python3 ${VIDEO_FILM_SCRIPT} --check-music <成片.mp4> <音乐路径>，必须输出 "music_found": true，否则修好再交付`
		);
		if (fullLength && music.seconds != null && music.seconds > LONG_VIDEO_SECONDS) {
			const kbps = Math.max(150, Math.floor(((DELIVERY_MAX_MB - 10) * 8 * 1024) / music.seconds) - 128);
			lines.push(
				`- 长视频（${musicClock}）：画面以少量关键画面的慢速运镜、循环动效为主，不必每个节拍都转场；画幅按所选比例用 720p（如 1280×720）`,
				`- 成片必须小于 ${DELIVERY_MAX_MB} MB（HaloWebUI 收片上限）：film.py 出片后若超出，用 ffmpeg 重新压一遍（libx264 -b:v ${kbps}k -maxrate ${kbps}k -bufsize ${kbps * 2}k，音频 aac 128k，+faststart），再做一次 --check-music`
			);
		}
	}
	if (opts.assetCards?.length) {
		lines.push(...buildVideoAssetLines(opts.assetCards));
	}
	lines.push(
		...douyinLines(opts, true),
		...artLines(compact),
		...publishLines(opts.place, compact, opts.rhythm === 'calm'),
		'',
		'## 怎么做',
		`先读技能 video-studio（${VIDEO_SKILL_PATH}），按其中选定做法的流程制作。`,
		deliveryLine(opts.place, opts.rhythm)
	);
	const brief = lines.join('\n');
	return opts.maker ? `/${opts.maker} ${brief}` : brief;
};

/** What fitVideoBrief keeps of the user's original words when even the notes are gone. */
const FIT_ORIGINAL_KEEP = 400;

/** The brief within *max* characters (a handoff carries at most that much). The enhancement's
 * parts give way first — the notes cut short, then gone with most sources, then the user's
 * original words cut short (with the page's style picker gone they carry the user's visual wishes,
 * so they go last) — then the skill's sections are named instead of repeated, and only then the
 * original words go; the requirements and the delivery line always arrive whole. */
export const fitVideoBrief = (opts: VideoBriefOptions, max: number): string => {
	const prep = opts.prep;
	const minimal = prep ? { ...prep, original: '', notes: '', sources: [], run: null } : prep;
	const short = prep
		? {
				...prep,
				original:
					prep.original.length > FIT_ORIGINAL_KEEP ? `${prep.original.slice(0, FIT_ORIGINAL_KEEP)}…` : prep.original,
				notes: '',
				sources: []
			}
		: prep;
	const tries: [VideoPrep | null | undefined, boolean][] = prep
		? [
				[prep, false],
				[{ ...prep, notes: prep.notes.slice(0, 400) }, false],
				[{ ...prep, notes: '', sources: prep.sources.slice(0, 3) }, false],
				[short, false],
				[short, true],
				[minimal, true]
			]
		: [
				[prep, false],
				[prep, true]
			];
	for (const [attempt, compact] of tries) {
		const brief = buildVideoBrief({ ...opts, prep: attempt }, compact);
		if (brief.length <= max) return brief;
	}
	return buildVideoBrief({ ...opts, prep: minimal }, true);
};

/** Re-enhance a draft without mistaking generated visual details for user requirements. */
export const videoPrepIdea = (idea: string, prep: VideoPrep | null | undefined): string => {
	if (!prep?.stale) return idea.trim();
	return `按当前设置更新下面的旧增强草稿，保留内容与用户文字修改；旧增强补充的视觉和节奏不覆盖新设置。用户原话中明确的视觉要求优先。\n\n用户原话：\n${prep.original}\n\n当前草稿（可能含用户修改）：\n${idea.trim()}`;
};
