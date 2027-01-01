/** 伙伴: who fights in the scenes of running work. Each stands for a family of models, and the first
 * three are the crew of 星港 (orbit.ts), so a pilot's number is its place in this list.
 * Pictures: static/port/hero-<id>-<pose>.webp, hface-<id>.webp; px-hero-… for 像素街机. */
export type HeroId =
	| 'claude'
	| 'codex'
	| 'agy'
	| 'hermes'
	| 'gpt'
	| 'gemini'
	| 'deepseek'
	| 'glm'
	| 'kimi'
	| 'grok'
	| 'mistral'
	| 'qwen'
	| 'minimax'
	| 'jev'
	| 'image'
	| 'halo'
	| 'index';

export interface Hero {
	id: HeroId;
	name: string;
	role: string;
	/** whose work it does */
	of: string;
	color: string;
	tint: string;
	lines: string[];
}

export const heroes: Hero[] = [
	{ id: 'claude', name: 'Claude', role: '大副', of: 'Claude 系列和 Claude 后台任务', color: '#ea6a24', tint: '#ffd9b8', lines: ['航线我都抄在书里了，随时能出发。', '先别急着开火，看清楚它们从哪边来。', '任务交了，补给箱在码头上。'] },
	{ id: 'codex', name: 'Codex', role: '机械师', of: 'Codex 后台任务', color: '#8b6fe0', tint: '#e2d9ff', lines: ['引擎调好了，多出来的那颗螺丝先放你那儿。', '合金够的话，机库还能再升一级。', '我不说话的时候，通常是在修东西。'] },
	{ id: 'agy', name: 'AGY', role: '探险家', of: 'AGY 后台任务', color: '#4f58d8', tint: '#c9f3fb', lines: ['今晚的星海里有大家伙，我闻到了！', '前面那片云长得像一条鲸鱼，去看看嘛！', '钓鱼要看天气，流星雨那天最好。'] },
	{ id: 'hermes', name: 'Hermes', role: '信使', of: 'Hermes 对话', color: '#2347e8', tint: '#dbe4ff', lines: ['你说一句，我跑一趟。', '口信送到了，回执在袋子里。', '翅膀是真的，别揪。'] },
	{ id: 'gpt', name: 'GPT', role: '贤者', of: 'GPT 系列对话', color: '#21a884', tint: '#d3f5e8', lines: ['先把问题理一理，答案就露出来了。', '这颗球里装的是你上次问的那件事。', '慢一点说，我都记着。'] },
	{ id: 'gemini', name: 'Gemini', role: '双星歌手', of: 'Gemini 系列和实时语音', color: '#5b8def', tint: '#ffe0f0', lines: ['两只眼睛看到的颜色不一样，挺方便的。', '左边这颗星负责看图，右边负责说话。', '安可？再来一段也行。'] },
	{ id: 'deepseek', name: 'DeepSeek', role: '深潜员', of: 'DeepSeek 系列', color: '#2f6bff', tint: '#d5e5ff', lines: ['再往下潜一点，那里安静。', '围裙口袋里有贝壳，送你一个。', '想得久一点，不是走神。'] },
	{ id: 'glm', name: 'GLM', role: '符师', of: '智谱 GLM 系列', color: '#1fa7b8', tint: '#d6f6f7', lines: ['符要一笔画完，中间不能停。', '尾巴不是装饰，冬天很管用。', '你的字条我贴在门上了。'] },
	{ id: 'kimi', name: 'Kimi', role: '守月人', of: 'Kimi 系列', color: '#8d6ad8', tint: '#ece2ff', lines: ['长的东西我喜欢，一口气读到天亮。', '今晚的月亮缺一角，镰刀在我这儿。', '书签夹好了，明天接着看。'] },
	{ id: 'grok', name: 'Grok', role: '捣蛋鬼', of: 'Grok 系列', color: '#d2293f', tint: '#ffd9d9', lines: ['我说话直，你忍一下。', '斧子只是看着吓人，其实也挺吓人。', '外面又在吵什么？我去听听。'] },
	{ id: 'mistral', name: 'Mistral', role: '风魔女', of: 'Mistral 系列', color: '#f07a1f', tint: '#ffe6c4', lines: ['风起来了，帽子按住。', '快去快回，茶还没凉。', '南边来的风，带着面包味。'] },
	{ id: 'qwen', name: '千问', role: '执扇人', of: '通义千问系列', color: '#6a4fe0', tint: '#e6deff', lines: ['扇子一开，话就说完了。', '问一千次也不嫌多，这是名字里写着的。', '茶在左手边，小心烫。'] },
	{ id: 'minimax', name: 'MiniMax', role: '场记', of: 'MiniMax 系列', color: '#f0657f', tint: '#ffe1e1', lines: ['第三场第二条，开始！', '刚才那条挺好，再保一条。', '帽子歪了是故意的。'] },
	{ id: 'jev', name: '阿衡', role: '裁判', of: '快速判断和自动分流（auto-fast、gemini-decision）', color: '#e0408f', tint: '#ffdcee', lines: ['左边三票，右边三票，再想想。', '锤子落下就不改了。', '我只管判，不管劝。'] },
	{ id: 'image', name: '绘绘', role: '画师', of: 'GPT Image 等生图模型', color: '#3a3350', tint: '#fff0c9', lines: ['头发是颜料染的，洗不掉。', '留白也算画，别催。', '这一笔下去，就有光了。'] },
	{ id: 'halo', name: '小环', role: '见习生', of: '自动池和认不出的模型', color: '#1c9aa0', tint: '#d4f5f2', lines: ['头上这个圈会发光，晚上找我很容易。', '我还在实习，不过什么都肯学。', '背包里有地图，还有三个饭团。'] },
	// the order is the saves' (a pilot, a guest and a resident are numbers in it): who is new comes last
	{ id: 'index', name: '阿索', role: '馆藏员', of: '向量检索和重排（记忆、知识库、笔记）', color: '#8a6a3a', tint: '#e6efcf', lines: ['你上次说过的话，我放在第三排抽屉。', '说个大概就行，名字忘了我也找得到。', '一千张卡片，我一分钟翻完。'] }
];
const byId = new Map(heroes.map((h) => [h.id, h]));
export const heroOf = (id: HeroId) => byId.get(id) as Hero;
export const heroAt = (who: number): Hero => heroes[who] ?? heroOf('halo');

// The first that fits: what draws comes before its family, a runner before the model it runs.
const FAMILIES: Array<[RegExp, HeroId]> = [
	[/hermes/, 'hermes'],
	[/\bbge|rerank|embedding|\bm3e\b/, 'index'],
	[/codex/, 'codex'],
	[/agy|antigravity/, 'agy'],
	// what judges is known by its job, not by the family it happens to come from today
	[/\bjev|auto-fast|decision/, 'jev'],
	[/nano-?banana|gemini|gemma|imagen|\bveo/, 'gemini'],
	[/image|dall-?e|flux|seedream|midjourney|diffusion|sdxl/, 'image'],
	[/claude|anthropic|opus|sonnet|haiku/, 'claude'],
	[/deepseek/, 'deepseek'],
	[/glm|zhipu|智谱|z-ai/, 'glm'],
	[/kimi|moonshot/, 'kimi'],
	[/grok|xai/, 'grok'],
	[/mistral|mixtral|ministral|magistral|devstral|codestral/, 'mistral'],
	[/qwen|qwq|tongyi|通义|千问/, 'qwen'],
	[/minimax|hailuo|abab/, 'minimax'],
	[/gpt|openai|\bo[134](?:-|\b)/, 'gpt']
];
/** Who stands for a model, by its id or its name; 小环 for what nobody else does. */
export function heroFor(...names: Array<string | null | undefined>): HeroId {
	for (const name of names) {
		// "modelref::openai::personal::id:13c1::gpt-chat" says openai of every model behind it
		const own = (name ?? '').toLowerCase().split('::').pop()?.split('|')[0] ?? '';
		const found = own && FAMILIES.find(([re]) => re.test(own));
		if (found) return found[1];
	}
	return 'halo';
}

/** An assistant of one's own is only a name on the door: who answers is the model under it. */
export function underOf(id: string, models: ReadonlyArray<{ id: string; info?: unknown }>): string {
	let at = id;
	for (let step = 0; step < 3; step++) {
		const info = models.find((m) => m.id === at)?.info as { base_model_id?: string | null } | undefined;
		if (!info?.base_model_id || info.base_model_id === at) break;
		at = info.base_model_id;
	}
	return at;
}

/** standing, striking, cheering */
export type Pose = 0 | 1 | 2;
export const heroArt = (id: HeroId, pose: Pose = 0) => `hero-${id}-${pose}`;
/** how it is named in a scene (Battle.svelte puts the pose behind it) */
export const castArt = (id: HeroId) => `hero-${id}`;
/** how one is drawn standing in the port and at a table: the crew have pictures of their own there */
export const portArt = (who: number) => (who < 3 ? `pilot-${who}` : heroArt(heroAt(who).id));
export const faceArt = (who: number) => (who < 3 ? `face-${who}` : `hface-${heroAt(who).id}`);
/** a pilot of 星港 in a scene */
export const pilotArt = (who: number) => castArt(heroAt(Math.max(0, who)).id);

/** A partner's answers and tasks so far: `models` as the server counts them, `tasks` by pilot. */
export function heroDeeds(models: Record<string, number> | null | undefined, tasks: readonly number[]): Map<HeroId, number> {
	const out = new Map<HeroId, number>();
	const add = (id: HeroId, n: number) => n > 0 && out.set(id, (out.get(id) ?? 0) + n);
	for (const [model, n] of Object.entries(models ?? {})) add(heroFor(model), Number(n) || 0);
	tasks.forEach((n, who) => heroes[who] && add(heroes[who].id, n));
	return out;
}
