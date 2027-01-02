<script lang="ts">
	// The crew's room: furniture to put in, and a small present a day for each of the three.
	import { config, models, user } from '$lib/stores';
	import { hermesModelSelection } from '$lib/utils/hermes';
	import { artUrl } from './art';
	import { furniture, HEARTS, heartsOf, levelOf, secrets, sweetOf } from './base-data';
	import { crewOf, dutyNames, roster } from './crew-live';
	import {
		claimDormTea,
		dormThemeBonusOf,
		dormTeasWaiting,
		isWorkingPilot,
		LABOR_GIFT_COINS,
		LABOR_GIFT_SHARDS,
		nextDormTea,
		type DormTea
	} from './dorm-synergy';
	import { heroes } from './heroes';
	import { crew } from './orbit';
	import { dispatchFromPort, PILOT_RUNNER_CMD } from './port-ops';
	import { add, addToday, buy, change, earn, num, own, save, stockOf, today } from './save';
	import { buzz, play } from './sfx';
	import { portGo } from './ui';

	export let onClose: () => void;

	const admin = $user?.role === 'admin';
	function dispatchPilot(who: number) {
		const cmd = PILOT_RUNNER_CMD[who];
		if (!cmd || !$portGo) return;
		const hm = hermesModelSelection($models as never, $config?.hermes_agent_model_ids);
		play('tap');
		onClose();
		void dispatchFromPort(
			{ to: 'chat', text: cmd, models: hm ? [hm] : [], ownerId: $user?.id },
			{ go: $portGo }
		);
	}

	const PRESENT_COINS = 40;
	const MOST = HEARTS.length - 1;
	let talker = 0;
	let line = '进来坐，鞋不用脱。';

	$: level = levelOf($save, 'dorm');
	$: room = level + 2;
	$: mine = furniture.filter((f) => $save.own.includes(`room.${f.id}`));
	$: candy = stockOf($save, 'candy');
	$: themes = dormThemeBonusOf($save);
	$: totalHearts = crew.reduce((sum, _, i) => sum + heartsOf($save, i), 0);
	$: teasReady = dormTeasWaiting($save, totalHearts);
	$: nextTea = nextDormTea($save);

	function furnish(f: (typeof furniture)[number]) {
		if (mine.length >= room || !buy(f.coins, (s) => own(s, `room.${f.id}`))) return play('no');
		play('snap');
		line = `${f.name}？放这儿正好。`;
	}
	function give(who: number, sweet: boolean) {
		talker = who;
		if (today($save, `gift.${who}`)) {
			line = '今天收过了，明天再来嘛。';
			return play('no');
		}
		const paid = sweet ? candy > 0 : buy(PRESENT_COINS, () => {});
		if (!paid) return play('no');
		const was = heartsOf($save, who);
		const working = isWorkingPilot($roster, who);
		const gain = (sweet ? sweetOf(level) : 1) + (working ? 1 : 0);
		change((s) => {
			if (sweet) add(s, 'candy.out');
			add(s, `heart.${who}`, gain);
			addToday(s, `gift.${who}`);
			if (working) {
				earn(s, LABOR_GIFT_COINS);
				add(s, 'shard.in', LABOR_GIFT_SHARDS);
			}
		});
		const now = heartsOf($save, who);
		const extra = working ? `（今日劳模双倍心意 +1 好感，回礼 +${LABOR_GIFT_COINS} 星币、+${LABOR_GIFT_SHARDS} 碎片）` : '';
		line = (now > was ? secrets[who][now - 1] : ['谢谢，我会好好收着。', '……还行。放桌上吧。', '是给我的吗！真的吗！'][who]) + extra;
		play(now > was ? 'level' : 'gem');
		buzz(20);
	}
	function takeTea(tea: DormTea) {
		let ok = false;
		change((s) => {
			ok = claimDormTea(s, tea, totalHearts);
		});
		if (!ok) return play('no');
		line = `${tea.name}开张啦！+${tea.coins} 星币${tea.candy ? `、+${tea.candy} 星糖` : ''}${tea.shards ? `、+${tea.shards} 碎片` : ''}。`;
		play('chest');
		buzz(30);
	}
	function liveNote(who: number): string {
		const one = crewOf(heroes[who].id, $roster);
		if (!one) return '';
		if (one.out > 0) return `正在跑 ${one.out} 件后台任务`;
		if (one.tasks.today > 0) return `今天刚交完 ${one.tasks.today} 件任务`;
		if (one.calls.today.n > 0) return `今天响应了 ${one.calls.today.n} 次调用`;
		return dutyNames[one.duty];
	}
	function chat(who: number) {
		talker = who;
		const one = crewOf(heroes[who].id, $roster);
		const liveLine = one?.out
			? `手头正跑着 ${one.out} 件活呢，咖啡先放桌上！`
			: one?.tasks.today
				? `今天已经交完 ${one.tasks.today} 件任务了，顺手领个补给箱？`
				: '';
		const known = [...(liveLine ? [liveLine] : []), ...crew[who].lines, ...secrets[who].slice(0, heartsOf($save, who))];
		line = known[(known.indexOf(line) + 1) % known.length];
		play('tap', 1 + who * 0.12);
	}
</script>

<div class="g-veil">
	<div class="g-sheet dorm" role="dialog" aria-label="驾驶员宿舍">
		<div class="cap"><h3>驾驶员宿舍</h3><button type="button" class="g-x" aria-label="关闭" on:click={onClose}>×</button></div>
		<div class="room" style:background-image={`url(${artUrl('room')})`}>
			{#each mine as f (f.id)}<img class="thing" src={artUrl(`room-${f.id}`)} alt={f.name} style:left={`${f.x}%`} style:bottom={`${100 - f.y}%`} style:width={`${f.w}%`} />{/each}
			{#each crew as c, i}
				<button type="button" class="girl" style:left={`${30 + i * 20}%`} aria-label={`和 ${c.name} 说话`} on:click={() => chat(i)}><img src={artUrl(`pilot-${i}`)} alt="" class:is-on={talker === i} /></button>
			{/each}
			<div class="say" aria-live="polite"><b>{crew[talker].name}</b>{line}</div>
		</div>
		<div class="pals">
			{#if teasReady.length || nextTea}
				<div class="tea-bar" data-halo-dorm-tea>
					{#if teasReady.length}
						{@const tea = teasReady[0]}
						<span><b>{tea.name}</b><small>总好感 {totalHearts} 心达成！</small></span>
						<button type="button" class="g-btn is-small is-gold" data-halo-dorm-tea-claim on:click={() => takeTea(tea)}>
							领茶话会礼盒 +{tea.coins}
						</button>
					{:else if nextTea}
						<span><b>下一场：{nextTea.name}</b><small>三人总好感 {totalHearts} / {nextTea.at} 心（奖 {nextTea.coins} 星币 + {nextTea.candy} 星糖）</small></span>
					{/if}
				</div>
			{/if}
			{#each crew as c, i}
				{@const n = num($save, `heart.${i}`)}
				{@const h = heartsOf($save, i)}
				{@const working = isWorkingPilot($roster, i)}
				<div class="pal" style:--tint={c.tint}>
					<img src={artUrl(`face-${i}`)} alt="" />
					<div>
						<div class="pal-head">
							<b>{c.name}</b>
							<span class="hearts" aria-label={`${h} 颗心`}>{'♥'.repeat(h)}<i>{'♥'.repeat(MOST - h)}</i></span>
							{#if working}<span class="g-tag labor-tag" data-halo-dorm-labor={i}>今日劳模 · 赠礼回礼</span>{/if}
							{#if liveNote(i)}<span class="g-tag live-tag" data-halo-dorm-live={i}>{liveNote(i)}</span>{/if}
						</div>
						<small>{h < MOST ? `再 ${HEARTS[h + 1] - n} 点，听一句新的话` : '什么都跟你说了'}</small>
					</div>
					<div class="pal-acts">
						{#if today($save, `gift.${i}`)}<span class="done">今天送过</span>{:else}
							<button type="button" class="g-btn is-small" aria-label={`送 ${c.name} 一份点心，${PRESENT_COINS} 星币`} on:click={() => give(i, false)}><img src={artUrl('icon-coin')} alt="" />{PRESENT_COINS}</button>
							<button type="button" class="g-btn is-small is-gold" disabled={!candy} aria-label={`送 ${c.name} 一颗星糖`} on:click={() => give(i, true)}><img src={artUrl('icon-candy')} alt="" />1</button>
						{/if}
						{#if admin && $portGo}
							<button
								type="button"
								class="g-btn is-small is-sky"
								data-halo-dorm-dispatch={i}
								title={`给 ${c.name} 预填后台任务指令（不自动发）`}
								on:click={() => dispatchPilot(i)}
							>
								派活 ›
							</button>
						{/if}
					</div>
				</div>
			{/each}
		</div>
		<p><b>家具 {mine.length} / {Math.min(room, furniture.length)}</b> <small>{room < furniture.length ? '宿舍升级后能多摆一件' : `一颗星糖加 ${sweetOf(level)} 点好感，宿舍升级后更多`}</small></p>
		<div class="themes" data-halo-dorm-themes>
			{#if themes.active.length}
				{#each themes.active as t (t.id)}
					<span class="g-tag is-active" title={t.note}>✦ {t.name} · 全港 +{t.pct}%</span>
				{/each}
			{/if}
			{#if themes.next}
				<small>下一个温馨主题「{themes.next.theme.name}」（全港 +{themes.next.theme.pct}%）：还差 {themes.next.missing.join('、')}</small>
			{:else}
				<small>宿舍 4 组温馨主题已全部点亮，全港挂机收益 +{themes.pct}%！</small>
			{/if}
		</div>
		<div class="shop">
			{#each furniture.filter((f) => !mine.includes(f)) as f (f.id)}
				<button type="button" disabled={mine.length >= room} on:click={() => furnish(f)}>
					<img src={artUrl(`room-${f.id}`)} alt="" /><b>{f.name}</b><span><img src={artUrl('icon-coin')} alt="星币" />{f.coins}</span>
				</button>
			{:else}<small>都摆齐了，真舒服。</small>{/each}
		</div>
	</div>
</div>

<style>
	.dorm {
		width: min(660px, 100%);
	}
	.cap {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	.room {
		position: relative;
		aspect-ratio: 16 / 9;
		overflow: hidden;
		border: 3px solid var(--ink);
		border-radius: 18px;
		background-position: center;
		background-size: cover;
	}
	.thing {
		position: absolute;
		transform: translateX(-50%);
	}
	.girl {
		position: absolute;
		bottom: 5%;
		height: 44%;
		padding: 0;
		border: 0;
		background: none;
		transform: translateX(-50%);
		cursor: pointer;
	}
	.girl img {
		height: 100%;
		transition: transform 0.2s;
	}
	.girl img.is-on {
		transform: translateY(-4%) scale(1.06);
	}
	.say {
		position: absolute;
		top: 8px;
		left: 8px;
		max-width: 62%;
		padding: 5px 11px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		font-size: 13px;
		font-weight: 650;
		text-align: left;
	}
	.say b {
		display: block;
		font-size: 11.5px;
	}
	.pals {
		display: grid;
		gap: 8px;
		margin-top: 10px;
	}
	.pal {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 6px 8px;
		padding: 5px 10px 8px 6px;
		border: 3px solid var(--ink);
		border-radius: 16px;
		background: var(--tint);
		text-align: left;
	}
	.pal > img {
		width: 40px;
		height: 40px;
		flex: none;
		border: 2px solid var(--ink);
		border-radius: 12px;
		object-fit: cover;
	}
	.pal > div:first-of-type {
		flex: 1 1 150px;
		min-width: 0;
	}
	.pal-head {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 3px 6px;
	}
	.pal-acts {
		display: flex;
		flex: none;
		align-items: center;
		gap: 6px;
		margin-left: auto;
	}
	.pal small {
		display: block;
	}
	.hearts {
		color: #ff4f7b;
		letter-spacing: 1px;
	}
	.hearts i {
		color: rgba(42, 20, 64, 0.2);
		font-style: normal;
	}
	.live-tag {
		max-width: 100%;
		white-space: normal;
		line-height: 1.25;
		background: #fffdf8;
	}
	.labor-tag {
		background: #ffe38e;
	}
	.tea-bar {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 8px;
		padding: 7px 11px;
		border: 2.5px solid var(--ink);
		border-radius: 14px;
		background: #fff4d2;
		text-align: left;
	}
	.tea-bar b,
	.tea-bar small {
		display: block;
	}
	.themes {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 5px 8px;
		margin: 4px 0 8px;
	}
	.themes .is-active {
		background: #d9fbe9;
	}
	.done {
		font-size: 12.5px;
		font-weight: 800;
	}
	.shop {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(92px, 1fr));
		gap: 8px;
		margin-top: 6px;
	}
	.shop button {
		display: grid;
		justify-items: center;
		padding: 6px 4px;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--paper);
		color: var(--ink);
		cursor: pointer;
	}
	.shop button:disabled {
		opacity: 0.5;
	}
	.shop button > img {
		width: 62px;
		height: 50px;
		object-fit: contain;
	}
	.shop b {
		font-size: 12.5px;
	}
	.shop span {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		font-size: 12px;
		font-weight: 800;
	}
	.shop span img {
		width: 16px;
	}
	@media (max-width: 599px) {
		.room {
			aspect-ratio: 4 / 3;
		}
	}
</style>
