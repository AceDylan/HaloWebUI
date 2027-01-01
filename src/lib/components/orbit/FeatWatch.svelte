<script lang="ts">
	// Looks now and then whether a medal was won or a week is to be awarded, and says so on whatever
	// page one is. Each is told once, on one device.
	import { onMount } from 'svelte';
	import { get } from 'svelte/store';
	import { toast } from 'svelte-sonner';
	import { page } from '$app/stores';
	import { hermesBackgroundRuns, isLastActiveTab, user } from '$lib/stores';
	import { portLevel } from './base-data';
	import { artOf, coinsFor, featRows, freshFeats, noteFeats, tierOf, TIERS, type FeatNews } from './feats';
	import FeatToast from './FeatToast.svelte';
	import { crew } from './orbit';
	import { book, deeds, loadTotals, totals, weeks } from './records';
	import { change, closeSave, freshSave, openSave, prefer, save, saveSynced } from './save';
	import { loadVoyages, recallVoyages, voyagesOffline } from './voyages';
	import { weekCoins, weeksWaiting } from './weeks';

	const LOOK_EVERY_MS = 2 * 60_000;
	/** a report is written down a little after its run has gone from the list */
	const REPORT_MS = 6000;
	const SHOWN_MS = 12_000;
	const TOLD = 'award.told';

	const owner = $user?.id ?? '';
	const admin = $user?.role === 'admin';
	let lookedAt = 0;
	let gone = false;
	let later: ReturnType<typeof setTimeout>;
	let award: ReturnType<typeof setTimeout>;

	onMount(() => {
		if (admin) recallVoyages(owner);
		void openSave(owner).then(() => look());
		const back = () => void look();
		document.addEventListener('visibilitychange', back);
		return () => {
			gone = true;
			clearTimeout(later);
			clearTimeout(award);
			document.removeEventListener('visibilitychange', back);
			closeSave(owner);
		};
	});

	$: if ($page.url && lookedAt) void look();
	let running = 0;
	$: count($hermesBackgroundRuns.length);
	function count(now: number) {
		if (now < running) {
			clearTimeout(later);
			later = setTimeout(() => look(0), REPORT_MS);
		}
		running = now;
	}

	/** its rooms show what is new themselves, and nothing is seen behind its window */
	const inPort = () => !!document.querySelector('dialog.port[open]');

	async function look(maxAgeMs = LOOK_EVERY_MS) {
		if (document.hidden || !get(isLastActiveTab) || inPort()) return;
		if (Date.now() - lookedAt < maxAgeMs) return;
		lookedAt = Date.now();
		await Promise.all([freshSave(), loadTotals(maxAgeMs), admin ? loadVoyages(maxAgeMs) : null]);
		// without the server's save, what was told elsewhere would be told again
		if (gone || !get(saveSynced) || (admin && get(voyagesOffline))) return;
		const rows = featRows({ deeds: $deeds, totals: $totals, save: $save, stamps: $book.size, portLevel: portLevel($save) }, admin);
		const news = freshFeats($save, rows);
		const first = !Object.keys($save.lo).some((key) => key.startsWith('ft.'));
		if (news.length) {
			change((s) => noteFeats(s, news));
			tell(news, first);
		}
		if (!admin) return;
		// one after the other: a second message hides the first
		clearTimeout(award);
		award = setTimeout(tellWeek, news.length ? SHOWN_MS + 500 : 0);
	}

	function tellWeek() {
		const week = weeksWaiting($save, $weeks).pop();
		if (!week || inPort() || String($save.pref[TOLD] ?? '') >= week.key) return;
		change((s) => prefer(s, TOLD, week.key));
		say({
			title: `每周颁奖：${week.dates}`,
			text: `${crew[week.order[0]].name} 做得最多${week.records.length ? `，还破了 ${week.records.length} 项纪录` : ''}。点开领 ${weekCoins(week)} 星币`,
			art: 'icon-cup',
			place: 'awards'
		});
	}

	function tell(news: FeatNews[], first: boolean) {
		// the finest first
		const { feat, step } = [...news].sort((a, b) => tierOf(b.feat, b.step) - tierOf(a.feat, a.step))[0];
		const coins = news.reduce((sum, one) => sum + coinsFor(one.feat, one.step), 0);
		say({
			title: first && news.length > 1 ? `补发 ${news.length} 枚奖章` : feat.secret ? `发现隐藏成就：${feat.name}` : `拿到奖章：${feat.name}（${TIERS[step]}）`,
			text:
				first && news.length > 1
					? `以前做过的都算数。点开看成就墙，领 ${coins.toLocaleString('en-US')} 星币`
					: `${feat.about}${feat.secret ? '' : `，满 ${feat.steps[step].toLocaleString('en-US')} ${feat.unit}`}${news.length > 1 ? `，另外还有 ${news.length - 1} 枚` : ''}。点开领 ${coins} 星币`,
			art: artOf(feat),
			tier: tierOf(feat, step),
			place: 'feats'
		});
	}
	const say = (componentProps: { title: string; text: string; art: string; tier?: number; place: 'feats' | 'awards' }) =>
		toast.custom(FeatToast, { componentProps, duration: SHOWN_MS, unstyled: true });
</script>
