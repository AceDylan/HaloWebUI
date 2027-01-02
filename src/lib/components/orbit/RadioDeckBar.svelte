<script lang="ts">
	// 星际无线电对讲舱 (LiveVoice.svelte — #387):
	// during the call the radio band and the 5-bar signal (zero infinite CSS animations); after one
	// that was long enough, its tape: rewound once by the background model into what was settled,
	// what is to be done and what was left open. What is to be done goes to Hermes or into a private
	// note, and every entry leads back to the words it came from.
	import { onMount } from 'svelte';
	import './play-bar.css';
	import { goto } from '$app/navigation';
	import { toast } from 'svelte-sonner';
	import { getCallNotes, type CallNote, type CallNotes } from '$lib/apis/call-notes';
	import { createNewNote, updateNoteById, type NoteRecord } from '$lib/apis/notes';
	import { user } from '$lib/stores';
	import { copyToClipboard } from '$lib/utils/clipboard';
	import { formatError } from '$lib/utils/format-error';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { handToHermes } from './hand';
	import { offPlays } from './off';
	import PlayOff from './PlayOff.svelte';
	import {
		buildRadioSummary,
		CALL_LINES_MOST,
		callOrder,
		claimRadioReward,
		formatRadioDuration,
		radioBandOf,
		signalBarsOf,
		TAPE_PARTS,
		tapeText,
		worthTape,
		type RadioStatus
	} from './radio-deck';
	import { change, closeSave, openSave, save } from './save';
	import { buzz, play, setMuted } from './sfx';

	export let sessionKey = '';
	export let status: RadioStatus = 'connecting';
	export let muted = false;
	export let active = false;
	export let level = 0;
	export let elapsedSec = 0;
	/** what was said, in order; `id` is what onJump gets back */
	export let lines: { id: number; role: 'user' | 'assistant'; text: string }[] = [];
	export let jobsTotal = 0;
	export let jobsDone = 0;
	export let owner = '';
	/** the chat's model; the server uses the background text model in its place when one is set */
	export let model = '';
	export let chat: { id: string; title: string } | null = null;
	export let onJump: (id: number) => void = () => {};
	/** closes the call before going to another page */
	export let onLeave: () => Promise<void> | void = () => {};
	/** out: there is a tape to look at, so a call that just ended stays on screen */
	export let tape = false;

	let ready = false;
	let paid = 0;
	let notes: CallNotes | null = null;
	let heard: typeof lines = [];
	let rewinding = false;
	let picked = new Set<CallNote>();
	let noted = new Set<CallNote>();
	let noting = false;
	let note: NoteRecord | null = null;
	let run = 0;

	onMount(() => {
		if (!owner) {
			ready = true;
			return;
		}
		void openSave(owner).finally(() => (ready = true));
		return () => {
			run++;
			closeSave(owner);
		};
	});

	$: band = radioBandOf(status, muted);
	$: bars = signalBarsOf(level, muted, active);
	$: userLines = lines.filter((line) => line.role === 'user').length;
	$: assistantLines = lines.filter((line) => line.role === 'assistant').length;
	$: turns = Math.max(userLines, assistantLines);
	$: key = sessionKey || `radio-${turns}-${jobsTotal}`;
	$: tape = ready && !$offPlays.has('radio-deck') && worthTape(lines);
	$: over = tape && !active && status === 'ended';
	$: if (active && notes) forget();

	/** Connected again: what is said from now on makes another tape. */
	function forget() {
		run++;
		notes = note = null;
		rewinding = false;
		picked = new Set();
		noted = new Set();
		paid = 0;
	}

	async function rewind() {
		if (rewinding || notes) return;
		const mine = ++run;
		rewinding = true;
		heard = lines.slice(-CALL_LINES_MOST);
		setMuted($save.pref.mute === true);
		play('tap');
		try {
			const found = await getCallNotes(localStorage.token, model, heard);
			if (mine !== run) return;
			notes = found;
			change((s) => {
				paid = claimRadioReward(s, key, turns, jobsTotal);
			});
			play(paid ? 'coin' : 'gem');
			buzz(16);
		} catch (error) {
			if (mine === run) toast.error(formatError(error, '整理失败，请稍后再试'));
		} finally {
			if (mine === run) rewinding = false;
		}
	}

	function pick(one: CallNote) {
		if (!picked.delete(one)) picked.add(one);
		picked = picked;
		play('tap');
	}

	async function send() {
		const todos = (notes?.todo ?? []).filter((one) => picked.has(one));
		if (!todos.length) return;
		const to = handToHermes(callOrder(todos), chat ? { kind: 'chat', ...chat } : null);
		if (!to) return void toast.error('没能带过去，这台设备的存储满了');
		await onLeave();
		await goto(to);
	}

	const noteTitle = () => {
		const now = new Date();
		return `通话里说的 ${now.getMonth() + 1}月${now.getDate()}日 ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
	};
	/** One private note for the whole call; each thing written down goes into it at once. */
	async function write(one: CallNote) {
		if (noting || noted.has(one)) return;
		const mine = run;
		noting = true;
		try {
			const line = `- [ ] ${one.text}`;
			const kept = note
				? await updateNoteById(localStorage.token, note.id, {
						title: note.title,
						content: `${note.content}\n${line}`,
						expected_version: note.meta?.version ?? 0
					})
				: await createNewNote(localStorage.token, { title: noteTitle(), content: line, meta: { journal: false }, access_control: {} });
			if (mine !== run) return;
			if (!kept?.id) throw new Error('没记上，再试一次');
			note = kept;
			noted = noted.add(one);
			play('gem');
		} catch (error) {
			if (mine === run) toast.error(formatError(error, '没记上，再试一次'));
		} finally {
			noting = false;
		}
	}

	async function openNotes() {
		await onLeave();
		await goto($user?.role === 'admin' ? '/workspace/notes?tab=drafts' : '/workspace/notes');
	}

	async function copyAll() {
		if (!notes) return;
		const text = tapeText(notes, buildRadioSummary({ elapsedSec, userLines, assistantLines, jobsTotal, jobsDone }));
		if (await copyToClipboard(text)) toast.success('已复制这次通话的要点');
		else toast.error('复制失败');
	}
</script>

{#if ready && !$offPlays.has('radio-deck') && (active || over || status === 'connecting' || status === 'reconnecting')}
	<section
		class="plb not-prose halo-own-size"
		aria-label={over ? '通话录音带' : '星际无线电对讲舱'}
		data-halo-radio-deck={band.code}
	>
		<div class="plb-head">
			<img class="plb-icon" src={artUrl('icon-mic')} alt="" />
			{#if !over}<span class="plb-tag" data-tone={band.tone}>{band.code}</span>{/if}
			<div class="plb-text">
				<b>{over ? '这次通话的录音带' : band.label}</b>
				<small>
					{formatRadioDuration(elapsedSec)} · {turns} 轮往来{#if jobsTotal > 0} · 派活 {jobsDone}/{jobsTotal}{/if}
				</small>
			</div>
			{#if over}
				{#if !notes}
					<button type="button" class="plb-btn is-gold" data-halo-rd-rewind disabled={rewinding} on:click={rewind}>
						{rewinding ? '倒带中…' : '倒带，理出要点'}
					</button>
				{:else if paid}
					<span class="plb-done" role="status" data-halo-rd-done>✓ 理好了<em>+{paid} 星币</em></span>
				{/if}
				<button
					type="button"
					class="plb-btn"
					data-halo-rd-open-port
					title="进星港大厅看看今日进度或打开指挥台"
					on:click={() => void launch('port')}
				>
					星港大厅 ›
				</button>
			{:else}
				<div class="rd-bars" aria-label={`信号强度 ${bars}/5`} data-halo-rd-bars={bars}>
					{#each [1, 2, 3, 4, 5] as n (n)}
						<span class="rd-bar {n <= bars ? 'is-lit' : ''}" style:height={`${6 + n * 3}px`}></span>
					{/each}
				</div>
			{/if}
			<PlayOff id="radio-deck" />
		</div>

		{#if over && !notes}
			<p class="plb-note">按一下才整理，用一次后台小模型。对话已经照常存好了。</p>
		{:else if over && notes}
			<div class="rd-tape" data-halo-rd-tape>
				{#each TAPE_PARTS as part (part.key)}
					<div data-halo-rd-part={part.key}>
						<b>{part.name}</b>
						{#if notes[part.key].length}
							<ul>
								{#each notes[part.key] as one (one)}
									<li>
										{#if one.line && heard[one.line - 1]}
											<button type="button" class="rd-said" title="看原话" on:click={() => one.line && onJump(heard[one.line - 1].id)}>{one.text}</button>
										{:else}
											<span class="rd-said">{one.text}</span>
										{/if}
										{#if part.key === 'todo'}
											<button type="button" class="plb-pick {picked.has(one) ? 'is-on' : ''}" aria-pressed={picked.has(one)} on:click={() => pick(one)}>派出去</button>
											{#if noted.has(one)}
												<span class="plb-tag is-good">已记下</span>
											{:else}
												<button type="button" class="plb-pick" disabled={noting} on:click={() => write(one)}>记进日志</button>
											{/if}
										{/if}
									</li>
								{/each}
							</ul>
						{:else}
							<small>{part.none}</small>
						{/if}
					</div>
				{/each}
			</div>
			<p class="plb-note">可能有听错的，点一句就回到原话。关掉后这盘带子不保留，原话还在对话里。</p>
			<div class="plb-row">
				{#if picked.size}
					<button type="button" class="plb-btn is-main" data-halo-rd-send on:click={send}>把 {picked.size} 件交给 Hermes</button>
				{/if}
				{#if note}
					<button type="button" class="plb-btn" data-halo-rd-notes on:click={openNotes}>去看记下的 {noted.size} 条</button>
				{/if}
				<button type="button" class="plb-btn" data-halo-rd-copy on:click={copyAll}>复制全部要点</button>
			</div>
		{/if}
	</section>
{/if}

<style>
	.rd-tape {
		display: grid;
		gap: 8px;
		max-height: 34dvh;
		overflow-y: auto;
	}
	.rd-tape ul {
		display: grid;
		gap: 4px;
		margin: 3px 0 0;
		padding: 0;
		list-style: none;
	}
	.rd-tape li {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 6px;
	}
	.rd-said {
		flex: 1 1 180px;
		min-width: 0;
		min-height: 34px;
		padding: 6px 0;
		border: 0;
		background: none;
		color: inherit;
		font-size: 13px;
		line-height: 1.45;
		text-align: left;
		overflow-wrap: anywhere;
	}
	button.rd-said {
		text-decoration: underline dotted;
		text-underline-offset: 3px;
		cursor: pointer;
	}
	.rd-bars {
		display: flex;
		flex: none;
		align-items: flex-end;
		gap: 3px;
	}
	.rd-bar {
		width: 4px;
		border-radius: 2px;
		background: rgba(128, 120, 150, 0.28);
	}
	.rd-bar.is-lit {
		background: #2f9fe0;
	}
</style>
