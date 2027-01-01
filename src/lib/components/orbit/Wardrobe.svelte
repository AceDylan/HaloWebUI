<script lang="ts">
	import { artUrl } from './art';
	import { crew } from './orbit';
	import PilotFace from './PilotFace.svelte';
	import { buy, change, coinsOf, prefer, save } from './save';
	import { play } from './sfx';
	import { giveWear, ownsWear, wearKey, wears, wornOf, type Wear, type WearKind } from './wear';

	const kinds: Array<[WearKind, string, string]> = [
		['ship', '飞船', '任务进行时，对话底部的任务条上飞的就是它；每个人各选一艘。'],
		['frame', '头像框', '任务条和报告补给箱上的头像；标着「集画册」的要到图库的画册里集满一页。'],
		['pet', '宠物', '坐在飞船上跟着飞，也会蹲在报告下面的箱子边。'],
		['splash', '启动页', '打开 HaloWebUI 时转圈的那一下。'],
		['sound', '音效', '任务做完、页面上弹出提醒时的声音；要在设置 → 显示布局里开着「通知提示音」。']
	];
	let kind: WearKind = 'ship';
	let who = 0;
	let short = '';
	let shortLeft: ReturnType<typeof setTimeout>;

	$: about = kinds.find(([k]) => k === kind)?.[2];
	$: list = wears.filter((w) => w.kind === kind);
	$: perPilot = kind === 'ship' || kind === 'frame';
	$: worn = $save && wornOf($save, kind, who);
	$: ship = wornOf($save, 'ship', who);
	$: face = wornOf($save, 'frame', who);
	$: pet = wornOf($save, 'pet');

	function wear(w: Wear | null) {
		change((s) => prefer(s, wearKey(kind, who), w?.id ?? ''));
		if (w?.voice) play(w.voice);
		else play('tap');
	}
	function take(w: Wear) {
		if (ownsWear($save, w)) return wear(worn?.id === w.id && (kind === 'frame' || kind === 'pet') ? null : w);
		if (w.album) return say('在图库的画册里集满一页这个主题，就会送来');
		const price = w.price;
		if (!buy(price, (s) => giveWear(s, w))) {
			play('no');
			return say(`还差 ${price - coinsOf($save)} 星币`);
		}
		play('coin');
		wear(w);
	}
	function say(text: string) {
		short = text;
		clearTimeout(shortLeft);
		shortLeft = setTimeout(() => (short = ''), 2600);
	}
</script>

<div class="g-roll">
	<section class="stage">
		<PilotFace {who} frame={face} size={92} />
		<div class="fly">
			<img class="hull" src={artUrl(ship?.art ?? 'craft-0')} alt={ship?.name} />
			{#if pet}<img class="pet" src={artUrl(pet.art)} alt={pet.name} />{/if}
		</div>
		<div class="pilots" role="group" aria-label="给谁换">
			{#each crew as c, i}
				<button type="button" aria-pressed={who === i} style:--tint={c.tint} on:click={() => ((who = i), play('tap', 1 + i * 0.12))}>{c.name}</button>
			{/each}
		</div>
		{#if short}<p class="short" role="status">{short}</p>{/if}
	</section>
	<div class="g-tabs">
		{#each kinds as [k, name]}
			<button type="button" aria-pressed={kind === k} on:click={() => ((kind = k), play('tap'))}>{name}</button>
		{/each}
	</div>
	<p class="about">{about}</p>
	<div class="shelf">
		{#each list as w (w.id)}
			{@const mine = ownsWear($save, w)}
			{@const on = worn?.id === w.id}
			<div class="g-card item" class:is-on={on} class:is-locked={!mine}>
				<span class="pic">
					{#if kind === 'frame'}<PilotFace {who} frame={w} size={86} />{:else}<img src={artUrl(w.art)} alt="" loading="lazy" />{/if}
				</span>
				<b>{w.name}</b>
				{#if w.about}<small>{w.about}</small>{/if}
				{#if w.voice && !mine}<button type="button" class="try" on:click={() => w.voice && play(w.voice)}>听一下</button>{/if}
				<button type="button" class="g-btn is-small" class:is-mint={on} class:is-gold={!mine && !w.album} aria-pressed={on} on:click={() => take(w)}>
					{#if on}{kind === 'frame' || kind === 'pet' ? '摘下' : '在用'}
					{:else if mine}换上
					{:else if w.album}<img src={artUrl('icon-album')} alt="" />集画册
					{:else}<img src={artUrl('icon-coin')} alt="星币" />{w.price}{/if}
				</button>
			</div>
		{/each}
	</div>
	{#if perPilot}<p class="foot">现在是给 {crew[who].name} 换，上面可以换人。</p>{/if}
</div>

<style>
	@media (max-width: 380px) {
		.g-tabs {
			gap: 4px;
		}
		.g-tabs button {
			padding-inline: 2px;
			font-size: 13px;
		}
	}
	.stage {
		position: relative;
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 4px 20px;
		padding: 16px 12px 12px;
		border-bottom: 3px solid var(--ink);
		background: linear-gradient(100deg, #1a1140, #33236d 52%, #17466b);
	}
	.fly {
		position: relative;
		width: 128px;
		height: 96px;
	}
	.hull {
		width: 100%;
		height: 100%;
		object-fit: contain;
	}
	.pet {
		position: absolute;
		top: -14px;
		left: 14px;
		width: 52px;
		height: 52px;
		object-fit: contain;
	}
	.pilots {
		display: flex;
		flex-basis: 100%;
		justify-content: center;
		gap: 7px;
	}
	.pilots button {
		min-height: 36px;
		padding: 0 15px;
		border: 3px solid var(--ink);
		border-radius: 999px;
		background: var(--tint);
		color: var(--ink);
		font-weight: 850;
		opacity: 0.6;
	}
	.pilots button[aria-pressed='true'] {
		box-shadow: 0 0 0 3px var(--gold);
		opacity: 1;
	}
	.short {
		position: absolute;
		top: 10px;
		margin: 0;
		padding: 5px 14px;
		border: 3px solid var(--ink);
		border-radius: 999px;
		background: var(--gold);
		font-weight: 800;
	}
	.about,
	.foot {
		margin: 9px 14px 0;
		color: var(--soft);
		font-size: 12.5px;
		font-weight: 650;
	}
	.foot {
		margin-bottom: 14px;
		text-align: center;
	}
	.shelf {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(138px, 1fr));
		gap: 11px;
		padding: 11px 14px 14px;
	}
	.item {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 5px;
		padding: 10px 8px 11px;
		text-align: center;
	}
	.item.is-on {
		background: #d9fbe9;
	}
	.item .g-btn {
		margin-top: auto;
	}
	.pic {
		display: grid;
		place-items: center;
		width: 100%;
		height: 90px;
	}
	.pic > img {
		max-width: 108px;
		height: 82px;
		object-fit: contain;
	}
	.is-locked .pic {
		opacity: 0.82;
	}
	.item b {
		font-size: 14.5px;
		font-weight: 900;
	}
	.try {
		min-height: 30px;
		padding: 0 10px;
		color: var(--soft);
		font-size: 12.5px;
		font-weight: 750;
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	@media (max-width: 420px) {
		.shelf {
			grid-template-columns: repeat(2, minmax(0, 1fr));
		}
	}
</style>
