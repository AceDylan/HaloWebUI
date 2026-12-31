<script lang="ts">
	import { onMount, onDestroy } from 'svelte';
	import { getRunnerStats } from '$lib/apis/hermes';
	import { hermesBackgroundRuns, user } from '$lib/stores';
	import {
		crew,
		pilot,
		settle,
		hulls,
		stages,
		worlds,
		fish,
		catchIndex,
		type Logbook
	} from './orbit';
	export let tab: string;
	export let owner: string | undefined;
	const key = 'orbit.v1.' + owner;
	let book: Logbook = {},
		tank = fish.map(() => 0),
		error = '',
		notice = '',
		loading = false;
	let talking = '点击船员听听今天的故事',
		planet = 0,
		radio = 0,
		running: number[] = [];
	let bite = 0,
		phase = '抛竿',
		message = '看到浮标亮起，3 秒内收竿。',
		timer: ReturnType<typeof setTimeout>;
	function save(name: string, data: unknown) {
		try {
			localStorage.setItem(key + name, JSON.stringify(data));
		} catch {
			notice = '本机存储空间不足，进度暂时无法保存';
		}
	}
	async function refresh() {
		if (loading || $user?.role !== 'admin') return;
		loading = true;
		error = '';
		try {
			const { runs } = await getRunnerStats(localStorage.token, 90);
			if (owner !== $user?.id) return;
			book = settle(book, runs);
			running = runs.filter((r) => r.status === 'running').map((r) => pilot(r.agent));
			planet = Math.floor(Object.keys(book).length / 12);
			save('.log', book);
		} catch {
			error = '未连上任务记录，保留上次航程。';
		} finally {
			loading = false;
		}
	}
	onMount(() => {
		try {
			const stored = JSON.parse(localStorage.getItem(key + '.log') || '{}');
			if (
				stored &&
				Object.values(stored).every(
					(v) => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite)
				)
			)
				book = stored;
			const saved = JSON.parse(localStorage.getItem(key + '.fish') || '[]');
			if (saved.length === fish.length && saved.every(Number.isFinite)) tank = saved;
		} catch {
			notice = '本机存档读取失败';
		}
		refresh();
		const off = hermesBackgroundRuns.subscribe((rows) => {
			const ids = rows.map((r) => r.run_id);
			if (previous.some((id) => !ids.includes(id))) refresh();
			previous = ids;
		});
		return off;
	});
	let previous: string[] = [];
	onDestroy(() => clearTimeout(timer));
	$: logs = Object.values(book).sort((a, b) => b[1] - a[1]);
	$: total = logs.length;
	$: level = stages.filter((v) => total >= v).length - 1;
	$: counts = crew.map((_, i) => logs.filter((v) => v[0] === i).length);
	$: active = new Set([...running, ...$hermesBackgroundRuns.map((r) => pilot(r.agent))]);
	$: explored = Math.floor(total / 12);
	$: species = tank.filter(Boolean).length;
	const port = (n: number) => worlds[n % worlds.length] + ' ' + String(n + 1).padStart(3, '0');
	function cast() {
		if (phase === '抛竿') {
			phase = '等鱼';
			message = '浮标在星海中漂浮…';
			timer = setTimeout(
				() => {
					bite = Date.now();
					phase = '收竿';
					message = '咬钩了！快收竿！';
					timer = setTimeout(() => {
						phase = '抛竿';
						message = '鱼钻进了星云，再来一次。';
					}, 3000);
				},
				900 + Math.random() * 2700
			);
		} else if (phase === '收竿') {
			clearTimeout(timer);
			phase = '抛竿';
			if (Date.now() - bite > 3000) {
				message = '慢了一点，再来！';
				return;
			}
			const i = catchIndex(Math.random());
			message = (tank[i] ? '再次钓到' : '图鉴解锁') + ' · ' + fish[i];
			tank[i]++;
			save('.fish', tank);
		}
	}
</script>

<nav class="orbit-row">
	{#each ['舰队', '星际钓鱼'] as label, i}
		<button
			aria-pressed={tab === (i ? '钓鱼' : '舰队')}
			on:click={() => (tab = i ? '钓鱼' : '舰队')}
			>{label}{i && phase === '收竿' ? ' !' : ''}</button
		>{/each}
	{#if tab === '舰队' && $user?.role === 'admin'}<button disabled={loading} on:click={refresh}
			>{loading ? '航程同步中…' : '同步航程'}</button
		>{/if}
</nav>
{#if notice}<p>{notice}</p>{/if}
{#if tab === '舰队'}
	{#if error}<p>{error}</p>{/if}
	{#if $user?.role !== 'admin'}<p>舰队读取管理员任务统计，当前可直接钓鱼。</p>{/if}
	<div class="space">
		<svg viewBox="0 0 480 165" role="img" aria-label={hulls[level]}>
			{#each Array.from(Array(56).keys()) as i}<circle
					cx={(i * 127) % 480}
					cy={(i * i * 17) % 165}
					r={i % 4 === 0 ? 1.4 : 0.65}
					fill="#ceeaff"
				/>{/each}
			<g transform="translate(393 58) rotate(-23)">
				<circle r="44" fill={'hsl(' + ((planet * 71 + 174) % 360) + ' 67% 60%)'} />
				<path d="M-44 0Q0 18 44 0A44 44 0 0 1 -44 0" fill="#16246455" />
				<ellipse rx="72" ry="10" stroke="#ffe3aa" stroke-width="4" fill="none" />
			</g>
			<g transform="translate(167 94) rotate(-10)">
				{#each Array.from(Array(level + 1).keys()) as i}
					<g transform={'translate(' + -i * 12 + ' ' + (i % 2 ? 1 : -1) * (19 + i * 7) + ')'}>
						<path d="M-55 0L-82 -13H-10L24 0L-10 13H-82Z" fill={i % 2 ? '#86abe7' : '#536ab1'} />
						<path d="M-68 -5L-121 0L-68 5Z" fill="#72fff3" />
					</g>{/each}
				<path d="M-73 -17L-12 -22L46 -19L96 0L46 19L-12 22L-73 17Z" fill="#deefff" />
				<path d="M-73 0H96L46 19L-12 22L-73 17Z" fill="#819bcd" />
				<path d="M18 -15L43 -13L72 0H18Z" fill="#226a91" />
				{#each Array.from(crew.keys()) as i}<circle
						cx={-54 + i * 24}
						cy="0"
						r="7"
						stroke="#28466b"
						stroke-width="3"
						fill={active.has(i) ? '#7effd2' : '#ffcd70'}
					/>{/each}
			</g></svg
		>
		<b>{hulls[level]} · {total * 8} 光年</b><span>{port(planet)}</span>
	</div>
	<div class="orbit-row">
		<b>{total} 次远航 · {total * 3} 合金</b><small
			>{stages[level + 1] ? '再完成 ' + (stages[level + 1] - total) + ' 次自动扩建' : '方舟已建成'} ·
			还有 {12 - (total % 12)} 次抵达新星</small
		>
	</div>
	<progress value={total % 12} max="12"></progress>
	<div class="orbit-grid">
		{#each crew as c, i}
			{@const n = counts[i]}
			<button class="pilot" on:click={() => (talking = c.name + ' · ' + c.lines[radio++ % 2])}>
				<span>{c.face}</span><b>{c.name} · Lv.{1 + Math.floor(Math.sqrt(n))}</b><br />
				{c.role} · {active.has(i) ? c.station + '值班' : '休息室'}<br />
				{n} 次 · {c.gear[n >= 150 ? 2 : n >= 20 ? 1 : 0]}
				{n >= 100 ? '🏅百航' : n >= 10 ? '🎖远征' : ''}
			</button>
		{/each}
		<div class="orbit-card">
			<small>船内广播 · {active.size >= 2 ? '联合探索中' : '私人频道'}</small>
			<p aria-live="polite">{talking}</p>
		</div>
	</div>
	<div class="orbit-row">
		<button disabled={!planet} on:click={() => planet--}>上一站</button><button
			disabled={planet >= explored}
			on:click={() => planet++}>下一站</button
		>
		{['补给港', '星际商人送来了一颗琥珀', '拾获神秘物资', '发现鲸群航线'][planet % 4]}
	</div>
	<details>
		<summary>航海日志 · {explored + 1} 颗星球</summary>
		{#each logs.slice(0, 6) as entry}<p>
				{new Date(entry[1] * 1000).toLocaleString()} · {crew[entry[0]]?.name} 从{crew[entry[0]]
					?.station}交班，带回 3 份合金
			</p>{/each}
		<small
			>每条任务链首次成功计一次。同步近 90
			天可见记录，已收录的航程及鱼缸保存在此浏览器当前账号下。20、150 次升级装备。</small
		>
	</details>
{:else}
	<div class="sea" class:bright={phase === '收竿'}>
		{#each tank as n, i}{#if n}<span
					style:left={6 + ((i * 37) % 80) + '%'}
					style:top={24 + ((i * 17) % 55) + '%'}>{fish[i].split(' ')[0]}</span
				>{/if}{/each}
		<b>{phase === '收竿' ? '❗' : '🔴'}</b>
	</div>
	<div class="orbit-row">
		<button aria-pressed={phase === '收竿'} disabled={phase === '等鱼'} on:click={cast}
			>{phase}</button
		><strong aria-live="polite">{message}</strong>
	</div>
	<h3>舰内水族馆 · {species}/{tank.length} 种 · {tank.reduce((a, b) => a + b, 0)} 件收藏</h3>
	<small>保存在此浏览器 · 任务结束后也可继续钓鱼</small>
	<div class="orbit-grid">
		{#each tank as n, i}<div class="orbit-card">
				{n ? fish[i] + ' × ' + n : '？ 未发现'} · {i < 3
					? '普通'
					: i < 5
						? '稀有'
						: i === 6
							? '漂流物'
							: '传说'}
			</div>{/each}
	</div>
{/if}

<style>
	.space,
	.sea {
		position: relative;
		overflow: hidden;
		border-radius: 16px;
		background: radial-gradient(ellipse at 80% 60%, #554984, #070e26 68%);
	}
	.space b,
	.space span {
		position: absolute;
		bottom: 8px;
		font-size: 12px;
	}
	.space b {
		left: 12px;
	}
	.space span {
		right: 12px;
	}
	.pilot {
		text-align: left;
		font-size: 13px;
	}
	.pilot span {
		float: left;
		font-size: 31px;
		margin: 6px 12px 10px 0;
	}
	.sea {
		height: 210px;
		background: linear-gradient(170deg, #143356 23%, #2d97af 24%, #062241 85%);
	}
	.sea span,
	.sea b {
		position: absolute;
		font-size: 30px;
	}
	.sea b {
		left: 49%;
		top: 12%;
		font-size: 22px;
	}
	.sea.bright {
		box-shadow: inset 0 0 50px #ffe38c;
	}
</style>
