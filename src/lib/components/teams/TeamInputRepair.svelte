<script lang="ts">
	import { createEventDispatcher, onDestroy } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { repairTeamInputs, type Team } from '$lib/apis/teams';
	import { uploadFileReliably, uploadErrorText } from '$lib/utils/reliable-upload';
	export let teamId: string;
	export let receipt: NonNullable<Team['input_receipt']>;
	const dispatch = createEventDispatcher<{ repaired: void }>();
	const reasons: Record<string, string> = {
		missing: '文件不可读或已移走',
		size: '超过 100 MiB',
		copy: '复制失败'
	};
	let picks: Record<number, { file?: File; omit?: boolean }> = {};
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
			toast.error('单份材料不能超过 100 MiB');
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
					if (!upload.file?.id) throw new Error('补传没有返回有效文件');
					replacements[row.slot] = upload.file.id;
				} else if (picks[row.slot]?.omit) replacements[row.slot] = null;
				else return;
			}
			if (destroyed || localStorage.token !== token) return;
			saving = true;
			await repairTeamInputs(token, teamId, key, replacements);
			if (destroyed) return;
			toast.success('材料清单已更新，批准后才会重新检查并开工');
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
	class="tm-panel my-3 space-y-3 rounded-lg border border-amber-500/40 p-3 text-sm"
	aria-label="协作材料交付回执"
>
	<strong>材料未交齐，成员未开工</strong>
	<p>
		本次确认交付 0 / {receipt.expected} 份。请为以下每项选择替代文件，或明确忽略。其他材料保留，重新批准时会全部核对。
	</p>
	{#each rows as row (row.slot)}
		<div class="space-y-1">
			<div>{row.slot + 1}. {row.name} · {reasons[row.reason] ?? '未交付'}</div>
			<label class="block"
				>补传
				{#key !!picks[row.slot]?.omit}
					<input
						type="file"
						disabled={busy}
						on:change={(e) => set(row.slot, { file: e.currentTarget.files?.[0] })}
					/>
				{/key}
			</label>
			<label
				><input
					type="checkbox"
					disabled={busy}
					checked={!!picks[row.slot]?.omit}
					on:change={(e) => set(row.slot, { omit: e.currentTarget.checked })}
				/> 明确忽略这份材料</label
			>
			{#if picks[row.slot]?.file}<span>将使用：{picks[row.slot].file?.name}</span>{/if}
		</div>
	{/each}
	<button type="button" class="tm-btn-ghost" disabled={busy || !ready} on:click={apply}>
		{busy ? '正在处理…' : '保存材料选择（不启动）'}
	</button>
</section>
