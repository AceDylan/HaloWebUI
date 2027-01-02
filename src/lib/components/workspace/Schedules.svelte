<script lang="ts">
	import { onDestroy, onMount, tick } from 'svelte';
	import { toast } from 'svelte-sonner';
	import { formatError } from '$lib/utils/format-error';
	import {
		ChevronRight,
		FileText,
		MessageCircle,
		Pause,
		Pencil,
		Play,
		Plus,
		RefreshCw,
		Trash2,
		X
	} from 'lucide-svelte';
	import { goto } from '$app/navigation';

	import {
		createHermesJob,
		deleteHermesJob,
		getHermesGateway,
		getHermesJobOutputs, resendJobOutput,
		getHermesSkills,
		type HermesInstalledSkill,
		hermesJobAction,
		listHermesJobs,
		updateHermesJob,
		type HermesJob,
		type HermesJobFields,
		type HermesEstop,
		type HermesJobOutput
	} from '$lib/apis/hermes';
	import { describeEstop } from '$lib/utils/hermes-admin';
	import {
		deleteTeamSchedule,
		listTeamSchedules,
		repeatTeam,
		setTeamScheduleEnabled,
		type TeamScheduleListItem,
		type TeamScheduleOccurrence,
		type Team
	} from '$lib/apis/teams';
	import { config, models, user } from '$lib/stores';
	import { handOff, HANDOFF_PATH } from '$lib/utils/handoff';
	import { hermesModelSelection } from '$lib/utils/hermes';
	import { playOn } from '$lib/components/orbit/on';
	import { changedFields, fieldNames, preflightChanges } from './schedule-edit';
	import { scheduleOutputDraft } from './schedule-handoff';
	import { scheduleOutcomes, teamRunState } from './schedule-outcomes';
	import { manualRepeatIntent, scheduleWhen } from '$lib/components/teams/repeat';
	import ConfirmDialog from '$lib/components/common/ConfirmDialog.svelte';
	import HaloSelect from '$lib/components/common/HaloSelect.svelte';
	import Spinner from '$lib/components/common/Spinner.svelte';
	import ReportMarkdown from '$lib/components/teams/ReportMarkdown.svelte';
	import ScheduleRuns from './ScheduleRuns.svelte';
	import {
		buildSchedule,
		countdownParts,
		cronText,
		cycleProgress,
		defaultScheduleForm,
		deliverText,
		deliveryOptions,
		dialText,
		scheduleFormOf,
		scheduleText,
		type ScheduleForm
	} from '$lib/utils/schedule-text';

	/**
	 * 定时任务: the jobs hermes runs on a schedule (a Telegram-made reminder, the weekly CLI update
	 * script, a long task set to start at 08:20), which until now were only reachable by asking
	 * hermes. See them, run one now, pause, change the time, read what the last runs produced, or
	 * set up a new one. The Hermes jobs are admin only (a job runs on the hermes host with its
	 * tools); a family member sees the page for their own 协作定时 (teams.py /schedules is per user).
	 */

	$: isAdmin = $user?.role === 'admin';

	let jobs: HermesJob[] | null = null;
	let loadError = '';
	let busy: Record<string, string> = {};
	let outputs: Record<string, HermesJobOutput[] | 'loading' | string> = {};
	let open: Record<string, boolean> = {};
	let showEnded = false;
	let deleting: HermesJob | null = null;
	let showDelete = false;

	type Draft = {
		id: string | null;
		owner: PageOwner;
		name: string;
		prompt: string;
		deliver: string;
		script: string | null;
		skills: string[];
		repeat: number | undefined;
		original: HermesJob | null;
		form: ScheduleForm;
	};
	let draft: Draft | null = null;
	let saving = false;
	let editConflict: { latest: HermesJob; fields: string } | null = null;
	let installedSkills: HermesInstalledSkill[] | null = null;
	let skillsLoading = false;
	let skillError = false;
	let manualSkills = '';
	// The skill picker always rests on its placeholder: a pick becomes a chip below it.
	let skillPick = '';
	// The plan switched between 只一次 and a repeating one: the limit was cleared (none).
	let repeatCleared = false;
	const outputRequests = new Map<string, symbol>();

	async function loadSkills() {
		const owner = checkedOwner();
		if (!owner || installedSkills || skillsLoading) return;
		skillsLoading = true;
		skillError = false;
		try {
			const skills = await getHermesSkills(owner.token);
			if (current(owner)) installedSkills = skills;
		} catch {
			if (current(owner)) skillError = true;
		} finally {
			if (current(owner)) skillsLoading = false;
		}
	}
	function addSkills(names: string[]) {
		if (!draft) return;
		const skills = [...new Set([...draft.skills, ...names.map((s) => s.trim()).filter(Boolean)])];
		if (skills.length > 20 || skills.some((s) => s.length > 100)) {
			toast.error('最多挂载 20 个技能，每个名称最多 100 个字符');
			return false;
		}
		draft.skills = skills;
		return true;
	}
	async function pickSkill(name: string) {
		if (name) addSkills([name]);
		await tick();
		skillPick = '';
	}
	function addManualSkills() {
		if (manualSkills.trim() && addSkills(manualSkills.split(/[,，]/))) manualSkills = '';
	}
	function removeSkill(name: string) {
		if (draft) draft.skills = draft.skills.filter((s) => s !== name);
	}
	$: skillOptions = (installedSkills ?? []).map((skill) => ({
		value: skill.name,
		label: skill.name,
		badge: skill.category || undefined,
		description:
			skill.description.length > 90 ? `${skill.description.slice(0, 90)}…` : skill.description,
		disabled: draft?.skills.includes(skill.name) ?? false
	}));
	$: skillPlaceholder = skillsLoading
		? '读取技能中…'
		: installedSkills?.length
			? '选择已安装技能'
			: '没有已安装的技能';

	// 只一次 runs once by itself, so its limit is not asked for. Switching a plan across that line
	// clears the limit: hermes re-derives it from the new kind (one-shot → 1, repeating → none)
	// when no limit is sent, and an explicit "none" is sent when an old limit is cleared.
	function setFrequency(frequency: ScheduleForm['frequency']) {
		if (!draft) return;
		const crossed = (draft.form.frequency === 'once') !== (frequency === 'once');
		draft.form.frequency = frequency;
		if (crossed) {
			draft.repeat = undefined;
			repeatCleared = frequency !== 'once';
		}
	}

	// The entire visible list, not just an editor, belongs to the account that fetched it.
	// Object identity also invalidates old A promises after a quick A -> B -> A switch.
	type PageOwner = { token: string };
	let pageOwner: PageOwner | null = null;
	const rowOwners = new WeakMap<object, PageOwner>();
	let destroyed = false;
	let listRequest = 0;
	function current(owner: PageOwner | null): owner is PageOwner {
		return !!owner && !destroyed && owner === pageOwner && owner.token === localStorage.token;
	}
	function alignOwner(): boolean {
		const token = localStorage.token || '';
		if (pageOwner?.token === token) return false;
		pageOwner = { token };
		listRequest++;
		jobs = token ? null : [];
		loadError = token ? '' : '请登录后查看定时任务';
		draft = null;
		editConflict = null;
		saving = false;
		busy = {};
		outputs = {};
		open = {};
		outputRequests.clear();
		showEnded = false;
		deleting = null;
		showDelete = false;
		installedSkills = null;
		skillsLoading = false;
		skillError = false;
		manualSkills = '';
		skillPick = '';
		repeatCleared = false;
		teamSourceRequest++;
		teamSourceOwner = '';
		teamSchedules = [];
		manualRuns = {};
		teamBusy = {};
		teamLastRead = 0;
		teamSourceLoaded = false;
		teamSourceError = '';
		removingTeam = null;
		showRemoveTeam = false;
		return true;
	}
	function checkedOwner() {
		if (destroyed) return null;
		if (alignOwner()) {
			void load();
			return null; // reject the action from the old DOM
		}
		return pageOwner?.token ? pageOwner : null;
	}
	function jobOwner(job: HermesJob) {
		const owner = checkedOwner();
		return owner && rowOwners.get(job) === owner ? owner : null;
	}
	// Hermes' emergency stop (「消息网关」 → 暂停): scheduled runs wait while it is on.
	let estop: HermesEstop | null = null;
	const loadEstop = async (owner: NonNullable<typeof pageOwner>) => {
		try {
			const gateway = await getHermesGateway(owner.token);
			if (current(owner)) estop = gateway.estop ?? null;
		} catch {
			// the list below says when Hermes is unreachable
		}
	};

	const load = async () => {
		if (destroyed) return;
		alignOwner();
		const owner = pageOwner;
		if (!owner?.token) return;
		const request = ++listRequest;
		void loadTeamSchedules();
		if ($user?.role !== 'admin') {
			// members have no Hermes jobs to read (the list is admin only): only their 协作定时
			jobs = [];
			loadError = '';
			return;
		}
		void loadEstop(owner);
		try {
			const next = await listHermesJobs(owner.token);
			if (request !== listRequest || !current(owner)) return;
			const previous = new Map(jobs?.map((job) => [job.id, job]));
			jobs = next;
			for (const job of next) {
				rowOwners.set(job, owner);
				const prior = previous.get(job.id);
				if (prior && job.id in outputs && (job.last_run_at !== prior.last_run_at ||
					job.latest_execution?.finished_at !== prior.latest_execution?.finished_at)) invalidateOutputs(job.id);
			}
			loadError = '';
		} catch (e) {
			if (request !== listRequest || !current(owner)) return;
			loadError = formatError(e);
			jobs = jobs ?? [];
		}
	};

	// 协作台定时: teams that run again on their own (set on a team's page, 「再来一次」→ 定时).
	let teamSchedules: TeamScheduleListItem[] = [];
	let teamBusy: Record<string, string> = {};
	// last_team belongs to the automatic schedule; repeatTeam returns a separate, new instance.
	let manualRuns: Record<string, Pick<Team, 'id' | 'status' | 'phase'> | undefined> = {};
	let removingTeam: TeamScheduleListItem | null = null;
	let showRemoveTeam = false;
	let teamSourceError = '';
	let teamSourceLoaded = false;
	let teamSourceRequest = 0;
	let teamSourceOwner = '';
	let teamLastRead = 0;
	const occurrenceLabels: Record<TeamScheduleOccurrence['outcome'], string> = {
		started: '已启动', skipped: '已跳过', failed: '启动失败', unknown: '待核实',
		waiting: '等你批准', planning: '制定计划中'
	};
	const loadTeamSchedules = async () => {
		const owner = checkedOwner();
		if (!owner) return;
		const request = ++teamSourceRequest;
		const token = owner.token;
		if (teamSourceOwner !== token || !$config?.features?.enable_agent_teams) {
			teamSourceOwner = token;
			teamSchedules = [];
			manualRuns = {};
			teamLastRead = 0;
			teamSourceError = '';
			teamSourceLoaded = false;
		}
		if (!$config?.features?.enable_agent_teams) return;
		try {
			const next = await listTeamSchedules(token);
			if (request !== teamSourceRequest || !current(owner)) return;
			teamSchedules = next.schedules;
			for (const item of teamSchedules) rowOwners.set(item, owner);
			teamSourceError = '';
			teamLastRead = Date.now();
		} catch (err) {
			if (request !== teamSourceRequest || !current(owner)) return;
			teamSourceError = formatError(err) || '读取失败';
		} finally {
			if (request === teamSourceRequest && current(owner)) teamSourceLoaded = true;
		}
	};
	const teamAct = async (item: TeamScheduleListItem, key: string, fn: (owner: PageOwner) => Promise<unknown>, ok?: string) => {
		const owner = checkedOwner();
		if (!owner || rowOwners.get(item) !== owner || teamBusy[item.team_id]) return;
		teamBusy = { ...teamBusy, [item.team_id]: key };
		try {
			await fn(owner);
			if (!current(owner)) return;
			if (ok) toast.success(ok);
			await loadTeamSchedules();
		} catch (e) {
			if (!current(owner)) return;
			if ((key === 'toggle' || key === 'remove') && (e as { status?: number })?.status === 409) {
				await loadTeamSchedules();
			}
			if (current(owner)) toast.error(`${(e as Error)?.message ?? e}`);
		} finally {
			if (current(owner)) teamBusy = { ...teamBusy, [item.team_id]: '' };
		}
	};
	const runTeamNow = (item: TeamScheduleListItem) =>
		teamAct(item, 'run', async (owner) => {
			manualRuns = { ...manualRuns, [item.team_id]: undefined };
			const intent = manualRepeatIntent(item.team_id, true);
			const run = await repeatTeam(owner.token, item.team_id, true, intent.key);
			if (!current(owner)) return;
			manualRuns = { ...manualRuns, [item.team_id]: { id: run.id, status: run.status, phase: run.phase } };
			const message = `本次协作：${teamRunState(run)}`;
			if (run.status === 'start_failed' || run.status === 'plan_failed') toast.error(message);
			else toast.info(message);
			intent.received();
		});
	const toggleTeam = (item: TeamScheduleListItem) =>
		teamAct(
			item,
			'toggle',
			(owner) => setTeamScheduleEnabled(owner.token, item.team_id, item.schedule_id, !item.enabled),
			item.enabled ? '定时已暂停' : '定时已恢复'
		);
	const removeTeam = () => {
		const item = removingTeam;
		removingTeam = null;
		if (item) void teamAct(
			item, 'remove', (owner) => deleteTeamSchedule(owner.token, item.team_id, item.schedule_id, item.rule_revision), '已取消定时'
		);
	};

	let timer: ReturnType<typeof setInterval> | null = null;
	let clock: ReturnType<typeof setInterval> | null = null;
	/** ticks every second for the countdown and the dials */
	let now = Date.now();
	onMount(() => {
		void load();
		const notice = () => { checkedOwner(); };
		window.addEventListener('storage', notice);
		window.addEventListener('focus', notice);
		document.addEventListener('visibilitychange', notice);
		// A job set to run in a minute, or one started with 立即运行, changes state on its own.
		timer = setInterval(() => {
			if (document.visibilityState === 'visible' && !draft) void load();
		}, 30_000);
		clock = setInterval(() => {
			if (document.visibilityState === 'visible') { notice(); now = Date.now(); }
		}, 1000);
		return () => {
			window.removeEventListener('storage', notice);
			window.removeEventListener('focus', notice);
			document.removeEventListener('visibilitychange', notice);
		};
	});
	onDestroy(() => {
		destroyed = true;
		if (timer) clearInterval(timer);
		if (clock) clearInterval(clock);
	});

	const isEnded = (job: HermesJob) => job.state === 'completed';
	const isRunning = (job: HermesJob) =>
		job.state === 'running' || job.latest_execution?.status === 'running';
	const isPaused = (job: HermesJob) => job.state === 'paused' || (!job.enabled && !isEnded(job));

	$: active = (jobs ?? []).filter((job) => !isEnded(job));
	$: ended = (jobs ?? []).filter(isEnded);
	// The one job the page leads with: whichever runs next.
	// 协作台定时 count too: in the shape the hero reads (times as ISO, no hermes schedule).
	const iso = (seconds: number | null) => (seconds ? new Date(seconds * 1000).toISOString() : null);
	$: teamUpcoming = teamSchedules
		.filter((item) => item.enabled && item.next_run_at)
		.map((item) => ({
			name: `协作 · ${item.team.title}`,
			next_run_at: iso(item.next_run_at),
			last_run_at: iso(item.last_run_at),
			schedule: null
		}));
	$: upcoming = [...active.filter((job) => job.next_run_at && !isPaused(job)), ...teamUpcoming].sort(
		(a, b) => Date.parse(a.next_run_at!) - Date.parse(b.next_run_at!)
	)[0];
	$: countdown = upcoming ? countdownParts(upcoming.next_run_at, now) : [];
	$: stats = [
		{ label: '进行中', value: active.filter((job) => !isPaused(job)).length + teamUpcoming.length },
		{
			label: '已暂停',
			value: active.filter(isPaused).length + teamSchedules.filter((item) => !item.enabled).length
		},
		{ label: '执行失败', value: active.filter((job) => scheduleOutcomes(job).execution === 'failed').length, alert: true },
		{ label: '投递失败', value: active.filter((job) => scheduleOutcomes(job).delivery === 'failed').length, alert: true }
	];

	// The dial's ring: a circle of radius 26 in a 64 box, filled as far as the job is from its
	// last run to its next.
	const RING = 2 * Math.PI * 26;
	const ringOffset = (progress: number | null) => RING * (1 - (progress ?? 0));

	// Where results can go: the places the existing jobs deliver to (the Telegram chat they were
	// made from), and keeping the result in hermes only.
	$: deliverOptions = deliveryOptions(jobs ?? [], draft?.original?.deliver);

	const pad = (n: number) => String(n).padStart(2, '0');
	const rtf = new Intl.RelativeTimeFormat('zh-CN', { numeric: 'auto' });
	const whenText = (iso: string | null | undefined, at = Date.now()) => {
		if (!iso) return '';
		const d = new Date(iso);
		if (Number.isNaN(d.getTime())) return iso;
		const seconds = (d.getTime() - at) / 1000;
		const abs = Math.abs(seconds);
		const relative =
			abs < 60
				? rtf.format(Math.round(seconds), 'second')
				: abs < 3600
					? rtf.format(Math.round(seconds / 60), 'minute')
					: abs < 86400
						? rtf.format(Math.round(seconds / 3600), 'hour')
						: rtf.format(Math.round(seconds / 86400), 'day');
		return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${pad(d.getHours())}:${pad(d.getMinutes())}（${relative}）`;
	};

	const act = async (job: HermesJob, action: 'pause' | 'resume' | 'run') => {
		const owner = jobOwner(job);
		if (!owner) return;
		busy = { ...busy, [job.id]: action };
		try {
			await hermesJobAction(owner.token, job.id, action);
			if (!current(owner)) return;
			if (action === 'run') invalidateOutputs(job.id);
			toast.success(
				action === 'run'
					? `「${job.name}」已开始运行，结果按设置发送`
					: action === 'pause'
						? `已暂停「${job.name}」`
						: `已恢复「${job.name}」`
			);
			await load();
		} catch (e) {
			if (current(owner)) toast.error(formatError(e));
		} finally {
			if (current(owner)) {
				const { [job.id]: _done, ...rest } = busy;
				busy = rest;
			}
		}
	};

	async function refreshOutputs(id: string) {
		const owner = checkedOwner();
		if (!owner || !jobs?.some((job) => job.id === id)) return;
		const request = Symbol();
		outputRequests.set(id, request);
		outputs = { ...outputs, [id]: 'loading' };
		try {
			const result = await getHermesJobOutputs(owner.token, id, 3);
			if (current(owner) && outputRequests.get(id) === request) outputs = { ...outputs, [id]: result };
		} catch (e) {
			if (current(owner) && outputRequests.get(id) === request) outputs = { ...outputs, [id]: formatError(e) };
		} finally {
			if (outputRequests.get(id) === request) outputRequests.delete(id);
		}
	}

	function invalidateOutputs(id: string) {
		outputRequests.delete(id);
		const remaining = { ...outputs };
		delete remaining[id];
		outputs = remaining;
		if (open[id]) void refreshOutputs(id);
	}

	let sending = '';
	let confirmed = new Set<string>();
	async function resend(job:HermesJob, output:HermesJobOutput){
		const owner=jobOwner(job);
		if(!owner || sending || !confirm('仅将这份回答补发到 '+deliverText(job.deliver)+'？请先核对收件端，不会重新执行任务。'))return;
		const key=job.id+output.name;
		sending=key;
		try{
			const result=await resendJobOutput(owner.token,job,output);
			if(!current(owner))return;
			if(!result.sent) throw new Error('补发未确认，请检查收件端');
			confirmed=new Set([...confirmed,key]);
			toast.success(result.existing?'该结果已补发，没有重复发送':'已补发已有回答');
		}catch(e){if(current(owner))toast.error(formatError(e))}
		finally{sending=''}
	}
	function toggleOutputs(job: HermesJob) {
		if (!jobOwner(job)) return;
		open = { ...open, [job.id]: !open[job.id] };
		if (open[job.id] && !Array.isArray(outputs[job.id]) && !outputRequests.has(job.id)) {
			void refreshOutputs(job.id);
		}
	}

	const outputTime = (name: string) => {
		const match = /^(\d{4})-(\d{2})-(\d{2})_(\d{2})-(\d{2})/.exec(name);
		return match ? `${Number(match[2])} 月 ${Number(match[3])} 日 ${match[4]}:${match[5]}` : name;
	};

	// 「接着聊」: a new Hermes chat with this output quoted in the message box (not sent), so
	// the person asks about it in their own words (schedule-handoff.ts).
	$: hermesModelId = hermesModelSelection($models, $config?.hermes_agent_model_ids);
	const chatAbout = (job: HermesJob, item: HermesJobOutput) => {
		if (!jobOwner(job)) return;
		const stored = handOff(typeof sessionStorage === 'undefined' ? null : sessionStorage, {
			to: 'chat',
			text: scheduleOutputDraft({
				task: job.name,
				when: outputTime(item.name),
				content: item.content,
				truncated: item.truncated
			}),
			models: hermesModelId ? [hermesModelId] : []
		});
		if (!stored) {
			toast.error('没能把这份产出带到对话里');
			return;
		}
		void goto(HANDOFF_PATH.chat);
	};

	const triageFleet = (prompt: string) => {
		if (!prompt.trim()) return;
		const stored = handOff(typeof sessionStorage === 'undefined' ? null : sessionStorage, {
			to: 'chat',
			text: prompt,
			models: hermesModelId ? [hermesModelId] : []
		});
		if (!stored) {
			toast.error('没能把排查单带到对话里');
			return;
		}
		void goto(HANDOFF_PATH.chat);
	};

	const startNew = () => {
		const owner = checkedOwner();
		if (!owner) return;
		void loadSkills();
		editConflict = null;
		manualSkills = '';
		repeatCleared = false;
		const outside = deliveryOptions(jobs ?? []).filter((option) => option.value !== 'local');
		draft = {
			id: null,
			owner,
			name: '',
			prompt: '',
			// where the other jobs go, when that is one place; several: the user picks
			deliver: outside.length === 1 ? outside[0].value : 'local',
			script: null,
			skills: [],
			repeat: undefined,
			original: null,
			form: defaultScheduleForm()
		};
	};

	const startEdit = (job: HermesJob) => {
		const owner = checkedOwner();
		if (!owner || !(rowOwners.get(job) === owner || (draft?.owner === owner && editConflict?.latest === job))) return;
		if (!(job.no_agent && job.script)) void loadSkills();
		editConflict = null;
		manualSkills = '';
		repeatCleared = false;
		draft = {
			id: job.id,
			owner,
			name: job.name,
			prompt: job.prompt ?? '',
			deliver: job.deliver || 'local',
			script: job.no_agent ? job.script : null,
			skills: [...(job.skills ?? [])],
			// a one-shot's limit (1) is its own: the field stays empty for it
			repeat: job.schedule?.kind === 'once' ? undefined : (job.repeat?.times ?? undefined),
			original: job,
			form: scheduleFormOf(job.schedule)
		};
	};

	$: built = draft ? buildSchedule(draft.form) : null;
	$: preview =
		built && 'schedule' in built
			? draft?.form.frequency === 'custom'
				? (cronText(built.schedule) ?? '')
				: scheduleText(scheduleFromForm(built.schedule))
			: '';

	// What the picker makes, in the shape scheduleText reads, for the preview line.
	const scheduleFromForm = (schedule: string) => {
		if (/^every \d+[mhd]$/.test(schedule)) {
			const n = Number(schedule.slice(6, -1));
			const unit = schedule.slice(-1);
			return { kind: 'interval', minutes: n * (unit === 'd' ? 1440 : unit === 'h' ? 60 : 1) };
		}
		if (/^\d{4}-/.test(schedule)) return { kind: 'once', run_at: schedule };
		return { kind: 'cron', expr: schedule };
	};

	const save = async () => {
		if (!draft || saving) return;
		const owner = checkedOwner();
		if (!owner || draft?.owner !== owner) return;
		const token = owner.token;
		const name = draft.name.trim();
		if (!name) return toast.error('起个名字');
		if (!draft.script && manualSkills.trim() && !addSkills(manualSkills.split(/[,，]/))) return;
		if (!draft.script && !draft.prompt.trim() && !draft.skills.length) return toast.error('写下任务内容或挂载技能');
		const once = draft.form.frequency === 'once';
		if (!once && draft.repeat != null && (!Number.isInteger(draft.repeat) || draft.repeat < 1 || draft.repeat > 10000))
			return toast.error('最多运行次数必须是 1 至 10000 的整数');
		const original = draft.original;
		// A completed/unknown schedule can be unrepresentable by the picker. A rename
		// must not validate or reserialize that untouched schedule (including its zone).
		const validated = buildSchedule(draft.form);
		const sameForm = original && JSON.stringify(draft.form) === JSON.stringify(scheduleFormOf(original.schedule));
		if ('error' in validated && !sameForm) return toast.error(validated.error);
		saving = true;
		try {
			const fields = {
				name, deliver: draft.deliver,
				...(!draft.script ? { prompt: draft.prompt.trim() } : {}),
				...(!draft.script && (original || draft.skills.length) ? { skills: [...draft.skills] } : {}),
				...(!once && (original || draft.repeat != null) ? { repeat: draft.repeat ?? null } : {})
			};
			if (original) {
				const desired: Partial<HermesJobFields> = { ...fields };
				if (!sameForm && 'schedule' in validated) desired.schedule = validated.schedule.trim().replace(/\s+/g, ' ');
				const changed = changedFields(original, desired);
				if (Object.keys(changed).length) {
					const latest = (await listHermesJobs(token)).find((j) => j.id === original.id);
					if (!current(owner)) return;
					if (!latest) return toast.error('该定时任务已不存在；本次没有保存。');
					const { patch, conflicts } = preflightChanges(original, latest, changed);
					if (conflicts.length) {
						editConflict = { latest, fields: conflicts.map((k) => fieldNames[k]).join('、') };
						return;
					}
					if (Object.keys(patch).length) await updateHermesJob(token, original.id, patch);
				}
				if (!current(owner)) return;
				toast.success(Object.keys(changed).length ? `已保存「${name}」` : '没有需要保存的改动');
			} else if ('schedule' in validated) {
				await createHermesJob(token, { ...fields, schedule: validated.schedule });
				if (!current(owner)) return;
				toast.success(`已创建「${name}」`);
			}
			draft = null;
			await load();
		} catch (e) {
			if (current(owner)) toast.error(formatError(e));
		} finally {
			if (current(owner)) saving = false;
		}
	};

	const remove = async () => {
		const job = deleting;
		const owner = job && jobOwner(job);
		if (!owner || !job) return;
		try {
			await deleteHermesJob(owner.token, job.id);
			if (!current(owner)) return;
			toast.success(`已删除「${job.name}」`);
			await load();
		} catch (e) {
			if (current(owner)) toast.error(formatError(e));
		} finally {
			if (current(owner)) deleting = null;
		}
	};

	const FREQUENCIES: { value: ScheduleForm['frequency']; label: string }[] = [
		{ value: 'daily', label: '每天' },
		{ value: 'weekdays', label: '工作日' },
		{ value: 'weekly', label: '每周' },
		{ value: 'monthly', label: '每月' },
		{ value: 'every', label: '每隔' },
		{ value: 'once', label: '只一次' },
		{ value: 'custom', label: '自己写' }
	];
	const WEEKDAY_OPTIONS = ['日', '一', '二', '三', '四', '五', '六'];
	const UNIT_OPTIONS: { value: ScheduleForm['unit']; label: string }[] = [
		{ value: 'm', label: '分钟' },
		{ value: 'h', label: '小时' },
		{ value: 'd', label: '天' }
	];
</script>

<ConfirmDialog
	bind:show={showDelete}
	title="删除定时任务？"
	message={deleting ? `「${deleting.name}」不会再运行，已保存的产出也不再显示。` : ''}
	on:confirm={remove}
	on:cancel={() => (deleting = null)}
/>

<ConfirmDialog
	bind:show={showRemoveTeam}
	title="取消这个协作的定时？"
	message={removingTeam ? `「${removingTeam.team.title}」不会再自动运行；协作本身和以前跑出的结果都还在。` : ''}
	on:confirm={removeTeam}
	on:cancel={() => (removingTeam = null)}
/>

<div class="sch space-y-4" data-halo-schedules>
	<!-- What runs next leads the page: the only halo ring here. -->
	<section class="sch-hero" data-schedule-next-up>
		<div class="sch-hero-orbit" aria-hidden="true">
			<svg viewBox="0 0 64 64" class="sch-ring">
				{#each Array(12) as _, i}
					<line
						class="sch-tick"
						x1="32"
						y1="2.5"
						x2="32"
						y2={i % 3 === 0 ? 6.5 : 5}
						transform="rotate({i * 30} 32 32)"
					/>
				{/each}
				<circle class="sch-ring-track" cx="32" cy="32" r="26" />
				{#if upcoming}
					<circle
						class="sch-ring-fill"
						cx="32"
						cy="32"
						r="26"
						stroke-dasharray={RING}
						stroke-dashoffset={ringOffset(cycleProgress(upcoming, now))}
					/>
				{/if}
			</svg>
			<span class="sch-hero-core"></span>
		</div>
		<div class="min-w-0 flex-1">
			<div class="sch-eyebrow">下一次运行</div>
			{#if upcoming}
				<div class="sch-countdown" data-schedule-countdown>
					{#if countdown.length}
						{#each countdown as [value, unit]}
							<span class="sch-countdown-value">{value}</span><span class="sch-countdown-unit"
								>{unit}</span
							>
						{/each}
					{:else}
						<span class="sch-countdown-value">即将运行</span>
					{/if}
				</div>
				<div class="mt-1 truncate text-sm text-gray-700 dark:text-gray-200" title={upcoming.name}>
					{upcoming.name}
				</div>
				<div class="text-xs tabular-nums text-gray-500 dark:text-gray-400">
					{whenText(upcoming.next_run_at, now)}
				</div>
			{:else}
				<div class="sch-countdown"><span class="sch-countdown-value">—</span></div>
				<div class="mt-1 text-sm text-gray-500 dark:text-gray-400">{loadError || teamSourceError ? '定时任务未能全部读取' : jobs === null || ($config?.features?.enable_agent_teams && !teamSourceLoaded) ? '正在读取定时任务…' : '没有在排队的任务'}</div>
			{/if}
		</div>
		<div class="sch-hero-side">
			<dl class="sch-stats">
				{#each stats as item}
					<div>
						<dt>{item.label}</dt>
						<dd class={item.alert && item.value ? 'text-red-600 dark:text-red-400' : ''}>
							{jobs === null ? '·' : item.value}
						</dd>
					</div>
				{/each}
			</dl>
			{#if isAdmin}
				<button
					type="button"
					class="workspace-primary-button"
					on:click={startNew}
					disabled={!!draft}
					data-schedule-new
				>
					<Plus class="size-4" strokeWidth={2.25} />
					<span>新建</span>
				</button>
			{/if}
		</div>
	</section>

	{#if $playOn && $user?.id && jobs && jobs.length > 0}
		{#await import('$lib/components/orbit/CronFleetBar.svelte') then { default: CronFleetBar }}
			<CronFleetBar {jobs} owner={$user.id} onHandoff={triageFleet} onChanged={load} />
		{:catch}<!-- optional play layer -->{/await}
	{/if}

	{#if draft}
		<form class="sch-panel sch-form" on:submit|preventDefault={save} data-schedule-form>
			<fieldset class="contents" disabled={saving}>
			<div class="flex items-center justify-between gap-3">
				<div class="text-[15px] font-semibold text-gray-900 dark:text-gray-100">
					{draft.id ? '修改定时任务' : '新建定时任务'}
				</div>
				<button
					type="button"
					class="halo-icon-btn"
					aria-label="取消"
					title="取消"
					on:click={() => (draft = null)}
				>
					<X class="size-4" strokeWidth={2} />
				</button>
			</div>
			<div class="sch-grid grid gap-5">
				<div class="space-y-3">
					<label class="block space-y-1.5">
						<span class="sch-label">名称</span>
						<input
							class="halo-input w-full"
							bind:value={draft.name}
							maxlength="200"
							placeholder="例如：每天早上的新闻汇总"
							data-schedule-name
						/>
					</label>
					{#if draft.script}
						<div class="sch-note">
							运行脚本 <code class="font-mono">{draft.script}</code>，不经过模型；这里只改名称、时间、次数和发送位置。
						</div>
					{:else}
						<label class="block space-y-1.5">
							<span class="sch-label">到时候让 Hermes 做什么</span>
							<textarea
								class="halo-input min-h-28 w-full"
								bind:value={draft.prompt}
								maxlength="5000"
								placeholder="例如：搜一下今天 AI 领域的重要新闻，挑 5 条，每条一句话总结并附链接"
								data-schedule-prompt
							/>
						</label>
						<div class="space-y-1.5" data-schedule-skills>
							<span class="sch-label">挂载技能（可选）</span>
							{#if skillError}
								<!-- the gateway could not list its skills: names typed by hand still work -->
								<div class="sch-skill-manual">
									<input
										class="halo-input min-w-0 flex-1"
										bind:value={manualSkills}
										aria-label="手动输入技能"
										placeholder="没能读取技能列表，手动输入名称，多个用逗号分隔"
										on:keydown={(event) => {
											if (event.key === 'Enter') {
												event.preventDefault();
												addManualSkills();
											}
										}}
									/>
									<button
										type="button"
										class="sch-action is-primary sch-skill-add"
										disabled={!manualSkills.trim()}
										on:click={addManualSkills}
									>
										<Plus class="size-3.5" strokeWidth={2.25} />
										<span>添加</span>
									</button>
								</div>
							{:else}
								<HaloSelect
									bind:value={skillPick}
									options={skillOptions}
									placeholder={skillPlaceholder}
									disabled={!installedSkills?.length}
									searchEnabled={(installedSkills?.length ?? 0) > 8}
									searchPlaceholder="搜索技能"
									noResultsText="没有匹配的技能"
									className="h-11 w-full"
									contentAlign="start"
									on:change={(e) => pickSkill(e.detail.value)}
								/>
							{/if}
							{#if draft.skills.length}
								<ul class="sch-chips" aria-label="已挂载的技能">
									{#each draft.skills as name (name)}
										<li class="sch-chip" data-schedule-skill={name}>
											<span class="sch-chip-text" title={name}>{name}</span>
											<button
												type="button"
												class="sch-chip-x"
												aria-label={`移除技能 ${name}`}
												title="移除"
												on:click={() => removeSkill(name)}
											>
												<X class="size-3" strokeWidth={2.5} />
											</button>
										</li>
									{/each}
								</ul>
							{/if}
						</div>
					{/if}
				</div>
				<div class="space-y-3">
					<div class="space-y-1.5">
						<span class="sch-label">时间</span>
						<div class="sch-segments" role="group" aria-label="频率" data-schedule-frequency>
							{#each FREQUENCIES as f}
								<button
									type="button"
									aria-pressed={draft.form.frequency === f.value}
									data-value={f.value}
									on:click={() => setFrequency(f.value)}>{f.label}</button
								>
							{/each}
						</div>
						<div class="flex flex-wrap items-center gap-2 pt-1">
							{#if draft.form.frequency === 'weekly'}
								<div class="sch-segments" role="group" aria-label="星期" data-schedule-weekday>
									{#each WEEKDAY_OPTIONS as label, i}
										<button
											type="button"
											aria-pressed={draft.form.weekday === i}
											data-value={i}
											on:click={() => draft && (draft.form.weekday = i)}>{label}</button
										>
									{/each}
								</div>
							{:else if draft.form.frequency === 'monthly'}
								<input
									class="halo-input w-20"
									type="number"
									min="1"
									max="28"
									bind:value={draft.form.day}
									aria-label="几号"
								/>
								<span class="text-sm text-gray-500">日</span>
							{/if}
							{#if ['daily', 'weekdays', 'weekly', 'monthly'].includes(draft.form.frequency)}
								<input
									class="halo-input !w-36 tabular-nums"
									type="time"
									bind:value={draft.form.time}
									aria-label="几点"
									data-schedule-time
								/>
							{:else if draft.form.frequency === 'every'}
								<input
									class="halo-input w-20"
									type="number"
									min="1"
									bind:value={draft.form.every}
									aria-label="间隔"
									data-schedule-every
								/>
								<div class="sch-segments" role="group" aria-label="单位">
									{#each UNIT_OPTIONS as u}
										<button
											type="button"
											aria-pressed={draft.form.unit === u.value}
											on:click={() => draft && (draft.form.unit = u.value)}>{u.label}</button
										>
									{/each}
								</div>
							{:else if draft.form.frequency === 'once'}
								<input
									class="halo-input w-auto"
									type="datetime-local"
									bind:value={draft.form.at}
									aria-label="运行时间"
									data-schedule-at
								/>
							{:else if draft.form.frequency === 'custom'}
								<input
									class="halo-input min-w-0 flex-1 font-mono"
									bind:value={draft.form.custom}
									placeholder="0 9 * * 1-5 · every 2h · every monday 9am"
									aria-label="时间表达式"
									data-schedule-custom
								/>
							{/if}
						</div>
						<div
							class="sch-preview {built && 'error' in built ? 'is-error' : ''}"
							data-schedule-preview
						>
							{#if built && 'error' in built}
								{built.error}
							{:else if preview}
								将会：{preview}
							{:else if draft.form.frequency === 'custom'}
								cron 表达式（分 时 日 月 周）、every 30m / every 2h、every monday 9am 都可以
							{/if}
						</div>
					</div>
					<div class="sch-pair">
						<label class="block min-w-0 space-y-1.5">
							<span class="sch-label">最多运行次数</span>
							<span class="sch-count">
								<input
									class="halo-input w-full tabular-nums"
									type="number"
									min="1"
									max="10000"
									step="1"
									placeholder={draft.form.frequency === 'once' ? '只运行一次' : '不限'}
									disabled={draft.form.frequency === 'once'}
									bind:value={draft.repeat}
									on:input={() => (repeatCleared = false)}
									data-schedule-repeat
								/>
								<span class="sch-count-unit" aria-hidden="true">次</span>
							</span>
						</label>
						<div class="min-w-0 space-y-1.5" data-schedule-deliver>
							<span class="sch-label">结果</span>
							<HaloSelect
								value={draft.deliver}
								options={deliverOptions}
								className="h-11 w-full"
								contentAlign="start"
								on:change={(e) => draft && (draft.deliver = e.detail.value)}
							/>
							{#if /^(?:telegram:-?\d+(?::\d+)?|(?:qqbot|qq):[A-Za-z0-9_:-]+)$/.test(draft.deliver)}
								{#key draft.deliver}
									<details class="text-xs text-gray-500 dark:text-gray-400">
										<summary class="cursor-pointer">核对已选收件地址</summary>
										<code class="break-all">{draft.deliver}</code>
									</details>
								{/key}
							{/if}
						</div>
					</div>
					{#if repeatCleared}
						<div class="sch-field-note" role="status" data-schedule-repeat-note>
							改成了周期任务，次数已清空：不限次数，一直按计划运行。要限制就在上面填个数。
						</div>
					{/if}
				</div>
			</div>
			{#if editConflict}
				<div class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] px-3 py-2 text-xs text-amber-900 dark:text-amber-100" role="alert" data-schedule-edit-conflict>
					<span>「{editConflict.fields}」刚在别处改过。这次没有保存，草稿还在。</span>
					<button class="halo-btn-secondary" type="button" on:click={() => editConflict && startEdit(editConflict.latest)}>
						放弃草稿，载入最新定时
					</button>
				</div>
			{/if}
			<div class="flex justify-end gap-2 border-t border-[var(--surface-border)] pt-3">
				<button type="button" class="halo-btn-secondary" on:click={() => (draft = null)}>取消</button>
				<button type="submit" class="halo-btn-primary" disabled={saving} data-schedule-save>
					{saving ? '保存中…' : draft.id ? '保存' : '创建'}
				</button>
			</div>
			</fieldset>
		</form>
	{/if}

	{#if !isAdmin}
		<!-- members: only their own 协作定时 below -->
	{:else if jobs === null}
		<div class="flex justify-center py-10"><Spinner className="size-5" /></div>
	{:else}
		{#if estop?.engaged}
			<div
				class="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] px-4 py-3 text-sm text-amber-800 dark:text-amber-200"
				role="status"
				data-schedule-estop
			>
				<span class="min-w-0 flex-1 basis-56">
					<span class="font-medium">{describeEstop(estop)}</span>：到点的任务和「立即运行」都先等着，恢复后错过的场次合并补跑一次；正在跑的不受影响。
				</span>
				<a class="sch-action" href="/settings/haloclaw">去恢复</a>
			</div>
		{/if}
		{#if loadError}
			<div
				class="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700 dark:bg-red-950/30 dark:text-red-300"
				data-schedule-error
			>
				没能读取定时任务：{loadError}
			</div>
		{/if}
		{#if !active.length && !loadError}
			<div class="sch-panel px-5 py-10 text-center" data-schedule-empty>
				<p class="text-sm text-gray-500 dark:text-gray-400">
					还没有 Hermes 定时任务。点「新建」，或在 Telegram / 对话里对 Hermes 说「每天早上 8 点给我…」。
				</p>
			</div>
		{/if}
		<div class="sch-grid grid gap-3">
			{#each [...active, ...(showEnded ? ended : [])] as job (job.id)}
				{@const outcome = scheduleOutcomes(job)}
				{@const failed = outcome.execution === 'failed' || outcome.delivery === 'failed'}
				{@const state = isRunning(job) ? 'running' : isPaused(job) ? 'paused' : job.state}
				{@const dial = dialText(scheduleText(job.schedule, job.schedule_display ?? ''))}
				{@const progress = isEnded(job) || isPaused(job) ? null : cycleProgress(job, now)}
				<article
					class="sch-panel sch-card min-w-0"
					class:is-ended={isEnded(job)}
					class:is-failed={failed}
					data-schedule-job={job.id}
					data-schedule-state={state}
				>
					<div class="flex items-start gap-4">
						<div class="sch-dial" aria-hidden="true">
							<svg viewBox="0 0 64 64" class="sch-ring">
								<circle class="sch-ring-track" cx="32" cy="32" r="26" />
								{#if state === 'running'}
									<circle
										class="sch-ring-fill sch-ring-spin"
										cx="32"
										cy="32"
										r="26"
										stroke-dasharray="{RING * 0.28} {RING}"
									/>
								{:else if progress !== null}
									<circle
										class="sch-ring-fill"
										cx="32"
										cy="32"
										r="26"
										stroke-dasharray={RING}
										stroke-dashoffset={ringOffset(progress)}
									/>
								{/if}
							</svg>
							<div class="sch-dial-text">
								<span class="sch-dial-main">{dial.main}</span>
								<span class="sch-dial-sub">{dial.sub}</span>
							</div>
						</div>
						<div class="min-w-0 flex-1">
							<div class="flex items-start gap-2">
								<div class="line-clamp-2 min-w-0 flex-1 font-semibold text-gray-900 dark:text-gray-100">
									{job.name}
								</div>
								<span class="sch-state" data-tone={state}>
									<span class="sch-state-dot"></span>
									{isRunning(job) ? '运行中' : isPaused(job) ? '已暂停' : isEnded(job) ? '已结束' : '等待中'}
								</span>
							</div>
							<div class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
								{scheduleText(job.schedule, job.schedule_display ?? '')}
								{#if job.no_agent && job.script}
									· 脚本 <code class="font-mono">{job.script}</code>
								{/if}
							</div>
							{#if !job.no_agent && job.prompt}
								<p class="mt-1.5 line-clamp-2 text-sm text-gray-600 dark:text-gray-300" title={job.prompt}>
									{job.prompt}
								</p>
							{/if}
						</div>
					</div>

					{#if $playOn && $user?.id && state === 'running'}
						<div class="mt-3">
							{#await import('$lib/components/orbit/WorkScene.svelte') then { default: WorkScene }}
								<WorkScene
									module="cron"
									seed={`${job.id}:${job.latest_execution?.started_at ?? job.last_run_at ?? ''}`}
									label={`${job.name} 在跑`}
									who={{ model: job.no_agent ? 'halo' : (job.model ?? 'hermes'), name: job.no_agent ? '脚本' : 'Hermes' }}
									say={`在跑「${job.name}」`}
								/>
							{:catch}<!-- an old page after an update -->{/await}
						</div>
					{/if}
					<dl class="sch-meta">
						{#if job.next_run_at && !isEnded(job) && !isPaused(job)}
							<div>
								<dt>下次</dt>
								<dd class="tabular-nums" data-schedule-next>{whenText(job.next_run_at, now)}</dd>
							</div>
						{/if}
						<div>
							<dt>上次</dt>
							<dd class="tabular-nums">
								{#if outcome.lastAt}
									{whenText(outcome.lastAt, now)}
									{#if job.repeat?.completed && !job.repeat.times}
										<span class="text-gray-400"> · 共 {job.repeat.completed} 次</span>
									{/if}
								{:else}
									<span class="text-gray-400">{outcome.hasHistory ? '时间未报告' : '还没运行过'}</span>
								{/if}
							</dd>
						</div>
						{#if job.repeat?.times}
							{@const done = Math.min(job.repeat.completed ?? 0, job.repeat.times)}
							<div data-schedule-quota>
								<dt>次数</dt>
								<dd class="tabular-nums">
									已运行 {job.repeat.completed ?? 0} / {job.repeat.times} 次
									<span class="sch-quota" aria-hidden="true">
										<span style="width: {(done / job.repeat.times) * 100}%"></span>
									</span>
								</dd>
							</div>
						{/if}
						{#if job.model}
							<div>
								<dt>模型</dt>
								<dd class="sch-mono truncate" title={job.model}>{job.model}</dd>
							</div>
						{/if}
						{#if job.skills?.length}
							<div class="is-wide">
								<dt>技能</dt>
								<dd class="sch-tags" data-schedule-skill-tags>
									{#each job.skills.slice(0, 4) as skill}
										<span class="sch-tag" title={skill}>{skill}</span>
									{/each}
									{#if job.skills.length > 4}
										<span class="sch-tag is-more" title={job.skills.slice(4).join('、')}
											>+{job.skills.length - 4}</span
										>
									{/if}
								</dd>
							</div>
						{/if}
						{#if outcome.hasHistory}
							<div data-schedule-execution>
								<dt>上次执行</dt>
								<dd class:text-red-600={outcome.execution === 'failed'}>
									{outcome.executionLabel}
									{#if outcome.execution === 'failed' && (job.failure_streak ?? 0) > 1}
										· 连续失败 {job.failure_streak} 次
									{/if}
								</dd>
							</div>
							<div data-schedule-delivery>
								<dt>上次投递</dt>
								<dd class:text-red-600={outcome.delivery === 'failed'}>{outcome.deliveryLabel}</dd>
							</div>
						{/if}
						{#if outcome.execution === 'failed' && outcome.executionError}
							<div class="is-wide">
								<dt>执行错误</dt>
								<dd class="line-clamp-2 text-red-600 dark:text-red-400" title={outcome.executionError}>{outcome.executionError}</dd>
							</div>
						{/if}
						{#if outcome.deliveryError}
							<div class="is-wide">
								<dt>投递错误</dt>
								<dd class="line-clamp-2 text-red-600 dark:text-red-400" title={outcome.deliveryError}>{outcome.deliveryError}</dd>
							</div>
						{/if}
						{#if isPaused(job) && job.paused_reason}
							<div class="is-wide">
								<dt>暂停</dt>
								<dd>{job.paused_reason}</dd>
							</div>
						{/if}
						<div>
							<dt>结果去向</dt>
							<dd>{deliverText(job.deliver)}</dd>
						</div>
					</dl>

					{#if outcome.delivery === 'failed'}
						<p class="text-xs text-gray-600 dark:text-gray-400">可以先查看已保存结果。重新执行会再做一次任务，不是补发。</p>
					{/if}
					<div class="sch-actions">
						{#if !isEnded(job)}
							<button
								type="button"
								class="sch-action"
								class:is-primary={outcome.delivery !== 'failed'}
								disabled={!!busy[job.id] || isRunning(job)}
								title={outcome.delivery === 'failed' ? '重新执行任务，不是补发已有结果' : undefined}
								on:click={() => act(job, 'run')}
								data-schedule-run
							>
								<Play class="size-3.5" strokeWidth={2.25} />
								<span>{busy[job.id] === 'run' ? '启动中…' : outcome.delivery === 'failed' ? '重新执行' : '立即运行'}</span>
							</button>
							<button
								type="button"
								class="sch-action"
								disabled={!!busy[job.id]}
								on:click={() => act(job, isPaused(job) ? 'resume' : 'pause')}
								data-schedule-toggle
							>
								<svelte:component this={isPaused(job) ? Play : Pause} class="size-3.5" strokeWidth={2.25} />
								<span>{isPaused(job) ? '恢复' : '暂停'}</span>
							</button>
							<button type="button" class="sch-action" disabled={!!draft} on:click={() => startEdit(job)} data-schedule-edit>
								<Pencil class="size-3.5" strokeWidth={2.25} />
								<span>修改</span>
							</button>
						{/if}
						<button
							type="button"
							class="sch-action"
							class:is-primary={outcome.delivery === 'failed'}
							aria-expanded={!!open[job.id]}
							on:click={() => toggleOutputs(job)}
							data-schedule-outputs
						>
							<FileText class="size-3.5" strokeWidth={2.25} />
							<span>{open[job.id] ? '收起产出' : outcome.delivery === 'failed' ? '查看已保存结果' : '最近产出'}</span>
						</button>
						<button
							type="button"
							class="sch-action is-danger ml-auto"
							aria-label="删除"
							title="删除"
							on:click={() => {
								if (!jobOwner(job)) return;
								deleting = job;
								showDelete = true;
							}}
							data-schedule-delete
						>
							<Trash2 class="size-3.5" strokeWidth={2.25} />
						</button>
					</div>

					{#if open[job.id]}
						{@const out = outputs[job.id]}
						<div class="sch-outputs" data-schedule-output-list>
							<div class="sch-outputs-head">
								<span class="sch-outputs-title">最近产出</span>
								{#if Array.isArray(out) && out.length}
									<span class="sch-tag is-muted">{out.length} 份</span>
								{/if}
								<button
									type="button"
									class="sch-action is-icon ml-auto"
									aria-label="刷新产出"
									title="刷新产出"
									disabled={out === 'loading'}
									on:click={() => jobOwner(job) && refreshOutputs(job.id)}
									data-schedule-outputs-refresh
								>
									<RefreshCw class="size-3.5" strokeWidth={2.25} />
								</button>
							</div>
							{#if out === 'loading'}
								<div class="flex justify-center py-3"><Spinner className="size-4" /></div>
							{:else if typeof out === 'string'}
								<div class="text-xs text-red-600 dark:text-red-400">没能读取：{out}</div>
							{:else if out && out.length}
								{#each out as item, i (item.name)}
									<details class="sch-output" open={i === 0}>
										<summary class="sch-output-sum">
											<ChevronRight class="sch-output-chevron size-3.5" strokeWidth={2.25} />
											<span class="tabular-nums">{outputTime(item.name)}</span>
											{#if item.truncated}
												<span class="sch-tag is-muted">截断预览 · 非全文</span>
											{/if}
										</summary>
										<div class="sch-output-body">
											<ReportMarkdown id="schedule-{job.id}-{i}" content={item.content} />
										</div>
										<div class="sch-output-foot">
											{#if i===0 && outcome.execution==='ok' && outcome.delivery==='failed' && !item.truncated && job.last_run_at}
												<button type="button" class="sch-action" on:click={()=>resend(job,item)} disabled={!!sending||confirmed.has(job.id+item.name)}>
													{confirmed.has(job.id+item.name)?'已补发':sending===job.id+item.name?'补发中…':'仅补发回答'}
												</button>
											{/if}
											<button
												type="button"
												class="sch-action is-primary"
												title="新开一个 Hermes 对话，输入框里引用这份产出，补一句问题再发"
												on:click={() => chatAbout(job, item)}
												data-schedule-output-chat
											>
												<MessageCircle class="size-3.5" strokeWidth={2.25} />
												接着聊
											</button>
										</div>
									</details>
								{/each}
							{:else}
								<div class="py-2 text-xs text-gray-500">还没有保存的产出</div>
							{/if}
							<ScheduleRuns
								jobId={job.id}
								token={jobOwner(job)?.token ?? null}
								stamp={`${job.last_run_at ?? ''}|${job.latest_execution?.finished_at ?? ''}|${job.latest_execution?.status ?? ''}`}
							/>
						</div>
					{/if}
				</article>
			{/each}
		</div>
		{#if ended.length}
			<button
				type="button"
				class="text-xs text-gray-500 hover:text-gray-800 dark:text-gray-400 dark:hover:text-gray-200"
				on:click={() => (showEnded = !showEnded)}
				data-schedule-show-ended
			>
				{showEnded ? '隐藏已结束的' : `显示已结束的 ${ended.length} 个`}
			</button>
		{/if}
	{/if}

	{#if teamSourceError}
		<div
			class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-amber-500/20 bg-amber-500/[0.07] px-4 py-3 text-sm text-amber-800 dark:text-amber-200"
			role="status"
			data-team-source-error
		>
			<span class="min-w-0 flex-1 basis-56">
				协作定时未能读取：{teamSourceError}。{teamLastRead
					? `显示上次读取（${scheduleWhen(teamLastRead / 1000)}）的结果。`
					: '尚无已确认的数据。'}
			</span>
			<button type="button" class="sch-action" on:click={loadTeamSchedules}>重试协作定时</button>
		</div>
	{/if}
	{#if teamSchedules.length}
		<section class="space-y-3" data-team-schedules>
			<div class="sch-eyebrow">协作定时</div>
			<div class="sch-grid grid gap-3">
				{#each teamSchedules as item (item.team_id)}
					{@const state = item.enabled ? 'scheduled' : 'paused'}
					{@const manual = manualRuns[item.team_id]}
					<article class="sch-panel sch-card min-w-0" class:is-failed={item.occurrences?.length ? item.occurrences[0].outcome === 'failed' : !!item.last_error} data-team-schedule={item.team_id}>
						<div class="flex items-start gap-2">
							<a
								href="/teams/{item.team_id}"
								class="line-clamp-2 min-w-0 flex-1 font-semibold text-gray-900 hover:underline dark:text-gray-100"
								title={item.team.goal}>{item.team.title}</a
							>
							<span class="sch-state" data-tone={state}>
								<span class="sch-state-dot"></span>
								{item.enabled ? '等待中' : '已暂停'}
							</span>
						</div>
						<div class="mt-0.5 text-xs text-gray-500 dark:text-gray-400">
							{item.label} · 到时再来一次（同样的目标和成员，直接开始）
						</div>
						<dl class="sch-meta">
							{#if item.enabled && item.next_run_at}
								<div>
									<dt>下次</dt>
									<dd class="tabular-nums">{scheduleWhen(item.next_run_at)}</dd>
								</div>
							{/if}
							<div>
								<dt>上次</dt>
								<dd class="tabular-nums">
									{#if item.occurrences?.length}
										{@const latest = item.occurrences[0]}
										{scheduleWhen(latest.due_at)} · {occurrenceLabels[latest.outcome] ?? '待核实'}
										{#if latest.team_id}
											· <a class="hover:underline" href="/teams/{encodeURIComponent(latest.team_id)}">查看本次协作</a>
										{/if}
									{:else if item.last_run_at}
										{scheduleWhen(item.last_run_at)}
										{#if item.last_team}
											· <a class="hover:underline" href="/teams/{item.last_team.id}">{teamRunState(item.last_team)}</a>
										{/if}
									{:else}
										<span class="text-gray-400">还没运行过</span>
									{/if}
								</dd>
							</div>
							{#if manual}
								<div class="is-wide" data-team-manual-receipt>
									<dt>本次手动运行</dt>
									<dd role="status">返回时：{teamRunState(manual)} · <a class="underline" href="/teams/{encodeURIComponent(manual.id)}">查看本次协作</a></dd>
								</div>
							{/if}
							{#if item.last_error}
								<div class="is-wide">
									<dt>提示</dt>
									<dd class="line-clamp-2 text-red-600 dark:text-red-400" title={item.last_error}>{item.last_error}</dd>
								</div>
							{/if}
						</dl>
						<details class="sch-output mt-2" data-team-schedule-history>
							<summary class="sch-output-sum">
								<ChevronRight class="sch-output-chevron size-3.5" strokeWidth={2.25} />
								<span>最近自动执行记录</span>
							</summary>
							<div class="sch-output-body text-xs text-gray-600 dark:text-gray-300">
								{#if item.occurrences === undefined}
									<p>当前服务未提供每次执行的记录。</p>
								{:else if !item.occurrences.length}
									<p>暂无自动触发记录。手动运行不计入，旧记录不补写。</p>
								{:else}
									<ul class="space-y-1.5">
										{#each item.occurrences as occurrence (occurrence.due_at)}
											<li>
												<span class="tabular-nums">{scheduleWhen(occurrence.due_at)}</span> · {occurrenceLabels[
													occurrence.outcome
												] ?? '待核实'}
												{#if occurrence.team_id}
													· <a
														class="hover:underline"
														href="/teams/{encodeURIComponent(occurrence.team_id)}">查看本次协作</a
													>
												{/if}
												{#if occurrence.detail || occurrence.outcome === 'unknown'}
													<div class="text-gray-500 dark:text-gray-400">
														{occurrence.detail ||
															'已领取，但尚无明确启动结果；不会自动重试本次。'}
													</div>
												{/if}
											</li>
										{/each}
									</ul>
								{/if}
							</div>
						</details>
						<div class="sch-actions">
							<button
								type="button"
								class="sch-action is-primary"
								disabled={!!teamBusy[item.team_id]}
								on:click={() => runTeamNow(item)}
								data-team-schedule-run
							>
								<Play class="size-3.5" strokeWidth={2.25} />
								<span>{teamBusy[item.team_id] === 'run' ? '启动中…' : '立即运行'}</span>
							</button>
							<button
								type="button"
								class="sch-action"
								disabled={!!teamBusy[item.team_id]}
								on:click={() => toggleTeam(item)}
								data-team-schedule-toggle
							>
								<svelte:component this={item.enabled ? Pause : Play} class="size-3.5" strokeWidth={2.25} />
								<span>{item.enabled ? '暂停' : '恢复'}</span>
							</button>
							<a class="sch-action" href="/teams/{item.team_id}?schedule=1" data-team-schedule-edit>
								<Pencil class="size-3.5" strokeWidth={2.25} />
								<span>修改</span>
							</a>
							<button
								type="button"
								class="sch-action is-danger ml-auto"
								aria-label="取消定时"
								title="取消定时"
								on:click={() => {
									if (!checkedOwner() || !teamSchedules.includes(item)) return;
									removingTeam = item;
									showRemoveTeam = true;
								}}
								data-team-schedule-remove
							>
								<Trash2 class="size-3.5" strokeWidth={2.25} />
							</button>
						</div>
					</article>
				{/each}
			</div>
		</section>
	{:else if $config?.features?.enable_agent_teams && jobs !== null}
		<p class="{isAdmin ? 'text-xs text-gray-500' : 'sch-panel px-5 py-10 text-center text-sm text-gray-500 dark:text-gray-400'}" data-team-schedules-hint>
			{isAdmin ? '' : '你还没有定时任务。'}协作台的协作也能定时：打开一个协作，点右上角「再来一次」→ 定时。
		</p>
	{:else if !isAdmin && jobs !== null}
		<p class="sch-panel px-5 py-10 text-center text-sm text-gray-500 dark:text-gray-400" data-team-schedules-hint>
			定时任务目前只能由管理员设置。需要的话请找管理员帮你加一个。
		</p>
	{/if}
</div>

<style>
	/* Halo look: ink surfaces, one accent (ion blue; the sci-fi layer's cyan when it is on) for
	   what is moving, red only for a failure. The hero's ring is the page's one halo. */
	.sch {
		--sch-accent: var(--halo-ion);
		--sch-ink: var(--color-gray-900);
		--sch-muted: var(--color-gray-500);
		--sch-track: oklch(0.3 0.02 268 / 0.1);
	}
	:global(.dark) .sch {
		--sch-ink: var(--color-gray-100);
		--sch-muted: var(--color-gray-400);
		--sch-track: oklch(1 0 0 / 0.08);
	}
	:global(html.halo-scifi) .sch {
		--sch-accent: var(--scifi-cyan);
	}

	.sch-panel {
		position: relative;
		border-radius: 1rem;
		border: 1px solid var(--surface-border);
		background: color-mix(in oklab, var(--surface-overlay) 78%, transparent);
		box-shadow: 0 1px 2px oklch(0.2 0.02 268 / 0.04);
		backdrop-filter: blur(10px);
		transition:
			border-color 0.2s,
			box-shadow 0.2s;
	}
	:global(.dark) .sch-panel {
		background: oklch(0.2 0.015 268 / 0.55);
		box-shadow: inset 0 1px 0 oklch(1 0 0 / 0.04);
	}

	/* ---- next up ---- */
	.sch-hero {
		position: relative;
		display: flex;
		align-items: center;
		gap: 1.25rem;
		overflow: hidden;
		padding: 1.25rem 1.5rem;
		border-radius: 1.25rem;
		border: 1px solid var(--surface-border);
		background:
			radial-gradient(120% 140% at 0% 50%, color-mix(in oklab, var(--sch-accent) 10%, transparent), transparent 55%),
			color-mix(in oklab, var(--surface-overlay) 82%, transparent);
		backdrop-filter: blur(12px);
	}
	:global(.dark) .sch-hero {
		background:
			radial-gradient(120% 160% at 0% 50%, color-mix(in oklab, var(--sch-accent) 16%, transparent), transparent 55%),
			oklch(0.19 0.016 268 / 0.6);
	}
	/* a hairline of light along the top edge */
	.sch-hero::before {
		content: '';
		position: absolute;
		inset: 0 10% auto;
		height: 1px;
		background: linear-gradient(90deg, transparent, color-mix(in oklab, var(--sch-accent) 60%, transparent), transparent);
	}
	.sch-hero-orbit {
		position: relative;
		width: 5.5rem;
		height: 5.5rem;
		flex-shrink: 0;
	}
	.sch-hero-orbit .sch-ring {
		width: 100%;
		height: 100%;
	}
	.sch-hero-orbit::after {
		/* slow halo around the dial */
		content: '';
		position: absolute;
		inset: -6px;
		border-radius: 9999px;
		background: conic-gradient(from var(--halo-angle, 0deg), transparent 0 70%, color-mix(in oklab, var(--sch-accent) 45%, transparent) 88%, transparent);
		mask: radial-gradient(circle, transparent 62%, #000 64%, #000 70%, transparent 72%);
		animation: sch-orbit 9s linear infinite;
		opacity: 0.8;
	}
	.sch-hero-core {
		position: absolute;
		inset: 36%;
		border-radius: 9999px;
		background: radial-gradient(circle, color-mix(in oklab, var(--sch-accent) 70%, white), var(--sch-accent) 45%, transparent 72%);
		box-shadow: 0 0 18px color-mix(in oklab, var(--sch-accent) 55%, transparent);
		animation: sch-breathe 3.2s ease-in-out infinite;
	}
	.sch-eyebrow {
		font-size: 0.6875rem;
		font-weight: 600;
		letter-spacing: 0.18em;
		color: var(--sch-accent);
	}
	.sch-countdown {
		display: flex;
		align-items: baseline;
		gap: 0.25rem;
		margin-top: 0.125rem;
		color: var(--sch-ink);
		font-variant-numeric: tabular-nums;
	}
	.sch-countdown-value {
		font-family: var(--font-display, inherit);
		font-size: 2.125rem;
		line-height: 1.05;
		font-weight: 600;
		letter-spacing: -0.02em;
	}
	.sch-countdown-unit {
		margin-right: 0.5rem;
		font-size: 0.875rem;
		color: var(--sch-muted);
	}
	.sch-hero-side {
		display: flex;
		flex-direction: column;
		align-items: flex-end;
		gap: 0.875rem;
	}
	.sch-stats {
		display: flex;
		gap: 1.25rem;
	}
	.sch-stats > div {
		text-align: right;
	}
	.sch-stats dt {
		font-size: 0.6875rem;
		color: var(--sch-muted);
	}
	.sch-stats dd {
		font-size: 1.125rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		color: var(--sch-ink);
	}

	/* ---- the dials ---- */
	.sch-ring {
		transform: rotate(-90deg);
		overflow: visible;
	}
	.sch-tick {
		stroke: var(--sch-muted);
		stroke-width: 1;
		opacity: 0.45;
	}
	.sch-ring-track {
		fill: none;
		stroke: var(--sch-track);
		stroke-width: 2.5;
	}
	.sch-ring-fill {
		fill: none;
		stroke: var(--sch-accent);
		stroke-width: 2.5;
		stroke-linecap: round;
		transition: stroke-dashoffset 1s linear;
		filter: drop-shadow(0 0 3px color-mix(in oklab, var(--sch-accent) 50%, transparent));
	}
	.sch-ring-spin {
		transform-origin: 32px 32px;
		animation: sch-orbit 1.4s linear infinite;
	}
	.sch-dial {
		position: relative;
		width: 4.25rem;
		height: 4.25rem;
		flex-shrink: 0;
	}
	.sch-dial .sch-ring {
		width: 100%;
		height: 100%;
	}
	.sch-dial-text {
		position: absolute;
		inset: 0;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		line-height: 1.1;
	}
	.sch-dial-main {
		font-family: var(--font-display, inherit);
		font-size: 0.9375rem;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		color: var(--sch-ink);
	}
	.sch-dial-sub {
		max-width: 3.4rem;
		overflow: hidden;
		white-space: nowrap;
		text-overflow: ellipsis;
		font-size: 0.625rem;
		color: var(--sch-muted);
	}

	/* ---- cards ---- */
	.sch-card {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		padding: 1rem 1.125rem 0.75rem;
	}
	.sch-card:hover {
		border-color: var(--surface-border-strong);
		box-shadow: 0 6px 24px -12px oklch(0.2 0.02 268 / 0.18);
	}
	:global(.dark) .sch-card:hover {
		box-shadow: 0 8px 28px -14px color-mix(in oklab, var(--sch-accent) 35%, transparent);
	}
	.sch-card[data-schedule-state='running'] {
		border-color: color-mix(in oklab, var(--sch-accent) 45%, var(--surface-border));
	}
	.sch-card.is-failed .sch-ring-fill {
		stroke: var(--color-red-500, #ef4444);
		filter: none;
	}
	.sch-card.is-ended {
		opacity: 0.65;
	}
	.sch-state {
		display: inline-flex;
		flex-shrink: 0;
		align-items: center;
		gap: 0.375rem;
		padding: 0.125rem 0.5rem;
		border-radius: 9999px;
		border: 1px solid var(--surface-border);
		font-size: 0.6875rem;
		color: var(--sch-muted);
	}
	.sch-state-dot {
		width: 0.375rem;
		height: 0.375rem;
		border-radius: 9999px;
		background: currentColor;
	}
	.sch-state[data-tone='scheduled'] {
		color: var(--sch-ink);
	}
	.sch-state[data-tone='running'] {
		color: var(--sch-accent);
		border-color: color-mix(in oklab, var(--sch-accent) 40%, transparent);
	}
	.sch-state[data-tone='running'] .sch-state-dot {
		box-shadow: 0 0 0 0 currentColor;
		animation: sch-ping 1.6s ease-out infinite;
	}
	.sch-state[data-tone='paused'] .sch-state-dot {
		background: transparent;
		box-shadow: inset 0 0 0 1.5px currentColor;
	}
	.sch-meta {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(8.5rem, 1fr));
		gap: 0.5rem 1rem;
		padding: 0.625rem 0.75rem;
		border-radius: 0.75rem;
		background: oklch(0.3 0.02 268 / 0.035);
		font-size: 0.75rem;
	}
	:global(.dark) .sch-meta {
		background: oklch(1 0 0 / 0.03);
	}
	.sch-meta > div {
		min-width: 0;
	}
	.sch-meta > .is-wide {
		grid-column: 1 / -1;
	}
	.sch-meta dt {
		margin-bottom: 0.125rem;
		font-size: 0.6875rem;
		color: var(--sch-muted);
	}
	.sch-meta dd {
		min-width: 0;
		color: var(--sch-ink);
	}
	.sch-actions {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 0.25rem;
		padding-top: 0.5rem;
		border-top: 1px solid var(--surface-border);
	}
	.sch-action {
		display: inline-flex;
		align-items: center;
		gap: 0.375rem;
		height: 1.875rem;
		padding: 0 0.625rem;
		border-radius: 0.5rem;
		font-size: 0.75rem;
		font-weight: 500;
		color: var(--color-gray-600);
		transition:
			background-color 0.15s,
			color 0.15s;
	}
	:global(.dark) .sch-action {
		color: var(--color-gray-300);
	}
	.sch-action:hover:not(:disabled) {
		background: oklch(0.3 0.02 268 / 0.06);
		color: var(--sch-ink);
	}
	:global(.dark) .sch-action:hover:not(:disabled) {
		background: oklch(1 0 0 / 0.06);
	}
	.sch-action:disabled {
		opacity: 0.45;
		cursor: default;
	}
	.sch-action.is-primary {
		color: var(--sch-accent);
	}
	.sch-action.is-primary:hover:not(:disabled) {
		background: color-mix(in oklab, var(--sch-accent) 12%, transparent);
		color: var(--sch-accent);
	}
	.sch-action.is-danger:hover:not(:disabled) {
		background: oklch(0.63 0.22 25 / 0.1);
		color: var(--color-red-600, #dc2626);
	}

	/* ---- the form ---- */
	.sch-form {
		display: flex;
		flex-direction: column;
		gap: 1rem;
		padding: 1.125rem 1.25rem;
		border-color: color-mix(in oklab, var(--sch-accent) 30%, var(--surface-border));
	}
	.sch-label {
		display: block;
		font-size: 0.75rem;
		font-weight: 500;
		color: var(--sch-muted);
	}
	.sch-note {
		padding: 0.625rem 0.75rem;
		border-radius: 0.75rem;
		background: oklch(0.3 0.02 268 / 0.04);
		font-size: 0.75rem;
		color: var(--sch-muted);
	}
	.sch-segments {
		display: inline-flex;
		flex-wrap: wrap;
		gap: 2px;
		padding: 3px;
		border-radius: 0.75rem;
		border: 1px solid var(--surface-border);
		background: oklch(0.3 0.02 268 / 0.03);
	}
	:global(.dark) .sch-segments {
		background: oklch(1 0 0 / 0.03);
	}
	.sch-segments button {
		min-width: 2rem;
		padding: 0.3125rem 0.625rem;
		border-radius: 0.5rem;
		font-size: 0.8125rem;
		color: var(--sch-muted);
		transition:
			background-color 0.15s,
			color 0.15s;
	}
	.sch-segments button:hover {
		color: var(--sch-ink);
	}
	.sch-segments button[aria-pressed='true'] {
		background: var(--surface-overlay);
		color: var(--sch-ink);
		font-weight: 600;
		box-shadow:
			0 1px 2px oklch(0.2 0.02 268 / 0.1),
			inset 0 -2px 0 var(--sch-accent);
	}
	:global(.dark) .sch-segments button[aria-pressed='true'] {
		background: oklch(1 0 0 / 0.08);
	}
	.sch-preview,
	.sch-field-note {
		min-height: 1.75rem;
		padding: 0.3125rem 0.625rem;
		border-left: 2px solid var(--sch-accent);
		border-radius: 0 0.5rem 0.5rem 0;
		background: color-mix(in oklab, var(--sch-accent) 7%, transparent);
		font-size: 0.75rem;
		color: var(--sch-ink);
	}
	.sch-preview:empty {
		visibility: hidden;
	}
	.sch-preview.is-error {
		border-left-color: var(--color-red-500, #ef4444);
		background: oklch(0.63 0.22 25 / 0.08);
		color: var(--color-red-600, #dc2626);
	}

	/* the second row of the form's right column: 次数 and 结果 side by side, stacked when narrow */
	.sch-pair {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 9.5rem), 1fr));
		gap: 0.75rem;
		align-items: end;
	}
	.sch-count {
		position: relative;
		display: block;
	}
	.sch-count input {
		padding-right: 2rem;
		appearance: textfield;
		-moz-appearance: textfield;
	}
	.sch-count input::-webkit-inner-spin-button,
	.sch-count input::-webkit-outer-spin-button {
		-webkit-appearance: none;
		margin: 0;
	}
	.sch-count input:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}
	.sch-count-unit {
		position: absolute;
		top: 50%;
		right: 0.875rem;
		transform: translateY(-50%);
		font-size: 0.75rem;
		color: var(--sch-muted);
		pointer-events: none;
	}

	/* skills: a picker (or a hand-typed name when the list cannot be read), picks as chips */
	.sch-skill-manual {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}
	.sch-skill-add {
		flex: none;
		height: 2.75rem;
		padding: 0 0.875rem;
		border: 1px solid color-mix(in oklab, var(--sch-accent) 35%, var(--surface-border));
	}
	.sch-chips {
		display: flex;
		flex-wrap: wrap;
		gap: 0.375rem;
	}
	.sch-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.125rem;
		max-width: 100%;
		height: 1.875rem;
		padding: 0 0.1875rem 0 0.6875rem;
		border-radius: 9999px;
		border: 1px solid color-mix(in oklab, var(--sch-accent) 35%, var(--surface-border));
		background: color-mix(in oklab, var(--sch-accent) 8%, transparent);
		font-size: 0.75rem;
		color: var(--sch-ink);
	}
	:global(html.halo-scifi.dark) .sch-chip {
		box-shadow: 0 0 10px -4px color-mix(in oklab, var(--sch-accent) 60%, transparent);
	}
	.sch-chip-text {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.sch-chip-x {
		position: relative;
		flex: none;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 1.5rem;
		height: 1.5rem;
		border-radius: 9999px;
		color: var(--sch-muted);
		transition:
			background-color 0.15s,
			color 0.15s;
	}
	/* a finger-sized target around the small cross */
	.sch-chip-x::before {
		content: '';
		position: absolute;
		inset: -0.5rem;
	}
	.sch-chip-x:hover,
	.sch-chip-x:focus-visible {
		background: color-mix(in oklab, var(--sch-accent) 16%, transparent);
		color: var(--sch-ink);
	}
	@media (pointer: coarse) {
		.sch-chip {
			height: 2.25rem;
		}
		.sch-output-foot .sch-action {
			height: 2.5rem;
		}
		.sch-chip-x {
			width: 1.875rem;
			height: 1.875rem;
		}
	}

	/* the card's small facts: tags, a monospace model, the run budget as a thin bar */
	.sch-tags {
		display: flex;
		flex-wrap: wrap;
		gap: 0.25rem;
	}
	.sch-tag {
		display: inline-block;
		max-width: 100%;
		padding: 0.0625rem 0.5rem;
		border-radius: 9999px;
		border: 1px solid color-mix(in oklab, var(--sch-accent) 30%, var(--surface-border));
		background: color-mix(in oklab, var(--sch-accent) 7%, transparent);
		font-size: 0.6875rem;
		line-height: 1.25rem;
		color: var(--sch-ink);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.sch-tag.is-more,
	.sch-tag.is-muted {
		border-color: var(--surface-border);
		background: transparent;
		color: var(--sch-muted);
	}
	.sch-mono {
		font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
		font-size: 0.7rem;
	}
	.sch-quota {
		display: block;
		margin-top: 0.3rem;
		height: 3px;
		max-width: 8rem;
		border-radius: 9999px;
		background: var(--sch-track);
		overflow: hidden;
	}
	.sch-quota > span {
		display: block;
		height: 100%;
		border-radius: inherit;
		background: var(--sch-accent);
	}

	/* ---- the outputs under a card (global inside .sch-outputs: ScheduleRuns shares them) ---- */
	.sch-outputs {
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		padding-top: 0.5rem;
		border-top: 1px solid var(--surface-border);
	}
	.sch-outputs-head {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-height: 1.875rem;
	}
	.sch-outputs-title {
		font-size: 0.6875rem;
		font-weight: 600;
		letter-spacing: 0.14em;
		color: var(--sch-accent);
	}
	.sch-action.is-icon {
		justify-content: center;
		width: 1.875rem;
		padding: 0;
	}
	.sch-outputs :global(.sch-output-sum) {
		display: flex;
		align-items: center;
		gap: 0.375rem;
		padding: 0.3125rem 0.375rem;
		border-radius: 0.5rem;
		list-style: none;
		cursor: pointer;
		user-select: none;
		font-size: 0.75rem;
		color: var(--sch-muted);
		transition:
			background-color 0.15s,
			color 0.15s;
	}
	.sch-outputs :global(.sch-output-sum::-webkit-details-marker) {
		display: none;
	}
	.sch-outputs :global(.sch-output-sum:hover) {
		background: oklch(0.3 0.02 268 / 0.05);
		color: var(--sch-ink);
	}
	:global(.dark) .sch-outputs :global(.sch-output-sum:hover) {
		background: oklch(1 0 0 / 0.05);
	}
	.sch-outputs :global(.sch-output-sum .sch-output-chevron) {
		flex: none;
		transition: transform 0.15s;
	}
	.sch-outputs :global(.sch-output[open] > .sch-output-sum) {
		color: var(--sch-ink);
	}
	.sch-outputs :global(.sch-output[open] > .sch-output-sum .sch-output-chevron) {
		transform: rotate(90deg);
		color: var(--sch-accent);
	}
	.sch-output-foot {
		display: flex;
		justify-content: flex-end;
		margin: 0 0 0.5rem 0.75rem;
	}
	.sch-outputs :global(.sch-output-body) {
		max-height: 24rem;
		overflow-y: auto;
		margin: 0.125rem 0 0.375rem 0.75rem;
		padding: 0.25rem 0.25rem 0.25rem 0.75rem;
		border-left: 1px solid color-mix(in oklab, var(--sch-accent) 30%, var(--surface-border));
	}

	@keyframes sch-orbit {
		to {
			transform: rotate(360deg);
		}
	}
	@keyframes sch-breathe {
		50% {
			opacity: 0.55;
			transform: scale(0.88);
		}
	}
	@keyframes sch-ping {
		70%,
		100% {
			box-shadow: 0 0 0 5px transparent;
		}
		0% {
			box-shadow: 0 0 0 0 color-mix(in oklab, currentColor 60%, transparent);
		}
	}

	@media (max-width: 640px) {
		.sch-hero {
			flex-wrap: wrap;
			gap: 1rem;
			padding: 1rem;
		}
		.sch-hero-orbit {
			width: 4.25rem;
			height: 4.25rem;
		}
		.sch-hero-side {
			width: 100%;
			flex-direction: row;
			align-items: center;
			justify-content: space-between;
		}
		.sch-hero-side, .sch-stats {
			flex-wrap: wrap;
		}
		.sch-stats {
			gap: 0.5rem 0.875rem;
		}
		.sch-stats > div {
			text-align: left;
		}
		.sch-countdown-value {
			font-size: 1.75rem;
		}
		.sch-dial {
			width: 3.5rem;
			height: 3.5rem;
		}
		.sch-dial-main {
			font-size: 0.8125rem;
		}
		/* keep the row on one line: words only, the bin stays an icon */
		.sch-action {
			padding: 0 0.5rem;
		}
		.sch-action:not(.is-danger):not(.is-icon) :global(svg) {
			display: none;
		}
		.sch-outputs :global(.sch-output-body) {
			margin-left: 0.25rem;
			padding-left: 0.5rem;
		}
		.sch-output-foot {
			margin-left: 0.25rem;
		}
	}
	.sch { container-type: inline-size; }
	.sch-card { overflow-wrap: anywhere; }
	@container (min-width: 600px) {
		.sch-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
	}
	@media (prefers-reduced-motion: reduce), (max-width: 767px), (hover: none) and (pointer: coarse) {
		.sch-hero-orbit::after, .sch-hero-core, .sch-ring-spin, .sch-state[data-tone='running'] .sch-state-dot {
			animation: none;
		}
		.sch-ring-fill { filter: none; }
		.sch-state[data-tone='running'] .sch-state-dot {
			box-shadow: 0 0 0 2.5px color-mix(in oklab, currentColor 28%, transparent);
		}
	}
</style>
