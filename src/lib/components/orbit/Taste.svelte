<script lang="ts">
	// 我的眼光: whom one mostly picks while the names are covered, and every play that comes up in real
	// work, with where to find it and what is left of it today.
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { forgetAutoCorrection, listAutoCorrections, type AutoCorrection } from '$lib/apis/auto';
	import {
		getImageDefaultModel,
		setImageDefaultModel,
		type ImageDefaultModelCandidate,
		type ImageDefaultModelState
	} from '$lib/apis/image-default-model';
	import { getImageTaste, type ImageTaste } from '$lib/apis/image-studio';
	import {
		config,
		models,
		modelsStatus,
		settings,
		showChatHistory,
		showTaskInbox,
		user
	} from '$lib/stores';
	import { resolveModelSelectionId } from '$lib/utils/model-identity';
	import { knownModels, libraryDestinations, teamsDestination, toolboxDestinations } from '$lib/utils/destinations';
	import { formatError } from '$lib/utils/format-error';
	import { saveUserSettingsPatch } from '$lib/utils/user-settings';
	import { artUrl } from './art';
	import Arena from './Arena.svelte';
	import { towerModeLabel, towerProfileOf } from './auto-tower';
	import { FAVOURITE, nameOfModel, tasteList, type TasteOf } from './blind';
	import { INTEL_TAGS, intelProfileOf } from './intel-officer';
	import { MUTABLE, offPlays, setOff } from './off';
	import { leftToday } from './perk';
	import { plays } from './plays';
	import { dispatchFromPort, matchTasteChatModel, matchTasteImageModel } from './port-ops';
	import { reviewStatsOf } from './review-score';
	import { num, save } from './save';
	import { play } from './sfx';
	import { collectedSpecialties, TAKEOUT_SPECIALTIES } from './takeout-data';
	import { commanderPersonaOf, dailyPlayPicksOf } from './taste-profile';

	/** out of the port, to the page of a play */
	export let leave: () => void;

	const BOARD = 5;
	const boards: Array<{ of: TasteOf; name: string; empty: string }> = [
		{ of: 'i', name: '画画，你常挑', empty: '生图开着「对比」时蒙眼挑几次，这里就会有数。' },
		{ of: 'd', name: '回答，你常挑', empty: '讨论或聊天对比里打开「蒙眼比」挑几次，这里就会有数。' }
	];
	let themes: ImageTaste[] = [];
	$: known = themes.map((t) => ({ ...t, by: nameOfModel($save, t.model) })).filter((t) => t.by);
	let imageDefaults: ImageDefaultModelState | null = null;
	let savingChatKey = '';
	let chatDefaultNote = '';
	let undoChatModels: string[] | null = null;
	let savingImgKey = '';
	let imgDefaultNote = '';
	let undoImgModel: string | null | undefined = undefined;
	let arenaOpen = false;
	$: currentChatDefault = resolveModelSelectionId($models as never, ($settings?.models ?? [])[0] ?? '');
	$: currentImageDefault = imageDefaults ? (imageDefaults.model ?? imageDefaults.default_id ?? '') : '';
	const matchChat = (row: { key: string; name: string }, list: unknown) =>
		matchTasteChatModel(row, list as Parameters<typeof matchTasteChatModel>[1]);

	onMount(() => {
		getImageTaste(localStorage.token).then(
			(found) => (themes = found.themes),
			() => undefined // the boards say enough
		);
		getImageDefaultModel(localStorage.token).then(
			(found) => (imageDefaults = found),
			() => undefined
		);
		listAutoCorrections(localStorage.token).then(
			(found) => (learned = found),
			() => undefined // what it learned is only not shown
		);
	});

	async function adoptChatDefault(rowKey: string, target: { id: string; name: string }) {
		if (savingChatKey) return;
		savingChatKey = rowKey;
		const before = $settings;
		const prev = Array.isArray(before?.models) ? [...before.models] : [];
		try {
			await saveUserSettingsPatch(localStorage.token, { models: [target.id] });
			settings.set({ ...before, models: [target.id] });
			undoChatModels = prev;
			chatDefaultNote = `已将「${target.name}」设为默认对话模型`;
			play('gem');
			toast.success(chatDefaultNote);
		} catch (error) {
			play('no');
			toast.error(formatError(error, '没换成默认对话模型，请稍后再试'));
		} finally {
			savingChatKey = '';
		}
	}

	async function undoChatDefault() {
		if (savingChatKey || undoChatModels === null) return;
		savingChatKey = '__undo__';
		const before = $settings;
		const prev = undoChatModels;
		try {
			await saveUserSettingsPatch(localStorage.token, { models: prev });
			settings.set({ ...before, models: prev });
			undoChatModels = null;
			chatDefaultNote = '已恢复原来的默认对话模型';
			play('snap');
		} catch (error) {
			play('no');
			toast.error(formatError(error, '没能撤回默认模型'));
		} finally {
			savingChatKey = '';
		}
	}

	function chatWithTasteModel(modelId: string) {
		play('tap');
		void dispatchFromPort(
			{ to: 'chat', models: [modelId], ownerId: $user?.id },
			{
				go: (href) => {
					leave();
					void goto(href);
				}
			}
		);
	}

	async function adoptImageDefault(rowKey: string, candidate: ImageDefaultModelCandidate) {
		if (savingImgKey) return;
		savingImgKey = rowKey;
		const prev = imageDefaults?.model ?? null;
		try {
			const next = await setImageDefaultModel(localStorage.token, candidate.id);
			imageDefaults = next;
			undoImgModel = prev;
			imgDefaultNote = `已将「${candidate.name}」设为默认生图模型`;
			play('gem');
			toast.success(imgDefaultNote);
		} catch (error) {
			play('no');
			toast.error(formatError(error, '没换成默认生图模型，请稍后再试'));
		} finally {
			savingImgKey = '';
		}
	}

	async function undoImageDefault() {
		if (savingImgKey || undoImgModel === undefined) return;
		savingImgKey = '__undo__';
		const prev = undoImgModel;
		try {
			const next = await setImageDefaultModel(localStorage.token, prev);
			imageDefaults = next;
			undoImgModel = undefined;
			imgDefaultNote = '已恢复原来的默认生图模型';
			play('snap');
		} catch (error) {
			play('no');
			toast.error(formatError(error, '没能撤回默认生图模型'));
		} finally {
			savingImgKey = '';
		}
	}
	/** what 自动分流 goes by: the requests one moved to another mode */
	let learned: AutoCorrection[] = [];
	async function forget(one: AutoCorrection) {
		try {
			await forgetAutoCorrection(localStorage.token, one.id);
			learned = learned.filter((other) => other.id !== one.id);
		} catch (error) {
			toast.error(formatError(error, '没删掉，请再试一次'));
		}
	}

	// only what this account can open
	$: list = knownModels($models as Parameters<typeof knownModels>[0], $modelsStatus);
	$: pages = new Set(['chat', ...[...libraryDestinations($config, $user, list), ...toolboxDestinations($user)].map((d) => d.key), ...(teamsDestination($config, $user, list) ? ['teams'] : [])]);
	$: open = plays.filter((play) => pages.has(play.page));
	$: away = plays.filter((play) => $offPlays.has(play.id));
	$: played = open.filter((play) => play.told($save) && !$offPlays.has(play.id));
	$: unmet = open.filter((play) => !play.told($save) && !$offPlays.has(play.id));
	$: activeOpen = open.filter((play) => !$offPlays.has(play.id));
	$: persona = commanderPersonaOf($save);
	$: todayPicks = dailyPlayPicksOf($save, activeOpen, 3);
	$: reviewBoard = reviewStatsOf($save);
	$: intelProfile = intelProfileOf($save);
	$: favIntelMeta = intelProfile.favoriteTag ? INTEL_TAGS.find((t) => t.key === intelProfile.favoriteTag) : null;
	$: towerProfile = towerProfileOf($save);
	$: deliveryStats = {
		takeoutDone: num($save, 'tk.done'),
		specialties: collectedSpecialties($save).length,
		inspectFiles: num($save, 'inspect.files'),
		inspectFlagged: num($save, 'inspect.flagged'),
		bingoCards: num($save, 'bingo.cards'),
		bingoCaught: num($save, 'bingo.caught'),
		pmRounds: num($save, 'pmatch.rounds'),
		pmWins: num($save, 'pmatch.wins'),
		forgeMixes: num($save, 'forge.mixes')
	};
	$: hasDeliveryStats =
		deliveryStats.takeoutDone > 0 ||
		deliveryStats.specialties > 0 ||
		deliveryStats.inspectFiles > 0 ||
		deliveryStats.bingoCards > 0 ||
		deliveryStats.pmRounds > 0 ||
		deliveryStats.forgeMixes > 0;

	const dialogs = { history: showChatHistory, inbox: showTaskInbox };
	function go(play: { href: string; open?: keyof typeof dialogs }) {
		leave();
		if (play.open) dialogs[play.open].set(true);
		else void goto(play.href);
	}
</script>

<div class="g-roll">
	<div class="wrap">
		<section class="g-card persona" aria-label="指挥官风格画像" data-halo-taste-persona>
			<div class="persona-head">
				<h3>我的指挥官画像 · {persona.title}</h3>
				<span class="g-tag">累计 {persona.total} 次真活玩法</span>
			</div>
			<p>{persona.summary}</p>
			<div class="dims">
				{#each persona.dims as d (d.id)}
					<div class="dim">
						<span><b>{d.label}</b><small>{d.count} 次</small></span>
						<span class="g-bar"><i style:width={`${d.pct}%`} style:background={d.color}></i></span>
					</div>
				{/each}
			</div>
			{#if todayPicks.length}
				<div class="today-picks" data-halo-taste-today>
					<b>今天干活时顺手能玩（今日仍有星币）</b>
					<div class="tp-row">
						{#each todayPicks as play (play.id)}
							<button type="button" class="tp-btn" data-halo-taste-pick={play.id} on:click={() => go(play)}>
								<img src={artUrl(play.icon)} alt="" />
								<span><b>{play.name}</b><small>{play.told($save) || '还没试过 · 点此直达'}</small></span>
							</button>
						{/each}
					</div>
				</div>
			{/if}
		</section>
		<div class="two">
			{#each boards as board (board.of)}
				{@const rows = tasteList($save, board.of).slice(0, BOARD)}
				<section class="g-card" aria-label={board.name}>
					<div class="board-head">
						<h3>{board.name}</h3>
						{#if board.of === 'd'}
							<button
								type="button"
								class="taste-act is-gold"
								data-halo-taste-open-arena
								on:click={() => { arenaOpen = true; play('tap'); }}
							>
								真题擂台 ›
							</button>
						{/if}
					</div>
					{#if rows.length}
						<ol>
							{#each rows as row (row.key)}
								{@const chatModel = board.of === 'd' ? matchChat(row, $models) : null}
								{@const imgModel = board.of === 'i' && imageDefaults ? matchTasteImageModel(row, imageDefaults.candidates ?? []) : null}
								<li>
									<b>{row.name}</b>
									<small>{row.shown} 次里挑中 {row.won} 次</small>
									<span class="g-bar"><i style:width={`${Math.round((row.won / row.shown) * 100)}%`}></i></span>
									{#if chatModel}
										<span class="taste-acts">
											{#if chatModel.id === currentChatDefault}
												<span class="g-tag" data-halo-taste-chat-current={row.key}>当前默认</span>
											{:else}
												<button
													type="button"
													class="taste-act is-mint"
													disabled={!!savingChatKey}
													data-halo-taste-chat-default={row.key}
													on:click={() => void adoptChatDefault(row.key, chatModel)}
												>
													{savingChatKey === row.key ? '切换中…' : '设为默认对话'}
												</button>
											{/if}
											<button
												type="button"
												class="taste-act is-sky"
												data-halo-taste-chat-go={row.key}
												on:click={() => chatWithTasteModel(chatModel.id)}
											>
												开聊 ›
											</button>
										</span>
									{:else if imgModel}
										<span class="taste-acts">
											{#if imgModel.id === currentImageDefault}
												<span class="g-tag" data-halo-taste-img-current={row.key}>当前默认</span>
											{:else}
												<button
													type="button"
													class="taste-act is-mint"
													disabled={!!savingImgKey}
													data-halo-taste-img-default={row.key}
													on:click={() => void adoptImageDefault(row.key, imgModel)}
												>
													{savingImgKey === row.key ? '切换中…' : '设为默认生图'}
												</button>
											{/if}
										</span>
									{/if}
								</li>
							{/each}
						</ol>
						{#if board.of === 'd' && chatDefaultNote}
							<p class="taste-note" role="status" data-halo-taste-chat-note>
								{chatDefaultNote}
								{#if undoChatModels !== null}
									<button type="button" class="hush" disabled={!!savingChatKey} data-halo-taste-chat-undo on:click={() => void undoChatDefault()}>撤回</button>
								{/if}
							</p>
						{/if}
						{#if board.of === 'i' && imgDefaultNote}
							<p class="taste-note" role="status" data-halo-taste-img-note>
								{imgDefaultNote}
								{#if undoImgModel !== undefined}
									<button type="button" class="hush" disabled={!!savingImgKey} data-halo-taste-img-undo on:click={() => void undoImageDefault()}>撤回</button>
								{/if}
							</p>
						{/if}
						{#if rows[0].shown < FAVOURITE.shown}<p>出场满 {FAVOURITE.shown} 次以后才说得准。</p>{/if}
						{#if board.of === 'i' && known.length}<p>{known.map((t) => `画「${t.name}」多半挑 ${t.by}`).join('，')}。</p>{/if}
					{:else}
						<p>{board.empty}</p>
					{/if}
				</section>
			{/each}
		</div>

		<div class="two">
			<section class="g-card" aria-label="船员挑刺战绩" data-halo-taste-reviews>
				<h3>交叉复核 · 船员战绩</h3>
				{#if reviewBoard.length}
					<ol>
						{#each reviewBoard as row (row.who)}
							<li>
								<b>{row.name}</b>
								<small>复核 {row.reviewed} 次 · 硬伤 {row.hit} · 补充 {row.plus} · 挑刺 {row.nit}{#if row.caughtOnMe} · 被抓 {row.caughtOnMe}{/if}</small>
								<span class="g-bar"><i style:width={`${row.reviewed ? Math.round(((row.hit + row.plus) / row.reviewed) * 100) : 0}%`}></i></span>
							</li>
						{/each}
					</ol>
				{:else}
					<p>让 Claude、Codex、AGY 互相复核报告后，在报告底部点一下评价，这里就会记战绩。</p>
				{/if}
			</section>

			<section class="g-card" aria-label="精答情报官档案" data-halo-taste-intel>
				<h3>精答 · 情报官档案</h3>
				{#if intelProfile.runs > 0}
					<p class="intel-stat">
						已参与 <b>{intelProfile.runs}</b> 次搜证，共标记 <b>{intelProfile.picks}</b> 份资料，引用命中率 <b>{intelProfile.hitRate}%</b>
						{#if favIntelMeta} · 最常用「{favIntelMeta.label}」{/if}。
					</p>
					<ol>
						{#each INTEL_TAGS as meta (meta.key)}
							<li>
								<b>{meta.label}</b>
								<small>{intelProfile.tags[meta.key]} 次</small>
								<span class="g-bar"><i style:width={`${intelProfile.picks ? Math.round((intelProfile.tags[meta.key] / intelProfile.picks) * 100) : 0}%`}></i></span>
							</li>
						{/each}
					</ol>
				{:else}
					<p>精答查网页时，点开星点贴上「官方」「重点」或「存疑」，答完这里会记下你看得准不准。</p>
				{/if}
			</section>
		</div>

		<div class="two">
			<section class="g-card" aria-label="塔台调度档案" data-halo-taste-tower>
				<h3>自动分流 · 塔台调度档案</h3>
				{#if learned.length}
					<p class="intel-stat">它学了你 <b>{learned.length}</b> 次纠正，判断时会参考最近的几条{#if towerProfile.since !== null}：{#if towerProfile.before !== null}学之前派得准 <b>{towerProfile.before}%</b>，{/if}学之后派得准 <b>{towerProfile.since}%</b>{/if}。</p>
					<ul class="taught" data-halo-taste-learned>
						{#each learned as one (one.id)}
							<li><span>{one.question}</span><small>{towerModeLabel(one.mode)} → {towerModeLabel(one.right)}</small><button type="button" class="hush" aria-label={`忘掉这条：${one.question}`} on:click={() => forget(one)}>忘掉</button></li>
						{/each}
					</ul>
				{/if}
				{#if towerProfile.guesses > 0 || towerProfile.fit + towerProfile.miss > 0}
					<p class="intel-stat">
						{#if towerProfile.guesses > 0}
							预判 <b>{towerProfile.guesses}</b> 次（默契命中率 <b>{towerProfile.hitRate}%</b>）
						{/if}
						{#if towerProfile.fit + towerProfile.miss > 0}
							{towerProfile.guesses > 0 ? ' · ' : ''}评价 <b>{towerProfile.fit + towerProfile.miss}</b> 次（派得准 <b>{towerProfile.fitRate}%</b>）
						{/if}
					</p>
					{@const totalModes = towerProfile.byMode.reduce((sum, m) => sum + m.count, 0)}
					{#if totalModes > 0}
						<ol>
							{#each towerProfile.byMode.filter((m) => m.count > 0) as row (row.mode)}
								<li>
									<b>{row.label}</b>
									<small>{row.count} 次</small>
									<span class="g-bar"><i style:width={`${Math.round((row.count / totalModes) * 100)}%`}></i></span>
								</li>
							{/each}
						</ol>
					{/if}
				{:else}
					<p>用自动分流时猜一下会派去哪，或点一下「派得准 / 该换方式」，这里会记下你猜得准不准。</p>
				{/if}
			</section>

			<section class="g-card" aria-label="交付与工坊档案" data-halo-taste-delivery>
				<h3>交付与工坊档案</h3>
				{#if hasDeliveryStats}
					<ol>
						{#if deliveryStats.takeoutDone > 0 || deliveryStats.specialties > 0}
							<li>
								<b>星海便当</b>
								<small>送达 {deliveryStats.takeoutDone} 份 · 特产 {deliveryStats.specialties}/{TAKEOUT_SPECIALTIES.length}</small>
								<span class="g-bar"><i style:width={`${Math.round((deliveryStats.specialties / TAKEOUT_SPECIALTIES.length) * 100)}%`}></i></span>
							</li>
						{/if}
						{#if deliveryStats.inspectFiles > 0}
							<li>
								<b>验船安检</b>
								<small>核对 {deliveryStats.inspectFiles} 个文件 · 标疑 {deliveryStats.inspectFlagged} 处</small>
								<span class="g-bar"><i style:width="100%"></i></span>
							</li>
						{/if}
						{#if deliveryStats.bingoCards > 0}
							<li>
								<b>验收宾果</b>
								<small>核验 {deliveryStats.bingoCards} 张卡 · 抓出 {deliveryStats.bingoCaught} 项待补</small>
								<span class="g-bar"><i style:width="100%"></i></span>
							</li>
						{/if}
						{#if deliveryStats.pmRounds > 0 || deliveryStats.forgeMixes > 0}
							<li>
								<b>画室互动</b>
								<small>连连看 {deliveryStats.pmWins}/{deliveryStats.pmRounds} 胜 · 暗房预热 {deliveryStats.forgeMixes} 次</small>
								<span class="g-bar"><i style:width={`${deliveryStats.pmRounds ? Math.round((deliveryStats.pmWins / deliveryStats.pmRounds) * 100) : 100}%`}></i></span>
							</li>
						{/if}
					</ol>
				{:else}
					<p>给跑任务配星海便当、在协作台验船安检、核对验收宾果或玩图词连连看后，这里会汇总你的交付足迹。</p>
				{/if}
			</section>
		</div>

		{#if away.length}
			<section class="g-card" aria-label="关掉的玩法" data-halo-taste-off>
				<h3>你关掉的</h3>
				<ul class="plays">
					{#each away as play (play.id)}
						<li class="play">
							<img src={artUrl(play.icon)} alt="" />
							<div><b>{play.name}</b><small>{play.when}</small></div>
							<button type="button" class="g-btn is-small is-mint" aria-label={`打开${play.name}`} on:click={() => setOff(play.id, false)}>打开</button>
						</li>
					{/each}
				</ul>
			</section>
		{/if}

		{#if played.length}
			<section class="g-card" aria-label="干活时玩过的" data-halo-taste-played>
				<h3>干活时玩过的</h3>
				<ul class="plays">
					{#each played as play (play.id)}
						{@const left = leftToday($save, play.kind)}
						<li class="play" data-halo-play={play.id}>
							<img src={artUrl(play.icon)} alt="" />
							<div>
								<b>{play.name}</b>
								<em>{play.told($save)}</em>
								<small>{play.when}</small>
								{#if left !== Infinity}<small class="left">{left ? `今天还有 ${left} 次有星币` : '今天的星币领完了，照样能玩'}</small>{/if}
							</div>
							<span class="does">
								{#if play.href || play.open}
									<button type="button" class="g-btn is-small" aria-label={`去${play.name}的地方`} on:click={() => go(play)}>去看看</button>
								{/if}
								{#if MUTABLE.has(play.id)}
									<button type="button" class="hush" aria-label={`以后别出${play.name}`} on:click={() => setOff(play.id, true)}>别出这个</button>
								{/if}
							</span>
						</li>
					{/each}
				</ul>
			</section>
		{/if}

		<section class="g-card" aria-label="干活时会碰到的玩法">
			<details open={!played.length}>
				<summary><h3>干活时会碰到的</h3><span>还有 {unmet.length} 种没玩过，机会到了自己会出现</span></summary>
				<ul class="plays">
					{#each unmet as play (play.id)}
						{@const left = leftToday($save, play.kind)}
						<li class="play" data-halo-play={play.id}>
							<img src={artUrl(play.icon)} alt="" />
							<div>
								<b>{play.name}</b>
								<small>{play.when}</small>
								{#if left !== Infinity}<small class="left">{left ? `今天还有 ${left} 次有星币` : '今天的星币领完了，照样能玩'}</small>{/if}
							</div>
							<span class="does">
								{#if play.href || play.open}
									<button type="button" class="g-btn is-small" aria-label={`去${play.name}的地方`} on:click={() => go(play)}>去看看</button>
								{/if}
								{#if MUTABLE.has(play.id)}
									<button type="button" class="hush" aria-label={`以后别出${play.name}`} on:click={() => setOff(play.id, true)}>别出这个</button>
								{/if}
							</span>
						</li>
					{/each}
				</ul>
			</details>
		</section>
	</div>
</div>

{#if arenaOpen}
	<Arena on:close={() => (arenaOpen = false)} />
{/if}

<style>
	.taught {
		display: grid;
		gap: 5px;
		max-height: 190px;
		margin: 6px 0;
		padding: 0;
		overflow: auto;
		list-style: none;
	}
	.taught li {
		display: flex;
		align-items: center;
		gap: 8px;
		font-size: 13px;
	}
	.taught span {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.taught small {
		flex: none;
	}
	.does {
		display: grid;
		flex: none;
		justify-items: center;
		gap: 4px;
	}
	.hush {
		min-height: 32px;
		padding: 2px 6px;
		border: 0;
		background: none;
		color: var(--soft);
		font-size: 11.5px;
		text-decoration: underline;
		cursor: pointer;
	}
	.wrap {
		display: grid;
		gap: 14px;
		padding: 14px;
	}
	.persona {
		display: grid;
		gap: 10px;
		background: linear-gradient(120deg, #fff5dc, #eef4ff);
	}
	.persona-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
	}
	.persona-head h3 {
		margin: 0;
	}
	.persona p {
		margin: 0;
	}
	.dims {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(118px, 100%), 1fr));
		gap: 8px;
	}
	.dim > span:first-child {
		display: flex;
		justify-content: space-between;
		font-size: 12.5px;
		margin-bottom: 3px;
	}
	.today-picks {
		display: grid;
		gap: 6px;
		padding-top: 8px;
		border-top: 2px dashed rgba(42, 20, 64, 0.16);
	}
	.today-picks > b {
		font-size: 13px;
	}
	.tp-row {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(195px, 100%), 1fr));
		gap: 7px;
	}
	.tp-btn {
		display: flex;
		align-items: center;
		gap: 7px;
		padding: 6px 8px;
		border: 2.5px solid var(--ink);
		border-radius: 13px;
		background: var(--paper);
		color: var(--ink);
		text-align: left;
		cursor: pointer;
	}
	.tp-btn img {
		width: 28px;
		height: 28px;
		flex: none;
		object-fit: contain;
	}
	.tp-btn span {
		min-width: 0;
	}
	.tp-btn b,
	.tp-btn small {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.two {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));
		gap: 14px;
	}
	h3 {
		margin: 0 0 6px;
		font-size: 16px;
		font-weight: 900;
	}
	ol,
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	ol li {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 2px 10px;
		padding: 5px 0;
	}
	ol small {
		flex: none;
	}
	ol b {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	ol .g-bar {
		flex: 0 0 100%;
	}
	.taste-acts {
		display: flex;
		flex: 0 0 100%;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		margin-top: 3px;
	}
	.taste-act {
		min-height: 28px;
		padding: 0 9px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
		color: var(--ink);
		font-size: 11.5px;
		font-weight: 800;
		cursor: pointer;
	}
	.taste-act.is-mint {
		background: #c8f3df;
	}
	.taste-act.is-sky {
		background: #cfe8ff;
	}
	.taste-act.is-gold {
		background: #ffe38f;
	}
	.board-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px;
		margin-bottom: 6px;
	}
	.board-head h3 {
		margin: 0;
	}
	.taste-act:disabled {
		opacity: 0.5;
		cursor: default;
	}
	.taste-note {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		color: #1e6b43;
		font-size: 12px;
		font-weight: 750;
	}
	p {
		margin: 6px 0 2px;
		color: var(--soft);
	}
	summary {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		gap: 0 10px;
		cursor: pointer;
	}
	summary h3 {
		display: inline;
	}
	summary span {
		color: var(--soft);
		font-size: 13px;
	}
	.plays {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr));
		gap: 0 22px;
		margin-top: 6px;
	}
	.play {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px 0;
		border-top: 2px dashed rgb(42 20 64 / 0.16);
	}
	.play img {
		flex: none;
		width: 44px;
		height: 44px;
		object-fit: contain;
	}
	.play div {
		flex: 1;
		min-width: 0;
	}
	.play b {
		margin-right: 6px;
		font-size: 15px;
		font-weight: 900;
	}
	.play em {
		color: #7a3fb4;
		font-size: 12.5px;
		font-style: normal;
		font-weight: 800;
	}
	.play small {
		display: block;
	}
	.left {
		opacity: 0.75;
	}
	.play button {
		flex: none;
	}
</style>
