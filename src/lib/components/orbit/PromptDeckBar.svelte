<script lang="ts">
	// 指令卡组工坊 (/workspace/prompts — #389):
	// what one keeps typing can be cast into a prompt here (counted on the server, no model asked), a
	// drawn card is played into a new chat, and a card nobody played for a month waits to be changed
	// or deleted. Only on this page, never in a chat.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { createNewPrompt, deletePromptById, type PromptAttachment } from '$lib/apis/prompts';
	import { getSaid, markPromptUsed, type Said } from '$lib/apis/prompts/use';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { formatError } from '$lib/utils/format-error';
	import { handOff, HANDOFF_PATH } from '$lib/utils/handoff';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { noteStill, stillAt } from './memory-sort';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import {
		analyzePromptDeck,
		askedVars,
		castOf,
		claimDeckReward,
		deckMasteryOf,
		drawPromptCard,
		drawPromptPack,
		filledCard,
		staleCards,
		staleText,
		type DrawnPromptCard,
		type PromptCardLike
	} from './prompt-deck';
	import { dayKey, hash } from './rand';
	import { add, atLeast, change, closeSave, num, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let prompts: PromptCardLike[] = [];
	export let owner = '';
	export let onChanged: () => Promise<void> | void = () => {};

	let ready = false;
	let alive = true;
	let drawn: DrawnPromptCard | null = null;
	let pack: DrawnPromptCard[] = [];
	let packSeed = 0;
	let values: Record<string, string> = {};
	let said: (Said & { name: string })[] = [];
	let busy = '';
	let melting = '';
	let kept = 0;

	const saidKey = (one: Said) => `said:${hash(one.text)}`;
	const MONTH = 30 * 86400_000;

	onMount(() => {
		if (!owner) {
			ready = true;
			return () => (alive = false);
		}
		void openSave(owner).finally(() => {
			ready = true;
			// uses are counted from now on; only after a month can one tell what was not used
			if (!num($save, 'deck.since')) change((s) => atLeast(s, 'deck.since', Math.floor(Date.now() / 86400_000)));
		});
		getSaid(localStorage.token).then(
			(found) => alive && (said = found.filter((one) => Date.now() - stillAt(saidKey(one)) > MONTH).slice(0, 3).map((one) => ({ ...one, name: castOf(one).name }))),
			() => undefined // the deck itself is enough
		);
		return () => {
			alive = false;
			closeSave(owner);
		};
	});

	$: audit = analyzePromptDeck(prompts);
	$: mastery = deckMasteryOf($save);
	$: stale = (void kept, staleCards(prompts, owner, num($save, 'deck.since') * 86400_000, stillAt));
	$: asked = askedVars(drawn?.vars ?? []);

	function sound(name: Parameters<typeof play>[0]) {
		setMuted($save.pref.mute === true);
		play(name);
	}

	function drawOne() {
		pack = [];
		drawn = drawPromptCard(prompts, drawn?.id || '');
		values = {};
		sound('tap');
	}

	function drawPack() {
		packSeed += 1;
		drawn = null;
		values = {};
		pack = drawPromptPack(prompts, 3, packSeed);
		sound('tap');
	}

	function chooseFromPack(card: DrawnPromptCard) {
		drawn = card;
		pack = [];
		values = {};
		sound('gem');
	}

	async function playCard() {
		if (!drawn) return;
		const card = prompts.find((one) => one.id === drawn?.id);
		const files = ((card?.attachments ?? []) as PromptAttachment[]).map((file) => ({
			id: file.id,
			name: file.name,
			type: file.mime?.startsWith('image/') ? ('image' as const) : ('file' as const)
		}));
		const left = handOff(typeof sessionStorage === 'undefined' ? null : sessionStorage, { to: 'chat', text: filledCard(drawn.content, values), files });
		if (!left) return void toast.error('没能带过去，这台设备的存储满了');
		const key = `${drawn.id}-${dayKey()}`;
		markPromptUsed(localStorage.token, card?.id);
		if (owner)
			change((s) => {
				claimDeckReward(s, key);
			});
		sound('gem');
		buzz(16);
		await goto(HANDOFF_PATH.chat);
	}

	/** One thing at a time; what failed says so and stays as it was. */
	async function work(id: string, job: () => Promise<unknown>, trouble: string) {
		if (busy) return false;
		busy = id;
		try {
			await job();
			return true;
		} catch (error) {
			toast.error(formatError(error, trouble));
			return false;
		} finally {
			busy = '';
		}
	}
	const create = async (name: string, content: string) => {
		const made = await createNewPrompt(localStorage.token, { name, content, access_control: {} });
		if (!made?.id) throw new Error('没铸成，再试一次');
	};

	async function cast(one: Said & { name: string }) {
		const name = one.name.trim();
		if (!name) return void toast.error('先给它起个名字');
		if (!(await work(saidKey(one), () => create(name, castOf(one).content), '没铸成，再试一次'))) return;
		said = said.filter((other) => other !== one);
		if (owner) change((s) => add(s, 'deck.cast'));
		sound('win');
		toast.success(`已铸成「${name}」，聊天里打 / 就能找到`);
		await onChanged();
	}
	function pass(one: Said) {
		noteStill([saidKey(one)]);
		said = said.filter((other) => other !== one);
	}

	async function collect() {
		if (!drawn?.isStarter) return;
		const card = drawn;
		if (!(await work(card.id, () => create(card.name, card.content), '没收进来，再试一次'))) return;
		drawn = null;
		sound('gem');
		toast.success(`「${card.name}」已收进卡组`);
		await onChanged();
	}

	async function melt(card: PromptCardLike) {
		if (melting !== card.id) return void (melting = card.id);
		if (!(await work(card.id, () => deletePromptById(localStorage.token, card.id), '没删掉，再试一次'))) return;
		melting = '';
		sound('tap');
		await onChanged();
	}
	function keep(card: PromptCardLike) {
		noteStill([`prompt:${card.id}`]);
		melting = '';
		kept++;
	}

	async function copyDrawn() {
		if (!drawn?.content) return;
		if (await copyToClipboard(drawn.content)) toast.success('已复制提示词');
		else toast.error('复制失败');
	}
</script>

{#if ready && !$offPlays.has('prompt-deck')}
	<section class="plb not-prose halo-own-size" aria-label="指令卡组工坊" data-halo-prompt-deck>
		<header class="plb-head">
			<img class="plb-icon" src={artUrl('icon-pack')} alt="" />
			<div class="plb-text">
				<b>指令卡组工坊</b>
				<span class="plb-tag">{audit.rankLabel}</span>
				{#if mastery.draws > 0 || mastery.cast > 0}
					<span class="plb-tag" data-halo-pd-mastery>出牌 {mastery.draws}{#if mastery.cast} · 铸造 {mastery.cast}{/if}</span>
				{/if}
				<small>
					{#if audit.total}共 {audit.total} 张{#if audit.withVarsCount}，{audit.withVarsCount} 张带变量{/if}{#if audit.withDispatchCount}，{audit.withDispatchCount} 张带预设{/if} · {/if}{audit.tip}
				</small>
			</div>
			<button type="button" class="plb-btn" data-halo-pd-pack on:click={drawPack}>
				{pack.length ? '换三张' : '抽三选一'}
			</button>
			<button type="button" class="plb-btn" data-halo-pd-draw on:click={drawOne}>
				{drawn ? '再抽一卡' : '手气抽一卡'}
			</button>
			<button type="button" class="plb-btn" data-halo-pd-open-deck title="去星港的星牌秘境玩牌" on:click={() => void launch('deck')}>星牌秘境 ›</button>
			<PlayOff id="prompt-deck" />
		</header>

		{#if pack.length}
			<div class="pd-pack" data-halo-pd-slots>
				{#each pack as card (card.id)}
					<button type="button" class="pd-slot" data-halo-pd-slot={card.id} on:click={() => chooseFromPack(card)}>
						<b>{card.name}</b>
						{#if card.command}<code>{card.command}</code>{/if}
						<small>{card.content.slice(0, 48)}{card.content.length > 48 ? '…' : ''}</small>
					</button>
				{/each}
			</div>
		{/if}

		{#if drawn}
			<div class="plb-item pd-card" data-halo-pd-card={drawn.id}>
				<div class="plb-line">
					<b>{drawn.name}</b>
					{#if drawn.command}<code>{drawn.command}</code>{/if}
					{#if drawn.isStarter}<span class="plb-chip">精选模板</span>{/if}
				</div>
				<p class="plb-note pd-words">{drawn.content}</p>
				{#if asked.length}
					<div class="pd-vars">
						{#each asked as name (name)}
							<input class="plb-input" type="text" placeholder={name} aria-label={name} bind:value={values[name]} />
						{/each}
					</div>
				{/if}
				<div class="plb-row">
					<button type="button" class="plb-btn is-main" data-halo-pd-play on:click={playCard}>出牌，填进新对话</button>
					{#if drawn.isStarter}
						<button type="button" class="plb-btn" data-halo-pd-collect disabled={!!busy} on:click={collect}>收进卡组</button>
					{/if}
					<button type="button" class="plb-btn" data-halo-pd-copy on:click={copyDrawn}>复制</button>
				</div>
			</div>
		{/if}

		{#each said as one (one.text)}
			<div class="plb-item pd-card" data-halo-pd-said>
				<div class="plb-line">
					<b>{one.opening ? '这个开头' : '这句话'}你近一个月打了 {one.count} 次</b>
				</div>
				<p class="plb-note pd-words">{one.text}{one.opening ? '：…' : ''}</p>
				<div class="plb-row">
					<input class="plb-input plb-grow" type="text" maxlength="40" placeholder="起个名字" aria-label="提示词的名字" bind:value={one.name} />
					<button type="button" class="plb-btn is-main" disabled={!!busy} on:click={() => cast(one)}>{busy === saidKey(one) ? '在铸…' : '铸成提示词'}</button>
					<button type="button" class="plb-btn is-link" on:click={() => pass(one)}>不用</button>
				</div>
			</div>
		{/each}

		{#if stale.length}
			<details class="pd-stale" data-halo-pd-stale>
				<summary>待回炉 {stale.length} 张：一个月没用过的</summary>
				{#each stale.slice(0, 12) as card (card.id)}
					<div class="plb-row">
						<span class="plb-grow"><b>{card.name || card.command}</b> <small>{staleText(card)}</small></span>
						<a class="plb-btn" href={`/workspace/prompts/edit?id=${encodeURIComponent(card.id)}`}>改一改</a>
						<button type="button" class="plb-btn" disabled={!!busy} on:click={() => melt(card)}>{melting === card.id ? '确定删掉' : '删掉'}</button>
						<button type="button" class="plb-btn is-link" on:click={() => keep(card)}>留着</button>
					</div>
				{/each}
			</details>
		{/if}
	</section>
{/if}

<style>
	.pd-pack {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
		gap: 7px;
	}
	.pd-slot {
		display: flex;
		flex-direction: column;
		gap: 3px;
		padding: 8px 10px;
		border-radius: 11px;
		background: rgba(120, 130, 160, 0.1);
		box-shadow: inset 0 0 0 1px rgba(120, 130, 160, 0.25);
		text-align: left;
		cursor: pointer;
	}
	.pd-slot:hover {
		box-shadow: inset 0 0 0 1.5px #e0a100;
	}
	.pd-slot b {
		font-size: 12.5px;
	}
	.pd-slot small {
		font-size: 11.5px;
		opacity: 0.78;
		line-height: 1.4;
	}
	.pd-card {
		flex-direction: column;
		align-items: stretch;
	}
	.pd-words {
		display: -webkit-box;
		overflow: hidden;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: 4;
		line-clamp: 4;
		white-space: pre-wrap;
	}
	.pd-vars {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
		gap: 6px;
	}
	.pd-stale summary {
		cursor: pointer;
	}
	.pd-stale .plb-row {
		margin-top: 6px;
	}
</style>
