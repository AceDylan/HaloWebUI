<script lang="ts">
	// 调度塔: which partners really work. Everything here is read from the model gateway's own log and
	// from what HaloWebUI keeps (crew-live.ts); a model the gateway has no channel for sleeps by itself.
	import { onDestroy, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { getDecisionModel, setDecisionModel, type DecisionModelState } from '$lib/apis/decision-model';
	import {
		getHermesExtensions,
		getHermesGateway,
		getHermesRecentErrors,
		getOfficialQuotas,
		probeHermesRoutingModel,
		switchHermesExtension,
		switchHermesGatewayPlatform,
		type HermesExtensions,
		type HermesGateway,
		type HermesRoutingProbe,
		type ModelCall,
		type RunnerQuota
	} from '$lib/apis/hermes';
	import { getPcStatus, type PcStatus } from '$lib/apis/video-studio';
	import { config, models, settings, user } from '$lib/stores';
	import { formatError } from '$lib/utils/format-error';
	import { hermesModelSelection } from '$lib/utils/hermes';
	import { resolveModelSelectionId } from '$lib/utils/model-identity';
	import { saveUserSettingsPatch } from '$lib/utils/user-settings';
	import { artUrl } from './art';
	import FuelBay from './FuelBay.svelte';
	import {
		dispatchFromPort,
		HERO_RUNNER_CMD,
		heroRealPage,
		matchHeroModel,
		normalizeGatewayPlatforms,
		normalizeHermesErrors,
		pcStatusBrief,
		probeModelAliasFor
	} from './port-ops';
	import { byDuty, crewBook, crewLost, type CrewNow, dutyNames, dutyWaiting, faultNames, lineOf, liveOf, loadCrew, onDuty, rooms, roomOf, roster, takeDuty, versionOf, wellOf } from './crew-live';
	import {
		cheerCrewMvp,
		compareCrewPair,
		CREW_CHEER_COINS,
		CREW_CHEER_XP,
		crewCheeredToday,
		crewMvpsOf
	} from './crew-arena';
	import { heroArt, heroDeeds, heroFor, heroOf, type HeroId } from './heroes';
	import { crewLiveSummaryOf } from './live-boosts';
	import { nextLevelAt, pilotLevel, type Fleet } from './orbit';
	import { loadTotals, totals } from './records';
	import { change, num, save } from './save';
	import { buzz, play } from './sfx';
	import type { Place } from './ui';
	import { loadVoyages, voyages } from './voyages';

	export let fleet: Fleet;
	export let go: (place: Place) => void;
	/** out of the port, to a page of HaloWebUI */
	export let leaveFor: (href: string) => void;

	type CrewTab = 'crew' | 'line' | 'use' | 'fuel' | 'gateway';
	const admin = $user?.role === 'admin';
	const tabs: ReadonlyArray<{ id: CrewTab; name: string }> = admin
		? [
				{ id: 'crew', name: '在岗' },
				{ id: 'line', name: '航线' },
				{ id: 'use', name: '谁在用' },
				{ id: 'fuel', name: '燃料舱' },
				{ id: 'gateway', name: '网关' }
			]
		: [
				{ id: 'crew', name: '在岗' },
				{ id: 'line', name: '航线' },
				{ id: 'use', name: '谁在用' }
			];
	let tab: CrewTab = 'crew';
	let known = false;
	let quotas: RunnerQuota[] = [];
	let quotasLoaded = false;
	let quotasLoading = false;
	let quotasError = '';
	let gwData: HermesGateway | null = null;
	let gwExt: HermesExtensions | null = null;
	let gwErrors: Array<{ at: string; logger: string; message: string; count: number }> = [];
	let pcStatus: PcStatus | null = null;
	let decisionState: DecisionModelState | null = null;
	let decisionPick = '';
	let decisionPrev: { model: string | null; label: string } | null = null;
	let decisionBusy = false;
	let gwLoaded = false;
	let gwLoading = false;
	let gwError = '';
	let gwBusyKey = '';
	let gwNotice = '';
	let armedPlatformId = '';
	let alive = true;
	let now = Date.now();
	// the running calls are looked at closely, the rest now and then; a hidden page asks nothing
	const look = () => {
		now = Date.now();
		if (admin && document.visibilityState === 'visible') void loadCrew(tab === 'line' ? 4500 : 20_000);
	};
	const clock = setInterval(look, 5000);
	onMount(() => {
		void Promise.all([loadTotals(30_000), admin ? loadVoyages(30_000) : null, admin ? loadCrew(15_000) : null]).finally(() => (known = true));
	});
	onDestroy(() => {
		alive = false;
		clearInterval(clock);
		clearTimeout(quiet);
	});
	$: if (tab) {
		look();
		if (tab === 'fuel' && admin && !quotasLoaded && !quotasLoading) void loadQuotas(false);
		if (tab === 'gateway' && admin && !gwLoaded && !gwLoading) void loadGateway();
	}
	async function loadGateway() {
		if (!admin || gwLoading) return;
		gwLoading = true;
		gwError = '';
		try {
			const [gw, ext, errs, pc, dec] = await Promise.all([
				typeof getHermesGateway === 'function' ? getHermesGateway(localStorage.token) : Promise.resolve(null),
				typeof getHermesExtensions === 'function'
					? getHermesExtensions(localStorage.token).catch(() => null)
					: Promise.resolve(null),
				typeof getHermesRecentErrors === 'function'
					? getHermesRecentErrors(localStorage.token).catch(() => [])
					: Promise.resolve([]),
				typeof getPcStatus === 'function'
					? getPcStatus(localStorage.token).catch(() => null)
					: Promise.resolve(null),
				typeof getDecisionModel === 'function'
					? getDecisionModel(localStorage.token).catch(() => null)
					: Promise.resolve(null)
			]);
			if (!alive) return;
			gwData = gw;
			gwExt = ext;
			gwErrors = normalizeHermesErrors(errs, 5);
			pcStatus = pc;
			decisionState = dec;
			decisionPick = dec?.model ?? '';
			gwLoaded = true;
		} catch (error) {
			if (alive) gwError = formatError(error, '没连上 Hermes 网关状态');
		} finally {
			if (alive) gwLoading = false;
		}
	}
	async function applyDecisionModel(nextModel: string | null, recordUndo = true) {
		if (!admin || decisionBusy || typeof setDecisionModel !== 'function') return;
		const before = decisionState?.model ?? null;
		const beforeLabel = decisionState?.name || '沿用默认逻辑';
		decisionBusy = true;
		gwError = '';
		try {
			const updated = await setDecisionModel(localStorage.token, nextModel);
			if (!alive) return;
			decisionState = updated;
			decisionPick = updated.model ?? '';
			decisionPrev = recordUndo && before !== updated.model ? { model: before, label: beforeLabel } : null;
			gwNotice = `辅助决策模型已切为「${updated.name || '沿用默认逻辑'}」`;
			play('win');
			buzz(18);
		} catch (error) {
			if (alive) gwError = formatError(error, '没能切换辅助决策模型');
			play('no');
		} finally {
			if (alive) decisionBusy = false;
		}
	}
	$: pcBrief = pcStatusBrief(pcStatus);
	async function togglePlatform(id: string, label: string, currentEnabled: boolean) {
		if (!admin || gwBusyKey || typeof switchHermesGatewayPlatform !== 'function') return;
		if (armedPlatformId !== id) {
			armedPlatformId = id;
			gwNotice = '';
			gwError = '';
			play('tap');
			return;
		}
		armedPlatformId = '';
		gwBusyKey = `plat:${id}`;
		gwError = '';
		try {
			gwData = await switchHermesGatewayPlatform(localStorage.token, id, !currentEnabled);
			gwNotice = `${label} 已${!currentEnabled ? '开启' : '关闭'}`;
			play('win');
			buzz(20);
		} catch (error) {
			gwError = formatError(error, `没能切换 ${label}`);
			play('no');
		} finally {
			gwBusyKey = '';
		}
	}
	async function toggleExtension(kind: 'skills' | 'plugins', name: string, currentEnabled: boolean) {
		if (!admin || gwBusyKey || typeof switchHermesExtension !== 'function') return;
		gwBusyKey = `${kind}:${name}`;
		gwError = '';
		try {
			gwExt = await switchHermesExtension(localStorage.token, kind, name, !currentEnabled);
			gwNotice = `${kind === 'skills' ? '技能' : '插件'}「${name}」已${!currentEnabled ? '开启' : '停用'}${kind === 'plugins' && gwExt?.plugins_apply_on_restart ? '（重启网关后生效）' : ''}`;
			play('snap');
		} catch (error) {
			gwError = formatError(error, `没能切换「${name}」`);
			play('no');
		} finally {
			gwBusyKey = '';
		}
	}
	$: gwPlatforms = normalizeGatewayPlatforms(gwData?.platforms);
	async function loadQuotas(fresh: boolean) {
		if (!admin || quotasLoading) return;
		quotasLoading = true;
		quotasError = '';
		try {
			const res = await getOfficialQuotas(localStorage.token, { fresh });
			if (!alive) return;
			quotas = Array.isArray(res?.quotas) ? res.quotas : [];
			quotasLoaded = true;
		} catch (error) {
			if (alive) quotasError = formatError(error, '没读到官方账号实时额度');
		} finally {
			if (alive) quotasLoading = false;
		}
	}

	$: book = $crewBook;
	$: calls = book?.calls ?? null;
	$: list = byDuty($roster);
	$: up = list.filter(onDuty);
	$: standby = list.filter((one) => one.duty === 'standby');
	$: asleep = list.filter((one) => one.duty === 'rest');
	$: mvps = crewMvpsOf(up);
	$: cheered = crewCheeredToday($save);
	let comparing = false;
	let cmpA: HeroId | '' = '';
	let cmpB: HeroId | '' = '';
	$: if (up.length >= 2) {
		if (!cmpA || !up.some((c) => c.hero.id === cmpA)) cmpA = up[0].hero.id;
		if (!cmpB || cmpB === cmpA || !up.some((c) => c.hero.id === cmpB)) {
			cmpB = up.find((c) => c.hero.id !== cmpA)?.hero.id ?? '';
		}
	}
	$: pairA = up.find((c) => c.hero.id === cmpA) ?? null;
	$: pairB = up.find((c) => c.hero.id === cmpB) ?? null;
	$: cmpRows = pairA && pairB ? compareCrewPair(pairA, pairB) : [];

	function cheer(heroId: HeroId) {
		let ok = false;
		change((s) => {
			ok = cheerCrewMvp(s, heroId);
		});
		if (!ok) return play('no');
		told = `已给本周 MVP「${heroOf(heroId).name}」颁花：星门经验 +${CREW_CHEER_XP}，星币 +${CREW_CHEER_COINS}`;
		play('win');
		buzz(30);
	}
	$: sum = Object.values(calls?.today ?? {}).reduce((a, c) => ({ n: a.n + c.n, cost: a.cost + c.cost, bad: a.bad + c.bad }), { n: 0, cost: 0, bad: 0 });
	$: why = !admin ? '网关的记录只有管理员看得到，这里按你自己的回答数显示。' : $crewLost ? '没连上 HaloWebUI 的记录，稍后会自动再试。' : book && !calls ? `网关记录暂时读不到：${book.offline ?? '没有回应'}。下面只有 HaloWebUI 自己的记录。` : '';

	$: waiting = dutyWaiting($save, book, admin ? $voyages : []);
	$: points = waiting.reduce((n, one) => n + one.points, 0);
	let told = '';
	function fetch() {
		const pay = waiting;
		change((s) => {
			const got = takeDuty(s, pay);
			told = `${got.slice(0, 5).map((one) => `${heroOf(one.id).name} +${number(one.points * 10)} 经验`).join('，')}${got.length > 5 ? ` 等 ${got.length} 位` : ''}，去星门讨伐用`;
		});
		play('chest');
		buzz(40);
	}

	// ---- one of them, close up ----
	let picked = '';
	let line = '';
	let quiet: ReturnType<typeof setTimeout>;
	let savingDefault = false;
	let defaultNote = '';
	let undoDefaultModels: string[] | null = null;
	let probing = false;
	let probeResult: HermesRoutingProbe | null = null;
	let probeError = '';
	let lastPicked = '';
	$: one = $roster.find((c) => c.hero.id === picked) ?? null;
	$: if (picked !== lastPicked) {
		lastPicked = picked;
		defaultNote = '';
		undoDefaultModels = null;
		probeResult = null;
		probeError = '';
	}
	$: oneRunnerCmd = one && admin ? (HERO_RUNNER_CMD[one.hero.id] ?? '') : '';
	$: oneModel = one ? matchHeroModel(one.hero.id, $models as never, [one.last?.model ?? '', ...one.names]) : null;
	$: oneProbeAlias =
		one && admin
			? probeModelAliasFor({
					lastModel: one.last?.model,
					names: one.names,
					fallbackModelId: oneModel?.id
				})
			: '';
	$: onePage = one ? heroRealPage(one.hero.id) : null;
	$: currentDefault = resolveModelSelectionId($models as never, ($settings?.models ?? [])[0] ?? '');
	$: deeds = heroDeeds($totals.models, fleet.tasks);
	// who judges and who looks things up gives no answers: theirs is the work that was fetched
	$: did = one ? (deeds.get(one.hero.id) ?? num($save, `gt.duty.${one.hero.id}`)) : 0;
	$: live = liveOf(one ?? undefined);
	$: liveOthers = one ? crewLiveSummaryOf($roster, one.hero.id) : '';
	function open(c: CrewNow) {
		picked = c.hero.id;
		line = '';
		play('tap');
	}
	function dispatchHero(cmd: string) {
		const hm = hermesModelSelection($models as never, $config?.hermes_agent_model_ids);
		picked = '';
		void dispatchFromPort(
			{ to: 'chat', text: cmd, models: hm ? [hm] : [], ownerId: $user?.id },
			{ go: leaveFor }
		);
	}
	function chatWithModel(modelId: string) {
		picked = '';
		void dispatchFromPort({ to: 'chat', models: [modelId], ownerId: $user?.id }, { go: leaveFor });
	}
	async function probeOne(modelAlias: string) {
		if (!admin || !modelAlias || probing) return;
		probing = true;
		probeResult = null;
		probeError = '';
		try {
			const res = await probeHermesRoutingModel(localStorage.token, modelAlias);
			if (!alive || !one) return;
			probeResult = res;
			play(res.ok ? 'snap' : 'no');
		} catch (error) {
			if (alive) {
				probeError = formatError(error, '测速没连上网关');
				play('no');
			}
		} finally {
			if (alive) probing = false;
		}
	}
	async function adoptDefaultModel(target: { id: string; name: string }) {
		if (savingDefault) return;
		savingDefault = true;
		const before = $settings;
		const prevModels = Array.isArray(before?.models) ? [...before.models] : [];
		try {
			await saveUserSettingsPatch(localStorage.token, { models: [target.id] });
			settings.set({ ...before, models: [target.id] });
			undoDefaultModels = prevModels;
			defaultNote = `新对话默认模型已换成 ${target.name}`;
			play('gem');
			toast.success(defaultNote);
		} catch (error) {
			play('no');
			toast.error(formatError(error, '没换成默认模型，请稍后再试'));
		} finally {
			savingDefault = false;
		}
	}
	async function undoDefaultModel() {
		if (savingDefault || undoDefaultModels === null) return;
		savingDefault = true;
		const before = $settings;
		const prev = undoDefaultModels;
		try {
			await saveUserSettingsPatch(localStorage.token, { models: prev });
			settings.set({ ...before, models: prev });
			undoDefaultModels = null;
			defaultNote = '已恢复原来的默认模型';
			play('snap');
		} catch (error) {
			play('no');
			toast.error(formatError(error, '没恢复成，请去设置里修改'));
		} finally {
			savingDefault = false;
		}
	}
	function talk() {
		if (!one) return;
		const { lines } = one.hero;
		line = lines[(lines.indexOf(line) + 1) % lines.length];
		clearTimeout(quiet);
		quiet = setTimeout(() => (line = ''), 5000);
		play('tap', 1.1);
	}

	// ---- 谁在用 ----
	$: uses = rooms.map((room) => {
		const by = $roster.flatMap((c) => c.rooms.filter((r) => r.room === room.id).map((r) => ({ c, n: r.n }))).sort((a, b) => b.n - a.n);
		return { ...room, by, all: by.reduce((n, r) => n + r.n, 0) };
	});

	const number = (n: number) => Math.round(n).toLocaleString('en-US');
	const secs = (ms: number) => (!ms ? '—' : ms >= 60_000 ? `${Math.round(ms / 6000) / 10} 分` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} 秒`);
	const clockOf = (at: number) => new Date(at * 1000).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
	const ago = (at: number) => {
		const m = Math.max(0, (now / 1000 - at) / 60);
		return m < 1 ? '刚刚' : m < 60 ? `${Math.floor(m)} 分钟前` : m < 1440 ? `${Math.floor(m / 60)} 小时前` : `${Math.floor(m / 1440)} 天前`;
	};
	const SOURCES: Record<ModelCall['source'], string> = { halo: 'HaloWebUI / Hermes', camera: '相机', codex: 'Codex', claude: 'Claude Code', check: '网关自检' };
	const didOf = (c: CrewNow, span: 'today' | 'week' | 'month') => {
		const parts = [c.calls[span].n ? `${number(c.calls[span].n)} 次调用` : '', c.tasks[span] ? `${c.tasks[span]} 件任务` : '', !c.calls[span].n && c.said[span] ? `${number(c.said[span])} 次回答` : ''].filter(Boolean);
		return parts.join(' · ') || '0';
	};
	const tall = (c: CrewNow) => Math.max(1, ...c.hours);
</script>

<div class="g-tabs">
	{#each tabs as t (t.id)}<button type="button" aria-pressed={tab === t.id} data-halo-crew-tab={t.id} on:click={() => (tab = t.id)}>{t.name}</button>{/each}
</div>
<div class="g-roll" data-halo-crew={tab}>
	<div class="wrap">
		{#if why}<p class="g-note say">{why}</p>{/if}
		{#if tab === 'crew'}
			<section class="top" style:--bg={`url(${artUrl('control')})`}>
				<div class="stand" aria-hidden="true">{#each up.slice(0, 4) as c (c.hero.id)}<img src={artUrl(heroArt(c.hero.id, c.duty === 'busy' ? 1 : 0))} alt="" />{/each}</div>
				<div class="plate">
					<b>{known || book ? `${up.length} 位在岗` : '正在点名…'}</b>
					{#if calls}<span>今天 {number(sum.n)} 次调用{sum.cost >= 0.01 ? `，$${sum.cost.toFixed(2)}` : ''}{sum.bad ? `，${sum.bad} 次失败` : ''}</span>{/if}
					<button type="button" class="g-btn is-small is-gold" disabled={!points} on:click={fetch} data-halo-crew-pay>{points ? `收出勤 ${number(points)} 分` : '出勤分收过了'}</button>
				</div>
			</section>
			{#if told}<p class="g-note say" aria-live="polite">{told} <button type="button" class="link" on:click={() => go('gate')}>去看看</button></p>{/if}
			{#if mvps.length}
				<section class="g-card mvp-card" aria-label="本周模型 MVP 榜单" data-halo-crew-mvp>
					<div class="head">
						<h3>本周模型 MVP</h3>
						<small>{cheered ? '今日已给 MVP 颁花' : `点「颁花」给它 +${CREW_CHEER_XP} 星门经验并领 +${CREW_CHEER_COINS} 星币`}</small>
						{#if up.length >= 2}
							<button type="button" class="g-btn is-small" aria-pressed={comparing} data-halo-crew-compare-btn on:click={() => { comparing = !comparing; play('tap'); }}>
								{comparing ? '收起对比' : '双人对比'}
							</button>
						{/if}
					</div>
					<div class="mvp-grid">
						{#each mvps as m (m.kind)}
							<div class="mvp-item" style:--mvp={m.color} data-halo-crew-mvp-item={m.kind}>
								<img src={artUrl(`hface-${m.heroId}`)} alt="" />
								<div>
									<span class="g-tag">{m.title}</span>
									<b>{m.name}</b>
									<small>{m.stat}</small>
								</div>
								{#if !cheered}
									<button type="button" class="g-btn is-small is-gold" data-halo-crew-cheer={m.heroId} on:click={() => cheer(m.heroId)}>颁花</button>
								{/if}
							</div>
						{/each}
					</div>
				</section>
			{/if}
			{#if comparing && pairA && pairB}
				<section class="g-card cmp-card" aria-label="在岗伙伴双人对比" data-halo-crew-compare>
					<div class="cmp-pick">
						<select aria-label="第一位伙伴" bind:value={cmpA}>
							{#each up as c (c.hero.id)}<option value={c.hero.id}>{c.hero.name}</option>{/each}
						</select>
						<b>VS</b>
						<select aria-label="第二位伙伴" bind:value={cmpB}>
							{#each up as c (c.hero.id)}<option value={c.hero.id}>{c.hero.name}</option>{/each}
						</select>
					</div>
					<div class="cmp-rows">
						{#each cmpRows as row (row.label)}
							<div class="cmp-row">
								<b class:is-win={row.winner === 'a'}>{row.aText}</b>
								<small>{row.label}</small>
								<b class:is-win={row.winner === 'b'}>{row.bText}</b>
							</div>
						{/each}
					</div>
				</section>
			{/if}
			<div class="cards">
				{#each up as c (c.hero.id)}
					{@const well = wellOf(c.calls.week)}
					<button type="button" class="g-card card" style:--tint={c.hero.tint} on:click={() => open(c)} data-halo-crew-hero={c.hero.id}>
						<span class="face"><img src={artUrl(`hface-${c.hero.id}`)} alt="" loading="lazy" /></span>
						<span class="who"><b>{c.hero.name}</b><small>{c.hero.role}</small><i class="lamp" class:is-busy={c.duty === 'busy'}>{dutyNames[c.duty]}</i></span>
						<span class="ver" title={lineOf(c)}>{lineOf(c)}</span>
						<span class="hours" aria-hidden="true">{#each c.hours as h}<i style:height={`${h ? Math.max(14, (h / tall(c)) * 100) : 4}%`} class:is-none={!h}></i>{/each}</span>
						<span class="nums"><span>今天<b>{didOf(c, 'today')}</b></span><span>7 天<b>{didOf(c, 'week')}</b></span><span>回话<b>{secs(c.calls.week.ms)}</b></span><span>成功<b>{well === null ? '—' : `${well}%`}</b></span></span>
					</button>
				{/each}
			</div>
			{#if standby.length}
				<h3>待命 <small>最近七天没派上用场，随时能叫</small></h3>
				<div class="rest">{#each standby as c (c.hero.id)}<button type="button" class="mini" on:click={() => open(c)} data-halo-crew-hero={c.hero.id}><img src={artUrl(`hface-${c.hero.id}`)} alt="" loading="lazy" /><b>{c.hero.name}</b><small>{c.calls.month.n + c.said.month + c.tasks.month ? `30 天 ${number(c.calls.month.n + c.said.month + c.tasks.month)} 次` : '30 天没用过'}</small></button>{/each}</div>
			{/if}
			{#if asleep.length}
				<h3>休眠舱 <small>网关里没有它们的渠道，接上就会醒</small></h3>
				<div class="rest is-asleep">{#each asleep as c (c.hero.id)}<button type="button" class="mini" on:click={() => open(c)} data-halo-crew-hero={c.hero.id}><img src={artUrl(`hface-${c.hero.id}`)} alt="" loading="lazy" /><b>{c.hero.name}</b><small>{c.hero.of}</small></button>{/each}</div>
			{/if}
		{:else if tab === 'line'}
			<section class="g-card">
				<div class="head"><h3>正在跑</h3><span class="g-tag">{calls?.running.length ?? 0} 个请求 · {$roster.reduce((n, c) => n + c.out, 0)} 件任务</span></div>
				{#if calls?.running.length || $roster.some((c) => c.out)}
					<ul class="lanes">
						{#each $roster.filter((c) => c.out) as c (c.hero.id)}<li><span class="from">后台任务</span><span class="track"><i></i></span><img src={artUrl(`hface-${c.hero.id}`)} alt="" /><div><b>{c.hero.name}</b><small>{c.out} 件在做</small></div></li>{/each}
						{#each calls?.running ?? [] as call (call.id)}{@const hero = heroOf(heroFor(call.model))}<li><span class="from">{SOURCES[call.source]}</span><span class="track"><i></i></span><img src={artUrl(`hface-${hero.id}`)} alt="" /><div><b>{hero.name}</b><small>{call.model} → {call.upstream || '还没选定'} · {Math.max(0, Math.round(now / 1000 - call.at))} 秒</small></div></li>{/each}
					</ul>
				{:else}<p class="none">{calls ? '这会儿没有请求在跑。' : '读不到网关，看不到请求。'}</p>{/if}
			</section>
			{#if calls?.feed.length}
				<section class="g-card">
					<div class="head"><h3>刚刚</h3><span class="g-tag">最近 {calls.feed.length} 次</span></div>
					<ul class="feed">
						{#each calls.feed as call (call.id)}{@const hero = heroOf(heroFor(call.model))}
							<li><img src={artUrl(`hface-${hero.id}`)} alt="" /><div><b>{hero.name}<small>{call.model}</small></b><small>{versionOf(call)} · {call.channel} · {SOURCES[call.source]}</small></div><span><i class:is-bad={!call.ok && !call.gone}>{call.ok ? '好了' : call.gone ? '对方先走' : '失败'}</i><small>{secs(call.ms)} · {clockOf(call.at)}</small></span></li>
						{/each}
					</ul>
				</section>
			{/if}
			{#if calls}
				<section class="g-card">
					<div class="head">
						<h3>近 7 天的故障</h3>
						{#if calls.faults.length}
							<span class="head-acts">
								<button type="button" class="g-btn is-small is-coral" on:click={() => go('gate')} title="讨伐里能当场试这条线路，换型号或者往后排">去讨伐、修线路</button>
								<button type="button" class="g-btn is-small is-sky" data-halo-crew-tower on:click={() => go('tower')}>去塔防守卫</button>
							</span>
						{/if}
					</div>
					{#if calls.faults.length}
						<ul class="feed">{#each calls.faults as f (`${f.kind}.${f.model}.${f.channel}`)}<li><img src={artUrl(`boss-fault-${f.kind}`)} alt="" /><div><b>{faultNames[f.kind].name}<small>{f.model}</small></b><small>{faultNames[f.kind].what}，{f.n} 次 · {ago(f.at)}。{faultNames[f.kind].do}</small></div></li>{/each}</ul>
					{:else}<p class="none">一次失败都没有。</p>{/if}
				</section>
			{/if}
		{:else if tab === 'fuel' && admin}
			<section class="g-card" data-halo-crew-fuel>
				<div class="head">
					<div>
						<h3>官方订阅燃料舱</h3>
						<small>Claude / Codex / AGY 实时剩余额度与补给重置倒计时</small>
					</div>
					<button
						type="button"
						class="g-btn is-small is-gold"
						disabled={quotasLoading}
						data-halo-crew-fuel-refresh
						on:click={() => void loadQuotas(true)}
					>
						{quotasLoading ? '刷新中…' : '刷新额度'}
					</button>
				</div>
				{#if quotasError}
					<p class="probe-bad" role="alert">{quotasError}</p>
				{:else if quotasLoading && !quotasLoaded}
					<p class="none">正在读取燃料舱液位…</p>
				{:else if quotas.length}
					<FuelBay {quotas} inPort />
				{:else}
					<p class="none">暂未配置可查询的官方额度账号。</p>
				{/if}
			</section>
		{:else if tab === 'gateway' && admin}
			<section class="g-card gw-card" data-halo-crew-gateway>
				<div class="head">
					<div>
						<h3>Hermes 网关控制室</h3>
						<small>
							{#if gwData?.gateway}
								网关：{gwData.gateway.state === 'running' ? '运行中' : gwData.gateway.state === 'restarting' ? '重启中' : '未知'} · 活跃会话 {gwData.gateway.active ?? 0}
								{#if gwData.estop?.engaged} · ⚠ 急停中（{gwData.estop.reason || '已暂停外发'}）{/if}
							{:else}
								原地查看 Telegram / QQ 通道、扩展开关与近期报错
							{/if}
						</small>
					</div>
					<button type="button" class="g-btn is-small is-sky" disabled={gwLoading} data-halo-crew-gw-refresh on:click={() => void loadGateway()}>
						{gwLoading ? '刷新中…' : '刷新状态'}
					</button>
				</div>
				{#if gwNotice}<p class="default-note" role="status" data-halo-crew-gw-note>{gwNotice}</p>{/if}
				{#if gwError}<p class="probe-bad" role="alert" data-halo-crew-gw-err>{gwError}</p>{/if}
				{#if gwLoading && !gwLoaded}
					<p class="none">正在连线 Hermes 网关…</p>
				{:else}
					<div class="gw-section" data-halo-crew-infra>
						<b>算力节点与智能决策大脑</b>
						<div class="gw-list">
							<div class="gw-row" data-halo-crew-pc={pcBrief.state}>
								<span class="gw-dot" class:is-on={pcBrief.online}></span>
								<div class="gw-meta">
									<b>家里电脑（PC）：{pcBrief.label}</b>
									<small>{pcBrief.hint}</small>
								</div>
								<button type="button" class="g-btn is-small" on:click={() => leaveFor('/workspace/videos')}>视频台 ›</button>
							</div>
							{#if decisionState}
								<div class="gw-row gw-dec-row" data-halo-crew-decision>
									<div class="gw-meta">
										<b>辅助决策模型（分流 / 精答 / 讨论 / 协作）</b>
										<small>当前：{decisionState.name || '沿用默认逻辑'}{decisionState.available === false ? '（原模型不可用，已回退）' : ''}</small>
									</div>
									<div class="gw-dec-ctrl">
										<select aria-label="选择辅助决策模型" data-halo-crew-decision-select bind:value={decisionPick}>
											<option value="">沿用默认逻辑</option>
											{#each decisionState.candidates as cand (cand.id)}
												<option value={cand.id}>{cand.name}</option>
											{/each}
										</select>
										<button
											type="button"
											class="g-btn is-small is-gold"
											disabled={decisionBusy || (decisionPick || null) === (decisionState.model ?? null)}
											data-halo-crew-decision-apply
											on:click={() => void applyDecisionModel(decisionPick || null, true)}
										>
											{decisionBusy ? '切换中…' : '应用'}
										</button>
										{#if decisionPrev}
											<button
												type="button"
												class="g-btn is-small"
												disabled={decisionBusy}
												data-halo-crew-decision-undo
												on:click={() => decisionPrev && void applyDecisionModel(decisionPrev.model, false)}
											>
												撤回
											</button>
										{/if}
									</div>
								</div>
							{/if}
						</div>
					</div>
					{#if gwPlatforms.length}
						<div class="gw-section">
							<b>机器人与消息通道</b>
							<div class="gw-list">
								{#each gwPlatforms as plat (plat.id)}
									<div class="gw-row" data-halo-crew-platform={plat.id}>
										<span class="gw-dot" class:is-on={plat.connected}></span>
										<div class="gw-meta">
											<b>{plat.label}</b>
											<small>{plat.stateLabel}{plat.error ? ` · ${plat.error}` : ''}</small>
										</div>
										{#if plat.switchable}
											<button
												type="button"
												class="g-btn is-small"
												class:is-coral={armedPlatformId === plat.id}
												disabled={gwBusyKey === `plat:${plat.id}`}
												data-halo-crew-platform-toggle={plat.id}
												on:click={() => void togglePlatform(plat.id, plat.label, plat.enabled)}
											>
												{gwBusyKey === `plat:${plat.id}`
													? '切换中…'
													: armedPlatformId === plat.id
														? `确认${plat.enabled ? '关闭' : '开启'}`
														: plat.enabled
															? '关闭'
															: '开启'}
											</button>
										{:else}
											<span class="g-tag">内置通道</span>
										{/if}
									</div>
								{/each}
							</div>
						</div>
					{/if}
					{#if gwExt && (gwExt.plugins.length || gwExt.skills.length)}
						<div class="gw-section">
							<b>常用插件与技能开关</b>
							<div class="gw-list">
								{#each gwExt.plugins.filter((p) => p.switchable).slice(0, 6) as plug (plug.name)}
									<div class="gw-row" data-halo-crew-plugin={plug.name}>
										<div class="gw-meta">
											<b>{plug.name}</b>
											<small>{plug.description || '插件'}</small>
										</div>
										<button
											type="button"
											class="g-btn is-small"
											class:is-mint={plug.enabled}
											disabled={gwBusyKey === `plugins:${plug.name}`}
											data-halo-crew-plugin-toggle={plug.name}
											on:click={() => void toggleExtension('plugins', plug.name, plug.enabled)}
										>
											{plug.enabled ? '已开启' : '已停用'}
										</button>
									</div>
								{/each}
								{#each gwExt.skills.slice(0, 6) as sk (sk.name)}
									<div class="gw-row" data-halo-crew-skill={sk.name}>
										<div class="gw-meta">
											<b>{sk.name}</b>
											<small>{sk.category ? `${sk.category} · ` : ''}{sk.description || '技能'}</small>
										</div>
										<button
											type="button"
											class="g-btn is-small"
											class:is-mint={sk.enabled}
											disabled={gwBusyKey === `skills:${sk.name}`}
											data-halo-crew-skill-toggle={sk.name}
											on:click={() => void toggleExtension('skills', sk.name, sk.enabled)}
										>
											{sk.enabled ? '已开启' : '已停用'}
										</button>
									</div>
								{/each}
							</div>
						</div>
					{/if}
					<div class="gw-section" data-halo-crew-gw-errors>
						<b>近期网关报错（脱敏）</b>
						{#if gwErrors.length}
							<div class="gw-list">
								{#each gwErrors as err, idx (`${err.at}.${idx}`)}
									<div class="gw-err-row">
										<b>{err.logger}{#if err.count > 1} ×{err.count}{/if}</b>
										<small>{err.message}</small>
									</div>
								{/each}
							</div>
						{:else}
							<small class="none">近期没有报错记录，网关运行平稳。</small>
						{/if}
					</div>
				{/if}
			</section>
		{:else}
			<p class="lead">近 30 天，HaloWebUI 的每个功能由谁在干。点名字看详情，点功能直接过去。</p>
			{#each uses as use (use.id)}
				<section class="g-card use" data-halo-crew-room={use.id}>
					<div class="head"><div><h3>{use.name}</h3><small>{use.about}</small></div><button type="button" class="g-btn is-small" on:click={() => leaveFor(use.href)}>打开</button></div>
					{#if use.all}
						<div class="split" aria-hidden="true">{#each use.by as r (r.c.hero.id)}<i style:flex-grow={r.n} style:background={r.c.hero.color}></i>{/each}</div>
						<div class="folk">{#each use.by.slice(0, 6) as r (r.c.hero.id)}<button type="button" class="person" on:click={() => open(r.c)}><img src={artUrl(`hface-${r.c.hero.id}`)} alt="" loading="lazy" /><b>{r.c.hero.name}</b><small>{number(r.n)} {use.unit}</small></button>{/each}</div>
					{:else}<p class="none">{known ? '近 30 天没用过。' : '正在数…'}</p>{/if}
				</section>
			{/each}
		{/if}
	</div>
</div>

{#if one}
	{@const well = wellOf(one.calls.week)}
	<div class="g-veil"><div class="g-sheet who-sheet" role="dialog" aria-label={one.hero.name} style:--tint={one.hero.tint} data-halo-crew-sheet={one.hero.id}>
		<button type="button" class="big" aria-label={`和${one.hero.name}说话`} on:click={talk}><img src={artUrl(heroArt(one.hero.id, line ? 2 : one.duty === 'busy' ? 1 : 0))} alt="" class:is-off={one.duty === 'rest'} />{#if line}<span class="bubble" aria-live="polite">{line}</span>{/if}</button>
		<h3>{one.hero.name} <small>{one.hero.role} · {dutyNames[one.duty]}</small></h3>
		<p class="of">{one.hero.of}</p>
		<dl>
			<div><dt>现在接的是</dt><dd>{lineOf(one)}</dd></div>
			{#if one.names.length}<div><dt>叫它的名字</dt><dd>{one.names.slice(0, 5).join('、')}</dd></div>{/if}
			<div><dt>今天 / 7 天 / 30 天</dt><dd>{didOf(one, 'today')} / {didOf(one, 'week')} / {didOf(one, 'month')}</dd></div>
			{#if one.calls.week.n}<div><dt>7 天平均回话</dt><dd>{secs(one.calls.week.ms)}，成功率 {well === null ? '—' : `${well}%`}{one.calls.week.cost >= 0.01 ? `，$${one.calls.week.cost.toFixed(2)}` : ''}</dd></div>{/if}
			{#if one.last}<div><dt>上一次</dt><dd>{ago(one.last.at)}</dd></div>{/if}
			{#if one.rooms.length}<div><dt>30 天都在</dt><dd>{one.rooms.slice(0, 5).map((r) => `${roomOf(r.room).name} ${number(r.n)} ${roomOf(r.room).unit}`).join('，')}</dd></div>{/if}
			{#each one.faults.slice(0, 3) as f}<div><dt>{faultNames[f.kind].name}</dt><dd>{f.model} {faultNames[f.kind].what} {f.n} 次，{ago(f.at)}</dd></div>{/each}
			<div><dt>从认识到现在</dt><dd>{did ? `${number(did)} ${deeds.has(one.hero.id) ? '次' : '分出勤'}，Lv.${pilotLevel(did)}，再 ${nextLevelAt(did) - did} ${deeds.has(one.hero.id) ? '次' : '分'}升级` : '还没出过场'}</dd></div>
			<div><dt>带进星门讨伐</dt><dd>攻击 +{live.atk}%，速度 +{live.spd}，暴击率 +{live.crit}%</dd></div>
			{#if liveOthers}<div><dt>今日带动玩法</dt><dd data-halo-crew-boosts>{liveOthers}</dd></div>{/if}
		</dl>
		{#if defaultNote}
			<p class="default-note" role="status" data-halo-crew-default-note>
				{defaultNote}
				{#if undoDefaultModels !== null}
					<button type="button" class="link" disabled={savingDefault} data-halo-crew-default-undo on:click={() => void undoDefaultModel()}>撤回</button>
				{/if}
			</p>
		{/if}
		{#if probeResult}
			<p class:default-note={probeResult.ok} class:probe-bad={!probeResult.ok} role="status" data-halo-crew-probe-result>
				{#if probeResult.ok}
					✓ {probeResult.model} 实测连通 · {probeResult.latency_ms} ms{probeResult.reply ? `（${probeResult.reply.slice(0, 32)}）` : ''}
				{:else}
					✗ {probeResult.model} 探测失败：{probeResult.error || '没有回应'}
				{/if}
			</p>
		{:else if probeError}
			<p class="probe-bad" role="alert" data-halo-crew-probe-error>{probeError}</p>
		{/if}
		<div class="g-acts">
			{#if oneRunnerCmd}
				<button type="button" class="g-btn is-small is-coral" data-halo-crew-dispatch={one.hero.id} on:click={() => dispatchHero(oneRunnerCmd)}>给它派件活</button>
			{/if}
			{#if oneProbeAlias}
				<button type="button" class="g-btn is-small" disabled={probing} data-halo-crew-probe={one.hero.id} on:click={() => void probeOne(oneProbeAlias)}>
					{probing ? '实测中…' : '实测延迟'}
				</button>
			{/if}
			{#if oneModel}
				<button type="button" class="g-btn is-small is-sky" data-halo-crew-chat={one.hero.id} on:click={() => oneModel && chatWithModel(oneModel.id)}>用它开新对话</button>
				{#if oneModel.id !== currentDefault}
					<button type="button" class="g-btn is-small is-mint" disabled={savingDefault} data-halo-crew-default={one.hero.id} on:click={() => oneModel && void adoptDefaultModel(oneModel)}>
						{savingDefault ? '切换中…' : '设为默认对话'}
					</button>
				{:else}
					<span class="g-tag" data-halo-crew-is-default>当前默认模型</span>
				{/if}
			{/if}
			{#if onePage}
				<button type="button" class="g-btn is-small is-sky" data-halo-crew-page={one.hero.id} on:click={() => { const href = onePage?.href; picked = ''; if (href) leaveFor(href); }}>{onePage.label}</button>
			{/if}
			<button type="button" class="g-btn is-small" on:click={() => go('gate')}>去星门讨伐</button>
			<button type="button" class="g-btn is-small is-gold" on:click={() => (picked = '')}>好</button>
		</div>
	</div></div>
{/if}

<style>
	.wrap {
		display: grid;
		gap: 12px;
		max-width: 1120px;
		margin: 0 auto;
		padding: 12px 12px 26px;
	}
	button {
		color: var(--ink);
	}
	.say {
		border: 2.5px solid var(--ink);
		border-radius: 14px;
	}
	.link {
		padding: 2px 4px;
		border: 0;
		background: none;
		font-weight: 850;
		text-decoration: underline;
		cursor: pointer;
	}
	.top {
		position: relative;
		display: flex;
		align-items: flex-end;
		justify-content: space-between;
		gap: 10px;
		min-height: 186px;
		padding: 12px;
		overflow: hidden;
		border: 3px solid var(--ink);
		border-radius: 22px;
		background: var(--bg) center / cover;
	}
	.stand {
		display: flex;
		flex: 1;
		align-items: flex-end;
		min-width: 0;
		height: 160px;
	}
	.stand img {
		min-width: 0;
		height: 100%;
		margin-right: -26px;
		object-fit: contain;
		object-position: 50% 100%;
		filter: drop-shadow(0 4px 0 rgba(20, 8, 40, 0.35));
	}
	.plate {
		position: relative;
		display: grid;
		gap: 5px;
		max-width: 62%;
		padding: 9px 13px 11px;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background: var(--paper);
	}
	.plate b {
		font-size: 19px;
		font-weight: 900;
		line-height: 1.2;
	}
	.plate span {
		font-size: 12.5px;
		font-weight: 700;
	}
	.cards {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 290px), 1fr));
		gap: 11px;
	}
	.card {
		display: grid;
		grid-template-columns: 58px minmax(0, 1fr);
		align-items: center;
		gap: 3px 11px;
		padding: 10px 12px;
		background: linear-gradient(115deg, var(--tint), var(--paper) 62%);
		text-align: left;
		cursor: pointer;
	}
	.face {
		grid-row: span 2;
		width: 58px;
		height: 58px;
		overflow: hidden;
		border: 2.5px solid var(--ink);
		border-radius: 17px;
		background: var(--paper);
	}
	.face img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.who {
		display: flex;
		align-items: baseline;
		gap: 6px;
	}
	.who b {
		font-size: 16px;
		font-weight: 900;
	}
	.lamp {
		margin-left: auto;
		padding: 0 8px;
		border: 2px solid var(--ink);
		border-radius: 99px;
		background: #bff0d6;
		font-size: 11.5px;
		font-style: normal;
		font-weight: 850;
	}
	.lamp.is-busy {
		background: var(--gold);
	}
	.ver {
		display: -webkit-box;
		overflow: hidden;
		font-size: 12px;
		font-weight: 700;
		overflow-wrap: anywhere;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
	}
	.hours {
		display: flex;
		grid-column: 1 / -1;
		align-items: flex-end;
		gap: 2px;
		height: 26px;
		margin-top: 4px;
	}
	.hours i {
		flex: 1;
		min-height: 2px;
		border-radius: 2px 2px 0 0;
		background: #6a4fa8;
	}
	.hours i.is-none {
		background: #cfc2e0;
	}
	.nums {
		display: flex;
		flex-wrap: wrap;
		grid-column: 1 / -1;
		gap: 2px 13px;
		font-size: 11.5px;
		font-weight: 650;
	}
	.nums b {
		margin-left: 5px;
		font-size: 12.5px;
		font-weight: 900;
	}
	h3 {
		margin: 0;
		font-size: 16px;
		font-weight: 900;
	}
	.wrap > h3 {
		margin: 6px 3px -4px;
	}
	.rest {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(104px, 1fr));
		gap: 8px;
	}
	.mini,
	.person {
		display: grid;
		justify-items: center;
		min-width: 0;
		padding: 7px 5px;
		border: 2.5px solid var(--ink);
		border-radius: 15px;
		background: var(--paper);
		cursor: pointer;
	}
	.mini img,
	.person img {
		width: 48px;
		height: 48px;
		object-fit: cover;
	}
	.mini b,
	.person b {
		font-size: 13px;
		font-weight: 850;
	}
	.mini small,
	.person small {
		font-size: 11px;
		text-align: center;
	}
	.is-asleep .mini {
		background: #ddd4ea;
	}
	.is-asleep img,
	.is-off {
		filter: grayscale(1);
		opacity: 0.55;
	}
	.head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px 10px;
		margin-bottom: 6px;
	}
	.head-acts {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.head .g-btn {
		flex: none;
	}
	.none,
	.lead {
		margin: 4px 2px;
		font-size: 13px;
		font-weight: 650;
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	.lanes li,
	.feed li {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 7px 0;
	}
	.lanes li + li,
	.feed li + li {
		border-top: 2px dashed rgba(42, 20, 64, 0.16);
	}
	.lanes img,
	.feed img {
		flex: none;
		width: 42px;
		height: 42px;
		object-fit: contain;
	}
	.lanes div,
	.feed div {
		flex: 1;
		min-width: 0;
	}
	.lanes b,
	.feed b {
		display: block;
		font-weight: 900;
	}
	.feed b small {
		margin-left: 6px;
	}
	.lanes small,
	.feed div > small {
		display: block;
		overflow-wrap: anywhere;
	}
	.feed li > span {
		display: grid;
		flex: none;
		justify-items: end;
	}
	.feed i {
		font-size: 12px;
		font-style: normal;
		font-weight: 850;
		color: #157a4b;
	}
	.feed i.is-bad {
		color: #c6352b;
	}
	.from {
		flex: none;
		padding: 1px 8px;
		border: 2px solid var(--ink);
		border-radius: 99px;
		background: #d9ecff;
		font-size: 11.5px;
		font-weight: 800;
	}
	.track {
		position: relative;
		flex: 0 1 74px;
		height: 4px;
		border-radius: 9px;
		background: repeating-linear-gradient(90deg, var(--ink) 0 6px, transparent 6px 11px);
	}
	.track i {
		position: absolute;
		top: -5px;
		left: 40%;
		width: 14px;
		height: 14px;
		border: 2.5px solid var(--ink);
		border-radius: 50%;
		background: var(--gold);
	}
	@media (hover: hover) and (pointer: fine) and (min-width: 768px) and (prefers-reduced-motion: no-preference) {
		.track i {
			animation: sail 1.7s linear infinite;
		}
	}
	@keyframes sail {
		from {
			left: 0;
			transform: translateX(-50%);
		}
		to {
			left: 100%;
			transform: translateX(-50%);
		}
	}
	.split {
		display: flex;
		height: 14px;
		overflow: hidden;
		border: 2px solid var(--ink);
		border-radius: 99px;
	}
	.split i {
		flex: 1 0 0;
		min-width: 2px;
	}
	.folk {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
		gap: 7px;
		margin-top: 9px;
	}
	.who-sheet .big {
		position: relative;
		display: grid;
		width: 100%;
		height: 176px;
		place-items: end center;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background: radial-gradient(circle at 50% 110%, #fff 0 34%, transparent 35%), var(--tint);
		cursor: pointer;
	}
	.who-sheet .big img {
		height: 168px;
		object-fit: contain;
	}
	.bubble {
		position: absolute;
		top: 8px;
		right: 8px;
		left: 8px;
		padding: 6px 10px;
		border: 2.5px solid var(--ink);
		border-radius: 13px;
		background: #fff8e6;
		font-size: 13px;
		font-weight: 750;
	}
	.who-sheet h3 {
		margin-top: 9px;
	}
	.default-note {
		margin: 8px 0 0;
		padding: 6px 10px;
		border-radius: 11px;
		background: #d9f6e6;
		font-size: 12.5px;
		font-weight: 750;
		text-align: center;
	}
	.probe-bad {
		margin: 8px 0 0;
		padding: 6px 10px;
		border-radius: 11px;
		background: #ffe6df;
		color: #8c1914;
		font-size: 12.5px;
		font-weight: 750;
		text-align: center;
	}
	.of {
		font-size: 12.5px;
		font-weight: 650;
	}
	dl {
		display: grid;
		gap: 5px;
		margin: 9px 0 0;
		text-align: left;
	}
	dl div {
		display: grid;
		grid-template-columns: 112px minmax(0, 1fr);
		gap: 8px;
	}
	dt {
		font-size: 12px;
		font-weight: 700;
		opacity: 0.8;
	}
	dd {
		margin: 0;
		font-size: 13px;
		font-weight: 800;
		overflow-wrap: anywhere;
	}
	@media (max-width: 420px) {
		.lanes .track {
			flex-basis: 26px;
		}
		.stand img:nth-child(n + 3) {
			display: none;
		}
	}
	.mvp-card {
		background: linear-gradient(120deg, #fff7df, #eef4ff);
	}
	.mvp-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(210px, 100%), 1fr));
		gap: 8px;
		margin-top: 8px;
	}
	.mvp-item {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 8px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: color-mix(in srgb, var(--mvp, #ffc83d) 18%, var(--paper));
	}
	.mvp-item img {
		width: 40px;
		height: 40px;
		flex: none;
		border: 2px solid var(--ink);
		border-radius: 12px;
		object-fit: cover;
	}
	.mvp-item > div {
		flex: 1;
		min-width: 0;
	}
	.mvp-item b,
	.mvp-item small {
		display: block;
		line-height: 1.3;
	}
	.cmp-card {
		display: grid;
		gap: 8px;
		background: #f5f0ff;
	}
	.cmp-pick {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
		align-items: center;
		gap: 8px;
	}
	.cmp-pick select {
		min-height: 36px;
		padding: 0 8px;
		border: 2.5px solid var(--ink);
		border-radius: 12px;
		background: var(--paper);
		color: var(--ink);
		font-weight: 800;
	}
	.cmp-rows {
		display: grid;
		gap: 5px;
	}
	.cmp-row {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 92px minmax(0, 1fr);
		align-items: center;
		gap: 6px;
		padding: 4px 8px;
		border-radius: 10px;
		background: var(--paper);
		text-align: center;
		font-size: 13px;
	}
	.cmp-row b.is-win {
		color: #0d7a4d;
		font-weight: 900;
	}
	.gw-card {
		display: grid;
		gap: 10px;
	}
	.gw-section {
		display: grid;
		gap: 6px;
		padding-top: 8px;
		border-top: 2px dashed rgba(42, 20, 64, 0.16);
	}
	.gw-list {
		display: grid;
		gap: 6px;
	}
	.gw-row {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 9px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: var(--paper);
	}
	.gw-dot {
		width: 10px;
		height: 10px;
		flex: none;
		border: 2px solid var(--ink);
		border-radius: 50%;
		background: #d1d5db;
	}
	.gw-dot.is-on {
		background: #34d399;
	}
	.gw-meta {
		flex: 1;
		min-width: 0;
	}
	.gw-meta b,
	.gw-meta small {
		display: block;
		overflow-wrap: anywhere;
	}
	.gw-err-row {
		padding: 6px 9px;
		border: 2px solid #c6352b;
		border-radius: 10px;
		background: #fff2f0;
		font-size: 12px;
	}
	.gw-err-row b,
	.gw-err-row small {
		display: block;
		overflow-wrap: anywhere;
	}
	.gw-dec-row {
		flex-wrap: wrap;
	}
	.gw-dec-ctrl {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.gw-dec-ctrl select {
		min-height: 34px;
		max-width: 190px;
		padding: 0 8px;
		border: 2px solid var(--ink);
		border-radius: 10px;
		background: #fffdf8;
		color: var(--ink);
		font-weight: 800;
	}
</style>
