<script lang="ts">
	import VaultNoteAction from '$lib/components/common/VaultNoteAction.svelte';
	import { toast } from 'svelte-sonner';

	import type { ModeCard, ModeIllustration } from '$lib/apis/discussions';
	import type { VaultSaveCategory } from '$lib/apis/vault';
	import { now } from '$lib/components/teams/clock';
	import { cardFailureText } from '$lib/utils/html-card';
	import { cardDesigning, cardHtml, pictureError, pictureState, pictureUrl } from './model';

	/**
	 * 「生成 HTML 卡片」 / 「生成配图」 / 「存进笔记库」 for a finished answer (精答) or conclusion (讨论台):
	 * nothing runs on its own. Each chip asks once on user click.
	 */
	/** Only the one saving it, or only the ones that make something of it (a page that tucks those away). */
	export let show: 'all' | 'save' | 'make' = 'all';
	export let card: ModeCard | null | undefined = null;
	export let illustration: ModeIllustration | null | undefined = null;
	/** Whether this user may generate images at all (else no picture chip). */
	export let pictureAllowed = true;
	export let onCard: () => Promise<unknown>;
	export let onPicture: () => Promise<unknown>;
	/** Optional admin-only one-click save to Obsidian vault. */
	export let vaultAllowed = false;
	export let onSaveVault:
		| ((category: VaultSaveCategory, confirmRevision?: string) => Promise<{ path: string; label?: string; action?: string; confirmation?: string; uncertain?: boolean }>)
		| null = null;

	const VAULT_CHOICES: Array<{ id: VaultSaveCategory; label: string }> = [
		{ id: 'knowledge', label: '知识库' },
		{ id: 'travel', label: '旅行' },
		{ id: 'video', label: '视频选题' },
		{ id: 'inbox', label: '收件箱' }
	];

	let startingCard = false;
	let startingPicture = false;
	let pickingVault = false;
	let savingVault = false;
	let savedPath = '';
	let vaultFailed = false;
	let versionPrompt: { category: VaultSaveCategory; path: string; token: string; uncertain?: boolean } | null = null;

	$: designing = startingCard || cardDesigning(card, $now);
	$: cardFailed = !designing && (card?.status === 'failed' || card?.status === 'skipped');
	$: picture = pictureState(illustration, $now);
	$: drawing = startingPicture || picture === 'generating';
	// one that is there is drawn again from under it (ConclusionPicture)
	$: shown = !!pictureUrl(illustration, $now);

	const run = async (which: 'card' | 'picture') => {
		if (which === 'card') {
			if (designing) return;
			startingCard = true;
		} else {
			if (drawing) return;
			startingPicture = true;
		}
		try {
			await (which === 'card' ? onCard() : onPicture());
			if (which === 'picture') toast.success('开始配图：先提炼要点再画，通常 1–3 分钟');
		} catch (e: any) {
			toast.error(e?.message || (typeof e === 'string' ? e : '没能开始，请稍后再试'));
		} finally {
			if (which === 'card') startingCard = false;
			else startingPicture = false;
		}
	};

	const saveTo = async (category: VaultSaveCategory, token?: string) => {
		if (!onSaveVault || savingVault) return;
		savingVault = true;
		vaultFailed = false;
		try {
			const res = await onSaveVault(category, token);
			if (res?.action === 'confirmation_required' && res.confirmation) {
				versionPrompt = { category, path: res.path, token: res.confirmation, uncertain: res.uncertain };
				savedPath = '';
				return;
			}
			versionPrompt = null;
			savedPath = res?.path || '';
			pickingVault = false;
			toast.success(
				res?.action === 'deduped'
					? `这一版已归档过：${savedPath}`
					: `已存进笔记库：${savedPath}`
			);
		} catch (e: unknown) {
			vaultFailed = true;
			const msg = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
			toast.error(msg || '存进笔记库失败，请稍后重试');
		} finally {
			savingVault = false;
		}
	};
</script>

{#if show !== 'save' && !cardHtml(card)}
	<button
		type="button"
		class="dc-chip {cardFailed ? '!text-amber-700 dark:!text-amber-300' : ''}"
		disabled={designing}
		title={cardFailed
			? `上次没生成：${cardFailureText(card)}`
			: 'AGY 按这份结果设计一张 HTML 可视化卡片，通常 10–60 秒'}
		on:click={() => run('card')}
		data-make-card={designing ? 'designing' : cardFailed ? 'failed' : 'idle'}
	>
		{designing ? '正在排版卡片…' : cardFailed ? '重试 HTML 卡片' : '生成 HTML 卡片'}
	</button>
{/if}
{#if show !== 'save' && pictureAllowed && !shown}
	<button
		type="button"
		class="dc-chip {picture === 'failed' && !drawing ? '!text-amber-700 dark:!text-amber-300' : ''}"
		disabled={drawing}
		title={picture === 'failed' && !drawing
			? `上次没画成：${pictureError(illustration, $now)}`
			: '按「手绘万能图」模板把结果画成一张图，放在结果上方，也存进生图图库'}
		on:click={() => run('picture')}
		data-make-picture={drawing ? 'generating' : picture === 'failed' ? 'failed' : 'idle'}
	>
		{drawing ? '配图中…' : picture === 'failed' ? '重新配图' : '生成配图'}
	</button>
{/if}
{#if show !== 'make' && vaultAllowed && onSaveVault}
	{#if versionPrompt}
		<span class="inline-flex flex-wrap items-center gap-1 text-xs" role="group" aria-label="确认另存新版" data-save-vault-revision>
			<span class="break-all">{versionPrompt.uncertain ? '归档回执与原位置不符，请先核对：' : '已有归档或同主题笔记：'}{versionPrompt.path}。另存新版不会改动原笔记。</span>
			<button type="button" class="dc-chip" disabled={savingVault} on:click={() => versionPrompt && saveTo(versionPrompt.category, versionPrompt.token)}>另存新版</button>
			<VaultNoteAction path={versionPrompt.path} />
			<button type="button" class="dc-chip" disabled={savingVault} on:click={() => { versionPrompt = null; pickingVault = false; }}>取消</button>
		</span>
	{:else if pickingVault}
		<span class="inline-flex flex-wrap items-center gap-1" role="group" aria-label="选择存入 Obsidian 分类" data-save-vault-picker>
			{#each VAULT_CHOICES as item (item.id)}
				<button
					type="button"
					class="dc-chip"
					disabled={savingVault}
					data-save-vault-cat={item.id}
					on:click={() => saveTo(item.id)}
				>
					{savingVault ? '存入中…' : item.label}
				</button>
			{/each}
			<button
				type="button"
				class="dc-chip !px-2"
				disabled={savingVault}
				aria-label="取消存入笔记库"
				on:click={() => (pickingVault = false)}
			>
				×
			</button>
		</span>
	{:else}
		<button
			type="button"
			class="dc-chip {vaultFailed ? '!text-amber-700 dark:!text-amber-300' : savedPath ? '!text-emerald-700 dark:!text-emerald-300' : ''}"
			disabled={savingVault}
			title={savedPath ? `上次归档：${savedPath}（点此核对当前版本或选择其他分类）` : '把这份结论沉淀进 Obsidian 笔记库'}
			data-save-vault={savingVault ? 'saving' : savedPath ? 'saved' : vaultFailed ? 'failed' : 'idle'}
			on:click={() => (pickingVault = true)}
		>
			{savingVault ? '存入中…' : savedPath ? '再存笔记' : vaultFailed ? '重试存笔记' : '存进笔记库'}
		</button>
		{#if savedPath}<VaultNoteAction path={savedPath} />{/if}
	{/if}
{/if}
