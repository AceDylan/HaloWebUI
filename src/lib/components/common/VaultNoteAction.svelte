<script lang="ts">
	// Read the exact saved/source path; this action never searches by title or writes a note.
	import { config } from '$lib/stores';
	import { hubNoteUrl, openNoteInHub } from '$lib/utils/hub-embed';

	export let path: string;
	/** the buttons of the page it is on (discuss.css is not on every page) */
	export let buttonClass = 'dc-chip';
	let copied = '';
	let manual = '';
	$: href = path ? hubNoteUrl(path, $config?.hub_origin) : null;

	function open(event: MouseEvent) {
		if (event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
		if (openNoteInHub(path, $config?.hub_origin)) event.preventDefault();
	}

	async function copy() {
		const target = path;
		try {
			await navigator.clipboard.writeText(target);
			copied = target;
			manual = '';
		} catch {
			// The OS/browser may prohibit clipboard writes. Do not claim it was copied.
			copied = '';
			manual = target;
		}
	}
</script>

{#if path}
	{#if href}
		<a class={buttonClass} {href} title={path} target="_blank" rel="noopener noreferrer" on:click={open} data-open-vault-path>打开笔记</a>
	{:else}
		<button type="button" class={buttonClass} title={path} on:click={copy} data-copy-vault-path>
			{copied === path ? '已复制路径' : '复制笔记路径'}
		</button>
		{#if manual === path}
			<label class="inline-flex flex-wrap items-center gap-1 text-xs">
				请手动复制路径
				<input class="halo-input !h-8 min-w-0 max-w-full !text-xs" readonly value={path} on:focus={(e) => e.currentTarget.select()} />
			</label>
		{/if}
	{/if}
{/if}
