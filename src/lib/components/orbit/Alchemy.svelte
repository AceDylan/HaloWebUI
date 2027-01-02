<script lang="ts">
	// 灵感炼金: cards in, a picture recipe out. Nothing here asks a model; that is up to the workbench.
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import type { AlbumId } from '$lib/apis/image-studio';
	import { createNewPrompt, getPromptList, type PromptRecord } from '$lib/apis/prompts';
	import { user } from '$lib/stores';
	import { copyToClipboard } from '$lib/utils';
	import { formatError } from '$lib/utils/format-error';
	import { fallbackToOriginal, imageThumbUrl, type GalleryImage } from '$lib/utils/image-studio-storage';
	import { ALBUM_LABELS } from './album-data';
	import { artUrl } from './art';
	import { dispatchFromPort } from './port-ops';
	import { portGo } from './ui';
	import {
		extractCardsFromArtwork,
		extractCardsFromText,
		galleryResonanceOf,
		hitsResonance,
		type GalleryResonance
	} from './alchemy-gallery';
	import {
		alchemySchoolOf,
		enrichedPromptOf,
		previewPot,
		SPARK_COINS,
		SPARK_DUST,
		SPARK_KEY,
		SPARK_SCORE_BONUS,
		workSparkOf,
		type AlchemySchool
	} from './alchemy-mastery';
	import {
		bookOf,
		bookText,
		brew,
		brewable,
		cardOf,
		cards,
		draw,
		dustCost,
		dustFor,
		FREE_PULLS,
		kinds,
		meets,
		nearSecretOf,
		ownedOf,
		PACK_CARDS,
		PACK_COINS,
		PAID_BREWS,
		pictureOf,
		rareNames,
		rowKey,
		SECRET_COINS,
		secrets,
		STARTERS,
		THEME_COINS,
		themeOf,
		verdictsOf,
		type Brew,
		type Card,
		type Kind,
		type Verdict
	} from './alchemy-data';
	import { levelOf, steady } from './base-data';
	import { masterBonus } from './mastery';
	import { allPictures, distinctPrompts } from './pictures';
	import { shuffle } from './rand';
	import { add, addToday, change, coinsOf, earn, num, own, save, stockOf, today, write } from './save';
	import { buzz, play } from './sfx';
	import { loadToday, todayCounts } from './today';

	export let use: (image: GalleryImage) => void;
	export let canReturn = false;
	export let images: GalleryImage[] = [];
	/** Optional gallery artwork sent from 图库寻宝 to pre-extract into the cauldron. */
	export let seedImage: GalleryImage | null = null;

	type Tab = 'pot' | 'album' | 'book';
	let tab: Tab = 'pot';
	let kind: Kind = 'who';
	let pot: Partial<Record<Kind, string>> = {};
	let result: {
		brew: Brew;
		prompt: string;
		coins: number;
		dust: number;
		fresh: string[];
		theme: boolean;
		resonance: GalleryResonance | null;
		school: AlchemySchool | null;
		sparked: boolean;
	} | null = null;
	let sparkArmed = false;
	let pulled: Array<{ card: Card; again: boolean }> | null = null;
	let turned = 0;
	let boiling = false;
	let looked: Card | null = null;
	let gallery: GalleryImage[] = [];
	let showPicker = false;
	let showTextPicker = false;
	let customIdea = '';
	let myPrompts: PromptRecord[] = [];
	let extractedNote = '';
	let pickerAlbum: AlbumId | '' = '';
	let pickerPage = 0;
	let extractedFrom: { image: GalleryImage; matched: number; albumName: string } | null = null;
	let seededKey = '';
	let savingPrompt = false;
	let savedPrompts = new Set<string>();

	const theme = themeOf();
	if (!num($save, 'card.first')) {
		change((s) => {
			add(s, 'card.first');
			for (const id of STARTERS) if (!num(s, `card.${id}`)) add(s, `card.${id}`);
		});
	}

	$: owned = ownedOf($save);
	$: have = new Set(owned.map((c) => c.id));
	$: ids = kinds.map((k) => pot[k.id]).filter((id): id is string => !!id);
	$: ready = brewable(ids);
	$: free = Math.max(0, FREE_PULLS + steady(levelOf($save, 'lab')) - today($save, 'pull'));
	$: dust = stockOf($save, 'dust');
	$: verdicts = verdictsOf($save);
	/** the ones that came out well first, those that did not last */
	const rankOf = (row: string[], said: ReadonlyMap<string, Verdict>) => ({ '+': 0, '-': 2 })[said.get(rowKey(row)) as Verdict] ?? 1;
	$: book = bookOf($save);
	$: shelf = [...book].sort((a, b) => rankOf(a, verdicts) - rankOf(b, verdicts));
	/** all that was drawn lately, to put the picture of a recipe next to it */
	let pictures: GalleryImage[] = [];
	function judge(row: string[], verdict: Verdict) {
		const said = new Map(verdicts);
		if (said.get(rowKey(row)) === verdict) said.delete(rowKey(row));
		else said.set(rowKey(row), verdict);
		change((s) => write(s, 'recipes', bookText(book, said)));
		play(verdict === '+' ? 'gem' : 'tap');
	}
	$: foundCount = secrets.filter((s) => $save.own.includes(`secret.${s.id}`)).length;
	$: themeDone = today($save, 'theme') > 0;
	$: resonance = galleryResonanceOf(gallery, $todayCounts);
	$: resonanceDone = today($save, 'alc.res') > 0;
	$: spark = workSparkOf($todayCounts, today($save, SPARK_KEY) > 0);
	$: if (!spark.available && sparkArmed) sparkArmed = false;
	$: preview = previewPot(ids, sparkArmed);
	$: nearSecret = nearSecretOf(ids, have, $save.own);
	$: pickerAlbums = (Object.keys(ALBUM_LABELS) as AlbumId[])
		.map((id) => ({ id, name: ALBUM_LABELS[id], count: gallery.filter((i) => i.album === id).length }))
		.filter((row) => row.count > 0)
		.sort((a, b) => b.count - a.count);
	$: pickerPool = pickerAlbum ? gallery.filter((i) => i.album === pickerAlbum) : gallery;
	$: pickerPages = Math.max(1, Math.ceil(pickerPool.length / 12));
	$: pickerSlice = pickerPool.slice((pickerPage % pickerPages) * 12, (pickerPage % pickerPages) * 12 + 12);
	$: saved = !!result && book.some((row) => bookText([row]) === bookText([result!.brew.ids]));

	onMount(() => {
		void loadToday(30_000);
		void allPictures(images).then((rows) => {
			pictures = rows;
			gallery = distinctPrompts(rows);
		});
		const tok = typeof localStorage !== 'undefined' ? localStorage.token : '';
		if (tok) {
			void getPromptList(tok, { page: 1 })
				.then((res) => {
					myPrompts = (res?.items ?? []).filter((p: PromptRecord) => p?.content?.trim()).slice(0, 6);
				})
				.catch(() => {});
		}
	});

	function extractFromIdea(text: string, label = '文字灵感') {
		const clean = text.trim();
		if (!clean) return;
		const res = extractCardsFromText(clean, owned);
		if (!res.ids.length) return;
		pot = { ...res.pot };
		extractedFrom = null;
		extractedNote = `已按「${label}」拆出 ${res.ids.length} 张卡入锅（命中 ${res.matchedKinds.length} 类关键词），可直接微调再炼`;
		showTextPicker = false;
		tab = 'pot';
		play('gem');
	}

	function fillNearSecret() {
		if (!nearSecret?.missingOwned || !nearSecret.missingId) return;
		pot = { ...pot, [nearSecret.missingKind]: nearSecret.missingId };
		play('gem');
		buzz(20);
	}

	function extractFrom(image: GalleryImage) {
		const res = extractCardsFromArtwork(image, owned);
		if (!res.ids.length) return;
		pot = { ...res.pot };
		extractedFrom = { image, matched: res.matchedKinds.length, albumName: res.albumName };
		showPicker = false;
		tab = 'pot';
		play('snap');
	}

	$: if (seedImage && seedImage.id !== seededKey && owned.length >= 3) {
		seededKey = seedImage.id;
		extractFrom(seedImage);
	}

	function put(card: Card) {
		pot = { ...pot, [card.kind]: pot[card.kind] === card.id ? undefined : card.id };
		play('snap', pot[card.kind] ? 1 : 0.8);
		const next = kinds.find((k) => !pot[k.id]);
		if (pot[card.kind] && next) kind = next.id;
	}
	function mix() {
		pot = Object.fromEntries(kinds.map((k) => [k.id, shuffle(owned.filter((c) => c.kind === k.id), Math.random)[0]?.id]));
		play('tap');
	}
	/** Keep hero & place skeleton while shuffling style/light/color/magic for fast creative remixes. */
	function remixAtmosphere() {
		const next: Partial<Record<Kind, string>> = { ...pot };
		for (const k of ['who', 'place'] as const) {
			if (!next[k]) next[k] = shuffle(owned.filter((c) => c.kind === k), Math.random)[0]?.id;
		}
		for (const k of ['style', 'light', 'color', 'magic'] as const) {
			const pool = owned.filter((c) => c.kind === k);
			const fresh = pool.length > 1 ? pool.filter((c) => c.id !== next[k]) : pool;
			next[k] = shuffle(fresh, Math.random)[0]?.id;
		}
		pot = next;
		play('snap');
	}
	function boil() {
		if (!ready || boiling) return;
		boiling = true;
		play('ult');
		// what went in counts, whatever is done to the slots while it boils
		const list = ids;
		const useSpark = sparkArmed && spark.available;
		sparkArmed = false;
		setTimeout(() => done(list, useSpark), 700);
	}
	function done(list: string[], useSpark = false) {
		boiling = false;
		const raw = brew(list);
		const score = Math.min(100, raw.score + (useSpark ? SPARK_SCORE_BONUS : 0));
		const stars = score >= 80 ? 5 : score >= 62 ? 4 : score >= 46 ? 3 : score >= 32 ? 2 : 1;
		const b: Brew = useSpark ? { ...raw, score, stars } : raw;
		const school = alchemySchoolOf(b);
		const prompt = enrichedPromptOf(b, school);
		const payday = today($save, 'alchemy') < PAID_BREWS;
		const fresh = b.found.filter((s) => !$save.own.includes(`secret.${s.id}`));
		const hit = !themeDone && meets(b, theme);
		const resHit = !resonanceDone && hitsResonance(b, resonance) ? resonance : null;
		const coins = Math.round(
			((payday ? 15 + b.score + (school ? school.coins : 0) : 0) +
				fresh.length * SECRET_COINS +
				(hit ? THEME_COINS : 0) +
				(resHit ? resHit.bonusCoins : 0) +
				(useSpark ? SPARK_COINS : 0)) *
				(1 + masterBonus($save, 'alchemy'))
		);
		const extraDust = (resHit ? resHit.bonusDust : 0) + (payday && school ? school.dust : 0) + (useSpark ? SPARK_DUST : 0);
		change((s) => {
			addToday(s, 'alchemy');
			add(s, 'brew');
			if (b.stars >= 4) addToday(s, 'finebrew');
			for (const f of fresh) own(s, `secret.${f.id}`);
			if (hit) addToday(s, 'theme');
			if (resHit) addToday(s, 'alc.res');
			if (useSpark) addToday(s, SPARK_KEY);
			if (extraDust) add(s, 'dust.in', extraDust);
			if (coins) earn(s, coins);
		});
		result = { brew: b, prompt, coins, dust: extraDust, fresh: fresh.map((f) => f.name), theme: hit, resonance: resHit, school, sparked: useSpark };
		play(fresh.length || resHit || school ? 'win' : 'chest');
		buzz(40);
	}

	function take(list: Card[], pay: (s: Parameters<Parameters<typeof change>[0]>[0]) => void) {
		const seen = new Set(have);
		const rows = list.map((card) => {
			const again = seen.has(card.id);
			seen.add(card.id);
			return { card, again };
		});
		change((s) => {
			pay(s);
			for (const { card, again } of rows) {
				add(s, `card.${card.id}`);
				if (again) add(s, 'dust.in', dustFor[card.rare]);
			}
		});
		pulled = rows;
		turned = 0;
		play('chest');
		rows.forEach((_, i) => setTimeout(() => ((turned = Math.max(turned, i + 1)), play(rows[i].card.rare ? 'match' : 'snap', 1 + i * 0.08)), 260 + i * 240));
	}
	function pullFree() {
		if (!free) return;
		take(Array.from({ length: free }, () => draw(Math.random)), (s) => addToday(s, 'pull', free));
	}
	function pullPack() {
		if (coinsOf($save) < PACK_COINS) return play('no');
		const list = Array.from({ length: PACK_CARDS }, (_, i) => draw(Math.random, i === PACK_CARDS - 1));
		take(list, (s) => add(s, 'coin.out', PACK_COINS));
	}
	function make(card: Card) {
		if (dust < dustCost[card.rare]) return play('no');
		change((s) => {
			add(s, 'dust.out', dustCost[card.rare]);
			add(s, `card.${card.id}`);
		});
		play('match');
	}

	async function toStudio(prompt: string) {
		if (canReturn) {
			use({
				id: '',
				url: '',
				prompt,
				model: '',
				size: extractedFrom?.image.size ?? '',
				createdAt: Date.now()
			});
			return;
		}
		const state = await dispatchFromPort(
			{ to: 'studio', text: prompt, ownerId: $user?.id },
			{
				go: $portGo,
				onCopied: () => toast.success('提示词已复制并切回生图工作台，粘贴即可生成')
			}
		);
		if (state === 'failed') toast.error('带去失败，请点「复制提示词」手动粘贴');
	}
	async function saveAsPrompt(b: Brew, prompt: string) {
		if (savingPrompt || savedPrompts.has(prompt)) return;
		savingPrompt = true;
		try {
			const name = `炼金·${b.name}`.slice(0, 40);
			const made = await createNewPrompt(localStorage.token, {
				name,
				content: prompt,
				access_control: {}
			});
			if (!made?.id) throw new Error('没存上，请稍后再试');
			savedPrompts = new Set([...savedPrompts, prompt]);
			play('gem');
			toast.success(`已存为提示词「${name}」，聊天打 / 可直接调用`);
		} catch (error) {
			play('no');
			toast.error(formatError(error, '没存成提示词，请稍后再试'));
		} finally {
			savingPrompt = false;
		}
	}
	async function copy(prompt: string) {
		if (await copyToClipboard(prompt)) toast.success('提示词已复制');
		else toast.error('复制失败，请手动选中文字');
	}
	function keep(b: Brew) {
		const row = bookText([b.ids]);
		const rest = book.filter((r) => bookText([r]) !== row);
		change((s) => write(s, 'recipes', bookText(rest.length === book.length ? [b.ids, ...rest] : rest, verdicts)));
		play('tap');
	}
	const reopen = (list: string[]) => {
		const b = brew(list);
		const school = alchemySchoolOf(b);
		result = { brew: b, prompt: enrichedPromptOf(b, school), coins: 0, dust: 0, fresh: [], theme: false, resonance: null, school, sparked: false };
	};
	const again = (list: string[]) => {
		pot = Object.fromEntries(list.map((id) => [cardOf(id)!.kind, id]));
		result = null;
		tab = 'pot';
	};
</script>

<div class="g-roll place" style:--lab={`url(${artUrl('lab')})`}>
	<nav class="g-tabs" aria-label="灵感炼金">
		<button type="button" aria-pressed={tab === 'pot'} on:click={() => (tab = 'pot')}>炼金锅</button>
		<button type="button" aria-pressed={tab === 'album'} on:click={() => (tab = 'album')}>卡册 {owned.length}/{cards.length}{#if free}<i aria-label="有免费抽卡"></i>{/if}</button>
		<button type="button" aria-pressed={tab === 'book'} on:click={() => (tab = 'book')}>配方本 {book.length}</button>
	</nav>

	{#if tab === 'pot'}
		<div class="wrap">
			<section class="theme" class:is-done={themeDone}>
				<b>今天的主题：{theme.text}</b>
				<small>{themeDone ? '交过了，明天换新题' : `用 ${theme.need} 张带「${theme.tag}」的卡，其中要有${kinds.find((k) => k.id === theme.kind)?.name}卡，奖 ${THEME_COINS} 星币`}</small>
			</section>
			{#if resonance}
				<section class="theme is-res" class:is-done={resonanceDone} data-halo-alchemy-resonance={resonance.albumId}>
					<b>图库共鸣 · {resonance.albumName}（{resonance.count} 张作品{resonance.drewToday ? ' · 今日新画' : ''}）</b>
					<small>
						{resonanceDone
							? '今天的图库共鸣已领，换卡继续二创吧'
							: `放 2 张带「${resonance.tags.join(' / ')}」的卡炼成，额外奖 +${resonance.bonusCoins} 星币、+${resonance.bonusDust} 灵感粉`}
					</small>
				</section>
			{/if}
			{#if extractedFrom}
				<section class="from-art" data-halo-alchemy-extracted>
					<img src={imageThumbUrl(extractedFrom.image.url)} alt="" on:error={(e) => fallbackToOriginal(e, extractedFrom?.image.url ?? '')} />
					<div>
						<b>已从你的画拆出灵感卡{#if extractedFrom.albumName}（{extractedFrom.albumName}）{/if}</b>
						<small>{extractedFrom.matched ? `识别出 ${extractedFrom.matched} 类特征，换几张风格或光影卡就能二创` : '已按画册主题挑好起手卡，换几张试试新感觉'}</small>
					</div>
					<button type="button" class="g-x" aria-label="清除提示" on:click={() => (extractedFrom = null)}>×</button>
				</section>
			{/if}
			<section class="pot" class:is-boiling={boiling}>
				<div class="slots">
					{#each kinds as k}
						{@const card = pot[k.id] ? cardOf(pot[k.id] ?? '') : undefined}
						<button type="button" class="slot" class:is-on={kind === k.id} aria-label={`${k.name}：${card?.name ?? '还没放'}`} on:click={() => { kind = k.id; play('tap'); }}>
							{#if card}<img src={artUrl(`card-${card.id}`)} alt="" />{:else}<span>+</span>{/if}
							<small>{card?.name ?? k.name}</small>
						</button>
					{/each}
				</div>
				<img class="cauldron" src={artUrl('icon-cauldron')} alt="" />
				{#if preview.count > 0}
					<div class="pot-preview" data-halo-alchemy-preview>
						{#if preview.ready}
							<span class="g-tag is-stars">预计 {'★'.repeat(preview.stars)} · {preview.score} 分</span>
						{:else}
							<span class="g-tag">已放 {preview.count} 张</span>
						{/if}
						{#if preview.school}
							<span class="g-tag is-school" style:--sch={preview.school.color} data-halo-alchemy-school={preview.school.id}>
								大师流派 · {preview.school.name}{today($save, 'alchemy') < PAID_BREWS ? ` (+${preview.school.coins}币 +${preview.school.dust}粉)` : ''}
							</span>
						{:else if preview.nearSchoolTag}
							<span class="g-tag">再配 1 张「{preview.nearSchoolTag}」触发大师流派</span>
						{/if}
						{#each preview.shared.slice(0, 3) as sh (sh.tag)}
							<span class="g-tag">{sh.tag} ×{sh.n}</span>
						{/each}
						{#if preview.nextStarGap > 0}
							<small>距 {preview.stars + 1}★ 还差 {preview.nextStarGap} 分</small>
						{/if}
					</div>
				{/if}
				<div class="acts">
					<button type="button" class="g-btn is-small" on:click={mix}>随便配一锅</button>
					{#if pot.who || pot.place}
						<button type="button" class="g-btn is-small is-mint" data-halo-alchemy-remix on:click={remixAtmosphere}>保主角换氛围</button>
					{/if}
					{#if gallery.length}
						<button type="button" class="g-btn is-small is-sky" data-halo-alchemy-from-gallery on:click={() => { showPicker = !showPicker; showTextPicker = false; play('tap'); }}>从我的画拆卡</button>
					{/if}
					<button type="button" class="g-btn is-small is-sky" data-halo-alchemy-from-text on:click={() => { showTextPicker = !showTextPicker; showPicker = false; play('tap'); }}>文字/提示词拆卡</button>
					{#if spark.available}
						<button
							type="button"
							class="g-btn is-small"
							class:is-gold={sparkArmed}
							aria-pressed={sparkArmed}
							data-halo-alchemy-spark
							title={`今日真活（${spark.source}）凝成的火种：本锅 +${SPARK_SCORE_BONUS} 分、+${SPARK_COINS} 星币、+${SPARK_DUST} 灵感粉`}
							on:click={() => { sparkArmed = !sparkArmed; play('gem'); }}
						>
							{sparkArmed ? '✦ 火种已注入' : `✦ 真活火种（${spark.source}）`}
						</button>
					{/if}
					<button type="button" class="g-btn is-coral" disabled={!ready || boiling} on:click={boil}>{boiling ? '咕嘟咕嘟…' : ready ? '炼成' : `再放 ${Math.max(1, 3 - ids.length)} 张`}</button>
					{#if ids.length}<button type="button" class="g-btn is-small" on:click={() => { pot = {}; extractedFrom = null; }}>倒掉</button>{/if}
				</div>
				{#if extractedNote}
					<p class="near-clue is-idea" role="status" data-halo-alchemy-idea-note>{extractedNote}</p>
				{/if}
				{#if nearSecret}
					<p class="near-clue" role="status" data-halo-alchemy-near={nearSecret.secret.id}>
						<b>锅里差一张就触发隐藏组合！</b>
						试试调一张「{kinds.find((k) => k.id === nearSecret.missingKind)?.name}」卡（线索：{nearSecret.secret.hint}）· {nearSecret.missingOwned ? '卡册里已有这张卡' : '抽卡或用灵感粉换可得'}
						{#if nearSecret.missingOwned}
							<button
								type="button"
								class="g-btn is-small is-gold fill-secret"
								data-halo-alchemy-fill-secret={nearSecret.missingId}
								on:click={fillNearSecret}
							>
								一键补上「{cardOf(nearSecret.missingId)?.name}」✨
							</button>
						{/if}
					</p>
				{/if}
				{#if showTextPicker}
					<div class="g-card text-picker" data-halo-alchemy-text-box>
						<div class="cap">
							<b>写一句想法，或点选提示词库，自动拆成炼金卡入锅</b>
							<button type="button" class="g-x" aria-label="关闭" on:click={() => (showTextPicker = false)}>×</button>
						</div>
						<div class="idea-row">
							<input
								type="text"
								placeholder="例：霓虹雨夜里的赛博猫武士、水墨雪山与极光…"
								aria-label="画面灵感描述"
								data-halo-alchemy-idea-input
								bind:value={customIdea}
							/>
							<button
								type="button"
								class="g-btn is-small is-gold"
								disabled={!customIdea.trim()}
								data-halo-alchemy-idea-go
								on:click={() => extractFromIdea(customIdea, customIdea.trim().slice(0, 14))}
							>
								拆卡入锅
							</button>
						</div>
						{#if myPrompts.length}
							<div class="picker-albums" role="group" aria-label="从我的提示词库拆卡">
								{#each myPrompts as p (p.id || p.command || p.name)}
									<button
										type="button"
										data-halo-alchemy-prompt-chip={p.id || p.name}
										on:click={() => extractFromIdea(String(p.content || ''), p.name || '提示词')}
									>
										{p.name || p.command || '提示词'}
									</button>
								{/each}
							</div>
						{/if}
					</div>
				{/if}
				{#if showPicker && gallery.length}
					<div class="g-card picker" data-halo-alchemy-picker>
						<div class="cap">
							<b>选一幅你画过的图，拆成灵感卡放进锅里</b>
							<span class="picker-acts">
								{#if pickerPages > 1}
									<button type="button" class="g-btn is-small" data-halo-alchemy-picker-next on:click={() => { pickerPage = (pickerPage + 1) % pickerPages; play('tap'); }}>换一批 ({(pickerPage % pickerPages) + 1}/{pickerPages})</button>
								{/if}
								<button type="button" class="g-x" aria-label="关闭" on:click={() => (showPicker = false)}>×</button>
							</span>
						</div>
						{#if pickerAlbums.length}
							<div class="picker-albums" role="group" aria-label="按画册筛图">
								<button type="button" aria-pressed={pickerAlbum === ''} on:click={() => { pickerAlbum = ''; pickerPage = 0; play('tap'); }}>全部 {gallery.length}</button>
								{#each pickerAlbums as a (a.id)}
									<button type="button" aria-pressed={pickerAlbum === a.id} on:click={() => { pickerAlbum = a.id; pickerPage = 0; play('tap'); }}>{a.name} {a.count}</button>
								{/each}
							</div>
						{/if}
						<div class="thumbs">
							{#each pickerSlice as img (img.id)}
								<button type="button" title={img.title || img.prompt?.slice(0, 40) || '拆解灵感'} on:click={() => extractFrom(img)}>
									<img src={imageThumbUrl(img.url)} alt="" loading="lazy" on:error={(e) => fallbackToOriginal(e, img.url)} />
								</button>
							{/each}
						</div>
					</div>
				{/if}
			</section>
			<section class="g-card">
				<div class="kinds">{#each kinds as k}<button type="button" aria-pressed={kind === k.id} on:click={() => (kind = k.id)}>{k.name}</button>{/each}</div>
				<div class="hand">
					{#each owned.filter((c) => c.kind === kind) as card (card.id)}
						<button type="button" class="card rare-{card.rare}" class:is-in={pot[kind] === card.id} aria-pressed={pot[kind] === card.id} on:click={() => put(card)}>
							<img src={artUrl(`card-${card.id}`)} alt="" loading="lazy" /><b>{card.name}</b><small>{card.tags.join(' ')}</small>
						</button>
					{/each}
				</div>
				<p class="tip"><small>标签相同的卡越多分越高；有些卡放在一起会触发隐藏组合（{foundCount} / {secrets.length}）。每天前 {PAID_BREWS} 锅有星币和流派奖励。</small></p>
			</section>
		</div>
	{:else if tab === 'album'}
		<div class="wrap">
			<section class="g-card packs">
				<img src={artUrl('icon-pack')} alt="" />
				<div><b>抽卡</b><small>重复的卡变成灵感粉，粉能换没有的卡。抽卡只在本地进行，不会调用生图模型。</small></div>
				<div class="buy">
					<button type="button" class="g-btn is-small is-mint" disabled={!free} on:click={pullFree}>{free ? `免费抽 ${free} 张` : '明天再送'}</button>
					<button type="button" class="g-btn is-small is-gold" disabled={coinsOf($save) < PACK_COINS} on:click={pullPack}><img src={artUrl('icon-coin')} alt="星币" />{PACK_COINS} 抽 {PACK_CARDS} 张</button>
					<span class="g-tag">灵感粉 {dust}</span>
				</div>
			</section>
			{#each kinds as k}
				<section class="g-card">
					<div class="cap"><h3>{k.name}</h3><small>{owned.filter((c) => c.kind === k.id).length} / 12</small></div>
					<div class="hand">
						{#each cards.filter((c) => c.kind === k.id) as card (card.id)}
							{#if have.has(card.id)}
								<button type="button" class="card rare-{card.rare}" on:click={() => (looked = card)}><img src={artUrl(`card-${card.id}`)} alt="" loading="lazy" /><b>{card.name}</b><small>{rareNames[card.rare]}</small></button>
							{:else}
								<button type="button" class="card is-missing" disabled={dust < dustCost[card.rare]} aria-label={`用 ${dustCost[card.rare]} 灵感粉换一张${rareNames[card.rare]}卡`} on:click={() => make(card)}><span class="back">?</span><b>{rareNames[card.rare]}</b><small>{dustCost[card.rare]} 粉换</small></button>
							{/if}
						{/each}
					</div>
				</section>
			{/each}
		</div>
	{:else}
		<div class="wrap">
			<section class="g-card">
				<div class="cap"><h3>收着的配方</h3><small>画出来的成品会自己贴上来，标个满不满意，好的排前面</small></div>
				{#if book.length}
					<div class="recipes">
						{#each shelf as row (row.join())}
							{@const b = brew(row)}
							{@const drawn = pictureOf(b, pictures)}
							{@const said = verdicts.get(rowKey(row))}
							<div class="shelf" class:is-bad={said === '-'}>
							<button type="button" class="recipe" on:click={() => reopen(row)}>
								{#if drawn}<img class="drawn" src={imageThumbUrl(drawn.url)} alt="画出来的成品" on:error={(e) => fallbackToOriginal(e, drawn?.url ?? '')} data-halo-recipe-drawn />{:else}<span class="fan">{#each b.ids.slice(0, 3) as id}<img src={artUrl(`card-${id}`)} alt="" />{/each}</span>{/if}
								<span><b>{b.name}</b><small>{'★'.repeat(b.stars)} · {b.ids.map((id) => cardOf(id)?.name).join('、')}</small></span>
							</button>
							<div class="said" role="group" aria-label={`${b.name}操作`}>
								<button type="button" class="g-btn is-small is-sky" data-halo-alchemy-rebrew on:click={() => again(row)}>回锅微调</button>
								{#if drawn || said}
									<button type="button" class="g-btn is-small" class:is-mint={said === '+'} aria-pressed={said === '+'} on:click={() => judge(row, '+')}>满意</button>
									<button type="button" class="g-btn is-small" class:is-coral={said === '-'} aria-pressed={said === '-'} on:click={() => judge(row, '-')}>不满意</button>
								{/if}
							</div>
							</div>
						{/each}
					</div>
				{:else}<p>还没有收藏。炼成一张配方后点「收进配方本」。</p>{/if}
			</section>
			<section class="g-card">
				<div class="cap"><h3>隐藏组合</h3><small>找到 {foundCount} / {secrets.length}，每个奖 {SECRET_COINS} 星币</small></div>
				<div class="secrets">
					{#each secrets as s (s.id)}
						{@const known = $save.own.includes(`secret.${s.id}`)}
						<button type="button" class:is-known={known} disabled={!known || !s.need.every((id) => have.has(id))} on:click={() => again(s.need)}>
							<b>{known ? s.name : '？？？'}</b><small>{known ? s.need.map((id) => cardOf(id)?.name).join(' + ') : s.hint}</small>
						</button>
					{/each}
				</div>
			</section>
		</div>
	{/if}
</div>

{#if pulled}
	<div class="g-veil">
		<div class="g-sheet wide" role="dialog" aria-label="抽到的卡">
			<h3>{turned < pulled.length ? '翻开看看…' : `抽到 ${pulled.length} 张`}</h3>
			<div class="pulled">
				{#each pulled as { card, again: twice }, i}
					<div class="card rare-{card.rare}" class:is-shut={i >= turned}>
						{#if i < turned}<img src={artUrl(`card-${card.id}`)} alt="" /><b>{card.name}</b><small>{twice ? `重复，+${dustFor[card.rare]} 粉` : `新的 · ${rareNames[card.rare]}`}</small>{:else}<span class="back"><img src={artUrl('icon-pack')} alt="" /></span>{/if}
					</div>
				{/each}
			</div>
			<div class="g-acts"><button type="button" class="g-btn is-gold" on:click={() => (turned < (pulled?.length ?? 0) ? (turned = pulled?.length ?? 0) : (pulled = null))}>{turned < pulled.length ? '全翻开' : '收下'}</button></div>
		</div>
	</div>
{:else if result}
	{@const b = result.brew}
	<div class="g-veil">
		<div class="g-sheet wide" role="dialog" aria-label="炼成的配方">
			<div class="spread">{#each b.ids as id, i}<img src={artUrl(`card-${id}`)} alt={cardOf(id)?.name} style:--r={`${(i - (b.ids.length - 1) / 2) * 7}deg`} />{/each}</div>
			<h3>{b.name}</h3>
			<p class="stars" aria-label={`${b.stars} 星`}>{'★'.repeat(b.stars)}<i>{'★'.repeat(5 - b.stars)}</i> <small>{b.score} 分</small></p>
			<div class="got">
				{#each b.found as s}<span class="g-tag is-secret">隐藏组合「{s.name}」{result.fresh.includes(s.name) ? '，第一次发现！' : ''}</span>{/each}
				{#each b.shared as t}<span class="g-tag">{t.tag} ×{t.n}</span>{/each}
				{#if result.theme}<span class="g-tag is-secret">完成今天的主题</span>{/if}
				{#if result.school}<span class="g-tag is-secret" data-halo-alchemy-result-school={result.school.id}>大师流派「{result.school.name}」</span>{/if}
				{#if result.sparked}<span class="g-tag is-secret">真活火种 +{SPARK_SCORE_BONUS} 分</span>{/if}
				{#if result.resonance}<span class="g-tag is-secret">图库共鸣「{result.resonance.albumName}」</span>{/if}
				{#if result.dust}<span class="g-tag">灵感粉 +{result.dust}</span>{/if}
				{#if result.coins}<span class="g-tag"><img src={artUrl('icon-coin')} alt="星币" />+{result.coins}</span>{/if}
			</div>
			<p class="prompt">{result.prompt}</p>
			<div class="g-acts">
				<button type="button" class="g-btn is-coral" data-halo-alchemy-studio on:click={() => result && void toStudio(result.prompt)}>带去生图工作台</button>
				<button
					type="button"
					class="g-btn is-mint"
					data-halo-alchemy-save-prompt
					disabled={savingPrompt || savedPrompts.has(result.prompt)}
					on:click={() => result && void saveAsPrompt(result.brew, result.prompt)}
				>
					{savedPrompts.has(result.prompt) ? '已存为提示词' : savingPrompt ? '正在存…' : '存为提示词'}
				</button>
				<button type="button" class="g-btn" on:click={() => result && copy(result.prompt)}>复制提示词</button>
				<button type="button" class="g-btn" aria-pressed={saved} on:click={() => keep(b)}>{saved ? '已收进配方本' : '收进配方本'}</button>
				<button type="button" class="g-btn" on:click={() => (result = null)}>接着炼</button>
			</div>
			<small>到了工作台，点「生成」才会真的画图。</small>
		</div>
	</div>
{:else if looked}
	<div class="g-veil">
		<div class="g-sheet" role="dialog" aria-label={looked.name}>
			<img class="big rare-{looked.rare}" src={artUrl(`card-${looked.id}`)} alt="" />
			<h3>{looked.name}</h3>
			<p>{looked.text}</p>
			<div class="got"><span class="g-tag">{rareNames[looked.rare]}</span>{#each looked.tags as t}<span class="g-tag">{t}</span>{/each}</div>
			<div class="g-acts">
				<button type="button" class="g-btn is-gold" on:click={() => { if (looked) { pot = { ...pot, [looked.kind]: looked.id }; kind = looked.kind; } looked = null; tab = 'pot'; }}>放进锅里</button>
				<button type="button" class="g-btn" on:click={() => (looked = null)}>关上</button>
			</div>
		</div>
	</div>
{/if}

<style>
	.place {
		background: var(--lab) center / cover;
	}
	.wrap {
		display: grid;
		gap: 12px;
		max-width: 900px;
		margin: 0 auto;
		padding: 12px;
	}
	.theme {
		padding: 8px 14px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--gold);
	}
	.theme b,
	.theme small {
		display: block;
	}
	.theme small {
		color: #5a3c0c;
	}
	.theme.is-done {
		background: #c9f2dc;
	}
	.theme.is-res {
		background: #e7ddff;
	}
	.theme.is-res.is-done {
		background: #d8f5e5;
	}
	.pot-preview {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 6px;
		padding: 6px 10px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: rgba(255, 253, 248, 0.94);
	}
	.pot-preview .is-stars {
		background: var(--gold);
	}
	.pot-preview .is-school {
		background: color-mix(in srgb, var(--sch, #ffc83d) 42%, #fffdf8);
	}
	.from-art {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 7px 10px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--paper);
	}
	.from-art img {
		width: 44px;
		height: 44px;
		flex: none;
		border: 2px solid var(--ink);
		border-radius: 10px;
		object-fit: cover;
	}
	.from-art div {
		flex: 1;
		min-width: 0;
	}
	.from-art b,
	.from-art small {
		display: block;
	}
	.picker {
		width: 100%;
		margin-top: 6px;
	}
	.picker .cap {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 8px;
	}
	.picker-acts {
		display: inline-flex;
		align-items: center;
		gap: 6px;
	}
	.picker-albums {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-bottom: 8px;
	}
	.picker-albums button {
		min-height: 28px;
		padding: 0 9px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #f1e9ff;
		color: var(--ink);
		font-size: 11.5px;
		font-weight: 800;
		cursor: pointer;
	}
	.picker-albums button[aria-pressed='true'] {
		background: var(--gold);
	}
	.thumbs {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(64px, 1fr));
		gap: 7px;
	}
	.thumbs button {
		aspect-ratio: 1;
		padding: 0;
		overflow: hidden;
		border: 2.5px solid var(--ink);
		border-radius: 12px;
		background: var(--cream);
		cursor: pointer;
	}
	.thumbs img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.pot {
		position: relative;
		display: grid;
		justify-items: center;
		gap: 4px;
	}
	.slots {
		display: grid;
		grid-template-columns: repeat(6, minmax(0, 104px));
		gap: 8px;
		width: 100%;
		justify-content: center;
	}
	.slot {
		display: grid;
		justify-items: center;
		align-content: start;
		min-width: 0;
		padding: 4px 4px 5px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		color: var(--ink);
		cursor: pointer;
		transition: transform 0.3s, opacity 0.3s;
	}
	.slot.is-on {
		background: #ffe08a;
	}
	.slot img,
	.slot span {
		display: grid;
		place-items: center;
		width: 100%;
		aspect-ratio: 1;
		border-radius: 9px;
		object-fit: cover;
	}
	.slot span {
		border: 2px dashed #b7a5cc;
		color: #9a86b4;
		font-size: 26px;
		font-weight: 800;
	}
	.slot small {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.cauldron {
		width: clamp(110px, 24vw, 170px);
		margin-top: -4px;
	}
	.is-boiling .slot {
		opacity: 0;
		transform: translateY(90px) scale(0.3);
	}
	.is-boiling .cauldron {
		animation: boil 0.16s 5 alternate;
	}
	@keyframes boil {
		to {
			transform: translateY(-5px) rotate(3deg) scale(1.05);
		}
	}
	.acts {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 8px;
	}
	.near-clue {
		width: 100%;
		margin: 4px 0 0;
		padding: 6px 11px;
		border: 2.5px dashed var(--ink);
		border-radius: 13px;
		background: #fff5cc;
		color: var(--ink);
		font-size: 12px;
		line-height: 1.45;
		text-align: left;
	}
	.kinds {
		display: grid;
		grid-template-columns: repeat(6, 1fr);
		gap: 5px;
		margin-bottom: 9px;
	}
	.kinds button {
		min-height: 34px;
		padding: 0;
		border: 2px solid var(--ink);
		border-radius: 10px;
		background: #ece4ff;
		color: var(--ink);
		font-size: 13px;
		font-weight: 800;
		cursor: pointer;
	}
	.kinds button[aria-pressed='true'] {
		background: var(--gold);
	}
	.hand {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
		gap: 8px;
	}
	.card {
		display: grid;
		justify-items: center;
		align-content: start;
		min-width: 0;
		padding: 4px 4px 6px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: #f1ecfa;
		color: var(--ink);
		text-align: center;
	}
	button.card {
		cursor: pointer;
	}
	.card img,
	.back {
		display: grid;
		place-items: center;
		width: 100%;
		aspect-ratio: 1;
		border-radius: 9px;
		object-fit: cover;
	}
	.card b {
		font-size: 12.5px;
		line-height: 1.35;
	}
	.card small {
		font-size: 11px;
	}
	.card.rare-1 {
		background: #cfeaff;
	}
	.card.rare-2,
	.big.rare-2 {
		background: linear-gradient(135deg, #ffe28a, #ffb3d9 45%, #a9d6ff 75%, #c8ffd9);
	}
	.card.is-in {
		outline: 4px solid var(--coral);
	}
	.card.is-missing {
		border-style: dashed;
		background: #e4dcef;
		cursor: pointer;
	}
	.card.is-missing:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.back {
		background: #8f78c9;
		color: #fff;
		font-size: 34px;
		font-weight: 900;
	}
	.back img {
		width: 70%;
		aspect-ratio: auto;
	}
	.is-missing .back {
		background: #b3a3cf;
	}
	.tip {
		margin: 8px 0 0;
	}
	.packs {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px 12px;
	}
	.packs > img {
		width: 62px;
	}
	.packs > div:nth-child(2) {
		flex: 1 1 200px;
	}
	.packs small {
		display: block;
	}
	.buy {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
	}
	.cap {
		display: flex;
		align-items: baseline;
		gap: 10px;
		margin-bottom: 8px;
	}
	h3 {
		margin: 0;
		font-size: 17px;
		font-weight: 900;
	}
	.recipes,
	.secrets {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(250px, 100%), 1fr));
		gap: 8px;
	}
	.recipe,
	.secrets button {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
		padding: 6px 10px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: #fff3d3;
		color: var(--ink);
		text-align: left;
		cursor: pointer;
	}
	.recipe small,
	.secrets small {
		display: block;
		line-height: 1.35;
	}
	.shelf {
		display: grid;
		align-content: start;
		gap: 6px;
		min-width: 0;
	}
	.shelf.is-bad .recipe {
		opacity: 0.6;
	}
	.drawn {
		flex: none;
		width: 72px;
		height: 72px;
		border: 2px solid var(--ink);
		border-radius: 11px;
		object-fit: cover;
	}
	.said {
		display: flex;
		gap: 6px;
	}
	.fan {
		display: flex;
		flex: none;
	}
	.fan img {
		width: 44px;
		height: 44px;
		border: 2px solid var(--ink);
		border-radius: 9px;
		object-fit: cover;
	}
	.fan img + img {
		margin-left: -20px;
	}
	.secrets button {
		display: block;
		background: #ddd3ea;
	}
	.secrets button:disabled {
		cursor: default;
	}
	.secrets button.is-known {
		background: #ffe9a8;
	}
	.wide {
		width: min(620px, 100%);
	}
	.pulled {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 8px;
		margin-top: 8px;
	}
	.pulled .card {
		width: 104px;
		min-height: 146px;
	}
	.pulled .card:not(.is-shut) {
		animation: g-pop 0.24s cubic-bezier(0.2, 1.5, 0.4, 1);
	}
	.is-shut {
		background: #8f78c9;
	}
	.spread {
		display: flex;
		justify-content: center;
		padding: 6px 0 10px;
	}
	.spread img {
		width: clamp(64px, 19%, 104px);
		margin: 0 -7px;
		border: 3px solid var(--ink);
		border-radius: 13px;
		background: var(--paper);
		transform: rotate(var(--r));
	}
	.stars {
		color: #ee9d12;
		font-size: 20px;
	}
	.stars i {
		color: #d9cce6;
		font-style: normal;
	}
	.got {
		display: flex;
		flex-wrap: wrap;
		justify-content: center;
		gap: 5px;
	}
	.got img {
		width: 16px;
	}
	.is-secret {
		background: var(--gold);
	}
	.g-sheet .prompt {
		max-height: 170px;
		margin: 10px 0 0;
		padding: 9px 12px;
		overflow: auto;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: var(--paper);
		text-align: left;
		user-select: text;
	}
	.g-sheet > small {
		display: block;
		margin-top: 9px;
	}
	.big {
		width: min(240px, 70%);
		padding: 7px;
		border: 4px solid var(--ink);
		border-radius: 20px;
		background: #cfeaff;
	}
	.text-picker {
		display: grid;
		gap: 8px;
		margin-top: 8px;
		text-align: left;
	}
	.idea-row {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.idea-row input {
		flex: 1 1 200px;
		min-width: 0;
		min-height: 36px;
		padding: 0 10px;
		border: 2.5px solid var(--ink);
		border-radius: 11px;
		background: var(--paper);
		color: var(--ink);
		font-size: 13px;
	}
	.fill-secret {
		margin-left: 6px;
		vertical-align: middle;
	}
	.near-clue.is-idea {
		background: #def7ec;
		color: #165e3b;
	}
	@media (max-width: 599px) {
		.slots {
			gap: 4px;
		}
		.slot {
			padding: 3px 2px;
			border-width: 2px;
			border-radius: 10px;
		}
		.slot small {
			font-size: 10.5px;
		}
		.pulled .card {
			width: 92px;
			min-height: 134px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.is-boiling .cauldron,
		.pulled .card:not(.is-shut) {
			animation: none;
		}
	}
</style>
