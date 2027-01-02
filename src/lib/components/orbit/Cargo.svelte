<script lang="ts">
	// 星际物流. It asks the server which scheduled tasks there are and how often each has run. Of one
	// that did not go through the ship lies halfway, and its black box is where one helps it on.
	import { onMount } from 'svelte';
	import {
		createHermesJob,
		getHermesJobExecutions,
		getHermesJobOutputs,
		hermesJobAction,
		listHermesJobs,
		resendJobOutput,
		type HermesJob,
		type HermesJobOutput
	} from '$lib/apis/hermes';
	import { createNewNote } from '$lib/apis/notes';
	import { user } from '$lib/stores';
	import { copyToClipboard } from '$lib/utils';
	import { formatError } from '$lib/utils/format-error';
	import { deliverText, deliveryOptions } from '$lib/utils/schedule-text';
	import { artUrl } from './art';
	import { levelOf } from './base-data';
	import BlackBox from './BlackBox.svelte';
	import {
		buildJobOutputNote,
		buildQuickCargoJob,
		canResendJobOutput,
		cargoControlState,
		normalizeJobExecutions,
		type CargoExecutionBrief
	} from './port-ops';
	import { rescueText, settleRescues } from './rescue';
	import {
		CELL_MOST,
		cellCost,
		energyOf,
		firstMark,
		houseRoutes,
		LINE_MOST,
		lineCost,
		lineLevel,
		PART_EACH,
		planets,
		POWER_EACH,
		powerOf,
		powerText,
		RELAY_MOST,
		relaySpot,
		relayCost,
		roomOf,
		routesOf,
		sectorOf,
		SECTORS,
		sectorsOf,
		shipOf,
		ships,
		spotOf,
		titleOf,
		waitingAt,
		wayOf,
		worthOf,
		type Route
	} from './cargo-data';
	import {
		ALL_GREEN_BONUS,
		cargoNetworkOf,
		cargoOrdersOf,
		claimCargoOrder,
		optimizePower,
		SECTOR_LINK_BONUS,
		type CargoOrder
	} from './cargo-synergy';
	import { alloyOf, type Fleet } from './orbit';
	import Pipes from './Pipes.svelte';
	import { add, addToday, atLeast, buy, change, coinsOf, earn, num, save, today, write } from './save';
	import { buzz, play } from './sfx';

	export let fleet: Fleet;
	export let leaveFor: ((href: string) => void) | null = null;

	const keptKey = `port.jobs.${$user?.id ?? ''}`;
	let tab: 'map' | 'fleet' | 'pipe' = 'map';
	let jobs: HermesJob[] = remembered();
	let state: 'wait' | 'live' | 'old' | 'house' = $user?.role === 'admin' ? 'wait' : 'house';
	let now = Date.now();
	let picked = '';
	let note = '';
	let noteTimer: ReturnType<typeof setTimeout>;
	let jobBusy = false;
	let confirmRunId = '';
	let jobError = '';
	let undoJob: { id: string; name: string; action: 'pause' | 'resume' } | null = null;
	let outputForId = '';
	let outputLoading = false;
	let outputText = '';
	let outputEntry: HermesJobOutput | null = null;
	let outputExecs: CargoExecutionBrief[] = [];
	let outputNoteBusy = false;
	let outputSavedNote: { id: string; title: string } | null = null;
	let outputCopied = false;
	let confirmResendId = '';
	let resendBusy = false;
	let resendDone = '';
	let creating = false;
	let newName = '';
	let newPrompt = '';
	let newFreq: 'daily' | 'weekdays' | 'every' = 'daily';
	let newTime = '09:00';
	let newEvery = 2;
	let newUnit: 'm' | 'h' = 'h';
	let newDeliver = 'local';
	let createBusy = false;
	let createError = '';
	$: admin = $user?.role === 'admin';
	$: deliverChoices = deliveryOptions(jobs, newDeliver);

	$: routes = jobs.length ? routesOf(jobs, now) : state === 'wait' ? [] : houseRoutes(now);
	$: mark(routes);
	$: power = powerOf($save, routes);
	$: used = Object.values(power).reduce((a, b) => a + b, 0);
	$: energy = energyOf($save);
	$: sectors = sectorsOf($save, routes);
	$: network = cargoNetworkOf(routes);
	$: worth = Object.fromEntries(routes.map((r) => [r.id, worthOf($save, r, power, sectors, network.bonusFor(sectorOf(r.slot)))]));
	$: waiting = Object.fromEntries(routes.map((r) => [r.id, waitingAt($save, r)]));
	$: orders = cargoOrdersOf($save, network);
	$: ordersReady = orders.filter((o) => o.done && !o.claimed).length;
	$: total = Math.round(routes.reduce((sum, r) => sum + waiting[r.id] * worth[r.id], 0));
	$: one = routes.find((r) => r.id === picked) ?? (state === 'live' ? routes.find((r) => r.on && r.late) : null) ?? [...routes].sort((a, b) => waiting[b.id] * worth[b.id] - waiting[a.id] * worth[a.id])[0] ?? null;
	$: coins = coinsOf($save);
	$: alloy = alloyOf(fleet, $save);
	$: shipped = num($save, 'cargo.sent');
	$: perDay = Math.round(routes.reduce((sum, r) => sum + (r.on ? (24 / r.hours) * worth[r.id] : 0), 0));

	function remembered(): HermesJob[] {
		try {
			const kept = JSON.parse(localStorage.getItem(keptKey) || '[]');
			return Array.isArray(kept) && $user?.role === 'admin' ? kept : [];
		} catch {
			return [];
		}
	}
	async function load() {
		if ($user?.role !== 'admin') return;
		try {
			jobs = await listHermesJobs(localStorage.token);
			state = jobs.length ? 'live' : 'house';
			const news = settleRescues(jobs);
			if (news.length) {
				tell(news.map(rescueText).join('；'), 6000);
				play(news.some((one) => one.ok) ? 'win' : 'lose');
			}
			// only what the map needs: a task's prompt has no business in this copy
			const slim = jobs.map(({ id, name, schedule_display, repeat, enabled, state: st, created_at, next_run_at, last_run_at, last_status }) => ({ id, name, schedule_display, repeat, enabled, state: st, created_at, next_run_at, last_run_at, last_status }));
			localStorage.setItem(keptKey, JSON.stringify(slim));
		} catch {
			state = jobs.length ? 'old' : 'house';
		}
	}
	/** A line seen for the first time starts with a day of runs waiting. */
	function mark(list: Route[]) {
		const fresh = list.filter((r) => !num($save, `ship.${r.id}`));
		if (fresh.length) change((s) => fresh.forEach((r) => atLeast(s, `ship.${r.id}`, firstMark(r))));
	}
	onMount(() => {
		void load();
		const clock = setInterval(() => (now = Date.now()), 15_000);
		const again = setInterval(() => !document.hidden && void load(), 60_000);
		return () => {
			clearInterval(clock);
			clearInterval(again);
			clearTimeout(noteTimer);
		};
	});
	const tell = (text: string, ms = 2600) => {
		note = text;
		clearTimeout(noteTimer);
		noteTimer = setTimeout(() => (note = ''), ms);
	};
	function helpedOn(said: string) {
		tell(said, 5000);
		void load();
	}
	/** the task itself, as it was read just now: what lies in the copy on this device is not enough to act on */
	let lastLiveJobId = '';
	$: liveJob = state === 'live' && one?.real ? (jobs.find((job) => routesOf([job], now)[0]?.id === one?.id) ?? null) : null;
	$: lost = liveJob && one?.late ? liveJob : null;
	$: jobControl = liveJob && !lost ? cargoControlState(liveJob) : null;
	$: if ((liveJob?.id ?? '') !== lastLiveJobId) {
		lastLiveJobId = liveJob?.id ?? '';
		outputForId = '';
		outputText = '';
		outputEntry = null;
		outputExecs = [];
		outputSavedNote = null;
		outputCopied = false;
		confirmResendId = '';
		resendDone = '';
		confirmRunId = '';
		jobError = '';
	}

	async function actJob(job: HermesJob, action: 'run' | 'pause' | 'resume') {
		if (jobBusy) return;
		if (action === 'run' && confirmRunId !== job.id) {
			confirmRunId = job.id;
			jobError = '';
			play('tap');
			return;
		}
		jobBusy = true;
		confirmRunId = '';
		jobError = '';
		try {
			await hermesJobAction(localStorage.token, job.id, action);
			if (action === 'run') {
				undoJob = null;
				tell(`已发出一船「${job.name}」，结果${deliverText(job.deliver)}`, 4200);
			} else if (action === 'pause') {
				undoJob = { id: job.id, name: job.name, action: 'resume' };
				tell(`「${job.name}」已停航`, 4200);
			} else {
				undoJob = { id: job.id, name: job.name, action: 'pause' };
				tell(`「${job.name}」已恢复通航`, 4200);
			}
			play('win');
			buzz(24);
			await load();
		} catch (error) {
			jobError = formatError(error, '没操作成，请再试一次');
			play('no');
		} finally {
			jobBusy = false;
		}
	}

	async function undoJobAct() {
		if (!undoJob || jobBusy) return;
		const prev = undoJob;
		jobBusy = true;
		jobError = '';
		try {
			await hermesJobAction(localStorage.token, prev.id, prev.action);
			undoJob = null;
			tell(`已撤回对「${prev.name}」的操作`, 3000);
			play('snap');
			await load();
		} catch (error) {
			jobError = formatError(error, '没能撤销');
			play('no');
		} finally {
			jobBusy = false;
		}
	}

	async function toggleOutput(job: HermesJob) {
		if (outputForId === job.id) {
			outputForId = '';
			outputText = '';
			outputEntry = null;
			outputExecs = [];
			outputSavedNote = null;
			outputCopied = false;
			confirmResendId = '';
			resendDone = '';
			return;
		}
		outputForId = job.id;
		outputLoading = true;
		outputText = '';
		outputEntry = null;
		outputExecs = [];
		outputSavedNote = null;
		outputCopied = false;
		confirmResendId = '';
		resendDone = '';
		jobError = '';
		try {
			const [rows, execRows] = await Promise.all([
				getHermesJobOutputs(localStorage.token, job.id, 1),
				typeof getHermesJobExecutions === 'function'
					? getHermesJobExecutions(localStorage.token, job.id).catch(() => [])
					: Promise.resolve([])
			]);
			if (outputForId !== job.id) return;
			const first = rows[0] ?? null;
			outputEntry = first;
			outputText = (first?.content ?? '').trim().slice(0, 800) || '最近一次运行没有留下文本产出。';
			outputExecs = normalizeJobExecutions(execRows, 4);
		} catch (error) {
			if (outputForId === job.id) jobError = formatError(error, '没读到上次产出');
		} finally {
			if (outputForId === job.id) outputLoading = false;
		}
	}

	async function saveOutputAsNote(job: HermesJob) {
		const raw = (outputEntry?.content ?? outputText).trim();
		if (!raw || outputNoteBusy) return;
		outputNoteBusy = true;
		jobError = '';
		try {
			const draft = buildJobOutputNote(job, raw);
			const created = await createNewNote(localStorage.token, {
				title: draft.title,
				content: draft.content,
				meta: { journal: false },
				access_control: {}
			});
			if (!created?.id) throw new Error('未收到笔记保存回执');
			outputSavedNote = { id: created.id, title: created.title || draft.title };
			play('win');
			buzz(20);
		} catch (error) {
			jobError = formatError(error, '没存成笔记，请稍后再试');
			play('no');
		} finally {
			outputNoteBusy = false;
		}
	}

	async function copyJobOutput() {
		const raw = (outputEntry?.content ?? outputText).trim();
		if (!raw) return;
		if (await copyToClipboard(raw)) {
			outputCopied = true;
			play('tap');
		}
	}

	async function resendOutput(job: HermesJob) {
		if (!outputEntry || resendBusy || !canResendJobOutput(job, outputEntry)) return;
		if (confirmResendId !== job.id) {
			confirmResendId = job.id;
			resendDone = '';
			jobError = '';
			play('tap');
			return;
		}
		confirmResendId = '';
		resendBusy = true;
		jobError = '';
		try {
			const res = await resendJobOutput(localStorage.token, job, outputEntry);
			resendDone = res?.sent ? `已重新推送（${deliverText(job.deliver)}）` : '这条产出已推送过，未重复发送';
			play('win');
			buzz(22);
		} catch (error) {
			jobError = formatError(error, '重推失败，请去定时任务页检查投递通道');
			play('no');
		} finally {
			resendBusy = false;
		}
	}

	async function createRoute() {
		if (!admin || createBusy) return;
		const built = buildQuickCargoJob({
			name: newName,
			prompt: newPrompt,
			frequency: newFreq,
			time: newTime,
			every: newEvery,
			unit: newUnit,
			deliver: newDeliver
		});
		if ('error' in built) {
			createError = built.error;
			play('no');
			return;
		}
		createBusy = true;
		createError = '';
		try {
			const created = await createHermesJob(localStorage.token, built.fields);
			creating = false;
			newName = '';
			newPrompt = '';
			tell(`新航线「${created?.name || built.fields.name}」已开通，星球已上线！`, 4200);
			play('win');
			buzz(28);
			await load();
			if (created?.id) {
				const mapped = routesOf([created], now)[0];
				if (mapped) picked = mapped.id;
			}
		} catch (error) {
			createError = formatError(error, '没开通成功，已保留当前输入，请稍后再试');
			play('no');
		} finally {
			createBusy = false;
		}
	}

	function collect(list: Route[]) {
		const got = list.filter((r) => waiting[r.id] > 0);
		if (!got.length) return;
		const n = got.reduce((sum, r) => sum + waiting[r.id], 0);
		const pay = Math.max(1, Math.round(got.reduce((sum, r) => sum + waiting[r.id] * worth[r.id], 0)));
		const before = num($save, 'cargo.sent');
		const boxes = Math.floor((before + n) / PART_EACH) - Math.floor(before / PART_EACH);
		const shards = Math.min(5, boxes) * 5;
		change((s) => {
			for (const r of got) atLeast(s, `ship.${r.id}`, r.done);
			add(s, 'cargo.sent', n);
			addToday(s, 'cargo', n);
			earn(s, pay);
			add(s, 'shard.in', shards);
		});
		tell(`${n} 船货，+${pay} 星币${shards ? `，捎回星牌碎片 ×${shards}` : ''}`);
		play('chest');
		buzz(30);
	}
	const spend = (price: number, key: string) => play(buy(price, (s) => add(s, key)) ? 'level' : 'no');
	function refit(r: Route) {
		const next = ships[shipOf($save, r.id) + 1];
		if (!next || alloy < next.alloy) return play('no');
		play(buy(next.coins, (s) => { add(s, 'alloy.out', next.alloy); add(s, `hauler.${r.id}`); }) ? 'level' : 'no');
	}
	function feed(r: Route, by: number) {
		const was = power[r.id] ?? 0;
		const to = Math.max(0, Math.min(POWER_EACH, was + by));
		if (to === was || (by > 0 && used >= energy)) return play('no');
		change((s) => write(s, 'power', powerText({ ...power, [r.id]: to })));
		play('tap', 1 + to * 0.1);
	}
	function autoPower() {
		const best = optimizePower($save, routes, sectors, network);
		const nextText = powerText(best);
		if (nextText === powerText(power)) {
			tell('当前配电已是最优方案');
			return play('tap');
		}
		change((s) => write(s, 'power', nextText));
		tell('已按日均收益自动分配全部能源');
		play('level');
		buzz(25);
	}
	function takeOrder(order: CargoOrder) {
		let ok = false;
		change((s) => {
			ok = claimCargoOrder(s, order);
		});
		if (!ok) return play('no');
		const extra = order.shards ? `、+${order.shards} 碎片` : order.shrimp ? `、+${order.shrimp} 蓝虾饵` : '';
		tell(`贸易单结算：+${order.coins} 星币${extra}`);
		play('chest');
		buzz(30);
	}
	const clock = (ms: number) => {
		if (!ms) return '还没有';
		const d = new Date(ms);
		const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
		const days = Math.round((new Date(ms).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 864e5);
		return days === 0 ? `今天 ${hm}` : days === 1 ? `明天 ${hm}` : days === -1 ? `昨天 ${hm}` : `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
	};
	const every = (h: number) => (h < 0.9 ? `约 ${Math.round(h * 60)} 分钟一班` : h < 36 ? `约 ${Math.round(h)} 小时一班` : `约 ${Math.round(h / 24)} 天一班`);
	function shipAt(r: Route, t: number) {
		const p = spotOf(r.slot);
		const way = wayOf(r, t);
		// not under the port, not on the planet
		const k = 0.24 + way.at * 0.5;
		return { x: 50 + (p.x - 50) * k, y: 50 + (p.y - 50) * k, left: p.x < 50 !== way.back };
	}
</script>

<div class="g-roll">
	<nav class="g-tabs" aria-label="星际物流">
		<button type="button" aria-pressed={tab === 'map'} on:click={() => (tab = 'map')}>航线图{#if total || ordersReady}<i aria-label="有货或贸易单可收"></i>{/if}</button>
		<button type="button" aria-pressed={tab === 'fleet'} on:click={() => (tab = 'fleet')}>星区与能源</button>
		<button type="button" aria-pressed={tab === 'pipe'} on:click={() => (tab = 'pipe')}>接通航线{#if !today($save, 'pipe')}<i aria-label="今天还没疏通"></i>{/if}</button>
	</nav>
	<div class="wrap" class:is-map={tab === 'map'}>
		{#if tab === 'map'}
			<div class="map" style:--wall={`url(${artUrl('space-0')})`}>
				<div class="disc">
					<svg viewBox="0 0 100 100" aria-hidden="true">
						{#each routes as r (r.id)}
							{@const p = spotOf(r.slot)}
							<line x1="50" y1="50" x2={p.x} y2={p.y} class:is-off={!r.on} class:is-jam={sectors[sectorOf(r.slot)].pace < 1} class:is-on={one?.id === r.id} />
						{/each}
					</svg>
					{#each sectors as sec, i}
						{#if sec.relay}
							{@const p = relaySpot(i)}
							<img class="relay" src={artUrl('cargo-station')} alt="" style:left={`${p.x}%`} style:top={`${p.y}%`} style:width={`${5 + sec.relay}%`} />
						{/if}
					{/each}
					{#each routes as r (r.id)}
						{@const p = spotOf(r.slot)}
						{@const s = shipAt(r, now)}
						<button type="button" class="planet" class:is-off={!r.on} class:is-on={one?.id === r.id} class:is-lost={r.late && r.on} style:left={`${p.x}%`} style:top={`${p.y}%`} aria-label={`${r.name}，${waiting[r.id]} 船货`} on:click={() => { if (waiting[r.id]) collect([r]); else play('tap'); picked = r.id; }}>
							<img src={artUrl(`planet-${r.slot % 12}`)} alt="" />
							{#if waiting[r.id]}<em><img src={artUrl('icon-box')} alt="" />{waiting[r.id]}</em>{/if}
							{#if r.late}<u title="上次没跑成">!</u>{/if}
							<small>{r.name}</small>
						</button>
						{#if r.on}<img class="ship" class:is-lost={r.late && !r.running} src={artUrl(`cargo-${ships[shipOf($save, r.id)].art}`)} alt="" style:left={`${s.x}%`} style:top={`${s.y}%`} style:--f={s.left ? -1 : 1} />{/if}
					{/each}
					<img class="port" src={artUrl(`bld-cargo-${levelOf($save, 'cargo') >= 4 ? 1 : 0}`)} alt="星港" />
				</div>
				{#if note}<div class="note" role="status">{note}</div>{/if}
			</div>
			<aside>
				<section class="g-card">
					<div class="sum"><div><b>{titleOf(shipped)}</b><small>送出 {shipped.toLocaleString('en-US')} 船 · 每天约 {perDay.toLocaleString('en-US')} 星币</small></div>
						<div class="sum-acts">
							{#if admin}
								<button
									type="button"
									class="g-btn is-small is-sky"
									data-halo-cargo-new-open
									on:click={() => { creating = !creating; createError = ''; play('tap'); }}
								>
									{creating ? '收起新建' : '+ 新航线'}
								</button>
							{/if}
							<button type="button" class="g-btn is-gold is-small" disabled={!total} on:click={() => collect(routes)}>{#if total}<img src={artUrl('icon-coin')} alt="" />全部收货 +{total}{:else}货都收完了{/if}</button>
						</div></div>
					<div class="net" data-halo-cargo-network>
						{#if network.allGreen}
							<span class="g-tag is-green">全网绿灯 +{Math.round(ALL_GREEN_BONUS * 100)}%</span>
						{:else if network.brokenCount}
							<span class="g-tag is-warn">{network.brokenCount} 条故障 · 修好亮全网绿灯</span>
						{:else}
							<span class="g-tag">{network.healthySectors} / 3 个星区绿灯</span>
						{/if}
						{#each network.linkedSectors as secIdx (secIdx)}
							<span class="g-tag is-link">{SECTORS[secIdx]}联运 +{Math.round(SECTOR_LINK_BONUS * 100)}%</span>
						{/each}
					</div>
				</section>
				{#if creating && admin}
					<section class="g-card new-route" data-halo-cargo-new-form>
						<div class="new-head">
							<h3>开辟新航线（新建定时任务）</h3>
							<small>建好后立刻变成星图上的一颗星球</small>
						</div>
						<input
							type="text"
							maxlength="60"
							placeholder="航线名称，如：每日日报提醒"
							aria-label="新航线名称"
							data-halo-cargo-new-name
							bind:value={newName}
						/>
						<textarea
							rows="2"
							placeholder="每次到点要让 Hermes 做什么…"
							aria-label="定时任务内容"
							data-halo-cargo-new-prompt
							bind:value={newPrompt}
						></textarea>
						<div class="new-sched">
							<select aria-label="频率" data-halo-cargo-new-freq bind:value={newFreq}>
								<option value="daily">每天</option>
								<option value="weekdays">工作日</option>
								<option value="every">每隔</option>
							</select>
							{#if newFreq === 'every'}
								<input
									type="number"
									min={newUnit === 'm' ? 5 : 1}
									max="99"
									aria-label="间隔数"
									data-halo-cargo-new-every
									bind:value={newEvery}
								/>
								<select aria-label="间隔单位" data-halo-cargo-new-unit bind:value={newUnit}>
									<option value="h">小时</option>
									<option value="m">分钟</option>
								</select>
							{:else}
								<input
									type="time"
									aria-label="执行时间"
									data-halo-cargo-new-time
									bind:value={newTime}
								/>
							{/if}
						</div>
						<select aria-label="结果投递" data-halo-cargo-new-deliver bind:value={newDeliver}>
							{#each deliverChoices as opt (opt.value)}
								<option value={opt.value}>{opt.label}</option>
							{/each}
						</select>
						{#if createError}<p class="job-err" role="alert" data-halo-cargo-new-err>{createError}</p>{/if}
						<div class="job-out-acts">
							<button
								type="button"
								class="g-btn is-small is-gold"
								disabled={createBusy}
								data-halo-cargo-new-submit
								on:click={() => void createRoute()}
							>
								{createBusy ? '开通中…' : '开通这条定时航线'}
							</button>
							<button type="button" class="g-btn is-small" disabled={createBusy} on:click={() => (creating = false)}>取消</button>
						</div>
					</section>
				{/if}
				{#if lost}{#key `${lost.id}${lost.last_run_at}`}<BlackBox job={lost} onDone={helpedOn} />{/key}{/if}
				{#if one}
					{@const lv = lineLevel($save, one.id)}
					{@const ship = shipOf($save, one.id)}
					{@const next = ships[ship + 1]}
					<section class="g-card">
						<div class="cap"><img src={artUrl(`planet-${one.slot % 12}`)} alt="" /><div><h3>{one.name}</h3><small>{planets[one.slot % 12]} · {sectors[sectorOf(one.slot)].name} · {every(one.hours)}</small></div></div>
						<p class="facts">
							{#if !one.on}<b>任务已暂停，这条线停航。</b>{:else if one.running}<b>任务正在跑，船刚离港。</b>{/if} 上次 {clock(one.last)}{one.late ? '（没跑成）' : ''} · 下次 {one.on ? clock(one.next) : '未定'} · 一共跑过 {one.done.toLocaleString('en-US')} 次
							{#if one.late && one.real && leaveFor}
								<button type="button" class="fix-link" data-halo-cargo-troubleshoot on:click={() => leaveFor?.('/workspace/schedules')}>去定时任务页排查 ›</button>
							{/if}
						</p>
						<p class="facts">每船 <b>{worth[one.id].toFixed(1)}</b> 星币 · 最多攒 {roomOf($save, one)} 船{sectors[sectorOf(one.slot)].pace < 1 ? ' · 星区拥堵，运费打了折' : ''}</p>
						<div class="ups">
							<button type="button" class="g-btn is-small" disabled={lv >= LINE_MOST || coins < lineCost(lv)} on:click={() => one && spend(lineCost(lv), `line.${one.id}`)}>{lv >= LINE_MOST ? '航线满级' : `航线 Lv.${lv} → ${lv + 1}（${lineCost(lv)} 星币）`}</button>
							<button type="button" class="g-btn is-small" disabled={!next || coins < (next?.coins ?? 0) || alloy < (next?.alloy ?? 0)} on:click={() => one && refit(one)}>{next ? `换${next.name}（${next.coins} 星币 ${next.alloy} 合金）` : '已是鲸鱼号'}</button>
						</div>
						<div class="feed"><span>能源</span><button type="button" class="g-round" aria-label="少给一格" on:click={() => one && feed(one, -1)}>−</button>{#each [0, 1, 2].slice(0, POWER_EACH) as i}<img src={artUrl('icon-battery')} alt="" class:is-empty={i >= (power[one.id] ?? 0)} />{/each}<button type="button" class="g-round" aria-label="多给一格" on:click={() => one && feed(one, 1)}>+</button><small>每格 +20%，还剩 {energy - used} 格</small></div>
						{#if liveJob && jobControl}
							<div class="job-ops" data-halo-cargo-job-ops={liveJob.id}>
								<div class="job-ops-row">
									{#if jobControl === 'ready' || jobControl === 'failed'}
										<button
											type="button"
											class="g-btn is-small is-gold"
											disabled={jobBusy}
											data-halo-cargo-run={liveJob.id}
											on:click={() => liveJob && void actJob(liveJob, 'run')}
										>
											{confirmRunId === liveJob.id ? '确定立即发船' : '立即发一船'}
										</button>
										<button
											type="button"
											class="g-btn is-small"
											disabled={jobBusy}
											data-halo-cargo-pause={liveJob.id}
											on:click={() => liveJob && void actJob(liveJob, 'pause')}
										>
											先停航
										</button>
									{:else if jobControl === 'paused'}
										<button
											type="button"
											class="g-btn is-small is-mint"
											disabled={jobBusy}
											data-halo-cargo-resume={liveJob.id}
											on:click={() => liveJob && void actJob(liveJob, 'resume')}
										>
											恢复通航
										</button>
									{:else if jobControl === 'running'}
										<span class="g-tag">正在跑这班任务…</span>
									{/if}
									<button
										type="button"
										class="g-btn is-small is-sky"
										disabled={outputLoading}
										data-halo-cargo-output={liveJob.id}
										on:click={() => liveJob && void toggleOutput(liveJob)}
									>
										{outputForId === liveJob.id ? '收起产出' : '看上次产出'}
									</button>
									{#if leaveFor}
										<button type="button" class="fix-link" on:click={() => leaveFor?.('/workspace/schedules')}>定时任务页 ›</button>
									{/if}
								</div>
								{#if confirmRunId === liveJob.id}
									<p class="job-sure" role="status">
										马上再跑一次「{liveJob.name}」，结果{deliverText(liveJob.deliver)}。
										<button type="button" class="fix-link" on:click={() => (confirmRunId = '')}>先不跑</button>
									</p>
								{/if}
								{#if undoJob && undoJob.id === liveJob.id}
									<p class="job-undo" role="status">
										操作已生效。<button type="button" class="fix-link" disabled={jobBusy} data-halo-cargo-undo on:click={() => void undoJobAct()}>撤销</button>
									</p>
								{/if}
								{#if jobError}<p class="job-err" role="alert">{jobError}</p>{/if}
								{#if outputForId === liveJob.id}
									<div class="job-out" data-halo-cargo-output-box={liveJob.id}>
										{#if outputLoading}
											<small>正在翻最近一次运行产出与记录…</small>
										{:else}
											{#if outputExecs.length}
												<div class="exec-list" data-halo-cargo-execs={liveJob.id}>
													<small>近期记录：</small>
													{#each outputExecs as ex, idx (`${ex.atMs}.${idx}`)}
														<span class="exec-pill is-{ex.status}" title={ex.error || undefined}>
															{ex.label}{ex.sourceLabel ? `·${ex.sourceLabel}` : ''}{ex.atMs ? ` ${clock(ex.atMs)}` : ''}
														</span>
													{/each}
												</div>
											{/if}
											<pre>{outputText}</pre>
											<div class="job-out-acts">
												<button
													type="button"
													class="g-btn is-small is-mint"
													disabled={outputNoteBusy || !outputEntry?.content?.trim()}
													data-halo-cargo-output-note={liveJob.id}
													on:click={() => liveJob && void saveOutputAsNote(liveJob)}
												>
													{outputNoteBusy ? '保存中…' : '存为笔记'}
												</button>
												<button
													type="button"
													class="g-btn is-small"
													data-halo-cargo-output-copy={liveJob.id}
													on:click={() => void copyJobOutput()}
												>
													{outputCopied ? '已复制' : '复制产出'}
												</button>
												{#if canResendJobOutput(liveJob, outputEntry)}
													<button
														type="button"
														class="g-btn is-small"
														class:is-gold={confirmResendId === liveJob.id}
														disabled={resendBusy}
														data-halo-cargo-output-resend={liveJob.id}
														on:click={() => liveJob && void resendOutput(liveJob)}
													>
														{resendBusy ? '推送中…' : confirmResendId === liveJob.id ? '确认重新推送' : '重推到外部通道'}
													</button>
												{/if}
											</div>
											{#if confirmResendId === liveJob.id}
												<p class="job-sure" role="status">
													将本次产出重新推送（{deliverText(liveJob.deliver)}）。
													<button type="button" class="fix-link" on:click={() => (confirmResendId = '')}>先不推</button>
												</p>
											{/if}
											{#if resendDone}
												<p class="job-undo" role="status" data-halo-cargo-resend-ok>{resendDone}</p>
											{/if}
											{#if outputSavedNote}
												<p class="job-undo" role="status" data-halo-cargo-output-note-saved={outputSavedNote.id}>
													✓ 已存入笔记「{outputSavedNote.title}」
													{#if leaveFor}
														<button type="button" class="fix-link" on:click={() => outputSavedNote && leaveFor?.(`/workspace/notes?item=${encodeURIComponent(outputSavedNote.id)}`)}>
															去笔记页 ›
														</button>
													{/if}
												</p>
											{/if}
										{/if}
									</div>
								{/if}
							</div>
						{/if}
					</section>
				{:else}
					<section class="g-card"><p>正在问定时任务都跑了几次…</p></section>
				{/if}
				<section class="g-card orders" data-halo-cargo-orders>
					<div class="ord-head">
						<h3>今日贸易单</h3>
						<small>完成后捎回跨玩法补给</small>
					</div>
					{#each orders as ord (ord.key)}
						<div class="ord-row" class:is-claimed={ord.claimed} data-halo-cargo-order={ord.index}>
							<div>
								<b>{ord.title}</b>
								<small>{ord.note}</small>
							</div>
							{#if ord.claimed}
								<span class="g-tag">已交单</span>
							{:else if ord.done}
								<button type="button" class="g-btn is-small is-gold" on:click={() => takeOrder(ord)}>
									+{ord.coins}{ord.shards ? ` · ${ord.shards} 碎片` : ord.shrimp ? ` · ${ord.shrimp} 虾饵` : ''}
								</button>
							{:else}
								<span class="g-tag">+{ord.coins}</span>
							{/if}
						</div>
					{/each}
				</section>
				<small class="foot">{state === 'old' ? '没连上定时任务，按上次看到的算。' : ''}{!routes.length || routes[0].real ? '每颗星球是一个真的定时任务，它每跑一次就送出一船货，你不在的时候也照样攒。' : '现在用的是星港自己的航线，有了定时任务以后，每个任务会变成一颗星球。'}平时只看它跑了几次；哪条没跑成，船会停在半路，点开星球就能当场处理。</small>
			</aside>
		{:else if tab === 'fleet'}
			<section class="g-card">
				<div class="cap"><img src={artUrl('icon-battery')} alt="" /><div><h3>能源 {used} / {energy}</h3><small>分给哪条线，哪条线的货就更值钱</small></div>
					<div class="cap-acts">
						<button type="button" class="g-btn is-small is-mint" data-halo-cargo-optimize disabled={!routes.some((r) => r.on)} on:click={autoPower}>一键最优配电</button>
						<button type="button" class="g-btn is-small" disabled={num($save, 'cargo.cell') >= CELL_MOST || coins < cellCost(num($save, 'cargo.cell'))} on:click={() => spend(cellCost(num($save, 'cargo.cell')), 'cargo.cell')}>{num($save, 'cargo.cell') >= CELL_MOST ? '电池装满了' : `加一块电池（${cellCost(num($save, 'cargo.cell'))} 星币）`}</button>
					</div></div>
				<div class="lines">
					{#each [...routes].sort((a, b) => (24 / b.hours) * worth[b.id] - (24 / a.hours) * worth[a.id]) as r (r.id)}
						<div class:is-off={!r.on}>
							<img src={artUrl(`planet-${r.slot % 12}`)} alt="" />
							<span><b>{r.name}</b><small>{r.on ? `每天约 ${Math.round((24 / r.hours) * worth[r.id])} 星币` : '停航'} · {ships[shipOf($save, r.id)].name} · Lv.{lineLevel($save, r.id)}</small></span>
							<button type="button" class="g-round" aria-label={`${r.name}少给一格能源`} on:click={() => feed(r, -1)}>−</button><b class="n">{power[r.id] ?? 0}</b><button type="button" class="g-round" aria-label={`${r.name}多给一格能源`} on:click={() => feed(r, 1)}>+</button>
						</div>
					{/each}
				</div>
			</section>
			<section class="g-card">
				<div class="cap"><img src={artUrl('cargo-station')} alt="" /><div><h3>中转站</h3><small>一个星区里航线太多会堵，每多一条少 15% 运费。中转站每级多放行一条；一小时跑好几次的任务算两条。</small></div></div>
				<div class="sectors">
					{#each sectors as sec, i}
						<div class:is-jam={sec.pace < 1}>
							<b>{sec.name}</b><small>航线 {sec.load} / {sec.room}{sec.pace < 1 ? ` · 运费只剩 ${Math.round(sec.pace * 100)}%` : sec.load ? ' · 畅通' : ' · 空着'}</small>
							<button type="button" class="g-btn is-small" disabled={sec.relay >= RELAY_MOST || coins < relayCost(sec.relay)} on:click={() => spend(relayCost(sec.relay), `relay.${i}`)}>{sec.relay >= RELAY_MOST ? '已满级' : `${sec.relay ? '扩建' : '建中转站'}（${relayCost(sec.relay)} 星币）`}</button>
						</div>
					{/each}
				</div>
			</section>
		{:else}
			<Pipes {routes} onBackToMap={() => (tab = 'map')} />
		{/if}
	</div>
</div>

<style>
	.wrap {
		display: grid;
		gap: 12px;
		padding: 12px;
	}
	.fix-link {
		margin-left: 6px;
		padding: 1px 6px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: #ffe7b8;
		color: var(--ink);
		font-size: 11.5px;
		font-weight: 850;
		cursor: pointer;
	}
	.map {
		position: relative;
		overflow: hidden;
		border: 3px solid var(--ink);
		border-radius: 22px;
		background: var(--wall) center / cover;
		padding-top: 10px;
	}
	.disc {
		position: relative;
		width: min(100%, 620px);
		aspect-ratio: 1;
		margin: 0 auto;
	}
	.disc svg {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
	}
	line {
		stroke: rgba(190, 240, 255, 0.75);
		stroke-width: 0.7;
		stroke-dasharray: 1.6 1.4;
		stroke-linecap: round;
	}
	line.is-jam {
		stroke: #ffb35c;
	}
	line.is-off {
		stroke: rgba(255, 255, 255, 0.2);
	}
	line.is-on {
		stroke: var(--gold);
		stroke-width: 1.2;
	}
	.planet {
		position: absolute;
		display: grid;
		justify-items: center;
		width: 16%;
		padding: 0;
		border: 0;
		background: none;
		color: #fff;
		cursor: pointer;
		transform: translate(-50%, -50%);
	}
	.planet > img {
		width: 82%;
		aspect-ratio: 1;
		object-fit: contain;
	}
	.planet.is-on > img {
		filter: drop-shadow(0 0 5px #ffe28a);
	}
	.planet.is-lost > img {
		filter: saturate(0.55) drop-shadow(0 0 7px #ff7d5c);
	}
	.ship.is-lost {
		filter: grayscale(0.7) brightness(0.85) drop-shadow(0 -4px 5px rgba(60, 40, 60, 0.9));
	}
	.planet.is-off > img {
		filter: grayscale(1) brightness(0.7);
	}
	.planet small {
		max-width: 118%;
		overflow: hidden;
		padding: 0 6px;
		border-radius: 999px;
		background: rgba(30, 14, 52, 0.75);
		color: #fff;
		font-size: 11px;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.planet em {
		position: absolute;
		top: -9px;
		right: -4px;
		display: flex;
		align-items: center;
		padding: 0 7px 0 1px;
		border: 2px solid var(--ink);
		border-radius: 999px;
		background: var(--gold);
		color: var(--ink);
		font-size: 12px;
		font-style: normal;
		font-weight: 900;
	}
	.planet em img {
		width: 20px;
	}
	.planet u {
		position: absolute;
		top: -4px;
		left: 2px;
		width: 18px;
		height: 18px;
		border: 2px solid var(--ink);
		border-radius: 50%;
		background: var(--coral);
		font-size: 11px;
		font-weight: 900;
		line-height: 14px;
		text-decoration: none;
	}
	.ship,
	.relay,
	.port {
		position: absolute;
		pointer-events: none;
		transform: translate(-50%, -50%);
	}
	.ship {
		width: 9%;
		transform: translate(-50%, -50%) scaleX(var(--f));
	}
	.port {
		top: 50%;
		left: 50%;
		width: 22%;
	}
	.note {
		position: absolute;
		bottom: 10px;
		left: 50%;
		width: max-content;
		max-width: 94%;
		padding: 6px 16px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--gold);
		font-weight: 900;
		text-align: center;
		transform: translateX(-50%);
	}
	aside {
		display: grid;
		align-content: start;
		gap: 10px;
		min-width: 0;
	}
	.sum,
	.cap {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.sum > div,
	.cap > div {
		flex: 1;
		min-width: 0;
	}
	.sum b {
		display: block;
		font-size: 16px;
	}
	.cap > img {
		width: 50px;
		height: 50px;
		object-fit: contain;
	}
	h3 {
		margin: 0;
		font-size: 16px;
		font-weight: 900;
		line-height: 1.3;
	}
	.facts {
		margin: 6px 0 0;
	}
	.ups {
		display: grid;
		gap: 9px;
		margin: 10px 0;
	}
	.feed {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		font-weight: 800;
	}
	.feed img {
		width: 24px;
	}
	.feed .is-empty {
		opacity: 0.25;
		filter: grayscale(1);
	}
	.feed .g-round,
	.lines .g-round {
		width: 34px;
		height: 34px;
		font-size: 17px;
		font-weight: 900;
	}
	.foot {
		padding: 0 6px;
		color: var(--ink);
	}
	.lines,
	.sectors {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));
		gap: 8px;
		margin-top: 10px;
	}
	.lines > div {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 5px 8px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: #eef6ff;
	}
	.lines .is-off {
		opacity: 0.55;
	}
	.lines img {
		width: 40px;
	}
	.lines span {
		flex: 1;
		min-width: 0;
	}
	.lines span b {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.lines small {
		display: block;
		line-height: 1.3;
	}
	.lines .n {
		min-width: 12px;
		text-align: center;
	}
	.sectors {
		grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
	}
	.sectors > div {
		display: grid;
		gap: 4px;
		padding: 8px 10px 11px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: #d9f6e6;
	}
	.sectors .is-jam {
		background: #ffe0c2;
	}
	.net {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
		margin-top: 8px;
	}
	.net .is-green {
		background: #c7f5dc;
	}
	.net .is-link {
		background: #dff0ff;
	}
	.net .is-warn {
		background: #ffe0c8;
	}
	.orders {
		display: grid;
		gap: 7px;
	}
	.ord-head {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 8px;
	}
	.ord-row {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 6px 8px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: #fff9ea;
	}
	.ord-row.is-claimed {
		opacity: 0.6;
	}
	.ord-row > div {
		flex: 1;
		min-width: 0;
	}
	.ord-row b,
	.ord-row small {
		display: block;
		line-height: 1.3;
	}
	.cap-acts {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		justify-content: flex-end;
	}
	.job-ops {
		margin-top: 10px;
		padding-top: 10px;
		border-top: 2px dashed rgba(42, 20, 64, 0.16);
		display: grid;
		gap: 6px;
	}
	.job-ops-row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.job-sure,
	.job-undo {
		margin: 0;
		padding: 6px 9px;
		border-radius: 10px;
		background: #fff2c2;
		font-size: 12px;
		font-weight: 700;
	}
	.job-err {
		margin: 0;
		color: #b3261e;
		font-size: 12px;
		font-weight: 700;
	}
	.job-out {
		padding: 7px 9px;
		border: 2px solid var(--ink);
		border-radius: 12px;
		background: #f8f5ff;
		user-select: text;
	}
	.job-out pre {
		margin: 4px 0 0;
		max-height: 150px;
		overflow: auto;
		font: inherit;
		font-size: 12px;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.exec-list {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px;
		margin-bottom: 5px;
	}
	.exec-pill {
		padding: 1px 6px;
		border: 1.5px solid var(--ink);
		border-radius: 999px;
		background: var(--paper);
		font-size: 10.5px;
		font-weight: 800;
	}
	.exec-pill.is-ok {
		background: #ccf6de;
	}
	.exec-pill.is-failed {
		background: #ffd7d0;
	}
	.exec-pill.is-running {
		background: #d2ebff;
	}
	.job-out-acts {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: 7px;
	}
	.sum-acts {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: flex-end;
		gap: 6px;
	}
	.new-route {
		display: grid;
		gap: 7px;
		background: #eef7ff;
	}
	.new-head small {
		display: block;
		color: var(--soft);
	}
	.new-route input,
	.new-route textarea,
	.new-route select {
		box-sizing: border-box;
		width: 100%;
		min-height: 34px;
		padding: 5px 8px;
		border: 2px solid var(--ink);
		border-radius: 10px;
		background: var(--paper);
		color: var(--ink);
		font: inherit;
		font-size: 13px;
	}
	.new-sched {
		display: flex;
		gap: 6px;
	}
	.new-sched > * {
		flex: 1 1 0;
		min-width: 0;
	}
	@media (min-width: 640px) {
		.is-map {
			grid-template-columns: minmax(0, 1.45fr) minmax(270px, 1fr);
			align-items: start;
		}
	}
</style>
