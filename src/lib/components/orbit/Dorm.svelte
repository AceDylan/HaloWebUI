<script lang="ts">
	// The crew's room: furniture to put in, and a small present a day for each of the three.
	import { artUrl } from './art';
	import { furniture, HEARTS, heartsOf, levelOf, secrets, sweetOf } from './base-data';
	import { crewOf, dutyNames, roster } from './crew-live';
	import { heroes } from './heroes';
	import { crew } from './orbit';
	import { add, addToday, buy, change, num, own, save, stockOf, today } from './save';
	import { buzz, play } from './sfx';

	export let onClose: () => void;

	const PRESENT_COINS = 40;
	const MOST = HEARTS.length - 1;
	let talker = 0;
	let line = '进来坐，鞋不用脱。';

	$: level = levelOf($save, 'dorm');
	$: room = level + 2;
	$: mine = furniture.filter((f) => $save.own.includes(`room.${f.id}`));
	$: candy = stockOf($save, 'candy');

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
		change((s) => {
			if (sweet) add(s, 'candy.out');
			add(s, `heart.${who}`, sweet ? sweetOf(level) : 1);
			addToday(s, `gift.${who}`);
		});
		const now = heartsOf($save, who);
		line = now > was ? secrets[who][now - 1] : ['谢谢，我会好好收着。', '……还行。放桌上吧。', '是给我的吗！真的吗！'][who];
		play(now > was ? 'level' : 'gem');
		buzz(20);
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
			{#each crew as c, i}
				{@const n = num($save, `heart.${i}`)}
				{@const h = heartsOf($save, i)}
				<div class="pal" style:--tint={c.tint}>
					<img src={artUrl(`face-${i}`)} alt="" />
					<div>
						<div class="pal-head">
							<b>{c.name}</b>
							<span class="hearts" aria-label={`${h} 颗心`}>{'♥'.repeat(h)}<i>{'♥'.repeat(MOST - h)}</i></span>
							{#if liveNote(i)}<span class="g-tag live-tag" data-halo-dorm-live={i}>{liveNote(i)}</span>{/if}
						</div>
						<small>{h < MOST ? `再 ${HEARTS[h + 1] - n} 点，听一句新的话` : '什么都跟你说了'}</small>
					</div>
					<div class="pal-acts">
						{#if today($save, `gift.${i}`)}<span class="done">今天送过</span>{:else}
							<button type="button" class="g-btn is-small" aria-label={`送 ${c.name} 一份点心，${PRESENT_COINS} 星币`} on:click={() => give(i, false)}><img src={artUrl('icon-coin')} alt="" />{PRESENT_COINS}</button>
							<button type="button" class="g-btn is-small is-gold" disabled={!candy} aria-label={`送 ${c.name} 一颗星糖`} on:click={() => give(i, true)}><img src={artUrl('icon-candy')} alt="" />1</button>
						{/if}
					</div>
				</div>
			{/each}
		</div>
		<p><b>家具 {mine.length} / {Math.min(room, furniture.length)}</b> <small>{room < furniture.length ? '宿舍升级后能多摆一件' : `一颗星糖加 ${sweetOf(level)} 点好感，宿舍升级后更多`}</small></p>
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
