<script lang="ts">
	// 我的眼光: whom one mostly picks while the names are covered, and every play that comes up in real
	// work, with where to find it and what is left of it today.
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { getImageTaste, type ImageTaste } from '$lib/apis/image-studio';
	import { config, models, modelsStatus, user } from '$lib/stores';
	import { knownModels, libraryDestinations, teamsDestination } from '$lib/utils/destinations';
	import { artUrl } from './art';
	import { towerProfileOf } from './auto-tower';
	import { FAVOURITE, nameOfModel, tasteList, type TasteOf } from './blind';
	import { sortStatsOf } from './chat-sort';
	import { patrolStatsOf } from './cron-fleet';
	import { scoutStatsOf } from './digest-scout';
	import { medicStatsOf } from './fault-doctor';
	import { sweepStatsOf } from './inbox-sweep';
	import { INTEL_TAGS, intelProfileOf } from './intel-officer';
	import { vaultStatsOf } from './memory-vault';
	import { leftToday } from './perk';
	import { auditStatsOf } from './plan-audit';
	import { plays } from './plays';
	import { forgeStatsOf } from './prompt-forge';
	import { quoteProfileOf } from './quote-catch';
	import { reviewStatsOf } from './review-score';
	import { save } from './save';
	import { verifyStatsOf } from './selection-verify';
	import { inspectStatsOf } from './ship-inspect';
	import { craftStatsOf } from './toolbox-craft';
	import { clapperStatsOf } from './video-clapper';
	import { logbookStatsOf } from './voyage-log';
	import { sourceStatsOf } from './web-scout';
	import { cargoStatsOf } from './cargo-audit';
	import { debriefStatsOf } from './mission-debrief';
	import { archiveDigStatsOf } from './archive-dig';
	import { licenseStatsOf } from './pilot-license';
	import { prepStatsOf } from './prep-polish';
	import { deckStatsOf } from './prompt-deck';
	import { radioStatsOf } from './radio-deck';
	import { chainStatsOf } from './tool-chain';

	/** out of the port, to the page of a play */
	export let leave: () => void;

	const BOARD = 5;
	const boards: Array<{ of: TasteOf; name: string; empty: string }> = [
		{ of: 'i', name: '画画，你常挑', empty: '生图开着「对比」时蒙眼挑几次，这里就会有数。' },
		{ of: 'd', name: '回答，你常挑', empty: '讨论或聊天对比里打开「蒙眼比」挑几次，这里就会有数。' }
	];
	let themes: ImageTaste[] = [];
	$: known = themes.map((t) => ({ ...t, by: nameOfModel($save, t.model) })).filter((t) => t.by);

	onMount(() => {
		getImageTaste(localStorage.token).then(
			(found) => (themes = found.themes),
			() => undefined // the boards say enough
		);
	});

	// only what this account can open
	$: list = knownModels($models as Parameters<typeof knownModels>[0], $modelsStatus);
	$: pages = new Set(['chat', ...libraryDestinations($config, $user, list).map((d) => d.key), ...(teamsDestination($config, $user, list) ? ['teams'] : [])]);
	$: open = plays.filter((play) => pages.has(play.page));
	$: reviewBoard = reviewStatsOf($save);
	$: intelProfile = intelProfileOf($save);
	$: favIntelMeta = intelProfile.favoriteTag ? INTEL_TAGS.find((t) => t.key === intelProfile.favoriteTag) : null;
	$: towerProfile = towerProfileOf($save);
	$: quoteProfile = quoteProfileOf($save);
	$: inspectStats = inspectStatsOf($save);
	$: patrolStats = patrolStatsOf($save);
	$: clapperStats = clapperStatsOf($save);
	$: scoutStats = scoutStatsOf($save);
	$: sortStats = sortStatsOf($save);
	$: auditStats = auditStatsOf($save);
	$: sweepStats = sweepStatsOf($save);
	$: medicStats = medicStatsOf($save);
	$: forgeStats = forgeStatsOf($save);
	$: vaultStats = vaultStatsOf($save);
	$: sourceStats = sourceStatsOf($save);
	$: verifyStats = verifyStatsOf($save);
	$: cargoStats = cargoStatsOf($save);
	$: craftStats = craftStatsOf($save);
	$: debriefStats = debriefStatsOf($save);
	$: logbookStats = logbookStatsOf($save);
	$: prepStats = prepStatsOf($save);
	$: chainStats = chainStatsOf($save);
	$: archiveDigStats = archiveDigStatsOf($save);
	$: radioStats = radioStatsOf($save);
	$: licenseStats = licenseStatsOf($save);
	$: deckStats = deckStatsOf($save);
	$: hasOpsRecords =
		quoteProfile.runs > 0 ||
		inspectStats.runs > 0 ||
		patrolStats.days > 0 ||
		clapperStats.runs > 0 ||
		scoutStats.runs > 0 ||
		sortStats.moved > 0 ||
		auditStats.runs > 0 ||
		sweepStats.days > 0 ||
		medicStats.fixed > 0 ||
		forgeStats.mixes > 0 ||
		vaultStats.handoffs > 0 ||
		sourceStats.runs > 0 ||
		verifyStats.runs > 0 ||
		cargoStats.days > 0 ||
		craftStats.runs > 0 ||
		debriefStats.runs > 0 ||
		logbookStats.runs > 0 ||
		prepStats.runs > 0 ||
		chainStats.runs > 0 ||
		archiveDigStats.runs > 0 ||
		radioStats.runs > 0 ||
		licenseStats.months > 0 ||
		deckStats.runs > 0;

	function go(href: string) {
		leave();
		void goto(href);
	}
</script>

<div class="g-roll">
	<div class="wrap">
		<div class="two">
			{#each boards as board (board.of)}
				{@const rows = tasteList($save, board.of).slice(0, BOARD)}
				<section class="g-card" aria-label={board.name}>
					<h3>{board.name}</h3>
					{#if rows.length}
						<ol>
							{#each rows as row (row.key)}
								<li>
									<b>{row.name}</b>
									<small>{row.shown} 次里挑中 {row.won} 次</small>
									<span class="g-bar"><i style:width={`${Math.round((row.won / row.shown) * 100)}%`}></i></span>
								</li>
							{/each}
						</ol>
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
					<p>让 Claude / Codex / AGY 互相复核报告后，点一下报告底部的评价按钮，这里就会累计审稿战绩。</p>
				{/if}
			</section>

			<section class="g-card" aria-label="精答情报官档案" data-halo-taste-intel>
				<h3>精答 · 情报官档案</h3>
				{#if intelProfile.runs > 0}
					<p class="intel-stat">
						已参与 <b>{intelProfile.runs}</b> 次搜证，共标记 <b>{intelProfile.picks}</b> 份资料，引用命中率 <b>{intelProfile.hitRate}%</b>
						{#if favIntelMeta} · 最常用「{favIntelMeta.icon} {favIntelMeta.label}」{/if}。
					</p>
					<ol>
						{#each INTEL_TAGS as meta (meta.key)}
							<li>
								<b>{meta.icon} {meta.label}</b>
								<small>{intelProfile.tags[meta.key]} 次</small>
								<span class="g-bar"><i style:width={`${intelProfile.picks ? Math.round((intelProfile.tags[meta.key] / intelProfile.picks) * 100) : 0}%`}></i></span>
							</li>
						{/each}
					</ol>
				{:else}
					<p>精答联网探测信标时，点开星点贴上 ⭐ 官方 / 🔍 重点 / ⚠️ 存疑 标记，答完这里会记下你的情报眼光。</p>
				{/if}
			</section>
		</div>

		<div class="two">
			<section class="g-card" aria-label="塔台调度档案" data-halo-taste-tower>
				<h3>自动分流 · 塔台调度档案</h3>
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
					<p>使用自动分流时猜一下会派给哪个工作台，或给结果点一下「派得准 / 该换方式」，这里会累计你的调度默契。</p>
				{/if}
			</section>

			<section class="g-card" aria-label="巡检与眼光记录" data-halo-taste-ops>
				<h3>巡检 · 验船与金句记录</h3>
				{#if hasOpsRecords}
					<ol>
						{#if quoteProfile.runs > 0}
							<li>
								<b>⭐ 讨论金句捕手</b>
								<small>{quoteProfile.runs} 场 · 押 {quoteProfile.picks} 条 · 采纳 {quoteProfile.hitRate}%</small>
								<span class="g-bar"><i style:width={`${quoteProfile.hitRate}%`}></i></span>
							</li>
						{/if}
						{#if inspectStats.runs > 0}
							<li>
								<b>🛡️ 协作验船安检</b>
								<small>验船 {inspectStats.runs} 次 · {inspectStats.files} 个文件 · 标疑 {inspectStats.flagged} 处</small>
							</li>
						{/if}
						{#if clapperStats.runs > 0}
							<li>
								<b>🎬 片场导演验片</b>
								<small>验片 {clapperStats.runs} 部 · 核对 {clapperStats.checks} 项 · 返工 {clapperStats.fixes} 处</small>
							</li>
						{/if}
						{#if patrolStats.days > 0}
							<li>
								<b>🛸 定时航线巡舱</b>
								<small>累计打卡 {patrolStats.days} 天{#if patrolStats.alerts > 0} · 发现异常 {patrolStats.alerts} 次{/if}</small>
							</li>
						{/if}
						{#if scoutStats.runs > 0}
							<li>
								<b>📰 链接情报拆包</b>
								<small>拆包 {scoutStats.runs} 份 · 精选 {scoutStats.picks} 条干货</small>
							</li>
						{/if}
						{#if sortStats.moved > 0}
							<li>
								<b>🗂️ 对话分拣整理</b>
								<small>已分拣 {sortStats.moved} 条 · 最高连击 x{sortStats.bestStreak || 1}</small>
							</li>
						{/if}
						{#if auditStats.runs > 0}
							<li>
								<b>📋 出征沙盘体检</b>
								<small>点兵 {auditStats.runs} 次 · 标出隐患 {auditStats.flagged} 处</small>
							</li>
						{/if}
						{#if sweepStats.days > 0}
							<li>
								<b>🧹 舰桥清舱值班</b>
								<small>清零打卡 {sweepStats.days} 天</small>
							</li>
						{/if}
						{#if medicStats.fixed > 0}
							<li>
								<b>🩺 星舰急诊排障</b>
								<small>完成排障 {medicStats.fixed} 次</small>
							</li>
						{/if}
						{#if forgeStats.mixes > 0}
							<li>
								<b>🎨 暗房配方与盲盒</b>
								<small>调色 / 拆盒 {forgeStats.mixes} 次</small>
							</li>
						{/if}
						{#if vaultStats.handoffs > 0}
							<li>
								<b>🔋 记忆舱安全换舱</b>
								<small>无损换舱 {vaultStats.handoffs} 次</small>
							</li>
						{/if}
						{#if sourceStats.runs > 0}
							<li>
								<b>📡 联网信源雷达</b>
								<small>质检 {sourceStats.runs} 组 · 采信 {sourceStats.trusted} · 存疑 {sourceStats.doubted}</small>
							</li>
						{/if}
						{#if verifyStats.runs > 0}
							<li>
								<b>🔍 选句证物官</b>
								<small>核验 {verifyStats.runs} 处{#if verifyStats.bugs > 0} · 揪出偏差 {verifyStats.bugs} 处{/if}</small>
							</li>
						{/if}
						{#if cargoStats.days > 0}
							<li>
								<b>📦 星港货舱盘点</b>
								<small>巡检 {cargoStats.days} 天 · 整理 {cargoStats.touched} 份文件</small>
							</li>
						{/if}
						{#if craftStats.runs > 0}
							<li>
								<b>🛠️ 星港维修工坊</b>
								<small>加工 {craftStats.runs} 次 · 图鉴 {craftStats.toolsLit}/{craftStats.totalTools}{#if craftStats.savedKb > 0} · 减重 {craftStats.savedKb} KB{/if}</small>
							</li>
						{/if}
						{#if debriefStats.runs > 0}
							<li>
								<b>🏆 远征结案授勋</b>
								<small>授勋 {debriefStats.runs} 次{#if debriefStats.sCount > 0} · S 级 {debriefStats.sCount} 次{/if}</small>
							</li>
						{/if}
						{#if logbookStats.runs > 0}
							<li>
								<b>📖 航线黑匣子</b>
								<small>归档 {logbookStats.runs} 条长对话 · 定位 {logbookStats.jumps} 个航点</small>
							</li>
						{/if}
						{#if prepStats.runs > 0}
							<li>
								<b>✨ 剧本配方打磨</b>
								<small>评价 {prepStats.runs} 次 · 采纳率 {prepStats.acceptRate}%</small>
							</li>
						{/if}
						{#if chainStats.runs > 0}
							<li>
								<b>⚡ 机舱工具连招</b>
								<small>签收 {chainStats.runs} 轮 · 核对 {chainStats.steps} 步</small>
							</li>
						{/if}
						{#if archiveDigStats.runs > 0}
							<li>
								<b>🏺 尘封星库考古</b>
								<small>考古 {archiveDigStats.runs} 次{#if archiveDigStats.recalled > 0} · 召回 {archiveDigStats.recalled} 条{/if}</small>
							</li>
						{/if}
						{#if radioStats.runs > 0}
							<li>
								<b>📻 无线电对讲舱</b>
								<small>通联 {radioStats.runs} 次 · {radioStats.turns} 轮</small>
							</li>
						{/if}
						{#if licenseStats.months > 0}
							<li>
								<b>🪪 星舰驾驶执照</b>
								<small>签注 {licenseStats.months} 个月 · 最高 Lv.{licenseStats.maxLevel || 1}</small>
							</li>
						{/if}
						{#if deckStats.runs > 0}
							<li>
								<b>🃏 指令卡组工坊</b>
								<small>抽卡试跑 {deckStats.runs} 次</small>
							</li>
						{/if}
					</ol>
				{:else}
					<p>在讨论台押金句、协作台验船、视频片场埋检查点、定时台巡舱或链接要点拆包后，战绩会汇集到这里。</p>
				{/if}
			</section>
		</div>

		<section class="g-card" aria-label="干活时会碰到的玩法">
			<h3>干活时会碰到的</h3>
			<ul>
				{#each open as play (play.id)}
					{@const left = leftToday($save, play.kind)}
					{@const told = play.told($save)}
					<li class="play" data-halo-play={play.id}>
						<img src={artUrl(play.icon)} alt="" />
						<div>
							<b>{play.name}</b>
							{#if told}<em>{told}</em>{/if}
							<small>{play.when}</small>
							{#if left !== Infinity}<small class="left">{left ? `今天还有 ${left} 次有星币` : '今天的星币领完了，照样能玩'}</small>{/if}
						</div>
						<button type="button" class="g-btn is-small" aria-label={`去${play.name}的地方`} on:click={() => go(play.href)}>去看看</button>
					</li>
				{/each}
			</ul>
		</section>
	</div>
</div>

<style>
	.wrap {
		display: grid;
		gap: 14px;
		padding: 14px;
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
	p {
		margin: 6px 0 2px;
		color: var(--soft);
	}
	.play {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 10px 0;
	}
	.play + .play {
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
