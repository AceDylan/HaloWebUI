<script lang="ts">
	import { createEventDispatcher, onDestroy } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { repairTeamInputs, type Team } from '$lib/apis/teams';
	import { uploadFileReliably, uploadErrorText } from '$lib/utils/reliable-upload';
	export let teamId: string;
	export let receipt: NonNullable<Team['input_receipt']>;
	const dispatch = createEventDispatcher<{ repaired: void }>();
	const reasons: Record<string, string> = {
		missing: '原文件已经找不到',
		size: '超过 100 MB',
		copy: '复制时出错'
	};
	let picks: Record<number, { file?: File; omit?: boolean }> = {};
	const inputs: Record<number, HTMLInputElement> = {};
	let busy = false,
		destroyed = false,
		saving = false;
	onDestroy(() => {
		destroyed = true;
	});
	$: rows = receipt.missing ?? [];
	$: ready = rows.length > 0 && rows.every((r) => picks[r.slot]?.file || picks[r.slot]?.omit);
	function set(slot: number, value: { file?: File; omit?: boolean }) {
		if (value.file && value.file.size > 100 * 1024 * 1024) {
			toast.error('单个文件不能超过 100 MB');
			value = {};
		}
		picks = { ...picks, [slot]: value };
	}
	async function apply() {
		if (!receipt.key || !ready || busy) return;
		const token = localStorage.token,
			key = receipt.key;
		busy = true;
		try {
			const replacements: Record<number, string | null> = {};
			for (const row of rows) {
				if (destroyed || localStorage.token !== token) return;
				const file = picks[row.slot]?.file;
				if (file) {
					const upload = await uploadFileReliably(token, file, { process: false });
					if (!upload.file?.id) throw new Error('文件没有传上去，请再试一次');
					replacements[row.slot] = upload.file.id;
				} else if (picks[row.slot]?.omit) replacements[row.slot] = null;
				else return;
			}
			if (destroyed || localStorage.token !== token) return;
			saving = true;
			await repairTeamInputs(token, teamId, key, replacements);
			if (destroyed) return;
			toast.success('已更新附带的文件，批准后开工');
			dispatch('repaired');
		} catch (error) {
			if (!destroyed)
				toast.error(saving ? String((error as Error)?.message ?? error) : uploadErrorText(error));
		} finally {
			busy = saving = false;
		}
	}
</script>

<section
	class="space-y-3 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] px-4 py-3 text-xs text-amber-900 dark:text-amber-100"
	aria-label="没交齐的附带文件"
	data-team-input-repair
>
	<div>
		<div class="text-sm font-medium">附带的文件没交齐，成员还没开工</div>
		<p class="mt-1 leading-5">
			{receipt.expected} 个文件里有 {rows.length} 个没收到。逐个补传，或选择不用它；保存后再批准就会开工。
		</p>
	</div>
	<ul class="space-y-2">
		{#each rows as row (row.slot)}
			{@const pick = picks[row.slot]}
			<li class="flex flex-wrap items-center gap-x-3 gap-y-2">
				<span class="min-w-0 flex-1 basis-48">
					<span class="block truncate font-medium" title={row.name}>{row.name}</span>
					<span class="block truncate opacity-80"
						>{pick?.file
							? `换成：${pick.file.name}`
							: pick?.omit
								? '这次不用它'
								: (reasons[row.reason] ?? '没有收到')}</span
					>
				</span>
				<input
					bind:this={inputs[row.slot]}
					type="file"
					class="hidden"
					disabled={busy}
					on:change={(e) => {
						const file = e.currentTarget.files?.[0];
						if (file) set(row.slot, { file });
						e.currentTarget.value = '';
					}}
				/>
				<button
					type="button"
					class="tm-btn-ghost"
					disabled={busy}
					aria-label={`补传 ${row.name}`}
					on:click={() => inputs[row.slot]?.click()}>{pick?.file ? '重新选择' : '补传文件'}</button
				>
				<label class="inline-flex cursor-pointer select-none items-center gap-2">
					<input
						type="checkbox"
						class="size-3.5 rounded accent-sky-600"
						disabled={busy}
						checked={!!pick?.omit}
						on:change={(e) => set(row.slot, { omit: e.currentTarget.checked })}
					/>
					<span>不用它</span>
				</label>
			</li>
		{/each}
	</ul>
	<button type="button" class="tm-btn-ghost" disabled={busy || !ready} on:click={apply} data-team-input-save>
		{busy ? '正在保存…' : '保存'}
	</button>
</section>
