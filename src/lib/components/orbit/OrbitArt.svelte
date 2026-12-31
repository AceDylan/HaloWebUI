<script lang="ts">
	export let kind: 'crew' | 'fish';
	export let id: string | number;

	$: src = kind === 'crew' ? `/static/orbit/crew-${id}.webp` : `/static/orbit/fish-${id}.webp`;
</script>

<img class="orbit-art-img" {src} alt="" decoding="async" loading="lazy" draggable="false" />

<style>
	.orbit-art-img {
		display: block;
		width: 100%;
		height: 100%;
		object-fit: cover;
		border-radius: inherit;
	}
</style>
