<script lang="ts">
	// An answer being written, as a small fight under it. It comes when the answer takes more than a
	// moment, looks at the text now and then (not at every token), and makes room once it is done.
	import { onMount } from 'svelte';
	import { slide } from 'svelte/transition';
	import { toast } from 'svelte-sonner';
	import { chatFolded } from './fight-fold';
	import { models } from '$lib/stores';
	import { heroFor, heroOf, underOf } from './heroes';
	import { EMPTY_FACTS, furthest, replyFacts, replyHits, replyTally, type Status } from './reply-fight';
	import { calm } from './ui';
	import WorkScene from './WorkScene.svelte';

	export let id: string;
	export let model: string;
	/** what the model is called in the chat */
	export let name = '';
	export let content = '';
	export let statuses: Status[] | undefined = undefined;
	/** when it was asked, seconds */
	export let since: number | null = null;
	export let done = false;
	export let failed = false;

	const AFTER_MS = 4000;
	const LOOK_MS = 700;
	const WON_MS = 1900;
	let scene: WorkScene;
	let here = false;
	let over = false;
	let facts = EMPTY_FACTS;

	const look = () => {
		const next = furthest(facts, replyFacts(content, statuses));
		const hits = replyHits(facts, next);
		facts = next;
		return hits;
	};
	onMount(() => {
		const waited = since ? Math.max(0, Date.now() - since * 1000) : 0;
		const coming = setTimeout(() => {
			if (done) return;
			look();
			here = true;
		}, Math.max(0, AFTER_MS - waited));
		const clock = setInterval(() => {
			if (here && !done) scene?.hit(look());
		}, LOOK_MS);
		return () => {
			clearTimeout(coming);
			clearInterval(clock);
			clearTimeout(leaving);
		};
	});
	// what it had done before the scene came is in its life bar from the start
	let told = false;
	$: if (scene && !told) {
		told = true;
		scene.hit(replyHits(EMPTY_FACTS, facts), true);
	}

	let leaving: ReturnType<typeof setTimeout>;
	$: if (done && here && !over) end();
	function end() {
		over = true;
		look();
		leaving = setTimeout(() => (here = false), failed ? 0 : WON_MS);
	}
	$: real = underOf(model, $models);
	$: who = heroOf(heroFor(real, name)).name;
	function fold() {
		chatFolded.set(true);
		toast('回答时不再显示战斗画面，想看时去星港的「战斗图鉴」打开');
	}
</script>

{#if here && !$chatFolded}
	<div class="my-2 max-w-2xl" out:slide|local={{ duration: calm() ? 0 : 240 }} data-halo-reply-fight={id}>
		<WorkScene
			bind:this={scene}
			module="chat"
			seed={id}
			label={`${name || who} 在回答`}
			who={{ model: real, name: name || who }}
			say={over ? '答完了' : facts.doing}
			left={replyTally(facts)}
			mood={over && !failed ? 'won' : 'fight'}
			folded={chatFolded}
			onFold={fold}
		/>
	</div>
{/if}
