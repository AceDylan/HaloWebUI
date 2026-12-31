<script lang="ts">
	import { onMount } from 'svelte';
	import { getRunnerVoyages } from '$lib/apis/hermes';
	import { hermesBackgroundRuns, user } from '$lib/stores';
	import {
		crew,
		pilot,
		readVoyages,
		crewProgress,
		jointDays,
		formatDuration,
		hulls,
		stages,
		worlds,
		sectorEvents,
		migrateTank,
		type Logbook,
		type FlightMetaMap,
		type AquariumMap
	} from './orbit';
	import OrbitArt from './OrbitArt.svelte';
	import Fishing from './Fishing.svelte';

	export let tab: string;
	export let owner: string | undefined;

	const key = 'orbit.v1.' + owner;
	const metaKey = 'orbit.v2.' + owner + '.meta';
	const tankKeyV2 = 'orbit.v2.' + owner + '.tank';

	let book: Logbook = {};
	let meta: FlightMetaMap = {};
	let tank: AquariumMap = {};
	let error = '';
	let notice = '';
	let loading = false;
	let radio = 0;
	let selectedCrew = 0;
	let talking = '点击任意船员，听听刚结束的航程广播。';
	let planet = 0;
	let running: number[] = [];
	let biting = false;
	let previous: string[] = [];

	function save(storageKey: string, data: unknown) {
		try {
			localStorage.setItem(storageKey, JSON.stringify(data));
		} catch {
			notice = '本机存储空间不足，进度暂时无法保存';
		}
	}

	async function refresh() {
		if (loading || $user?.role !== 'admin') return;
		loading = true;
		error = '';
		try {
			const answer = await getRunnerVoyages(localStorage.token);
			if (owner !== $user?.id) return;
			running = answer.running.map(pilot);
			if (!answer.live) error = '未连上任务记录，先显示已存下的航程。';
			// Nothing to show yet and Hermes away: what this browser saw last is better.
			if (answer.live || answer.voyages.length) {
				({ book, meta } = readVoyages(answer.voyages));
				planet = Math.floor(Object.keys(book).length / 12);
				save(key + '.log', book);
				save(metaKey, meta);
			}
		} catch {
			error = '未连上服务器，先显示这台设备上次看到的航程。';
		} finally {
			loading = false;
		}
	}

	onMount(() => {
		try {
			const stored = JSON.parse(localStorage.getItem(key + '.log') || '{}');
			if (
				stored &&
				typeof stored === 'object' &&
				Object.values(stored).every(
					(v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite)
				)
			) {
				book = stored;
				planet = Math.floor(Object.keys(book).length / 12);
			}
			const storedMeta = JSON.parse(localStorage.getItem(metaKey) || '{}');
			if (storedMeta && typeof storedMeta === 'object') {
				meta = storedMeta;
			}
			const savedV2 = localStorage.getItem(tankKeyV2);
			if (savedV2) {
				tank = migrateTank(JSON.parse(savedV2));
			} else {
				const legacyFish = localStorage.getItem(key + '.fish');
				if (legacyFish) {
					tank = migrateTank(JSON.parse(legacyFish));
					save(tankKeyV2, tank);
				}
			}
		} catch {
			notice = '本机存档读取失败，已使用空白状态。';
		}

		refresh();
		const off = hermesBackgroundRuns.subscribe((rows) => {
			const ids = rows.map((r) => r.run_id);
			if (previous.some((id) => !ids.includes(id))) refresh();
			previous = ids;
		});
		return off;
	});

	function speak(i: number) {
		selectedCrew = i;
		const c = crew[i];
		const recent = entries.find((e) => e.who === i && (e.project || e.title));
		if (recent && radio % 2 === 0) {
			const topic = recent.project || recent.title.slice(0, 18);
			talking = `${c.name}：刚在「${topic}」完成执勤，${c.lines[radio % c.lines.length]}`;
		} else {
			talking = `${c.name}：${c.lines[radio % c.lines.length]}`;
		}
		radio++;
	}

	function handleSaveTank(next: AquariumMap) {
		tank = next;
		save(tankKeyV2, next);
	}

	$: entries = Object.entries(book)
		.map(([id, [who, at]]) => {
			const m = meta[id];
			return {
				id,
				who,
				at,
				project: m?.project || '',
				title: m?.title || '',
				duration_s: m?.duration_s ?? null,
				tool_calls: m?.tool_calls ?? null
			};
		})
		.sort((a, b) => b.at - a.at);

	$: total = entries.length;
	$: level = Math.max(0, stages.filter((v) => total >= v).length - 1);
	$: nextHullAt = stages[level + 1] ?? null;
	$: hullRatio = nextHullAt
		? Math.min(1, (total - stages[level]) / Math.max(1, nextHullAt - stages[level]))
		: 1;
	$: counts = crew.map((_, i) => entries.filter((v) => v.who === i).length);
	$: active = new Set([...running, ...$hermesBackgroundRuns.map((r) => pilot(r.agent))]);
	$: explored = Math.floor(total / 12);
	$: nextWorldRatio = (total % 12) / 12;
	$: coopDays = jointDays(book);
	const port = (n: number) => `${worlds[n % worlds.length]}星港 ${String(n + 1).padStart(3, '0')}`;

	function formatTime(ts: number): string {
		const d = new Date(ts * 1000);
		return d.toLocaleString('zh-CN', {
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit'
		});
	}
</script>

<div class="orbit-toolbar">
	<nav class="orbit-tabs" aria-label="星际舰队分区">
		{#each [
			{ id: '舰队', label: '舰桥总览' },
			{ id: '日志', label: '航海日志' },
			{ id: '钓鱼', label: '星际钓鱼' }
		] as item}
			<button
				type="button"
				class="orbit-tab"
				aria-pressed={tab === item.id}
				on:click={() => (tab = item.id)}
			>
				{item.label}
				{#if item.id === '钓鱼' && biting}<span class="bite-dot" aria-label="有鱼咬钩"></span>{/if}
			</button>
		{/each}
	</nav>
	{#if tab !== '钓鱼' && $user?.role === 'admin'}
		<button type="button" class="orbit-sync-btn" disabled={loading} on:click={refresh}>
			<svg class:is-spin={loading} viewBox="0 0 20 20" aria-hidden="true">
				<path
					d="M16 10a6 6 0 1 1-1.75-4.24L16 7.5M16 3.5v4h-4"
					fill="none"
					stroke="currentColor"
					stroke-width="1.6"
					stroke-linecap="round"
					stroke-linejoin="round"
				/>
			</svg>
			<span>{loading ? '航程同步中…' : '同步航程'}</span>
		</button>
	{/if}
</div>

{#if notice}<p class="orbit-alert">{notice}</p>{/if}

{#if tab === '钓鱼'}
	<Fishing {tank} onSaveTank={handleSaveTank} onBiteChange={(v) => (biting = v)} />
{:else}
	{#if error}<p class="orbit-alert is-warn">{error}</p>{/if}
	{#if $user?.role !== 'admin'}
		<p class="orbit-alert">舰队航程读取管理员任务统计，当前可直接切换到「星际钓鱼」游玩。</p>
	{/if}

	{#if tab === '舰队'}
		<div class="space">
			<svg viewBox="0 0 520 176" role="img" aria-label={`${hulls[level]} 正在航行`}>
				<defs>
					<radialGradient id="spNebula" cx="76%" cy="42%" r="58%">
						<stop offset="0" stop-color="#4338ca" stop-opacity=".42" />
						<stop offset=".55" stop-color="#1e293b" stop-opacity=".22" />
						<stop offset="1" stop-color="#070d1d" stop-opacity="0" />
					</radialGradient>
					<radialGradient id="spPlanet">
						<stop offset="0" stop-color={`hsl(${(planet * 67 + 188) % 360} 75% 74%)`} />
						<stop offset=".68" stop-color={`hsl(${(planet * 67 + 188) % 360} 62% 52%)`} />
						<stop offset="1" stop-color={`hsl(${(planet * 67 + 206) % 360} 58% 26%)`} />
					</radialGradient>
					<linearGradient id="spHull" x1="0" y1="0" x2="1" y2="1">
						<stop offset="0" stop-color="#f1f5f9" />
						<stop offset="1" stop-color="#94a3b8" />
					</linearGradient>
					<linearGradient id="spFlame" x1="1" y1="0" x2="0" y2="0">
						<stop offset="0" stop-color="#67e8f9" />
						<stop offset=".55" stop-color="#38bdf8" stop-opacity=".75" />
						<stop offset="1" stop-color="#38bdf8" stop-opacity="0" />
					</linearGradient>
				</defs>

				<rect width="520" height="176" fill="url(#spNebula)" />

				<!-- Subtle constellation lines -->
				<path
					d="M36 32L86 52L134 28M308 26L348 48L322 86"
					fill="none"
					stroke="#93c5fd"
					stroke-width=".7"
					opacity=".22"
				/>

				<!-- Seeded starfield -->
				{#each Array.from(Array(60).keys()) as i}
					<circle
						cx={(i * 131 + 17) % 512}
						cy={(i * i * 19 + 11) % 168}
						r={i % 6 === 0 ? 1.45 : i % 3 === 0 ? 0.9 : 0.55}
						fill={i % 7 === 0 ? '#fde68a' : '#dbeafe'}
						opacity={i % 4 === 0 ? 0.85 : 0.42}
					/>
				{/each}

				<!-- Destination ringed planet -->
				<g transform="translate(422 76) rotate(-18)">
					<circle r="54" fill={`hsl(${(planet * 67 + 188) % 360} 70% 60%)`} opacity=".14" />
					<path
						d="M-74 0A74 13 0 0 1 74 0"
						fill="none"
						stroke="#fde68a"
						stroke-width="2.6"
						opacity=".38"
					/>
					<circle r="41" fill="url(#spPlanet)" />
					<path d="M-38 -8Q0 8 38 -10" fill="none" stroke="#ffffff" stroke-width="2" opacity=".18" />
					<path
						d="M-74 0A74 13 0 0 0 74 0"
						fill="none"
						stroke="#fde68a"
						stroke-width="3.2"
						opacity=".85"
					/>
				</g>

				<!-- Starship: mathematically bounded within x:[32..295], y:[22..154] for ALL levels 0..4 -->
				<g transform="translate(194 90) scale(0.84) rotate(-7)">
					{#if level >= 3}
						<ellipse
							cx="4"
							cy="0"
							rx="112"
							ry="54"
							fill="none"
							stroke="#38bdf8"
							stroke-width="1.2"
							stroke-dasharray="8 6"
							opacity=".28"
						/>
					{/if}

					<!-- Modular wing & engine pods that expand cleanly with ship level -->
					{#each Array.from(Array(level + 1).keys()) as i}
						<g
							transform={`translate(${-i * 11} ${(i % 2 ? 1 : -1) * (18 + i * 6.5)})`}
						>
							<path
								d="M-54 0L-78 -11H-12L20 0L-12 11H-78Z"
								fill={i % 2 ? '#60a5fa' : '#4f46e5'}
								opacity=".88"
							/>
							<path d="M-76 -4.5L-124 0L-76 4.5Z" fill="url(#spFlame)" />
						</g>
					{/each}

					<!-- Main engine thruster -->
					<path d="M-74 -9L-136 0L-74 9Z" fill="url(#spFlame)" opacity=".95" />

					<!-- Fuselage -->
					<path
						d="M-74 -16L-14 -21L48 -17L98 0L48 17L-14 21L-74 16Z"
						fill="url(#spHull)"
					/>
					<path d="M-74 0H98L48 17L-14 21L-74 16Z" fill="#64748b" opacity=".55" />
					<path d="M20 -13L46 -11L74 0H20Z" fill="#0ea5e9" opacity=".88" />
					<path d="M26 -10L46 -8.5L62 -2H26Z" fill="#bae6fd" opacity=".55" />

					<!-- Three live crew viewport pods -->
					{#each Array.from(crew.keys()) as i}
						<g transform={`translate(${-48 + i * 24} 0)`}>
							{#if active.has(i)}
								<circle r="10.5" fill={crew[i].color} opacity=".28" />
							{/if}
							<circle
								r="6.5"
								fill={active.has(i) ? '#34d399' : crew[i].accent}
								stroke="#1e293b"
								stroke-width="2.4"
							/>
						</g>
					{/each}
				</g>
			</svg>

			<!-- Seamless HUD footer: zero overlap on every screen size -->
			<div class="space-hud">
				<div class="space-hud-left">
					<span class="hull-tag">Lv.{level + 1}</span>
					<b>{hulls[level]} · {(total * 8).toLocaleString('en-US')} 光年</b>
				</div>
				<div class="space-hud-right">
					<button
						type="button"
						class="step-btn"
						aria-label="上一星港"
						disabled={!planet}
						on:click={() => planet--}>‹</button
					>
					<span class="port-label">{port(planet)}</span>
					<button
						type="button"
						class="step-btn"
						aria-label="下一星港"
						disabled={planet >= explored}
						on:click={() => planet++}>›</button
					>
				</div>
			</div>
		</div>

		<!-- Telemetry metrics strip -->
		<div class="metric-strip">
			<div class="metric-tile">
				<span>累计远航</span>
				<b>{total} 次</b>
			</div>
			<div class="metric-tile">
				<span>星舰合金</span>
				<b>{(total * 3).toLocaleString('en-US')}</b>
			</div>
			<div class="metric-tile">
				<span>已探星港</span>
				<b>{explored + 1} 座</b>
			</div>
			<div class="metric-tile">
				<span>联合协作</span>
				<b>{coopDays} 天</b>
			</div>
		</div>

		<!-- Hull + next-star dual progress -->
		<div class="orbit-card prog-card">
			<div class="prog-item">
				<div class="prog-head">
					<span>舰体升级 · {nextHullAt ? `下一阶「${hulls[level + 1]}」` : '星门方舟已建成'}</span>
					<b>{nextHullAt ? `还差 ${nextHullAt - total} 次` : `${total} 次`}</b>
				</div>
				<div class="orbit-bar"><i style:width={`${(hullRatio * 100).toFixed(1)}%`}></i></div>
			</div>
			<div class="prog-item">
				<div class="prog-head">
					<span>星港跃迁 · {sectorEvents[planet % sectorEvents.length]}</span>
					<b>再 {12 - (total % 12)} 次抵新星</b>
				</div>
				<div class="orbit-bar is-teal">
					<i style:width={`${(nextWorldRatio * 100).toFixed(1)}%`}></i>
				</div>
			</div>
		</div>

		<!-- Crew deck -->
		<div class="crew-grid">
			{#each crew as c, i}
				{@const n = counts[i]}
				{@const prog = crewProgress(n)}
				<button
					type="button"
					class="pilot"
					class:is-selected={selectedCrew === i}
					style:--crew-c={c.color}
					on:click={() => speak(i)}
				>
					<div class="pilot-top">
						<span class="pilot-avatar"><OrbitArt kind="crew" id={i} /></span>
						<div class="pilot-id">
							<div class="pilot-name-row">
								<b>{c.name}</b>
								<span class="lv-chip">Lv.{prog.level}</span>
							</div>
							<small>{c.role} · {active.has(i) ? `${c.station}值班中` : '休息室待命'}</small>
						</div>
						<span class="duty-dot" class:is-live={active.has(i)} aria-hidden="true"></span>
					</div>
					<div class="pilot-xp">
						<div class="orbit-bar is-slim">
							<i style:width={`${(prog.ratio * 100).toFixed(1)}%`} style:background={c.color}></i>
						</div>
						<small>{n} 次远航 · {c.gear[prog.gearIndex]}</small>
					</div>
					{#if prog.medal}
						<span class="medal-chip">{prog.medal}</span>
					{/if}
				</button>
			{/each}
		</div>

		<!-- Ship radio -->
		<div class="orbit-card radio-card">
			<div class="radio-head">
				<span>舰内广播</span>
				<span class="orbit-pill" class:is-gold={active.size >= 2}>
					{active.size >= 2 ? '联合探索执勤中' : active.size === 1 ? '单舰执勤中' : '静默巡航'}
				</span>
			</div>
			<p aria-live="polite">{talking}</p>
		</div>
	{:else}
		<!-- Real Voyage Logbook Tab -->
		<div class="log-head">
			<div>
				<h3>航海日志</h3>
				<small>按任务链首次成功计 1 次远航 · 存在服务器上，换设备也一样</small>
			</div>
			<span class="orbit-pill"><strong>{total}</strong> 条航程</span>
		</div>

		{#if entries.length === 0}
			<div class="orbit-card empty-log">尚未收录已完成的后台航程，等待任务完成或点击右上角「同步航程」。</div>
		{:else}
			<div class="log-list">
				{#each entries.slice(0, 20) as row (row.id)}
					{@const member = crew[row.who] || crew[0]}
					<div class="log-item" style:--crew-c={member.color}>
						<span class="log-dot" aria-hidden="true"></span>
						<div class="log-main">
							<div class="log-top">
								<b>{member.name}</b>
								{#if row.project}<span class="log-proj">{row.project}</span>{/if}
								<small class="log-time">{formatTime(row.at)}</small>
							</div>
							<p class="log-title">
								{row.title || `从${member.station}完成一次远航交班`}
							</p>
							<small class="log-meta">
								+3 合金 · +8 光年
								{#if formatDuration(row.duration_s)} · 耗时 {formatDuration(row.duration_s)}{/if}
								{#if row.tool_calls} · {row.tool_calls} 次工具调用{/if}
							</small>
						</div>
					</div>
				{/each}
			</div>
		{/if}
	{/if}
{/if}

<style>
	.orbit-toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 12px;
	}
	.orbit-tabs {
		display: inline-flex;
		gap: 4px;
		padding: 4px;
		border: 1px solid rgba(148, 163, 184, 0.16);
		border-radius: 14px;
		background: rgba(15, 23, 42, 0.65);
	}
	.orbit-tab {
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 36px;
		padding: 0 13px;
		border: 0;
		border-radius: 10px;
		background: transparent;
		color: #94a3b8;
		font-size: 13px;
		font-weight: 560;
		cursor: pointer;
		transition: background-color 0.15s ease, color 0.15s ease;
	}
	.orbit-tab:hover {
		color: #f1f5f9;
	}
	.orbit-tab[aria-pressed='true'] {
		background: rgba(56, 189, 248, 0.18);
		color: #e0f2fe;
		box-shadow: inset 0 0 0 1px rgba(56, 189, 248, 0.32);
	}
	.bite-dot {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: #fde047;
		box-shadow: 0 0 8px #fde047;
	}
	.orbit-sync-btn {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 36px;
		padding: 0 12px;
		border: 1px solid rgba(148, 163, 184, 0.2);
		border-radius: 11px;
		background: rgba(30, 41, 59, 0.6);
		color: #cbd5e1;
		font-size: 12.5px;
		font-weight: 560;
		cursor: pointer;
	}
	.orbit-sync-btn:hover:not(:disabled) {
		border-color: rgba(148, 163, 184, 0.38);
		color: #fff;
	}
	.orbit-sync-btn svg {
		width: 14px;
		height: 14px;
	}
	.orbit-sync-btn svg.is-spin {
		animation: orbit-spin 0.9s linear infinite;
	}
	@keyframes orbit-spin {
		to {
			transform: rotate(360deg);
		}
	}
	.orbit-alert {
		margin: 0 0 10px;
		padding: 9px 12px;
		border: 1px solid rgba(148, 163, 184, 0.18);
		border-radius: 12px;
		background: rgba(30, 41, 59, 0.55);
		font-size: 12.5px;
		color: #cbd5e1;
	}
	.orbit-alert.is-warn {
		border-color: rgba(251, 191, 36, 0.35);
		background: rgba(120, 53, 15, 0.22);
		color: #fde68a;
	}
	.space {
		overflow: hidden;
		border: 1px solid rgba(148, 163, 184, 0.18);
		border-radius: 18px;
		background: radial-gradient(ellipse at 78% 36%, #232a52, #070d1d 70%);
	}
	.space svg {
		display: block;
		width: 100%;
		height: auto;
	}
	.space-hud {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px 12px;
		padding: 10px 14px;
		border-top: 1px solid rgba(148, 163, 184, 0.12);
		background: rgba(7, 13, 29, 0.72);
		font-size: 12.5px;
	}
	.space-hud-left {
		display: flex;
		align-items: center;
		gap: 8px;
		min-width: 0;
	}
	.space-hud-left b {
		color: #f1f5f9;
		font-weight: 640;
		font-variant-numeric: tabular-nums;
	}
	.hull-tag {
		padding: 2px 7px;
		border-radius: 999px;
		background: rgba(56, 189, 248, 0.18);
		color: #7dd3fc;
		font-size: 11px;
		font-weight: 650;
		font-variant-numeric: tabular-nums;
	}
	.space-hud-right {
		display: flex;
		align-items: center;
		gap: 6px;
		margin-left: auto;
	}
	.port-label {
		color: #cbd5e1;
		font-variant-numeric: tabular-nums;
		font-size: 12px;
	}
	.step-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 30px;
		height: 30px;
		padding: 0;
		border: 1px solid rgba(148, 163, 184, 0.22);
		border-radius: 9px;
		background: rgba(30, 41, 59, 0.6);
		color: #e2e8f0;
		font-size: 15px;
		cursor: pointer;
	}
	.step-btn:disabled {
		opacity: 0.35;
		cursor: default;
	}
	.metric-strip {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 8px;
		margin: 12px 0;
	}
	@media (min-width: 600px) {
		.metric-strip {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
	}
	.metric-tile {
		padding: 10px 12px;
		border: 1px solid rgba(148, 163, 184, 0.13);
		border-radius: 14px;
		background: rgba(30, 41, 59, 0.42);
	}
	.metric-tile span {
		display: block;
		font-size: 11.5px;
		color: #94a3b8;
	}
	.metric-tile b {
		display: block;
		margin-top: 2px;
		font-size: 16px;
		font-weight: 680;
		color: #f8fafc;
		font-variant-numeric: tabular-nums;
	}
	.prog-card {
		display: grid;
		gap: 10px;
		margin-bottom: 12px;
	}
	.prog-item {
		display: grid;
		gap: 5px;
	}
	.prog-head {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 4px 10px;
		font-size: 12px;
		color: #cbd5e1;
	}
	.prog-head b {
		color: #e0f2fe;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
	}
	.orbit-bar {
		height: 7px;
		overflow: hidden;
		border-radius: 999px;
		background: rgba(148, 163, 184, 0.16);
	}
	.orbit-bar.is-slim {
		height: 5px;
	}
	.orbit-bar i {
		display: block;
		height: 100%;
		border-radius: inherit;
		background: linear-gradient(90deg, #38bdf8, #818cf8);
		transition: width 0.25s ease;
	}
	.orbit-bar.is-teal i {
		background: linear-gradient(90deg, #2dd4bf, #38bdf8);
	}
	.crew-grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 9px;
		margin-bottom: 12px;
	}
	@media (min-width: 600px) {
		.crew-grid {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	.pilot {
		display: grid;
		gap: 9px;
		padding: 12px;
		border: 1px solid rgba(148, 163, 184, 0.15);
		border-radius: 16px;
		background: rgba(30, 41, 59, 0.45);
		color: inherit;
		text-align: left;
		cursor: pointer;
		transition: border-color 0.15s ease, background-color 0.15s ease;
	}
	.pilot:hover {
		border-color: color-mix(in srgb, var(--crew-c) 55%, rgba(148, 163, 184, 0.3));
		background: rgba(30, 41, 59, 0.7);
	}
	.pilot.is-selected {
		border-color: var(--crew-c);
		background: color-mix(in srgb, var(--crew-c) 11%, rgba(30, 41, 59, 0.78));
	}
	.pilot-top {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.pilot-avatar {
		flex: none;
		width: 42px;
		height: 42px;
	}
	.pilot-id {
		min-width: 0;
		flex: 1;
	}
	.pilot-name-row {
		display: flex;
		align-items: center;
		gap: 6px;
	}
	.pilot-name-row b {
		font-size: 14px;
		color: #f8fafc;
	}
	.lv-chip {
		padding: 1px 6px;
		border-radius: 999px;
		background: rgba(148, 163, 184, 0.16);
		color: #e2e8f0;
		font-size: 11px;
		font-weight: 620;
		font-variant-numeric: tabular-nums;
	}
	.pilot-id small {
		display: block;
		margin-top: 2px;
		font-size: 11.5px;
		color: #94a3b8;
	}
	.duty-dot {
		flex: none;
		width: 8px;
		height: 8px;
		border-radius: 50%;
		background: #475569;
	}
	.duty-dot.is-live {
		background: #34d399;
		box-shadow: 0 0 8px #34d399;
	}
	.pilot-xp {
		display: grid;
		gap: 5px;
	}
	.pilot-xp small {
		font-size: 11.5px;
		color: #cbd5e1;
		font-variant-numeric: tabular-nums;
	}
	.medal-chip {
		justify-self: start;
		padding: 2px 8px;
		border-radius: 999px;
		background: color-mix(in srgb, var(--crew-c) 18%, transparent);
		color: #f8fafc;
		font-size: 11px;
		font-weight: 600;
	}
	.radio-card {
		display: grid;
		gap: 6px;
	}
	.radio-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		font-size: 12px;
		color: #94a3b8;
	}
	.radio-card p {
		margin: 0;
		font-size: 13.5px;
		color: #f1f5f9;
	}
	.log-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 10px;
	}
	.log-head h3 {
		margin: 0;
		font-size: 15px;
		color: #f8fafc;
	}
	.empty-log {
		text-align: center;
		color: #94a3b8;
		padding: 24px 16px;
	}
	.log-list {
		display: grid;
		gap: 8px;
	}
	.log-item {
		display: flex;
		gap: 10px;
		padding: 11px 13px;
		border: 1px solid rgba(148, 163, 184, 0.13);
		border-radius: 14px;
		background: rgba(30, 41, 59, 0.42);
	}
	.log-dot {
		flex: none;
		width: 8px;
		height: 8px;
		margin-top: 6px;
		border-radius: 50%;
		background: var(--crew-c);
	}
	.log-main {
		min-width: 0;
		flex: 1;
		display: grid;
		gap: 3px;
	}
	.log-top {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		font-size: 12.5px;
	}
	.log-top b {
		color: #f8fafc;
	}
	.log-proj {
		padding: 1px 7px;
		border-radius: 999px;
		background: rgba(56, 189, 248, 0.15);
		color: #bae6fd;
		font-size: 11px;
		font-weight: 560;
	}
	.log-time {
		margin-left: auto;
		color: #94a3b8;
		font-variant-numeric: tabular-nums;
	}
	.log-title {
		margin: 0;
		font-size: 13px;
		color: #e2e8f0;
		overflow-wrap: anywhere;
	}
	.log-meta {
		font-size: 11.5px;
		color: #94a3b8;
		font-variant-numeric: tabular-nums;
	}
</style>
