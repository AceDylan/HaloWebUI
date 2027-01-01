<script lang="ts">
	/**
	 * 最近的对比: the rows drawn by several models at once, put together again from the gallery. One
	 * opens where it was drawn, side by side; a row nobody picked from yet can still be picked blind.
	 */
	import { createEventDispatcher } from 'svelte';
	import { getKeptCompares, type KeptCompare } from '$lib/apis/image-studio';
	import Modal from '$lib/components/common/Modal.svelte';
	import { playOn } from '$lib/components/orbit/on';
	import { blindEnded, blindOrder } from '$lib/components/orbit/blind';
	import { fallbackToOriginal, imageThumbUrl } from '$lib/utils/image-studio-storage';

	export let show = false;

	const dispatch = createEventDispatcher<{ open: KeptCompare }>();
	let rows: KeptCompare[] | null = null;
	let failed = false;
	let asked = false;

	$: if (show && !asked) void load();
	$: if (!show) asked = false;
	async function load() {
		asked = true;
		failed = false;
		try {
			rows = (await getKeptCompares(localStorage.token)).rows;
		} catch {
			failed = true;
		}
	}
	/** nobody said yet which is best: its pictures stand in the covered order, without names */
	const open = (row: KeptCompare) => $playOn && row.end === null && blindEnded(row.row) === null;
	const inOrder = (row: KeptCompare) => (open(row) ? blindOrder(row.row, row.pictures.length).map((at) => row.pictures[at]) : row.pictures);
	const said = (row: KeptCompare) => {
		if (open(row)) return '还没挑';
		const won = row.pictures.find((picture) => picture.slot === row.end);
		return won ? `你挑的是 ${won.label}` : row.end === 'tie' ? '分不出' : row.end === 'none' ? '都不满意' : row.pictures.map((picture) => picture.label).join('、');
	};
	const day = (at: number) => new Date(at).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
</script>

<Modal bind:show size="md">
	<div class="wrap" data-image-compares>
		<header>
			<b>最近的对比</b>
			<button type="button" class="x" aria-label="关闭" on:click={() => (show = false)}>✕</button>
		</header>
		{#if failed}
			<p class="none">没读出来。<button type="button" on:click={load}>再试一次</button></p>
		{:else if !rows}
			<p class="none" aria-live="polite">正在读…</p>
		{:else if !rows.length}
			<p class="none">还没有能对着看的。以后用「对比」画的都会留在这里。</p>
		{:else}
			<ul>
				{#each rows as row (row.row)}
					<li>
						<button type="button" on:click={() => dispatch('open', row)} data-image-compares-row={open(row) ? 'open' : 'done'}>
							<span class="pics">
								{#each inOrder(row) as picture (picture.id)}
									<img src={imageThumbUrl(picture.url)} alt="" loading="lazy" on:error={(event) => fallbackToOriginal(event, picture.url)} />
								{/each}
							</span>
							<span class="what">
								<b>{row.prompt || '没有提示词'}</b>
								<small>{day(row.at)} · {row.pictures.length} 张 · <em class:is-open={open(row)}>{said(row)}</em></small>
							</span>
						</button>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</Modal>

<style>
	.wrap {
		padding: 14px 16px 16px;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		margin-bottom: 6px;
	}
	header b {
		font-size: 15px;
		font-weight: 650;
	}
	.x {
		width: 40px;
		height: 40px;
		margin-right: -8px;
		color: var(--color-gray-500);
	}
	ul {
		margin: 0;
		padding: 0;
		list-style: none;
	}
	li button {
		display: flex;
		width: 100%;
		align-items: center;
		gap: 12px;
		padding: 9px 0;
		border-top: 1px solid var(--surface-border);
		text-align: left;
	}
	li:first-child button {
		border-top: 0;
	}
	.pics {
		display: flex;
		flex: none;
		gap: 3px;
	}
	.pics img {
		width: 52px;
		height: 52px;
		border-radius: 9px;
		background: hsl(0 0% 50% / 0.12);
		object-fit: cover;
	}
	.what {
		min-width: 0;
		flex: 1;
	}
	.what b {
		display: -webkit-box;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		font-size: 13px;
		font-weight: 550;
		line-height: 1.4;
		overflow-wrap: anywhere;
	}
	small,
	.none {
		color: var(--color-gray-500);
		font-size: 12px;
		line-height: 1.5;
	}
	em {
		font-style: normal;
	}
	em.is-open {
		padding: 1px 7px;
		border-radius: 999px;
		background: #ffc83d;
		color: #2a1440;
		font-weight: 650;
	}
	.none {
		margin: 10px 0;
		font-size: 13px;
	}
	.none button {
		text-decoration: underline;
	}
	@media (max-width: 480px) {
		.pics img {
			width: 42px;
			height: 42px;
		}
	}
</style>
