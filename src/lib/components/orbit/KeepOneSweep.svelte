<script lang="ts">
	// 待清: the pictures one did not choose, all at once. A tap takes one out of it again; what is left
	// goes only after a second press.
	import { createEventDispatcher, onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { fallbackToOriginal, imageThumbUrl, type GalleryImage } from '$lib/utils/image-studio-storage';
	import { keepBoth, outPictures, sweep } from './keep-one';
	import { buzz, play } from './sfx';
	import { sheetOpen } from './ui';

	export let known: GalleryImage[] = [];
	const dispatch = createEventDispatcher<{ close: void; gone: string[] }>();

	let list: GalleryImage[] | null = null;
	let back = new Set<string>();
	let trouble = '';
	let sure = false;
	let doing = 0;
	let busy = false;
	let alive = true;

	async function load() {
		trouble = '';
		list = null;
		try {
			const found = await outPictures(known);
			if (alive) list = found;
		} catch {
			if (alive) trouble = '没读到这些图，等会儿再来';
		}
	}
	onMount(() => {
		void load();
		const off = sheetOpen(leave);
		return () => {
			alive = false;
			off();
		};
	});
	$: going = (list ?? []).filter((one) => !back.has(one.id));

	function toggle(one: GalleryImage) {
		if (busy) return;
		if (!back.delete(one.id)) back.add(one.id);
		back = back;
		sure = false;
		play('tap');
	}
	function rescue() {
		if (back.size) keepBoth([...back]);
	}
	function leave() {
		if (busy) return;
		rescue();
		dispatch('close');
	}
	async function clear() {
		if (busy || !going.length) return;
		if (!sure) return void (sure = true);
		busy = true;
		doing = 0;
		const ids = going.map((one) => one.id);
		rescue();
		const done = await sweep(ids, (n) => (doing = n));
		busy = false;
		sure = false;
		dispatch('gone', done);
		if (done.length < ids.length) toast.error(`删掉了 ${done.length} 张，还有 ${ids.length - done.length} 张没删掉，留在待清里`);
		else toast.success(`删掉了 ${done.length} 张`);
		buzz(20);
		if (!alive) return;
		back = new Set();
		if (done.length === ids.length) dispatch('close');
		else list = (list ?? []).filter((one) => !done.includes(one.id));
	}
	function keyed(e: KeyboardEvent) {
		if (e.key !== 'Escape') return;
		e.preventDefault();
		leave();
	}
</script>

<!-- svelte-ignore a11y-no-static-element-interactions -->
<div class="g-veil" on:keydown={keyed}><div class="g-sheet dark" role="dialog" aria-label="待清的图" data-halo-darkroom>
	<button type="button" class="g-x close" aria-label="关闭" on:click={leave}>×</button>
	<h3>待清的图</h3>
	{#if trouble}
		<p role="alert">{trouble}</p>
		<div class="g-acts"><button type="button" class="g-btn" on:click={load}>再读一次</button></div>
	{:else if !list}
		<p>正在翻出来…</p>
	{:else if !list.length}
		<p>这里空了。</p>
	{:else}
		<p>点一张就把它留下。剩下的从图库里删掉，找不回来；发在对话里的不受影响。</p>
		<div class="grid">
			{#each list as one (one.id)}
				<button type="button" class:is-back={back.has(one.id)} aria-pressed={back.has(one.id)} aria-label={one.title || one.prompt?.slice(0, 30) || '一张图'} on:click={() => toggle(one)}>
					<img src={imageThumbUrl(one.url)} alt="" loading="lazy" on:error={(e) => fallbackToOriginal(e, one.url)} />
					{#if back.has(one.id)}<span>留下</span>{/if}
				</button>
			{/each}
		</div>
		<div class="g-acts">
			<button type="button" class="g-btn is-coral" data-halo-darkroom-clear disabled={busy || !going.length} on:click={clear}>
				{busy ? `删到第 ${doing} 张…` : sure ? `确定删掉这 ${going.length} 张` : `删掉 ${going.length} 张`}
			</button>
			<button type="button" class="g-btn" disabled={busy} on:click={leave}>先不删</button>
		</div>
	{/if}
</div></div>

<style>
	.dark .close {
		position: absolute;
		top: 10px;
		right: 10px;
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(84px, 1fr));
		gap: 8px;
		max-height: 50dvh;
		margin: 10px 0;
		overflow: auto;
	}
	.grid button {
		position: relative;
		aspect-ratio: 1;
		padding: 0;
		overflow: hidden;
		border: 3px solid var(--ink);
		border-radius: 14px;
		background: var(--cream);
		cursor: pointer;
	}
	.grid button.is-back {
		outline: 4px solid var(--gold);
	}
	.grid img {
		width: 100%;
		height: 100%;
		object-fit: cover;
	}
	.grid span {
		position: absolute;
		right: 4px;
		bottom: 4px;
		padding: 1px 8px;
		border-radius: 999px;
		background: var(--gold);
		color: var(--ink);
		font-size: 12px;
		font-weight: 800;
	}
</style>
