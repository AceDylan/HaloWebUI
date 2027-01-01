<script lang="ts">
	// Beside the image studio's models: which one was mostly picked for what, blind. Only said.
	import { onMount } from 'svelte';
	import { getImageTaste, type ImageTaste } from '$lib/apis/image-studio';

	/** the models offered now: one that is gone is not named */
	export let names: Map<string, string>;

	const SHOWN = 3;
	let themes: ImageTaste[] = [];
	$: known = themes.filter((t) => names.has(t.model)).slice(0, SHOWN);

	onMount(() => {
		void getImageTaste(localStorage.token)
			.then((found) => (themes = found.themes))
			.catch(() => {});
	});
</script>

{#if known.length}
	<p class="vp-note" data-halo-taste>
		蒙眼挑的时候，{known.map((t) => `「${t.name}」你多半挑 ${names.get(t.model)}（${t.shown} 次里 ${t.won} 次）`).join('，')}。
	</p>
{/if}
