<script lang="ts">
	// 找茬审片, under the player: press where something is wrong while it plays, say what it was, then
	// see what 自动审片 found too, and send what is picked back for another version.
	import { createEventDispatcher, onDestroy, onMount, tick } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { v4 as uuid } from 'uuid';
	import { replyVideoTask, type LibraryVideo, type VideoFinding, type VideoTask } from '$lib/apis/video-studio';
	import { clockLabel } from '$lib/utils/video-brief';
	import { findingKey, huntCoins, huntId, huntOf, huntRequest, pressedTwice, REASONS, reasonsIn, shapeOf, toggleReason, versionUnclear } from '$lib/utils/video-hunt';
	import { putChanges, shareNotes } from '$lib/utils/video-notes-sync';
	import { findingLine, noteTime, type VideoReviewNote } from '$lib/utils/video-review-notes';
	import { artUrl } from './art';
	import { launch } from './launch';
	import { huntSummaryOf, topHuntHabitsOf } from './hunt-grade';
	import { marked, perkWorth, takePerk } from './perk';
	import { add, change, closeSave, openSave, save } from './save';
	import { noteReviewed } from './review-day';
	import { clapperTaskKey, loadClapperChecks, reasonOfCheck, unmarked } from './video-clapper';
	import { buzz, play, setMuted } from './sfx';

	export let owner: string;
	export let video: LibraryVideo;
	export let task: VideoTask;
	export let player: HTMLVideoElement;

	const dispatch = createEventDispatcher<{ updated: VideoTask; close: void }>();
	/** how much of it must have been seen for it to count as watched */
	const SEEN = 0.5;

	let step: 'watch' | 'why' | 'answer' = 'watch';
	let marks: VideoReviewNote[] = [];
	let at = 0;
	let length = 0;
	let seen = 0;
	let flash = false;
	let flashTimer: ReturnType<typeof setTimeout> | undefined;
	let paid = 0;
	let sending = false;
	/** what goes back: lines of findings, and the ids of one's own marks */
	let chosen: string[] = [];
	let fine: string[] = [];
	// the round is fixed when it opens: the card behind may already show the next one
	const round = task;
	const findings = round.review?.findings ?? [];
	/** what one wanted to look at, written down while it was being made */
	let wanted = loadClapperChecks(clapperTaskKey(round.chatId, round.round ?? 0));

	$: ordered = [...marks].sort((a, b) => a.at - b.at);
	$: shape = step === 'answer' ? shapeOf(video, player?.videoWidth, player?.videoHeight) : '';
	$: hunt = huntOf(findings, ordered, shape);
	$: grade = huntSummaryOf(hunt);
	$: habits = topHuntHabitsOf($save, 2);
	$: unclear = step === 'answer' && versionUnclear(findings, shape);
	$: picks = [
		...hunt.both.map((row) => ({ id: findingKey(row.finding), ...row })),
		...[...hunt.theirs, ...hunt.elsewhere].map((finding) => ({ id: findingKey(finding), finding, marks: [] as VideoReviewNote[] }))
	].filter((row) => chosen.includes(row.id));
	$: own = hunt.mine.filter((mark) => chosen.includes(mark.id));

	// the same notes as the page's 时间码批注, on every device
	const share = shareNotes(owner, video, (state) => (marks = state.rows.map(({ id, at, text }) => ({ id, at, text }))));
	function keep(next: VideoReviewNote[]) {
		const before = marks;
		marks = next;
		try {
			share.edit((state) => putChanges(state, before, next));
		} catch {
			toast.error('标记没能保存在这台设备上，关掉窗口前先发去返工');
		}
	}

	const watch = () => {
		at = player.currentTime || 0;
		length = Number.isFinite(player.duration) ? player.duration : 0;
		if (!player.seeking && !player.paused) seen = Math.max(seen, at);
	};
	const ended = () => {
		seen = length || seen;
		if (step === 'watch') void next();
	};
	onMount(() => {
		void openSave(owner).then(() => (wanted = loadClapperChecks(clapperTaskKey(round.chatId, round.round ?? 0))));
		try {
			marks = share.read().rows.map(({ id, at, text }) => ({ id, at, text }));
			void share.sync(true);
		} catch {
			marks = [];
		}
		player.addEventListener('timeupdate', watch);
		player.addEventListener('ended', ended);
		player.currentTime = 0;
		void player.play?.()?.catch?.(() => {});
		return () => {
			player.removeEventListener('timeupdate', watch);
			player.removeEventListener('ended', ended);
			share.close();
			closeSave(owner);
		};
	});
	onDestroy(() => clearTimeout(flashTimer));

	function press(why = '') {
		if (step !== 'watch' || !Number.isFinite(player.currentTime)) return;
		const now = Math.max(0, Math.floor(player.currentTime * 10) / 10);
		flash = true;
		clearTimeout(flashTimer);
		flashTimer = setTimeout(() => (flash = false), 260);
		buzz(20);
		if (pressedTwice(marks, now)) return;
		keep([...marks, { id: uuid(), at: now, text: why }]);
	}
	const undo = () => keep(marks.slice(0, -1));
	const rewind = () => {
		if (!Number.isFinite(player?.currentTime)) return;
		player.currentTime = Math.max(0, player.currentTime - 3);
		at = player.currentTime;
	};
	const onKey = (event: KeyboardEvent) => {
		if (step !== 'watch' || event.key.toLowerCase() !== 'm' || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
		if ((event.target as HTMLElement | null)?.closest?.('input, textarea, select')) return;
		event.preventDefault();
		press();
	};

	async function next() {
		player.pause?.();
		if (marks.length) step = 'why';
		else await answer();
	}
	const say = (id: string, text: string) => keep(marks.map((mark) => (mark.id === id ? { ...mark, text: text.slice(0, 1000) } : mark)));
	const drop = (id: string) => keep(marks.filter((mark) => mark.id !== id));
	const jump = (seconds: number) => {
		player.currentTime = Math.max(0, seconds);
		void player.play?.()?.catch?.(() => {});
	};

	async function answer() {
		player.pause?.();
		step = 'answer';
		await tick();
		chosen = [
			...[...hunt.both.map((row) => row.finding), ...hunt.theirs].filter((finding) => finding.sure || hunt.both.some((row) => row.finding === finding)).map(findingKey),
			...hunt.mine.map((mark) => mark.id)
		];
		const watched = length ? seen / length >= SEEN : seen > 0;
		const coins = watched || hunt.both.length ? huntCoins(hunt) : 0;
		change((s) => {
			paid = perkWorth(s, 'hunt', huntId(round), coins);
			if (coins && !marked(s, 'hunt', huntId(round))) {
				add(s, 'hunt.hit', hunt.both.length);
				add(s, 'hunt.mine', hunt.mine.length);
			}
			takePerk(s, 'hunt', huntId(round), coins);
			if (paid) for (const mark of marks) for (const reason of reasonsIn(mark.text)) add(s, `why.${reason.key}`);
		});
		if (watched) void noteReviewed(owner, video.fileId);
		if (paid) {
			setMuted($save.pref.mute === true);
			play('chest');
			buzz([30, 30, 40]);
		}
	}

	const pick = (id: string, on: boolean) => (chosen = on ? [...chosen, id] : chosen.filter((one) => one !== id));
	function seenFine(finding: VideoFinding) {
		const id = findingKey(finding);
		fine = fine.includes(id) ? fine.filter((one) => one !== id) : [...fine, id];
		if (fine.includes(id)) pick(id, false);
	}

	async function send() {
		if (sending || !(picks.length + own.length)) return;
		const text = huntRequest(picks, own, video);
		if (text.length > 4000) {
			toast.error('内容太长了，请少选几处再发');
			return;
		}
		sending = true;
		try {
			const moved = await replyVideoTask(localStorage.token, round.chatId, {
				action: 'again',
				text,
				expectedRef: round.messageId,
				clientKey: uuid().replace(/-/g, '')
			});
			toast.success('已交给制作者，再改一版；进度在制作任务里');
			dispatch('updated', moved);
			dispatch('close');
		} catch (error) {
			const status = (error as { status?: number } | null)?.status;
			const detail = error && typeof error === 'object' && 'detail' in error ? (error as { detail: unknown }).detail : '';
			toast.error(status === 409 ? '这一版已经在改了，你的标记还留着' : typeof detail === 'string' && detail ? detail : '没能发出去，你的标记还留着');
		} finally {
			sending = false;
		}
	}
	const spanOf = (finding: VideoFinding) => findingLine({ ...finding, text: '' });
</script>

<svelte:window on:keydown={onKey} />

<section class="hunt" aria-label="找茬审片" data-halo-hunt={step}>
	{#if step === 'watch'}
		<div class="line">
			<span class="time">{clockLabel(at)}{length ? ` / ${clockLabel(length)}` : ''}</span>
			<b aria-live="polite">{marks.length ? `已标 ${marks.length} 处` : '觉得哪里不对就按一下，视频不会停'}</b>
			<button type="button" class="plain" data-halo-hunt-rewind on:click={rewind}>回看 3 秒</button>
			{#if marks.length}<button type="button" class="plain" on:click={undo}>撤销</button>{/if}
		</div>
		<button type="button" class="press" class:is-hit={flash} on:click={() => press()} data-halo-hunt-press>
			<img src={artUrl('icon-hand')} alt="" />这里不对
		</button>
		{#if wanted.length}
			<p class="say">等片时你想盯的，看到就直接点：</p>
			<div class="chips" data-halo-hunt-wanted>
				{#each wanted as one (one.id)}<button type="button" title={one.label} on:click={() => press(reasonOfCheck(one))}>{one.id.startsWith('custom-') ? one.label : one.tag}</button>{/each}
			</div>
		{/if}
		<div class="ends">
			<button type="button" class="quiet" on:click={next}>看完了，对答案</button>
			<button type="button" class="quiet" on:click={answer}>直接看答案</button>
		</div>
	{:else if step === 'why'}
		<p class="say">这几处是哪里不对？不说也行。点时间能跳回去看。</p>
		<ul>
			{#each ordered as mark (mark.id)}
				<li>
					<div class="line">
						<button type="button" class="stamp" title="跳到这里" on:click={() => jump(mark.at - 1)}>{noteTime(mark.at)}</button>
						<input
							type="text"
							value={mark.text}
							maxlength="1000"
							placeholder="也可以自己写"
							aria-label={`${noteTime(mark.at)} 哪里不对`}
							on:change={(event) => say(mark.id, event.currentTarget.value)}
						/>
						<button type="button" class="plain" on:click={() => drop(mark.id)}>删掉</button>
					</div>
					<div class="chips">
						{#each REASONS as reason (reason.key)}
							{@const on = reasonsIn(mark.text).includes(reason)}
							<button type="button" class:is-on={on} aria-pressed={on} on:click={() => say(mark.id, toggleReason(mark.text, reason.label))}>{reason.label}</button>
						{/each}
					</div>
				</li>
			{/each}
		</ul>
		<button type="button" class="main" on:click={answer} data-halo-hunt-answer>对答案</button>
	{:else}
		<div class="score">
			<img src={artUrl(hunt.both.length ? 'icon-chest-open' : 'icon-paper')} alt="" />
			<p>
				<b>{hunt.both.length ? `你们都找到 ${hunt.both.length} 处` : marks.length ? '这次一处都没撞上' : '你没有标，看看它找到的'}</b>
				<small>它找到 {hunt.both.length + hunt.theirs.length} 处，你标了 {marks.length} 处</small>
			</p>
			{#if marks.length}<span class="grade-pill" data-halo-hunt-grade={grade.grade}>{grade.grade} 级 · {grade.label}</span>{/if}
			{#if paid}<span class="coins"><img src={artUrl('icon-coin')} alt="星币" />+{paid}</span>{/if}
		</div>
		{#if habits.length}
			<p class="habits" data-halo-hunt-habits>
				你的审片偏好：{habits.map((h) => `${h.label}（${h.count} 次）`).join(' · ')}
			</p>
		{/if}
		{#if unmarked(wanted, marks).length}<p class="say">你想盯的{unmarked(wanted, marks).map((one) => `「${one.id.startsWith('custom-') ? one.label : one.tag}」`).join('')}没有标，当作没问题。</p>{/if}
		{#each [{ name: '你们都找到的', rows: hunt.both.map((row) => row.finding) }, { name: '只有它找到的', rows: hunt.theirs }] as group}
			{#if group.rows.length}
				<h4>{group.name}</h4>
				{#if unclear && group.rows === hunt.theirs}<p class="say">这次做了两版，有几条可能是另一版的。</p>{/if}
				<ul>
					{#each group.rows as finding (findingKey(finding))}
						{@const id = findingKey(finding)}
						<li class="row" class:is-fine={fine.includes(id)}>
							<input type="checkbox" aria-label={`选中 ${findingLine(finding)}`} checked={chosen.includes(id)} disabled={sending || fine.includes(id)} on:change={(event) => pick(id, event.currentTarget.checked)} />
							<button type="button" class="stamp" title="跳到这里" on:click={() => jump(finding.at)}>{spanOf(finding)}</button>
							<span>{finding.text}</span>
							{#if !finding.sure}<button type="button" class="plain" aria-pressed={fine.includes(id)} on:click={() => seenFine(finding)}>{fine.includes(id) ? '还是要改' : '疑似 · 看过，没事'}</button>{/if}
						</li>
					{/each}
				</ul>
			{/if}
		{/each}
		{#if hunt.mine.length}
			<h4>只有你找到的</h4>
			<ul>
				{#each hunt.mine as mark (mark.id)}
					<li class="row">
						<input type="checkbox" aria-label={`选中 ${noteTime(mark.at)} ${mark.text}`} checked={chosen.includes(mark.id)} disabled={sending} on:change={(event) => pick(mark.id, event.currentTarget.checked)} />
						<button type="button" class="stamp" title="跳到这里" on:click={() => jump(mark.at - 1)}>{noteTime(mark.at)}</button>
						<span>{mark.text || '没写原因'}</span>
					</li>
				{/each}
			</ul>
		{/if}
		{#if hunt.elsewhere.length}
			<h4>另一版的</h4>
			<ul>
				{#each hunt.elsewhere as finding (findingKey(finding))}
					{@const id = findingKey(finding)}
					<li class="row">
						<input type="checkbox" aria-label={`选中 ${findingLine(finding)}`} checked={chosen.includes(id)} disabled={sending} on:change={(event) => pick(id, event.currentTarget.checked)} />
						<span>{findingLine(finding)}</span>
					</li>
				{/each}
			</ul>
		{/if}
		<div class="send">
			<button type="button" class="main" disabled={sending || !(picks.length + own.length)} on:click={send} data-halo-hunt-send>{sending ? '发送中…' : `按选中的 ${picks.length + own.length} 处再改一版`}</button>
			<button type="button" class="quiet" on:click={() => dispatch('close')}>先不改</button>
			<button
				type="button"
				class="quiet"
				data-halo-hunt-open-taste
				title="进星港我的眼光看你的审片偏好与战绩"
				on:click={() => void launch('taste')}
			>
				我的眼光 ›
			</button>
		</div>
	{/if}
</section>

<style>
	.hunt {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 10px 12px 12px;
		border-radius: 16px;
		background: var(--surface-base);
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
		font-size: 13px;
		line-height: 1.5;
	}
	:global(.dark) .hunt {
		background: var(--surface-raised);
	}
	.line {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
		min-height: 32px;
	}
	.line b {
		flex: 1;
		min-width: 0;
		font-weight: 600;
	}
	.time,
	.stamp {
		flex: none;
		font-variant-numeric: tabular-nums;
	}
	.time,
	small,
	.say {
		color: var(--color-gray-500);
	}
	.press,
	.main {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		width: 100%;
		border-radius: 16px;
		background: #ffc83d;
		box-shadow: inset 0 0 0 2px #2a1440;
		color: #2a1440;
		font-weight: 750;
	}
	.press {
		min-height: 64px;
		font-size: 17px;
		touch-action: manipulation;
		user-select: none;
	}
	.press img {
		width: 40px;
		height: 40px;
		object-fit: contain;
	}
	.press.is-hit {
		background: #ff9d3d;
		transform: scale(0.985);
	}
	.main {
		flex: none;
		min-height: 46px;
		font-size: 14px;
	}
	.send .main {
		width: auto;
		flex: 1 1 14rem;
	}
	.main:disabled {
		opacity: 0.5;
	}
	.ends,
	.send {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
	}
	.ends .quiet {
		flex: 1;
	}
	.quiet,
	.plain,
	.stamp {
		min-height: 40px;
		padding: 0 12px;
		border-radius: 12px;
		font-size: 13px;
	}
	.quiet,
	.stamp {
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
	}
	.plain {
		flex: none;
		padding: 0 8px;
		color: var(--color-gray-500);
	}
	ul {
		display: flex;
		flex-direction: column;
		gap: 10px;
		margin: 0;
		padding: 0;
		list-style: none;
	}
	p,
	h4 {
		margin: 0;
	}
	h4 {
		font-size: 12.5px;
		font-weight: 650;
	}
	input[type='text'] {
		flex: 1;
		min-width: 0;
		min-height: 40px;
		padding: 0 10px;
		border: 0;
		border-radius: 12px;
		background: rgb(127 127 127 / 0.1);
		font-size: 16px;
	}
	input[type='checkbox'] {
		flex: none;
		width: 18px;
		height: 18px;
		accent-color: #0284c7;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin-top: 6px;
	}
	.chips button {
		min-height: 36px;
		padding: 0 11px;
		border-radius: 999px;
		box-shadow: inset 0 0 0 1px var(--surface-border-strong);
		font-size: 12.5px;
	}
	.chips .is-on {
		background: #2a1440;
		box-shadow: none;
		color: #ffe9a8;
	}
	:global(.dark) .chips .is-on {
		background: #ffc83d;
		color: #2a1440;
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 4px 8px;
	}
	.row > span {
		flex: 1 1 10rem;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.is-fine > span {
		color: var(--color-gray-500);
		text-decoration: line-through;
	}
	.score {
		display: flex;
		align-items: center;
		gap: 10px;
	}
	.score > img {
		width: 44px;
		height: 44px;
		object-fit: contain;
	}
	.score p {
		flex: 1;
		min-width: 0;
	}
	.score b,
	.score small {
		display: block;
	}
	.grade-pill {
		flex: none;
		padding: 3px 9px;
		border-radius: 999px;
		background: #ffe9a8;
		box-shadow: inset 0 0 0 1.5px #2a1440;
		color: #2a1440;
		font-size: 11.5px;
		font-weight: 800;
	}
	.habits {
		font-size: 12px;
		color: var(--color-gray-500);
	}
	.coins {
		display: inline-flex;
		flex: none;
		align-items: center;
		gap: 2px;
		font-size: 14px;
		font-weight: 700;
	}
	.coins img {
		width: 24px;
		height: 24px;
	}
	@media (prefers-reduced-motion: reduce) {
		.press.is-hit {
			transform: none;
		}
	}
</style>
