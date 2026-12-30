<script lang="ts">
	/** 「参考我的记忆」 of the 讨论台 and 精答 forms: the user's Hermes 画像 and saved memories (设置 → 记忆). */
	export let on = true;
	/** Who gets to read them. */
	export let readers = '';
</script>

<button
	type="button"
	class="dc-chip"
	aria-pressed={on}
	title="把你的 Hermes 画像（每周自动更新），和「设置 → 记忆」里置顶的、跟问题相关的几条，给{readers}看；结果里会列出用了哪几条"
	on:click={() => (on = !on)}
	data-memory-toggle
>
	<svg class="size-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"
		><path d="M4 2.5h8v11L8 10.8 4 13.5z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" /></svg
	>
	参考我的记忆
</button>
