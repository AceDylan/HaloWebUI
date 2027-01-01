<script lang="ts">
	// 抽查出处: three sentences of an answer, each beside what the page it cites says. One judges
	// first and is told about the figures afterwards. Works the same with 游戏点缀 off, without coins.
	import { createEventDispatcher, onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { getAnswerExcerpts } from '$lib/apis/answers';
	import Modal from '$lib/components/common/Modal.svelte';
	import { artUrl } from '$lib/components/orbit/art';
	import { playOn } from '$lib/components/orbit/on';
	import { CHECK_COINS, recent, takePerk } from '$lib/components/orbit/perk';
	import { change, closeSave, openSave, save } from '$lib/components/orbit/save';
	import { buzz, play, setMuted } from '$lib/components/orbit/sfx';
	import { domainOf } from '$lib/components/discuss/model';
	import { editChatDraft } from '$lib/utils/chat-draft';
	import { fixRequest, keepVerdicts, markShared, missingFigures, thickest, type CheckItem, type Verdict } from './source-check';

	export let show = false;
	export let items: CheckItem[];
	export let verdicts: Verdict[];
	/** one writing of one answer */
	export let runKey: string;
	export let chatId: string;
	export let owner: string;
	/** when it was written, in ms */
	export let endedAt: number | null | undefined = null;
	/** 深度研究: the page has only the start of each excerpt; the rest is read when this opens */
	export let fetchMore = false;

	const SAY: { verdict: Verdict; label: string }[] = [
		{ verdict: 'yes', label: '对得上' },
		{ verdict: 'no', label: '对不上' },
		{ verdict: 'unsure', label: '看不出' }
	];
	const dispatch = createEventDispatcher<{ change: Verdict[] }>();

	let at = Math.min(verdicts.length, items.length);
	let paid = 0;
	let more: Record<string, string> = {};

	$: item = items[at];
	$: said = verdicts[at];
	$: pages = item?.sources.map((source) => ({ source, pieces: markShared(more[source.n] || source.excerpt || '', item.text) })) ?? [];
	$: gone = item && said ? missingFigures(item.text, pages.map(({ pieces }) => pieces.map((piece) => piece.text).join(''))) : [];
	$: wrong = items.filter((_, i) => verdicts[i] === 'no');
	const count = (verdict: Verdict) => verdicts.filter((v) => v === verdict).length;

	onMount(() => {
		if (!fetchMore) return;
		void getAnswerExcerpts(localStorage.token, chatId)
			.then(({ excerpts }) => (more = excerpts ?? {}))
			.catch(() => {});
	});

	// the part that shares the most with the sentence is what one sees first
	const settle = (well: HTMLElement, pieces: { text: string; on: boolean }[]) => {
		const go = (now: typeof pieces) => {
			const spot = well.children[thickest(now)] as HTMLElement | undefined;
			if (spot) well.scrollTop = Math.max(0, spot.offsetTop - well.offsetTop - 28);
			else well.scrollTop = 0;
		};
		go(pieces);
		return { update: (now: typeof pieces) => requestAnimationFrame(() => go(now)) };
	};

	function say(verdict: Verdict) {
		if (said || !item) return;
		verdicts = [...verdicts, verdict];
		keepVerdicts(runKey, verdicts);
		dispatch('change', verdicts);
		if (verdicts.length < items.length || !$playOn || !owner || !recent((endedAt ?? 0) / 1000)) return;
		void openSave(owner).finally(() => {
			change((s) => {
				paid = takePerk(s, 'check', runKey, CHECK_COINS);
			});
			if (paid) {
				setMuted($save.pref.mute === true);
				play('coin');
				buzz(30);
			}
			closeSave(owner);
		});
	}
	const next = () => (at += 1);
	function onKey(event: KeyboardEvent) {
		if (!show || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
		const choice = SAY[Number(event.key) - 1];
		if (choice && item && !said) {
			event.preventDefault();
			say(choice.verdict);
		}
	}
	function toChat() {
		const words = fixRequest(wrong);
		const done = editChatDraft(chatId, owner, (prompt) => (prompt.trim() ? `${prompt.trimEnd()}\n\n${words}` : words));
		if (done === 'ok') {
			show = false;
			void goto(`/c/${encodeURIComponent(chatId)}`);
		} else if (done === 'old') toast.warning('那个对话里有旧草稿，请先打开一次对话把它留住，再带过去');
		else toast.error('没能写进对话的输入框，请稍后再试');
	}
</script>

<svelte:window on:keydown={onKey} />

<Modal bind:show size="xl">
	<div class="check" data-answer-check>
		<header>
			<b>{item ? `抽查出处 ${at + 1}/${items.length}` : '三句看完了'}</b>
			<button type="button" class="x" aria-label="关闭" on:click={() => (show = false)}>✕</button>
		</header>
		{#if item}
			<div class="two">
				<section>
					<h4>回答里写的</h4>
					<p class="said" data-answer-check-sentence>{item.text}</p>
				</section>
				<section class="from">
					{#each pages as { source, pieces } (source.n)}
						<h4>
							<span>[{source.n}] {source.title || domainOf(source.url)}</span>
							<a href={source.url} target="_blank" rel="noopener noreferrer">打开网页</a>
						</h4>
						<div class="well" use:settle={pieces}>
							{#each pieces as piece}{#if piece.on}<mark>{piece.text}</mark>{:else}<span>{piece.text}</span>{/if}{:else}<span class="none">这个网页没有留下摘录</span>{/each}
						</div>
					{/each}
					{#each item.missing as n (n)}
						<p class="odd" data-answer-check-missing>编号 [{n}] 没有对应的网页</p>
					{/each}
				</section>
			</div>
			{#if said}
				<div class="told" aria-live="polite" data-answer-check-hint>
					{#if gone.length}
						这句里的 <b>{gone.join('、')}</b> 在摘录里没找到。摘录不是全文，可以打开网页再核对。
					{:else if item.missing.length && !item.sources.length}
						没有网页可以核对，这本身就是一处问题。
					{:else}
						你选了「{SAY.find((one) => one.verdict === said)?.label}」。摘录不是全文，拿不准可以打开网页看。
					{/if}
				</div>
				<button type="button" class="main" on:click={next} data-answer-check-next>{at + 1 < items.length ? '下一句' : '看小结'}</button>
			{:else}
				<div class="say">
					{#each SAY as { verdict, label }, i (verdict)}
						<button type="button" on:click={() => say(verdict)} title="键盘 {i + 1}" data-answer-check-say={verdict}>{label}</button>
					{/each}
				</div>
			{/if}
		{:else}
			<div class="sum" data-answer-check-sum>
				{#if $playOn}<img src={artUrl(wrong.length ? 'icon-glass' : 'icon-cup')} alt="" />{/if}
				<p><b>对得上 {count('yes')} 句，对不上 {count('no')} 句，看不出 {count('unsure')} 句</b><small>{wrong.length ? '对不上的可以交回去让它改' : '这只是抽查，要紧的数字还是点开网页看一眼'}</small></p>
				{#if paid}<span class="coins"><img src={artUrl('icon-coin')} alt="星币" />+{paid}</span>{/if}
			</div>
			{#if wrong.length}
				<button type="button" class="main" on:click={toChat} data-answer-check-chat>带去对话里让它改</button>
				<p class="note">会把这 {wrong.length} 句和出处填进那个对话的输入框，由你来发。</p>
			{:else}
				<button type="button" class="main" on:click={() => (show = false)}>好了</button>
			{/if}
		{/if}
	</div>
</Modal>

<style>
	.check {
		display: flex;
		max-height: calc(100dvh - 24px);
		flex-direction: column;
		gap: 12px;
		padding: 14px 16px 16px;
	}
	header {
		display: flex;
		align-items: center;
		justify-content: space-between;
	}
	header b {
		font-size: 15px;
		font-weight: 680;
		font-variant-numeric: tabular-nums;
	}
	.x {
		width: 40px;
		height: 40px;
		margin: -6px -8px -6px 0;
		border-radius: 12px;
		color: var(--color-gray-500);
	}
	.two {
		display: grid;
		min-height: 0;
		gap: 14px;
		overflow-y: auto;
	}
	section {
		min-width: 0;
	}
	h4 {
		display: flex;
		align-items: baseline;
		gap: 10px;
		margin: 0 0 6px;
		color: var(--color-gray-500);
		font-size: 12px;
		font-weight: 600;
	}
	h4 span {
		min-width: 0;
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	h4 a {
		flex: none;
		padding: 8px 0;
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.said {
		max-height: 26dvh;
		margin: 0;
		overflow-y: auto;
		font-size: 16px;
		font-weight: 560;
		line-height: 1.6;
		overflow-wrap: anywhere;
	}
	.well {
		position: relative;
		max-height: 30dvh;
		margin-bottom: 10px;
		padding: 10px 12px;
		border-radius: 14px;
		background: rgb(107 114 128 / 0.09);
		font-size: 13.5px;
		line-height: 1.65;
		overflow-wrap: anywhere;
		overflow-y: auto;
		white-space: pre-line;
	}
	.well mark {
		border-radius: 3px;
		background: rgb(255 200 61 / 0.42);
		color: inherit;
	}
	.none {
		color: var(--color-gray-500);
	}
	.odd {
		margin: 0;
		padding: 10px 12px;
		border-radius: 14px;
		background: rgb(239 68 68 / 0.1);
		font-size: 13.5px;
	}
	.told {
		font-size: 13px;
		line-height: 1.55;
	}
	.say {
		display: grid;
		grid-template-columns: repeat(3, 1fr);
		gap: 8px;
	}
	.say button,
	.main {
		min-height: 50px;
		border-radius: 14px;
		font-size: 15px;
		font-weight: 680;
		touch-action: manipulation;
	}
	.say button {
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
	}
	.say button:hover {
		background: rgb(107 114 128 / 0.1);
	}
	.main {
		width: 100%;
		flex: none;
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
	}
	.sum {
		display: flex;
		align-items: center;
		gap: 12px;
		padding: 6px 0;
	}
	.sum > img {
		width: 52px;
		height: 52px;
		object-fit: contain;
	}
	.sum p {
		min-width: 0;
		flex: 1;
		margin: 0;
	}
	.sum p b,
	.sum p small {
		display: block;
		line-height: 1.5;
	}
	.sum p b {
		font-size: 14.5px;
		font-weight: 650;
		font-variant-numeric: tabular-nums;
	}
	small,
	.note {
		margin: 0;
		color: var(--color-gray-500);
		font-size: 12.5px;
	}
	.note {
		text-align: center;
	}
	.coins {
		display: inline-flex;
		align-items: center;
		gap: 2px;
		font-size: 15px;
		font-weight: 700;
	}
	.coins img {
		width: 24px;
		height: 24px;
	}
	@media (min-width: 760px) {
		.check {
			padding: 18px 22px 22px;
		}
		.two {
			grid-template-columns: 1fr 1.25fr;
			gap: 24px;
		}
		.said,
		.well {
			max-height: 52dvh;
		}
		.say,
		.main {
			max-width: 30rem;
		}
	}
</style>
