<script lang="ts">
	// A team's work as a raid, over its progress: who stands in the way, who is being fought, who
	// stood up again. It reads; it starts and changes nothing, but for the reminder one may send
	// along with 押一关.
	import { onMount, tick } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { sendTeamMessage, type Acceptance, type LiveTask, type TeamDeployState } from '$lib/apis/teams';
	import { trackWaves } from '$lib/components/teams/deck/track';
	import { artUrl } from './art';
	import { clockOf } from './battle';
	import Battle from './Battle.svelte';
	import { bettable, betEnd, pick, pickedStage, REMINDER } from './bet';
	import { foldFight } from './fight-fold';
	import { launch } from './launch';
	import { crew } from './orbit';
	import { BET_COINS, marked, takePerk } from './perk';
	import { partyOf, raidOf, raidPaid, raidPays, raidView, releaseStage, spoilsOf, takeSpoils, type RaidStage } from './raid';
	import { add, change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';
	import { foeIn, styleFor } from './styles';
	import { calm } from './ui';

	export let teamId: string;
	export let owner: string;
	export let tasks: LiveTask[];
	/** the plan's waves of task keys, when it has them */
	export let layers: string[][] | null = null;
	export let states: Map<string, { status: string; sub_status: string }>;
	export let acceptance: Acceptance | null | undefined = undefined;
	export let finishedAt: number | null | undefined = undefined;
	export let phase = 'running';
	export let onPick: (task: string) => void = () => {};
	export let deploy: TeamDeployState | null | undefined = undefined;
	/** the team at work as a fight, the road on demand */
	export let big = false;
	/** still at work: the strip can be opened to the fight again */
	export let live = false;
	/** big: what each member did last, by its name */
	export let activity: Map<string, { text: string; ts: number }> | null = null;
	/** big: the tasks that wait for the user, and what opens them */
	export let needs: Map<string, { kind: 'reply' | 'fail' | 'runner'; text: string }> | null = null;
	export let onNeed: (task: string, kind: 'reply' | 'fail' | 'runner') => void = () => {};
	export let startedAt: number | null | undefined = undefined;

	$: world = styleFor($save, 'team');
	let road: HTMLElement;
	let ready = false;

	$: byId = new Map(tasks.map((t) => [t.id, t]));
	$: inOrder = trackWaves(tasks, states, layers).flatMap((w) => w.ids.map((id) => byId.get(id)!));
	$: raid = raidOf(teamId, inOrder, states, acceptance);
	$: release = releaseStage(deploy);
	$: stages = release ? [...raid.stages, release] : raid.stages;
	$: won = stages.filter((stage) => stage.state === 'won').length;
	$: paid = raidPaid($save, teamId);
	$: pays = raid.stars > 0 && raidPays(finishedAt);
	$: words = raid.stars
		? `通关 · ${raid.healed ? `回血 ${raid.healed} 次` : '没回过血'}`
		: raid.now
			? raid.now.state === 'stuck'
				? raid.now.task
					? `卡在「${raid.now.name}」`
					: '验收没全过'
				: `正在打「${raid.now.name}」`
			: raid.won
				? '在往下一关走'
				: '还没开打';

	// 押一关: which stage will be sent back
	let choosing = false;
	let target: RaidStage | null = null;
	let remind = true;
	let reminder = REMINDER;
	let sending = false;
	let sheet: HTMLElement;
	$: open = ready ? bettable(raid, phase) : [];
	$: bet = ready ? pickedStage($save, teamId, raid) : null;
	$: end = bet && betEnd(raid, bet, phase, acceptance, finishedAt);
	$: betPaid = marked($save, 'bet', teamId);
	$: canBet = open.length > 0 && !end && !betPaid && (!bet || bet.state !== 'won');
	$: if (!canBet) leave();
	// the stage was finished while one was still deciding
	$: if (target && !open.some((stage) => stage.id === target?.id)) target = null;
	$: early = !!target && target.state === 'ahead';
	const leave = () => {
		choosing = false;
		target = null;
	};
	async function aim(stage: RaidStage) {
		target = stage;
		remind = true;
		reminder = REMINDER;
		await tick();
		sheet?.scrollIntoView?.({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' });
	}
	async function place() {
		if (!target?.task || sending) return;
		const { task, name } = target;
		const words = early && remind ? reminder.trim() : '';
		sending = true;
		change((s) => pick(s, teamId, task));
		setMuted($save.pref.mute === true);
		play('snap');
		try {
			if (words) await sendTeamMessage(localStorage.token, teamId, task, words);
			toast.success(words ? `押了「${name}」，也提醒它了，开工时会带上` : `押了「${name}」`);
		} catch {
			toast.warning(`押了「${name}」，但提醒没送到，可以在任务里再说一次`);
		} finally {
			sending = false;
			leave();
		}
	}
	function settleBet() {
		if (!end || end.kind === 'void') return;
		const coins = BET_COINS[end.kind];
		setMuted($save.pref.mute === true);
		const hit = end.kind === 'hit';
		change((s) => {
			if (hit && !marked(s, 'bet', teamId)) add(s, 'bet.hit');
			takePerk(s, 'bet', teamId, coins);
		});
		play('coin');
		buzz(30);
	}

	onMount(() => {
		void openSave(owner).finally(() => (ready = true));
		const clock = setInterval(() => big && (now = Date.now() / 1000), 1000);
		return () => {
			clearInterval(clock);
			closeSave(owner);
		};
	});

	// --- as a fight ---
	let now = Date.now() / 1000;
	let stage: Battle;
	let showRoad = false;
	const NEED = { reply: '去回答', fail: '去处理', runner: '换执行来源' };
	$: memberOf = (one: RaidStage) => byId.get(one.task ?? '')?.member ?? '';
	$: need = inOrder.map((t) => ({ id: t.id, ...needs?.get(t.id) })).find((n) => n.kind) ?? null;
	$: fought = stages.filter((one) => one.state === 'fight');
	// of several at work at once the one that did something last
	$: news = fought
		.map((one) => ({ one, did: activity?.get(memberOf(one)) }))
		.sort((a, b) => (b.did?.ts ?? 0) - (a.did?.ts ?? 0))[0];
	$: step = deploy?.status === 'running' ? deploy.steps?.find((s) => s.status === 'running') : null;
	$: view = stages.length ? raidView(teamId, stages) : null;
	$: says = need?.text
		? need.text
		: step
			? `${step.label}${step.detail ? `：${step.detail}` : '…'}`
			: phase === 'paused'
				? '先停在这里，继续派发就接着打'
				: news?.did
					? news.did.text
					: fought.length
						? `正在做「${fought[0].name}」`
						: phase === 'completed'
							? '都打完了，在整理结果'
							: '在往下一关走';
	$: party = partyOf(stages, (one) => (one.step || !one.task ? one.name : memberOf(one) || one.name));
	// a stage beaten is the blow that fells its foe, and news of whoever is at it is a blow
	let beaten: Set<string> | null = null;
	let lastView = view;
	let heard = 0;
	$: strikes(view, stages, news?.did?.ts ?? 0);
	function strikes(next: typeof view, all: RaidStage[], ts: number) {
		if (!next) return;
		const over = new Set(all.filter((one) => one.state === 'won').map((one) => one.id));
		const fresh = beaten ? all.filter((one) => one.state === 'won' && !beaten?.has(one.id)) : [];
		const blow = { tag: '', kind: 'forge' as const, icon: 'icon-hammer', color: '#9bee78', failed: false, view: next };
		if (big && fresh.length && lastView) void stage?.strike([{ ...blow, before: lastView, fell: `「${fresh[fresh.length - 1].name}」打赢了` }]);
		else if (big && heard && ts > heard) void stage?.strike([{ ...blow, before: next, icon: 'icon-star', color: '#ffb94a' }]);
		beaten = over;
		lastView = next;
		heard = Math.max(heard, ts);
	}
	// the one being fought stays in sight
	$: if (road && raid.now) follow(raid.now.id);
	function follow(id: string) {
		const at = Array.from(road.children).find((el) => (el as HTMLElement).dataset.stage === id) as HTMLElement | undefined;
		if (at) road.scrollTo?.({ left: at.offsetLeft - road.clientWidth / 2 + at.clientWidth / 2, behavior: calm() ? 'auto' : 'smooth' });
	}
	function claim() {
		setMuted($save.pref.mute === true);
		change((s) => takeSpoils(s, teamId, raid));
		play('win');
		buzz([40, 40, 60]);
	}
</script>

{#if big && view}
	<div class="fight" data-halo-raid-fight>
		<Battle
			bind:this={stage}
			module="team"
			{view}
			{party}
			say={says}
			mood={need || phase === 'paused' ? 'pause' : 'fight'}
			halt={need ? '暂停 · 等你' : '已暂停派发'}
			label={`小队闯关：${view.title}，${says}`}
		>
			<svelte:fragment slot="clock">{#if startedAt}<span class="b-time">{clockOf(now - startedAt)}</span>{/if}</svelte:fragment>
			<svelte:fragment slot="side">
				{#if live || (phase !== 'completed' && phase !== 'cancelled' && phase !== 'failed')}
					<button type="button" class="b-chip" title="边等边去星港玩一会儿，成员提问可原地回答" data-halo-raid-port on:click={() => void launch('port')}>星港 ›</button>
				{/if}
				<button type="button" class="b-chip" aria-expanded={showRoad} data-halo-raid-road on:click={() => (showRoad = !showRoad)}>{showRoad ? '收起路线' : `路线 ${won}/${stages.length}`}</button>
				<button type="button" class="b-chip" aria-label="收成窄条" title="收成窄条" data-halo-battle-fold on:click={() => foldFight(true)}>收起</button>
			</svelte:fragment>
			<svelte:fragment slot="bar">
				{#if need?.kind}
					<button type="button" class="b-btn is-gold" data-halo-raid-need={need.kind} on:click={() => need?.kind && onNeed(need.id, need.kind)}><img src={artUrl('icon-mic')} alt="" />{NEED[need.kind]}</button>
				{/if}
				{#if canBet && !choosing}
					<button type="button" class="b-btn" data-halo-bet-big on:click={() => (showRoad = choosing = true)}><img src={artUrl('icon-hand')} alt="" />{bet ? '改押' : '押一关'}</button>
				{/if}
			</svelte:fragment>
		</Battle>
	</div>
{/if}
{#if raid.stages.length && (!big || showRoad)}
	<section class="raid" aria-label="闯关" data-halo-raid>
		<div class="head">
			<b>第 {Math.min(won + 1, stages.length)} / {stages.length} 关</b>
			{#if raid.stars}<span class="stars" aria-label={`${raid.stars} 星`}>{#each [1, 2, 3] as n}<i class:is-off={n > raid.stars}>★</i>{/each}</span>{/if}
			<small>{words}</small>
			{#if ready && pays}
				{#if paid}<small class="got">战利品已收</small>
				{:else}<button type="button" on:click={claim}><img src={artUrl('icon-chest')} alt="" />结算 {spoilsOf(raid)}{raid.stars === 3 ? ' 和星糖' : ''}</button>{/if}
			{/if}
			{#if live && !big}
				<button type="button" class="bet" title="边等边去星港玩一会儿，成员提问可原地回答" data-halo-raid-port on:click={() => void launch('port')}>星港 ›</button>
				<button type="button" class="bet" data-halo-battle-unfold on:click={() => foldFight(false)}>展开战斗</button>
			{/if}
			{#if canBet}
				<button type="button" class="bet" aria-pressed={choosing} on:click={() => (choosing ? leave() : (choosing = true))} data-halo-bet
					><img src={artUrl('icon-hand')} alt="" />{choosing ? '不押了' : bet ? '改押' : '押一关'}</button
				>
			{/if}
		</div>
		{#if choosing && !target}<p class="ask" data-halo-bet-ask>你觉得哪一关会被打回？点亮着的那几关。</p>{/if}
		<ol bind:this={road} class:is-choosing={choosing}>
			{#each stages as stage, i (stage.id)}
				{@const aimable = choosing && open.some((one) => one.id === stage.id)}
				<li data-stage={stage.id} class="is-{stage.state}" class:is-guard={stage.guard} class:is-open={aimable} class:is-aimed={target?.id === stage.id}>
					<button
						type="button"
						disabled={choosing ? !aimable : !stage.task}
						title={stage.name}
						aria-label={`第 ${i + 1} 关 ${stage.name}：${{ ahead: '还没到', fight: '正在打', stuck: '卡住了', won: '打赢了' }[stage.state]}${stage.healed ? `，回血 ${stage.healed} 次` : ''}`}
						on:click={() => (choosing ? aim(stage) : stage.task && onPick(stage.task))}
					>
						<span class="foe">
							<img src={artUrl(foeIn(world, { art: stage.art, name: '', boss: stage.art.startsWith('boss') }).art)} alt="" loading="lazy" />
							{#if stage.state === 'fight' && stage.who >= 0}<img class="ship" src={artUrl(`craft-${stage.who}`)} alt={crew[stage.who].name} />{/if}
							{#if bet?.id === stage.id}<img class="hand" src={artUrl('icon-hand')} alt="你押的" />{/if}
							{#if stage.healed}<em>回血{stage.healed > 1 ? `×${stage.healed}` : ''}</em>{/if}
						</span>
						<span class="hp"><i style:transform={`scaleX(${stage.hp})`}></i></span>
						<span class="name">{stage.name}</span>
					</button>
				</li>
			{/each}
		</ol>
		{#if target}
			<div class="sheet" bind:this={sheet} data-halo-bet-sheet>
				<b>押「{target.name}」会被打回</b>
				{#if early}
					<label><input type="checkbox" bind:checked={remind} />顺便提醒它</label>
					{#if remind}<textarea rows="2" maxlength="400" bind:value={reminder} aria-label="提醒它的话"></textarea>{/if}
				{:else}
					<small>它已经开工了，这次只押，不提醒。</small>
				{/if}
				<div class="go">
					<button type="button" class="yes" disabled={sending} on:click={place} data-halo-bet-place>{sending ? '送出中…' : '押下'}</button>
					<button type="button" class="no" disabled={sending} on:click={() => (target = null)}>换一关</button>
				</div>
			</div>
		{:else if bet && !betPaid}
			<p class="bet-line" data-halo-bet-line={end?.kind ?? 'open'} aria-live="polite">
				{#if !end}
					押了「{bet.name}」，等它过审
				{:else if end.kind === 'void'}
					押了「{bet.name}」，这队没打完，不算
				{:else}
					<span>{end.kind === 'hit' ? `押中了，「${bet.name}」被打回 ${end.times} 次` : `「${bet.name}」一次就过了`}</span>
					<button type="button" on:click={settleBet} data-halo-bet-claim><img src={artUrl('icon-coin')} alt="" />收下 {BET_COINS[end.kind]}</button>
				{/if}
			</p>
		{/if}
	</section>
{/if}

<style>
	.fight {
		min-width: 0;
		margin-bottom: 10px;
	}
	.raid {
		min-width: 0;
		margin-bottom: 10px;
		padding: 9px 10px 7px;
		border-radius: 16px;
		background:
			radial-gradient(1px 1px at 18% 34%, #fff, transparent 60%),
			radial-gradient(1px 1px at 47% 72%, #ffe9a8, transparent 60%),
			radial-gradient(1.3px 1.3px at 81% 26%, #cfe7ff, transparent 60%),
			linear-gradient(100deg, #1a1140, #33236d 52%, #17466b);
		color: #f4ecff;
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 2px 10px;
		min-height: 28px;
	}
	.head b {
		font-size: 13px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.head small {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		color: #cdbfea;
		font-size: 12px;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.head .got {
		flex: none;
	}
	.head button,
	.bet-line button {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 4px;
		min-height: 34px;
		padding: 0 12px 0 6px;
		border-radius: 11px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
		font-size: 13px;
		font-weight: 700;
		white-space: nowrap;
	}
	.head button img,
	.bet-line button img {
		width: 22px;
	}
	.head .bet {
		min-height: 40px;
		background: rgba(255, 255, 255, 0.13);
		box-shadow: none;
		color: #fff;
	}
	.ask,
	.bet-line {
		margin: 4px 0 2px;
		color: #efe6ff;
		font-size: 12.5px;
		line-height: 1.5;
	}
	.bet-line {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 10px;
	}
	.bet-line button {
		min-height: 40px;
	}
	.is-choosing li:not(.is-open) {
		opacity: 0.35;
	}
	.is-open button {
		background: rgba(255, 200, 61, 0.2);
		box-shadow: inset 0 0 0 2px #ffc83d;
	}
	.is-open.is-aimed button {
		background: rgba(255, 200, 61, 0.42);
	}
	.is-open .foe > img:first-child {
		opacity: 1;
	}
	.hand {
		position: absolute;
		right: -6px;
		bottom: -4px;
		width: 26px;
		height: 26px;
		object-fit: contain;
	}
	.sheet {
		display: grid;
		gap: 8px;
		max-width: 32rem;
		margin: 6px 0 4px;
		padding: 12px;
		border-radius: 14px;
		background: #f7f2ff;
		color: #2a1440;
	}
	.sheet b {
		font-size: 14px;
		font-weight: 700;
	}
	.sheet small {
		color: #6a5a86;
		font-size: 12.5px;
	}
	.sheet label {
		display: flex;
		min-height: 32px;
		align-items: center;
		gap: 8px;
		font-size: 13.5px;
	}
	.sheet input {
		width: 18px;
		height: 18px;
		accent-color: #2a1440;
	}
	.sheet textarea {
		width: 100%;
		padding: 8px 10px;
		border-radius: 10px;
		background: #fff;
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.25);
		color: #2a1440;
		font-size: 16px;
		line-height: 1.5;
		resize: vertical;
	}
	.sheet .go {
		display: flex;
		gap: 8px;
	}
	.sheet .go button {
		min-height: 44px;
		border-radius: 12px;
		font-size: 14px;
		font-weight: 700;
	}
	.sheet .yes {
		flex: 1;
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
	}
	.sheet .no {
		padding: 0 16px;
		box-shadow: inset 0 0 0 1px rgba(42, 20, 64, 0.35);
	}
	.sheet button:disabled {
		opacity: 0.6;
	}
	@media (min-width: 640px) {
		.sheet textarea {
			font-size: 13.5px;
		}
	}
	.stars i {
		color: #ffc83d;
		font-size: 17px;
		font-style: normal;
		line-height: 1;
	}
	.stars .is-off {
		color: rgba(244, 236, 255, 0.25);
	}
	ol {
		display: flex;
		gap: 4px;
		margin: 2px 0 0;
		padding: 2px 0 3px;
		overflow-x: auto;
		list-style: none;
		overscroll-behavior-x: contain;
		scrollbar-width: none;
	}
	ol::-webkit-scrollbar {
		display: none;
	}
	li {
		flex: none;
		width: 74px;
	}
	li button {
		display: grid;
		justify-items: center;
		width: 100%;
		border-radius: 12px;
		color: inherit;
		text-align: center;
	}
	li button:not(:disabled):hover {
		background: rgba(255, 255, 255, 0.08);
	}
	li button:focus-visible {
		outline: 2px solid #55bdff;
	}
	.foe {
		position: relative;
		display: grid;
		place-items: center;
		width: 62px;
		height: 52px;
	}
	.foe > img:first-child {
		width: 42px;
		height: 42px;
		object-fit: contain;
	}
	.is-guard .foe > img:first-child {
		width: 54px;
		height: 50px;
	}
	.is-ahead .foe > img:first-child {
		opacity: 0.45;
	}
	.is-won .foe > img:first-child {
		filter: grayscale(1);
		opacity: 0.35;
		transform: rotate(10deg) translateY(4px);
	}
	.is-fight .foe > img:first-child {
		animation: raid-hit 1.5s ease-in-out infinite;
	}
	.ship {
		position: absolute;
		bottom: -2px;
		left: -7px;
		width: 30px;
		height: 24px;
		object-fit: contain;
	}
	em {
		position: absolute;
		top: 0;
		right: -5px;
		padding: 0 5px;
		border-radius: 999px;
		background: #ff7d5c;
		color: #2a1440;
		font-size: 10px;
		font-style: normal;
		font-weight: 700;
		line-height: 15px;
	}
	.hp {
		width: 48px;
		height: 5px;
		overflow: hidden;
		border-radius: 999px;
		background: rgba(255, 255, 255, 0.18);
	}
	.hp i {
		display: block;
		height: 100%;
		border-radius: 999px;
		background: #ff7d5c;
		transform-origin: 0 50%;
		transition: transform 0.6s;
	}
	.is-stuck .hp i {
		background: #ffc83d;
	}
	.name {
		width: 100%;
		overflow: hidden;
		padding: 2px 2px 0;
		color: #d9cdf2;
		font-size: 11px;
		line-height: 1.35;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.is-fight .name {
		color: #fff;
		font-weight: 650;
	}
	@keyframes raid-hit {
		50% {
			transform: translateX(3px) rotate(4deg);
		}
	}
	@media (prefers-reduced-motion: reduce), (max-width: 767px), (hover: none) and (pointer: coarse) {
		.is-fight .foe > img:first-child {
			animation: none;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.hp i {
			transition: none;
		}
	}
</style>
