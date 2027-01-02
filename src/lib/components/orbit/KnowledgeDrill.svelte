<script lang="ts">
	// 知识库探矿 (KnowledgeBase.svelte). With the games' touches off it is the same search under plain
	// names: whether a knowledge base can answer is worth knowing either way.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { toast } from 'svelte-sonner';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { formatError } from '$lib/utils/format-error';
	import { artUrl } from './art';
	import { foldOf } from './fold';
	import { launch } from './launch';
	import { drill, dropDrill, ENOUGH, mineGradeOf, mineMap, noteDrill, QUESTION_MOST, suggestDrillQuestions, type Vein } from './knowledge-drill';
	import { DRILL_COINS, takePerk } from './perk';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let owner: string;
	export let base: string;
	export let files: Array<{ id: string; name: string }> = [];
	/** 游戏点缀 */
	export let game = true;

	const open = foldOf('knowledge-drill');
	let ready = false;
	let question = '';
	let asked = '';
	let veins: Vein[] | null = null;
	let marks: Array<boolean | null> = [];
	let busy = false;
	let error = '';
	let said = '';

	$: words = game
		? { name: '知识库探矿', go: '下钻', yes: '挖到了', no: '挖偏了', none: '都不对，空矿', gaps: '缺料单', never: '从没挖到过' }
		: { name: '试问一下', go: '找一找', yes: '有用', no: '不相关', none: '都没答上', gaps: '还缺的资料', never: '从没用上过' };
	$: map = ready && $save ? mineMap(base, files) : { asked: 0, hits: {} as Record<string, number>, empty: [] };
	// a question or two say nothing about a whole knowledge base
	$: grade = map.asked >= ENOUGH ? mineGradeOf(map, files, game) : null;
	$: suggestions = suggestDrillQuestions(files, map, 3);
	$: idle = map.asked >= ENOUGH ? files.filter((file) => !map.hits[file.id]) : [];
	$: best = Math.max(1, ...Object.values(map.hits));
	$: judged = marks.some((mark) => mark !== null);

	onMount(() => {
		void openSave(owner).finally(() => (ready = true));
		return () => closeSave(owner);
	});

	async function go(text = question) {
		const ask = text.trim();
		if (!ask || busy) return;
		question = ask;
		busy = true;
		error = said = '';
		veins = null;
		try {
			veins = await drill(base, ask, files);
			asked = ask;
			marks = veins.map(() => null);
			if (game) buzz(20);
		} catch (e) {
			error = formatError(e, '没查成，等会儿再试');
		} finally {
			busy = false;
		}
	}
	function keep(none = false) {
		if (!veins) return;
		const good = none ? [] : veins.filter((_, i) => marks[i]).map((vein) => vein.file).filter(Boolean);
		noteDrill(base, asked, good);
		let coins = 0;
		if (game) {
			change((s) => (coins = takePerk(s, 'drill', `${base}:${asked}`, DRILL_COINS)));
			setMuted($save.pref.mute === true);
			play(good.length ? 'chest' : 'snap');
		}
		said = `${good.length ? `记下了，${new Set(good).size} 份文件答得上` : '记进缺料单了，照着补资料就行'}${coins ? `，+${coins} 星币` : ''}`;
		veins = null;
		question = '';
	}
	async function copyGaps() {
		if (await copyToClipboard(map.empty.map((one) => `- ${one}`).join('\n'))) toast.success('缺的都复制好了');
		else toast.error('复制失败');
	}
</script>

<section class="plb not-prose halo-own-size" aria-label={words.name} data-halo-drill>
	<div class="plb-head">
		{#if game}<img class="plb-icon" src={artUrl('icon-drill')} alt="" />{/if}
		<div class="plb-text">
			<div class="plb-line"><b>{words.name}</b>{#if map.asked}<span class="plb-tag">问过 {map.asked} 次</span>{/if}{#if map.empty.length}<span class="plb-tag is-warn">{map.empty.length} 个答不上</span>{/if}</div>
			<small role="status">{said || '写一句你真会问的，看它能找出什么。不叫聊天模型，只查资料。'}</small>
		</div>
		{#if game}<button type="button" class="plb-btn" data-halo-drill-open-port title="去星港看「我的眼光」和玩法记录" on:click={() => void launch('taste')}>星港 ›</button>{/if}
		<button type="button" class="plb-btn" aria-expanded={$open} on:click={open.toggle} data-halo-drill-open>{$open ? '收起' : '试一试'}</button>
	</div>
	{#if $open}
		<form class="plb-row" on:submit|preventDefault={() => go()}>
			<input class="plb-input" type="text" maxlength={QUESTION_MOST} aria-label="要问的" placeholder="比如：保修期里换屏幕要带什么" bind:value={question} />
			<button type="submit" class="plb-btn is-main" disabled={!question.trim() || busy} data-halo-drill-go>{busy ? '正在找…' : words.go}</button>
		</form>
		{#if suggestions.length && !veins}
			<div class="kd-suggest" data-halo-drill-suggest>
				<small>{game ? '一键探冷门：' : '推荐试问：'}</small>
				{#each suggestions as item, idx (item.fileId)}
					<button type="button" class="plb-btn" disabled={busy} data-halo-drill-chip={idx} title={item.fileName} on:click={() => go(item.question)}>{item.question}</button>
				{/each}
			</div>
		{/if}
		{#if error}<p class="plb-note" role="alert">{error}</p>{/if}
		{#if veins && !veins.length}
			<div class="plb-item"><div class="plb-grow">一段都没找到。</div><button type="button" class="plb-btn" on:click={() => keep(true)}>记进{words.gaps}</button></div>
		{:else if veins}
			{#each veins as vein, i}
				<div class="plb-item kd-vein" class:is-hit={marks[i] === true} class:is-off={marks[i] === false}>
					<div class="plb-grow"><b>{vein.name}</b><p>{vein.text.length > 360 ? `${vein.text.slice(0, 360)}…` : vein.text}</p></div>
					<div class="plb-row">
						<button type="button" class="plb-pick" class:is-good={marks[i] === true} aria-pressed={marks[i] === true} on:click={() => (marks[i] = marks[i] === true ? null : true)}>{words.yes}</button>
						<button type="button" class="plb-pick" class:is-bad={marks[i] === false} aria-pressed={marks[i] === false} on:click={() => (marks[i] = marks[i] === false ? null : false)}>{words.no}</button>
					</div>
				</div>
			{/each}
			<div class="plb-row">
				<button type="button" class="plb-btn" class:is-gold={game} disabled={!judged} on:click={() => keep()} data-halo-drill-keep>记下这次</button>
				<button type="button" class="plb-btn" on:click={() => keep(true)} data-halo-drill-none>{words.none}</button>
			</div>
		{/if}
		{#if map.asked}
			<div class="plb-item">
				<div class="plb-grow">
					<div class="plb-line">
						<b>{game ? '矿图' : '哪些文件用得上'}</b>
						{#if grade}
							<span class="plb-tag" data-halo-drill-grade={grade.grade}>
								{grade.grade} 级 · 命中 {grade.hitRate}% · 覆盖 {grade.fileCoverage}%
							</span>
						{/if}
					</div>
					<small class="plb-note">{grade ? grade.note : `再问 ${ENOUGH - map.asked} 次就能评级`}</small>
					<div class="kd-map">
						{#each files as file (file.id)}
							<span class:is-idle={!map.hits[file.id]} style:--on={(map.hits[file.id] ?? 0) / best} title={map.hits[file.id] ? `答上过 ${map.hits[file.id]} 次` : words.never}>{file.name}{#if map.hits[file.id]}<em>{map.hits[file.id]}</em>{/if}</span>
						{/each}
					</div>
					{#if idle.length}<small class="plb-note">问了 {map.asked} 次，{idle.length} 份文件{words.never}，看看是不是白传了。</small>{/if}
				</div>
			</div>
		{/if}
		{#if map.empty.length}
			<div class="plb-item">
				<div class="plb-grow">
					<b>{words.gaps}</b>
					<ul>{#each map.empty.slice(0, 8) as one (one)}<li><span>{one}</span><button type="button" class="plb-btn is-link" disabled={busy} on:click={() => go(one)}>再问一次</button><button type="button" class="plb-btn is-link" on:click={() => dropDrill(base, one)}>划掉</button></li>{/each}</ul>
				</div>
				<button type="button" class="plb-btn" on:click={copyGaps}>复制</button>
			</div>
		{/if}
	{/if}
</section>

<style>

	.kd-suggest {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 5px;
		margin-top: 6px;
	}
	.kd-suggest small {
		font-size: 11.5px;
		opacity: 0.72;
	}
	.kd-suggest button {
		max-width: 100%;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.kd-vein p {
		margin: 2px 0 0;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.kd-vein.is-off .plb-grow {
		opacity: 0.5;
	}
	.kd-vein.is-hit {
		box-shadow: inset 3px 0 0 #1f8a5b;
	}
	.kd-map {
		display: flex;
		flex-wrap: wrap;
		gap: 5px;
		max-height: 120px;
		margin: 5px 0;
		overflow: auto;
	}
	.kd-map span {
		max-width: 16em;
		padding: 2px 8px;
		overflow: hidden;
		border-radius: 8px;
		background: color-mix(in srgb, #ffc83d calc(30% + var(--on) * 60%), transparent);
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.kd-map span.is-idle {
		background: rgba(120, 120, 140, 0.16);
		opacity: 0.7;
	}
	.kd-map em {
		margin-left: 4px;
		font-style: normal;
		font-weight: 700;
	}
	ul {
		margin: 4px 0 0;
		padding: 0;
		list-style: none;
	}
	li {
		display: flex;
		align-items: center;
		gap: 4px;
	}
	li span {
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}
</style>
