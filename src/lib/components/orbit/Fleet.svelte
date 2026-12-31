<script lang="ts">
	import { onMount } from 'svelte';
	import {
		getOrbitState,
		getRunnerVoyages,
		saveOrbitState,
		type OrbitFishingState,
		type OrbitFleetState,
		type OrbitStatePatch,
		type OrbitUserState
	} from '$lib/apis/hermes';
	import { hermesBackgroundRuns, user } from '$lib/stores';
	import {
		bridgeThemes,
		crew,
		crewProgress,
		emptyOrbitState,
		fleetBadges,
		formatDuration,
		hullProgress,
		jointDays,
		mergeOrbitState,
		migrateTank,
		pilot,
		readVoyages,
		sectorEvents,
		SONAR_PACK_COST,
		SONAR_PACK_SIZE,
		spentAlloyOf,
		worlds,
		type AquariumMap,
		type BridgeTheme,
		type FleetBadge,
		type FlightMetaMap,
		type Logbook
	} from './orbit';
	import OrbitArt from './OrbitArt.svelte';
	import Fishing from './Fishing.svelte';

	export let tab: string;
	export let owner: string | undefined;

	const key = 'orbit.v1.' + owner;
	const metaKey = 'orbit.v2.' + owner + '.meta';
	const tankKeyV2 = 'orbit.v2.' + owner + '.tank';
	const stateKeyV3 = 'orbit.v3.' + owner + '.state';
	const shipArt = ['ship-0', 'ship-1', 'ship-1', 'ship-3', 'ship-4'];

	let book: Logbook = {};
	let meta: FlightMetaMap = {};
	let orbitState: OrbitUserState = emptyOrbitState();
	let error = '';
	let notice = '';
	let armoryNote = '';
	let armoryOpen = false;
	let loading = false;
	let synced = false;
	let radio = 0;
	let selectedCrew = 0;
	let talking = '点击任意船员，听听刚结束的航程广播。';
	let planet = 0;
	let running: number[] = [];
	let biting = false;
	let previous: string[] = [];

	function saveLocal(storageKey: string, data: unknown) {
		try {
			localStorage.setItem(storageKey, JSON.stringify(data));
		} catch {
			notice = '本机存储空间不足，进度暂时无法保存';
		}
	}

	function persistOrbit(next: OrbitUserState, patch: OrbitStatePatch) {
		orbitState = next;
		saveLocal(stateKeyV3, next);
		saveLocal(tankKeyV2, next.tank);
		const token = localStorage.token;
		if (!token || typeof saveOrbitState !== 'function') return;
		saveOrbitState(token, patch)
			.then((remote) => {
				if (owner !== $user?.id) return;
				orbitState = mergeOrbitState(orbitState, remote);
				saveLocal(stateKeyV3, orbitState);
				saveLocal(tankKeyV2, orbitState.tank);
				synced = true;
			})
			.catch(() => {
				synced = false;
			});
	}

	function hasLocalOrbitData(s: OrbitUserState): boolean {
		return (
			Object.keys(s.tank).length > 0 ||
			s.fishing.sonarBought > 0 ||
			s.fishing.missStreak > 0 ||
			s.fishing.zone !== 'all' ||
			s.fleet.themes.length > 1 ||
			s.fleet.badges.length > 0 ||
			s.fleet.theme !== 'ion' ||
			Boolean(s.fleet.badge)
		);
	}

	async function syncOrbitFromServer() {
		const token = localStorage.token;
		if (!token || typeof getOrbitState !== 'function') return;
		try {
			const remote = await getOrbitState(token);
			if (owner !== $user?.id) return;
			const localBefore = orbitState;
			const merged = mergeOrbitState(remote, localBefore);
			orbitState = merged;
			saveLocal(stateKeyV3, merged);
			saveLocal(tankKeyV2, merged.tank);
			synced = true;
			if (
				hasLocalOrbitData(localBefore) &&
				JSON.stringify({
					tank: remote.tank,
					fishing: remote.fishing,
					fleet: remote.fleet
				}) !==
					JSON.stringify({
						tank: merged.tank,
						fishing: merged.fishing,
						fleet: merged.fleet
					}) &&
				typeof saveOrbitState === 'function'
			) {
				await saveOrbitState(token, {
					tank: merged.tank,
					fishing: merged.fishing,
					fleet: merged.fleet
				});
			}
		} catch {
			synced = false;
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
				saveLocal(key + '.log', book);
				saveLocal(metaKey, meta);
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

			let loaded = emptyOrbitState();
			const savedV3 = localStorage.getItem(stateKeyV3);
			if (savedV3) {
				loaded = mergeOrbitState(loaded, JSON.parse(savedV3));
			}
			const savedV2 = localStorage.getItem(tankKeyV2);
			if (savedV2) {
				loaded = mergeOrbitState(loaded, { tank: migrateTank(JSON.parse(savedV2)) });
			} else {
				const legacyFish = localStorage.getItem(key + '.fish');
				if (legacyFish) {
					loaded = mergeOrbitState(loaded, { tank: migrateTank(JSON.parse(legacyFish)) });
				}
			}
			orbitState = loaded;
		} catch {
			notice = '本机存档读取失败，已使用空白状态。';
		}

		refresh();
		syncOrbitFromServer();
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

	function handleSaveTank(nextTank: AquariumMap) {
		const next = { ...orbitState, tank: nextTank };
		persistOrbit(next, { tank: nextTank });
	}

	function handleUpdateFishing(nextFishing: OrbitFishingState) {
		const next = { ...orbitState, fishing: nextFishing };
		persistOrbit(next, { fishing: nextFishing });
	}

	function handleSelectTheme(t: BridgeTheme) {
		armoryNote = '';
		const unlocked = orbitState.fleet.themes.includes(t.id);
		if (!unlocked) {
			if ($user?.role !== 'admin') {
				armoryNote = '仅管理员可使用舰队合金解锁装扮';
				return;
			}
			if (availableAlloy < t.cost) {
				armoryNote = `可用合金不足（还差 ${t.cost - availableAlloy} 合金）`;
				return;
			}
		}
		const nextFleet: OrbitFleetState = {
			...orbitState.fleet,
			theme: t.id,
			themes: unlocked ? orbitState.fleet.themes : [...orbitState.fleet.themes, t.id]
		};
		persistOrbit({ ...orbitState, fleet: nextFleet }, { fleet: nextFleet });
		armoryNote = unlocked ? `已切换为「${t.name}」` : `消耗 ${t.cost} 合金，解锁并启用「${t.name}」`;
	}

	function handleSelectBadge(b: FleetBadge) {
		armoryNote = '';
		const unlocked = orbitState.fleet.badges.includes(b.id);
		if (!unlocked) {
			if ($user?.role !== 'admin') {
				armoryNote = '仅管理员可使用舰队合金解锁徽章';
				return;
			}
			if (availableAlloy < b.cost) {
				armoryNote = `可用合金不足（还差 ${b.cost - availableAlloy} 合金）`;
				return;
			}
		}
		const activeSame = unlocked && orbitState.fleet.badge === b.id;
		const nextFleet: OrbitFleetState = {
			...orbitState.fleet,
			badge: activeSame ? '' : b.id,
			badges: unlocked ? orbitState.fleet.badges : [...orbitState.fleet.badges, b.id]
		};
		persistOrbit({ ...orbitState, fleet: nextFleet }, { fleet: nextFleet });
		armoryNote = activeSame
			? `已卸下「${b.name}」徽章`
			: unlocked
				? `已佩戴「${b.name}」徽章`
				: `消耗 ${b.cost} 合金，解锁并佩戴「${b.name}」`;
	}

	function handleBuySonar() {
		armoryNote = '';
		if ($user?.role !== 'admin') return;
		if (availableAlloy < SONAR_PACK_COST) {
			armoryNote = `可用合金不足（需要 ${SONAR_PACK_COST} 合金）`;
			return;
		}
		const nextFishing: OrbitFishingState = {
			...orbitState.fishing,
			sonarBought: (orbitState.fishing.sonarBought || 0) + SONAR_PACK_SIZE,
			sonarOn: true
		};
		persistOrbit({ ...orbitState, fishing: nextFishing }, { fishing: nextFishing });
		armoryNote = `已兑换 ${SONAR_PACK_SIZE} 次星海声呐（消耗 ${SONAR_PACK_COST} 合金），可在「星际钓鱼」直接使用`;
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
	$: hull = hullProgress(total);
	$: totalAlloy = total * 3;
	$: spentAlloy = spentAlloyOf(orbitState.fleet, orbitState.fishing);
	$: availableAlloy = Math.max(0, totalAlloy - spentAlloy);
	$: sonarLeft = Math.max(
		0,
		(orbitState.fishing.sonarBought || 0) - (orbitState.fishing.sonarUsed || 0)
	);
	$: counts = crew.map((_, i) => entries.filter((v) => v.who === i).length);
	$: active = new Set([...running, ...$hermesBackgroundRuns.map((r) => pilot(r.agent))]);
	$: explored = Math.floor(total / 12);
	$: nextWorldRatio = (total % 12) / 12;
	$: coopDays = jointDays(book);
	$: hullSrc = `/static/orbit/${shipArt[hull.level] || 'ship-3'}.webp`;
	$: activeTheme =
		bridgeThemes.find((t) => t.id === orbitState.fleet.theme) || bridgeThemes[0];
	$: equippedBadge = fleetBadges.find((b) => b.id === orbitState.fleet.badge) || null;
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

<div
	class="fleet-root"
	style:--theme-c={activeTheme.primary}
	style:--theme-c2={activeTheme.secondary}
	style:--theme-glow={activeTheme.glow}
>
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
					class:is-alert={item.id === '钓鱼' && biting && tab !== '钓鱼'}
					aria-pressed={tab === item.id}
					on:click={() => (tab = item.id)}
				>
					{item.label}
					{#if item.id === '钓鱼' && biting}
						<span class="bite-dot" aria-label="有鱼咬钩"></span>
					{/if}
				</button>
			{/each}
		</nav>
		<div class="orbit-tools-right">
			{#if tab === '舰队'}
				<button
					type="button"
					class="orbit-sync-btn"
					class:is-active={armoryOpen}
					aria-expanded={armoryOpen}
					on:click={() => (armoryOpen = !armoryOpen)}
				>
					<span>舰桥整备</span>
				</button>
			{/if}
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
	</div>

	{#if notice}<p class="orbit-alert">{notice}</p>{/if}

	<!-- Keep Fishing mounted while browsing bridge/log so casts continue and the bite dot alerts -->
	<div hidden={tab !== '钓鱼'}>
		<Fishing
			tank={orbitState.tank}
			active={tab === '钓鱼'}
			exploredPorts={explored + 1}
			canSpendAlloy={$user?.role === 'admin'}
			{availableAlloy}
			fishing={orbitState.fishing}
			onSaveTank={handleSaveTank}
			onUpdateFishing={handleUpdateFishing}
			onBuySonar={handleBuySonar}
			onBiteChange={(v) => (biting = v)}
		/>
	</div>

	{#if tab !== '钓鱼'}
		{#if error}<p class="orbit-alert is-warn">{error}</p>{/if}
		{#if $user?.role !== 'admin'}
			<p class="orbit-alert">舰队航程读取管理员任务统计，当前可直接切换到「星际钓鱼」游玩。</p>
		{/if}

		{#if tab === '舰队'}
			<div class="space">
				<div class="space-viewport">
					<img
						class="space-art"
						src={hullSrc}
						alt={`${hull.name} 正在航行`}
						decoding="async"
						draggable="false"
					/>
					<div class="space-vignette" aria-hidden="true"></div>
					<div class="space-reticle" aria-hidden="true">
						<i class="tl"></i><i class="tr"></i><i class="bl"></i><i class="br"></i>
					</div>
					<div class="space-top-hud">
						<div class="bridge-crew-pills" aria-hidden="true">
							{#each crew as c, i}
								<span class="bridge-dot-pill" class:is-live={active.has(i)} style:--crew-c={c.color}>
									<i></i>
									{c.name}
								</span>
							{/each}
						</div>
						<div class="space-top-badges">
							{#if equippedBadge}
								<span class="captain-chip">{equippedBadge.icon} {equippedBadge.name}</span>
							{/if}
							<span class="sector-chip">SECTOR {String(planet + 1).padStart(3, '0')}</span>
						</div>
					</div>
				</div>

				<div class="space-hud">
					<div class="space-hud-left">
						<span class="hull-tag">Lv.{hull.level + 1}</span>
						<b>{hull.name} · {(total * 8).toLocaleString('en-US')} 光年</b>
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

			<div class="metric-strip">
				<div class="metric-tile" style:--tile-c={activeTheme.primary}>
					<span>累计远航</span>
					<b>{total} 次</b>
				</div>
				<button
					type="button"
					class="metric-tile is-clickable"
					style:--tile-c="#fbbf24"
					aria-expanded={armoryOpen}
					on:click={() => (armoryOpen = !armoryOpen)}
				>
					<span>可用合金 · 点击整备</span>
					<b>{availableAlloy.toLocaleString('en-US')}</b>
					{#if spentAlloy > 0}<small>累计 {totalAlloy.toLocaleString('en-US')}</small>{/if}
				</button>
				<div class="metric-tile" style:--tile-c="#a78bfa">
					<span>已探星港</span>
					<b>{explored + 1} 座</b>
				</div>
				<div class="metric-tile" style:--tile-c="#34d399">
					<span>联合协作</span>
					<b>{coopDays} 天</b>
				</div>
			</div>

			{#if armoryOpen}
				<section class="orbit-card armory-card" aria-label="舰桥整备与合金消耗">
					<div class="armory-head">
						<div>
							<strong>舰桥整备室</strong>
							<small>
								可用 {availableAlloy.toLocaleString('en-US')} 合金（累计 {totalAlloy.toLocaleString('en-US')}）
								{#if synced} · 已跨端同步{/if}
							</small>
						</div>
						<button
							type="button"
							class="armory-sonar-btn"
							disabled={$user?.role !== 'admin' || availableAlloy < SONAR_PACK_COST}
							on:click={handleBuySonar}
						>
							+{SONAR_PACK_SIZE} 钓鱼声呐（{SONAR_PACK_COST} 合金 · 余 {sonarLeft}）
						</button>
					</div>

					<div class="armory-section">
						<span class="armory-label">舰桥光效配色</span>
						<div class="armory-grid">
							{#each bridgeThemes as t}
								{@const unlocked = orbitState.fleet.themes.includes(t.id)}
								{@const selected = orbitState.fleet.theme === t.id}
								<button
									type="button"
									class="armory-item"
									class:is-on={selected}
									style:--item-c={t.primary}
									on:click={() => handleSelectTheme(t)}
								>
									<span class="armory-swatch" style:background={`linear-gradient(135deg, ${t.primary}, ${t.secondary})`}></span>
									<span class="armory-item-body">
										<b>{t.name}</b>
										<small>{selected ? '当前使用' : unlocked ? '已解锁 · 点击切换' : `${t.cost} 合金解锁`}</small>
									</span>
								</button>
							{/each}
						</div>
					</div>

					<div class="armory-section">
						<span class="armory-label">舰长荣誉徽章</span>
						<div class="armory-grid is-three">
							{#each fleetBadges as b}
								{@const unlocked = orbitState.fleet.badges.includes(b.id)}
								{@const selected = orbitState.fleet.badge === b.id}
								<button
									type="button"
									class="armory-item"
									class:is-on={selected}
									style:--item-c="#fbbf24"
									on:click={() => handleSelectBadge(b)}
								>
									<span class="armory-badge-icon" aria-hidden="true">{b.icon}</span>
									<span class="armory-item-body">
										<b>{b.name}</b>
										<small>{selected ? '佩戴中 · 点击卸下' : unlocked ? '已解锁 · 点击佩戴' : `${b.cost} 合金解锁`}</small>
									</span>
								</button>
							{/each}
						</div>
					</div>

					{#if armoryNote}<p class="armory-note" aria-live="polite">{armoryNote}</p>{/if}
				</section>
			{/if}

			<div class="orbit-card prog-card">
				<div class="prog-item">
					<div class="prog-head">
						<span>舰体升级 · {hull.nextLabel}</span>
						<b>还差 {hull.remaining} 次</b>
					</div>
					<div class="orbit-bar"><i style:width={`${(hull.ratio * 100).toFixed(1)}%`}></i></div>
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

			<div class="crew-grid">
				{#each crew as c, i}
					{@const n = counts[i]}
					{@const prog = crewProgress(n)}
					<button
						type="button"
						class="pilot"
						class:is-selected={selectedCrew === i}
						class:is-live={active.has(i)}
						style:--crew-c={c.color}
						style:--crew-a={c.accent}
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
								<i
									style:width={`${(prog.ratio * 100).toFixed(1)}%`}
									style:background={`linear-gradient(90deg, ${c.color}, ${c.accent})`}
								></i>
							</div>
							<small>
								{n} 次远航 · {c.gear[prog.gearIndex]}
								{#if prog.nextMedalName && prog.nextMedalAt}
									· 距{prog.nextMedalName}差 {prog.nextMedalAt - n}
								{/if}
							</small>
						</div>
						{#if prog.medal}
							<span
								class="medal-chip"
								class:is-legend={n >= 300}
							>
								{prog.medal}
							</span>
						{/if}
					</button>
				{/each}
			</div>

			<div class="orbit-card radio-card" style:--crew-c={crew[selectedCrew]?.color || activeTheme.primary}>
				<div class="radio-head">
					<span class="radio-label"><i></i>舰内广播</span>
					<span class="orbit-pill" class:is-gold={active.size >= 2}>
						{active.size >= 2 ? '联合探索执勤中' : active.size === 1 ? '单舰执勤中' : '静默巡航'}
					</span>
				</div>
				<p aria-live="polite">{talking}</p>
			</div>
		{:else}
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
							<span class="log-avatar" aria-hidden="true"><OrbitArt kind="crew" id={row.who} /></span>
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
</div>

<style>
	.fleet-root {
		min-width: 0;
	}
	.orbit-toolbar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 13px;
	}
	.orbit-tools-right {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
	}
	.orbit-tabs {
		display: inline-flex;
		gap: 4px;
		padding: 4px;
		border: 1px solid color-mix(in srgb, var(--theme-c) 24%, rgba(125, 211, 252, 0.14));
		border-radius: 14px;
		background: rgba(7, 13, 28, 0.78);
		box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
	}
	.orbit-tab {
		position: relative;
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 36px;
		padding: 0 14px;
		border: 0;
		border-radius: 10px;
		background: transparent;
		color: #94a3b8;
		font-size: 13px;
		font-weight: 580;
		cursor: pointer;
		transition: background-color 0.15s ease, color 0.15s ease, box-shadow 0.15s ease;
	}
	.orbit-tab:hover {
		color: #f8fafc;
	}
	.orbit-tab[aria-pressed='true'] {
		background: linear-gradient(
			135deg,
			color-mix(in srgb, var(--theme-c) 30%, transparent),
			color-mix(in srgb, var(--theme-c2) 24%, transparent)
		);
		color: #f0f9ff;
		box-shadow:
			inset 0 0 0 1px color-mix(in srgb, var(--theme-c) 52%, transparent),
			0 0 18px -4px var(--theme-glow);
	}
	.orbit-tab.is-alert {
		color: #fef08a;
		box-shadow: inset 0 0 0 1px rgba(253, 224, 71, 0.55);
	}
	.bite-dot {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: #fde047;
		box-shadow: 0 0 10px #fde047;
	}
	.orbit-sync-btn {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		min-height: 36px;
		padding: 0 13px;
		border: 1px solid color-mix(in srgb, var(--theme-c) 28%, rgba(148, 163, 184, 0.18));
		border-radius: 11px;
		background: linear-gradient(155deg, rgba(22, 34, 62, 0.72), rgba(11, 18, 36, 0.8));
		color: #dbeafe;
		font-size: 12.5px;
		font-weight: 580;
		cursor: pointer;
		transition: border-color 0.15s ease, box-shadow 0.15s ease, color 0.15s ease;
	}
	.orbit-sync-btn:hover:not(:disabled),
	.orbit-sync-btn.is-active {
		border-color: color-mix(in srgb, var(--theme-c) 65%, transparent);
		box-shadow: 0 0 18px -6px var(--theme-glow);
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
		border: 1px solid rgba(148, 163, 184, 0.2);
		border-radius: 12px;
		background: rgba(15, 23, 42, 0.68);
		font-size: 12.5px;
		color: #cbd5e1;
	}
	.orbit-alert.is-warn {
		border-color: rgba(251, 191, 36, 0.4);
		background: rgba(120, 53, 15, 0.26);
		color: #fde68a;
	}
	.space {
		overflow: hidden;
		border: 1px solid color-mix(in srgb, var(--theme-c) 38%, rgba(148, 163, 184, 0.16));
		border-radius: 20px;
		background: #050a18;
		box-shadow:
			0 18px 42px -18px rgba(2, 6, 23, 0.9),
			0 0 24px -10px var(--theme-glow);
	}
	.space-viewport {
		position: relative;
		aspect-ratio: 16 / 9;
		overflow: hidden;
		background: #050a18;
	}
	@media (min-width: 600px) {
		.space-viewport {
			aspect-ratio: 16 / 7.8;
		}
	}
	.space-art {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		object-position: center 46%;
		display: block;
	}
	.space-vignette {
		position: absolute;
		inset: 0;
		pointer-events: none;
		background:
			radial-gradient(ellipse 60% 24% at 50% 0%, color-mix(in srgb, var(--theme-c) 18%, transparent), transparent 72%),
			linear-gradient(180deg, rgba(5, 10, 24, 0.46) 0%, rgba(5, 10, 24, 0) 28%, rgba(5, 10, 24, 0.08) 72%, rgba(5, 10, 24, 0.88) 100%),
			radial-gradient(circle at 50% 45%, transparent 56%, rgba(4, 8, 20, 0.42) 100%);
	}
	.space-reticle {
		position: absolute;
		inset: 10px;
		pointer-events: none;
	}
	.space-reticle i {
		position: absolute;
		width: 14px;
		height: 14px;
		border-color: color-mix(in srgb, var(--theme-c) 58%, rgba(255, 255, 255, 0.2));
		border-style: solid;
		border-width: 0;
	}
	.space-reticle .tl {
		top: 0;
		left: 0;
		border-top-width: 1.5px;
		border-left-width: 1.5px;
		border-top-left-radius: 5px;
	}
	.space-reticle .tr {
		top: 0;
		right: 0;
		border-top-width: 1.5px;
		border-right-width: 1.5px;
		border-top-right-radius: 5px;
	}
	.space-reticle .bl {
		bottom: 0;
		left: 0;
		border-bottom-width: 1.5px;
		border-left-width: 1.5px;
		border-bottom-left-radius: 5px;
	}
	.space-reticle .br {
		bottom: 0;
		right: 0;
		border-bottom-width: 1.5px;
		border-right-width: 1.5px;
		border-bottom-right-radius: 5px;
	}
	.space-top-hud {
		position: absolute;
		inset: 12px 14px auto;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 6px 8px;
		pointer-events: none;
	}
	.space-top-badges {
		display: inline-flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px;
		margin-left: auto;
	}
	.captain-chip {
		padding: 3px 9px;
		border-radius: 999px;
		border: 1px solid rgba(251, 191, 36, 0.5);
		background: rgba(120, 53, 15, 0.62);
		backdrop-filter: blur(8px);
		font-size: 11px;
		font-weight: 660;
		color: #fef08a;
	}
	.bridge-crew-pills {
		display: inline-flex;
		flex-wrap: wrap;
		gap: 5px;
	}
	.bridge-dot-pill {
		display: inline-flex;
		align-items: center;
		gap: 5px;
		padding: 3px 9px;
		border-radius: 999px;
		border: 1px solid rgba(148, 163, 184, 0.22);
		background: rgba(6, 12, 28, 0.64);
		backdrop-filter: blur(8px);
		font-size: 11px;
		font-weight: 560;
		color: #cbd5e1;
	}
	.bridge-dot-pill i {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: var(--crew-c);
		opacity: 0.55;
	}
	.bridge-dot-pill.is-live {
		border-color: color-mix(in srgb, var(--crew-c) 65%, rgba(255, 255, 255, 0.2));
		color: #f8fafc;
	}
	.bridge-dot-pill.is-live i {
		background: #34d399;
		opacity: 1;
		box-shadow: 0 0 8px #34d399;
	}
	.sector-chip {
		padding: 3px 9px;
		border-radius: 999px;
		border: 1px solid color-mix(in srgb, var(--theme-c) 40%, transparent);
		background: rgba(6, 12, 28, 0.64);
		backdrop-filter: blur(8px);
		font-size: 10.5px;
		font-weight: 640;
		letter-spacing: 0.12em;
		color: #bae6fd;
		font-variant-numeric: tabular-nums;
	}
	.space-hud {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px 12px;
		padding: 11px 15px;
		border-top: 1px solid color-mix(in srgb, var(--theme-c) 22%, rgba(148, 163, 184, 0.12));
		background: linear-gradient(180deg, rgba(8, 15, 34, 0.96), rgba(6, 11, 24, 0.98));
		font-size: 12.5px;
	}
	.space-hud-left {
		display: flex;
		align-items: center;
		gap: 9px;
		min-width: 0;
	}
	.space-hud-left b {
		color: #f8fafc;
		font-size: 13.5px;
		font-weight: 680;
		font-variant-numeric: tabular-nums;
	}
	.hull-tag {
		padding: 2px 9px;
		border-radius: 999px;
		background: linear-gradient(
			135deg,
			color-mix(in srgb, var(--theme-c) 32%, transparent),
			color-mix(in srgb, var(--theme-c2) 28%, transparent)
		);
		border: 1px solid color-mix(in srgb, var(--theme-c) 52%, transparent);
		color: #f0f9ff;
		font-size: 11px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
		box-shadow: 0 0 12px var(--theme-glow);
	}
	.space-hud-right {
		display: flex;
		align-items: center;
		gap: 7px;
		margin-left: auto;
	}
	.port-label {
		color: #e2e8f0;
		font-variant-numeric: tabular-nums;
		font-size: 12px;
		font-weight: 560;
	}
	.step-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 30px;
		height: 30px;
		padding: 0;
		border: 1px solid rgba(125, 211, 252, 0.24);
		border-radius: 9px;
		background: rgba(15, 23, 42, 0.78);
		color: #e0f2fe;
		font-size: 15px;
		cursor: pointer;
		transition: border-color 0.15s ease, background-color 0.15s ease;
	}
	.step-btn:hover:not(:disabled) {
		border-color: rgba(125, 211, 252, 0.55);
		background: rgba(30, 41, 59, 0.9);
	}
	.step-btn:disabled {
		opacity: 0.32;
		cursor: default;
	}
	.metric-strip {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 9px;
		margin: 13px 0;
	}
	@media (min-width: 600px) {
		.metric-strip {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
	}
	.metric-tile {
		position: relative;
		overflow: hidden;
		padding: 11px 13px;
		border: 1px solid color-mix(in srgb, var(--tile-c) 24%, rgba(148, 163, 184, 0.14));
		border-radius: 15px;
		background:
			radial-gradient(circle at 90% 0%, color-mix(in srgb, var(--tile-c) 14%, transparent), transparent 64%),
			linear-gradient(160deg, rgba(20, 31, 56, 0.72), rgba(10, 17, 34, 0.78));
		box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
		text-align: left;
		color: inherit;
	}
	.metric-tile.is-clickable {
		cursor: pointer;
		transition: border-color 0.15s ease, box-shadow 0.15s ease;
	}
	.metric-tile.is-clickable:hover {
		border-color: color-mix(in srgb, var(--tile-c) 65%, transparent);
		box-shadow: 0 10px 24px -14px rgba(251, 191, 36, 0.55);
	}
	.metric-tile::before {
		content: '';
		position: absolute;
		inset: 0 0 auto;
		height: 2px;
		background: linear-gradient(90deg, var(--tile-c), transparent 85%);
		opacity: 0.75;
	}
	.metric-tile span {
		display: block;
		font-size: 11.5px;
		color: #94a3b8;
	}
	.metric-tile b {
		display: block;
		margin-top: 3px;
		font-size: 17px;
		font-weight: 720;
		color: #f8fafc;
		font-variant-numeric: tabular-nums;
	}
	.metric-tile small {
		display: block;
		font-size: 10.5px;
		color: #94a3b8;
		font-variant-numeric: tabular-nums;
	}
	.armory-card {
		display: grid;
		gap: 12px;
		margin-bottom: 13px;
		border-color: color-mix(in srgb, var(--theme-c) 34%, rgba(251, 191, 36, 0.24));
	}
	.armory-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
	}
	.armory-head strong {
		display: block;
		font-size: 14px;
		color: #f8fafc;
	}
	.armory-sonar-btn {
		min-height: 36px;
		padding: 0 12px;
		border: 1px solid rgba(251, 191, 36, 0.45);
		border-radius: 10px;
		background: linear-gradient(135deg, rgba(245, 158, 11, 0.26), rgba(217, 119, 6, 0.16));
		color: #fef08a;
		font-size: 12px;
		font-weight: 620;
		cursor: pointer;
		font-variant-numeric: tabular-nums;
	}
	.armory-sonar-btn:disabled {
		opacity: 0.42;
		cursor: default;
	}
	.armory-section {
		display: grid;
		gap: 7px;
	}
	.armory-label {
		font-size: 11.5px;
		font-weight: 600;
		color: #94a3b8;
	}
	.armory-grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 8px;
	}
	@media (min-width: 600px) {
		.armory-grid {
			grid-template-columns: repeat(4, minmax(0, 1fr));
		}
		.armory-grid.is-three {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	.armory-item {
		display: flex;
		align-items: center;
		gap: 9px;
		min-height: 50px;
		padding: 8px 10px;
		border: 1px solid rgba(148, 163, 184, 0.18);
		border-radius: 13px;
		background: rgba(10, 17, 34, 0.72);
		color: #e2e8f0;
		text-align: left;
		cursor: pointer;
		transition: border-color 0.15s ease, box-shadow 0.15s ease;
	}
	.armory-item:hover {
		border-color: color-mix(in srgb, var(--item-c) 65%, transparent);
	}
	.armory-item.is-on {
		border-color: var(--item-c);
		box-shadow: 0 0 18px -6px color-mix(in srgb, var(--item-c) 75%, transparent);
	}
	.armory-swatch {
		flex: none;
		width: 24px;
		height: 24px;
		border-radius: 8px;
		border: 1px solid rgba(255, 255, 255, 0.25);
	}
	.armory-badge-icon {
		flex: none;
		display: grid;
		place-items: center;
		width: 26px;
		height: 26px;
		border-radius: 8px;
		background: rgba(245, 158, 11, 0.18);
		color: #fde047;
		font-size: 14px;
	}
	.armory-item-body {
		min-width: 0;
		display: grid;
		gap: 1px;
	}
	.armory-item-body b {
		font-size: 12.5px;
		font-weight: 640;
		color: #f8fafc;
	}
	.armory-item-body small {
		font-size: 10.5px;
		color: #94a3b8;
	}
	.armory-note {
		margin: 0;
		font-size: 12px;
		color: #fde68a;
	}
	.prog-card {
		display: grid;
		gap: 11px;
		margin-bottom: 13px;
	}
	.prog-item {
		display: grid;
		gap: 6px;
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
		font-weight: 640;
		font-variant-numeric: tabular-nums;
	}
	.orbit-bar {
		height: 7px;
		overflow: hidden;
		border-radius: 999px;
		background: rgba(15, 23, 42, 0.9);
		box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.6);
	}
	.orbit-bar.is-slim {
		height: 5px;
	}
	.orbit-bar i {
		display: block;
		height: 100%;
		border-radius: inherit;
		background: linear-gradient(90deg, var(--theme-c), var(--theme-c2));
		box-shadow: 0 0 12px var(--theme-glow);
		transition: width 0.25s ease;
	}
	.orbit-bar.is-teal i {
		background: linear-gradient(90deg, #10b981, #2dd4bf 55%, #67e8f9);
		box-shadow: 0 0 12px rgba(45, 212, 191, 0.5);
	}
	.crew-grid {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		gap: 10px;
		margin-bottom: 13px;
	}
	@media (min-width: 600px) {
		.crew-grid {
			grid-template-columns: repeat(3, minmax(0, 1fr));
		}
	}
	.pilot {
		position: relative;
		overflow: hidden;
		display: grid;
		gap: 10px;
		padding: 13px;
		border: 1px solid color-mix(in srgb, var(--crew-c) 24%, rgba(148, 163, 184, 0.16));
		border-radius: 18px;
		background:
			radial-gradient(circle at 18% 12%, color-mix(in srgb, var(--crew-c) 15%, transparent), transparent 62%),
			linear-gradient(160deg, rgba(20, 31, 56, 0.7), rgba(10, 16, 33, 0.84));
		color: inherit;
		text-align: left;
		cursor: pointer;
		transition: border-color 0.16s ease, box-shadow 0.16s ease, transform 0.14s ease;
	}
	.pilot:hover {
		border-color: color-mix(in srgb, var(--crew-c) 62%, rgba(255, 255, 255, 0.2));
		box-shadow: 0 12px 28px -14px color-mix(in srgb, var(--crew-c) 60%, transparent);
	}
	.pilot.is-selected {
		border-color: var(--crew-c);
		background:
			radial-gradient(circle at 20% 8%, color-mix(in srgb, var(--crew-c) 24%, transparent), transparent 66%),
			linear-gradient(160deg, rgba(24, 36, 66, 0.88), rgba(11, 18, 36, 0.92));
		box-shadow:
			0 0 0 1px color-mix(in srgb, var(--crew-c) 35%, transparent),
			0 14px 32px -14px color-mix(in srgb, var(--crew-c) 68%, transparent);
	}
	.pilot.is-selected::before {
		content: '';
		position: absolute;
		inset: 0 0 auto;
		height: 2px;
		background: linear-gradient(90deg, var(--crew-c), var(--crew-a));
	}
	.pilot-top {
		display: flex;
		align-items: center;
		gap: 11px;
	}
	.pilot-avatar {
		flex: none;
		width: 54px;
		height: 54px;
		border-radius: 15px;
		overflow: hidden;
		border: 1.5px solid color-mix(in srgb, var(--crew-c) 65%, rgba(255, 255, 255, 0.25));
		box-shadow: 0 6px 18px -6px color-mix(in srgb, var(--crew-c) 65%, transparent);
		background: #071024;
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
		font-size: 14.5px;
		font-weight: 700;
		color: #f8fafc;
	}
	.lv-chip {
		padding: 1px 7px;
		border-radius: 999px;
		background: color-mix(in srgb, var(--crew-c) 18%, rgba(15, 23, 42, 0.85));
		border: 1px solid color-mix(in srgb, var(--crew-c) 40%, transparent);
		color: var(--crew-a);
		font-size: 11px;
		font-weight: 660;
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
		box-shadow: 0 0 10px #34d399;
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
		padding: 2px 9px;
		border-radius: 999px;
		border: 1px solid color-mix(in srgb, var(--crew-c) 42%, transparent);
		background: color-mix(in srgb, var(--crew-c) 18%, rgba(15, 23, 42, 0.65));
		color: var(--crew-a);
		font-size: 11px;
		font-weight: 640;
	}
	.medal-chip.is-legend {
		border-color: rgba(251, 191, 36, 0.55);
		background: linear-gradient(135deg, rgba(245, 158, 11, 0.28), rgba(217, 119, 6, 0.16));
		color: #fef08a;
		box-shadow: 0 0 14px -4px rgba(251, 191, 36, 0.45);
	}
	.radio-card {
		display: grid;
		gap: 7px;
		border-color: color-mix(in srgb, var(--crew-c) 32%, rgba(148, 163, 184, 0.16));
		background:
			radial-gradient(circle at 4% 50%, color-mix(in srgb, var(--crew-c) 14%, transparent), transparent 48%),
			linear-gradient(160deg, rgba(18, 28, 52, 0.72), rgba(9, 15, 30, 0.85));
	}
	.radio-head {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		font-size: 12px;
		color: #94a3b8;
	}
	.radio-label {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		font-weight: 600;
		color: #cbd5e1;
	}
	.radio-label i {
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: var(--crew-c);
		box-shadow: 0 0 8px var(--crew-c);
	}
	.radio-card p {
		margin: 0;
		font-size: 13.5px;
		color: #f8fafc;
	}
	.log-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		margin-bottom: 11px;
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
		align-items: flex-start;
		gap: 11px;
		padding: 11px 13px;
		border: 1px solid color-mix(in srgb, var(--crew-c) 22%, rgba(148, 163, 184, 0.14));
		border-radius: 15px;
		background: linear-gradient(155deg, rgba(20, 31, 56, 0.65), rgba(10, 16, 33, 0.78));
	}
	.log-avatar {
		flex: none;
		width: 34px;
		height: 34px;
		border-radius: 10px;
		overflow: hidden;
		border: 1px solid color-mix(in srgb, var(--crew-c) 55%, transparent);
		background: #071024;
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
		padding: 1px 8px;
		border-radius: 999px;
		background: rgba(56, 189, 248, 0.16);
		border: 1px solid rgba(56, 189, 248, 0.28);
		color: #bae6fd;
		font-size: 11px;
		font-weight: 580;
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
