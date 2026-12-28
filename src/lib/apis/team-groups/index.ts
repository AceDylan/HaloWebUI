import { WEBUI_API_BASE_URL } from '$lib/constants';
import {
	TeamsApiError,
	type DeployProfile,
	type QuotaHold,
	type TeamDeployState,
	type TeamVaultMode,
	type TeamWorkflow,
	type WorkPreset
} from '$lib/apis/teams';

/**
 * 跨项目协作: one goal over several repositories. The lead writes one plan (what each repository does, what
 * they agree on, who waits for whom); each repository is then an ordinary team, and what they made is
 * accepted together, released in order and can be taken back.
 */
export type GroupStatus =
	| 'planning'
	| 'plan_ready'
	| 'plan_failed'
	| 'running'
	| 'accepting'
	| 'accepted'
	| 'rejected'
	| 'releasing'
	| 'release_failed'
	| 'rolling_back'
	| 'rolled_back'
	| 'done'
	| 'stopped'
	| 'cancelled';

/** Where one repository stands. */
export type PartState =
	| 'waiting'
	| 'planning'
	| 'running'
	| 'rework'
	| 'paused'
	| 'quota'
	| 'attention'
	| 'ready'
	| 'failed'
	| 'stopped'
	| 'releasing'
	| 'released'
	| 'release_failed'
	| 'rolling_back'
	| 'rollback_failed'
	| 'rolled_back'
	| 'skipped';

export type GroupPlanProject = {
	key: string;
	name?: string;
	path: string;
	goal: string;
	depends_on: string[];
	skip?: boolean;
	reason?: string;
	/** which of the group's files its team gets */
	files?: string[];
	/** its checkout has uncommitted changes: a release would refuse to merge over them */
	dirty?: boolean;
	deploy_profile?: Partial<DeployProfile> | null;
};

export type GroupPlan = {
	title?: string;
	summary?: string;
	/** what the repositories agree on: paths, fields, types, error codes, which goes live first */
	contract?: string;
	projects: GroupPlanProject[];
	/** what the joint acceptance checks */
	acceptance?: string[];
	lead_model?: string;
};

export type GroupPart = {
	key: string;
	name: string;
	path: string;
	goal: string;
	depends_on: string[];
	reason: string;
	state: PartState;
	note: string;
	/** it finished and changed nothing: nothing to accept or release */
	unchanged: boolean;
	team_id: string | null;
	attempt: number;
	team: {
		id: string;
		title: string;
		status: string;
		phase: string | null;
		executors: string[];
	} | null;
	progress: { total?: number; done?: number; running?: number; attention?: number } | null;
	quota_holds: QuotaHold[];
	deploy: TeamDeployState | null;
	rollback: TeamDeployState | null;
	can_rollback: boolean;
	deploy_profile: Partial<DeployProfile>;
};

export type GroupAcceptance = {
	attempt: number;
	team_id: string | null;
	verdict: 'pass' | 'fail' | 'unclear' | null;
	/** what to change, by repository */
	issues: Record<string, string[]>;
	/** repositories whose own acceptance left something open: the automatic release was held for them */
	held?: string[];
	at?: number | null;
	/** the user went on although it did not pass */
	overridden: boolean;
	/** who checks, when the user picked one */
	runner?: string;
	state: PartState | null;
	note: string;
	quota_holds: QuotaHold[];
};

export type TeamGroup = {
	id: string;
	title: string;
	goal: string;
	status: GroupStatus;
	paused: boolean;
	/** Stopped by the user after its plan was approved: 「接着做」 goes on from where it stood. */
	can_continue?: boolean;
	label: string;
	error: string | null;
	plan: GroupPlan | null;
	revision: number;
	settings: {
		projects?: string[] | null;
		auto_release?: boolean | null;
		workflow?: TeamWorkflow | null;
		work_preset?: WorkPreset | null;
		max_parallel: number;
	};
	projects: GroupPart[];
	/** the order they are released in: each after the ones it depends on */
	order: string[];
	/** the files that came with the goal, by name */
	files?: string[];
	acceptance: GroupAcceptance;
	created_at: number;
	updated_at: number;
	approved_at: number | null;
	finished_at: number | null;
};

/** A row of the list: how it stands, without the plan (`getGroup` has the whole of it). */
export type GroupBrief = Pick<TeamGroup, 'id' | 'title' | 'status' | 'paused' | 'label' | 'error' | 'updated_at'> & {
	settings: Pick<TeamGroup['settings'], 'auto_release'>;
	projects: Pick<GroupPart, 'key' | 'name' | 'state' | 'quota_holds'>[];
};
/** Every group that is not over and a page of the ended ones; `total` comes with the first page. */
export type GroupPage = { groups: GroupBrief[]; next: string | null; total: number | null };

/** 项目组: repositories often worked on together, saved under a name. */
export type ProjectSet = { id: string; name: string; projects: string[] };

const request = async <T>(token: string, method: string, path: string, body?: unknown): Promise<T> => {
	const res = await fetch(`${WEBUI_API_BASE_URL}/team-groups${path}`, {
		method,
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
			authorization: `Bearer ${token}`
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) })
	});
	if (!res.ok) {
		const data = await res.json().catch(() => ({}));
		let detail = data?.detail;
		if (Array.isArray(detail)) {
			detail = detail
				.map((d) => d?.msg ?? '')
				.filter(Boolean)
				.join('；');
		}
		throw new TeamsApiError(res.status, detail || `${res.status} ${res.statusText}`);
	}
	return res.json();
};
const id = (value: string) => encodeURIComponent(value);

/** `before`: the `next` of the page before, for the ended ones after it. */
export const listGroups = (token: string, { q = '', before = '' }: { q?: string; before?: string } = {}) => {
	const params = new URLSearchParams({ ...(q ? { q } : {}), ...(before ? { before } : {}) }).toString();
	return request<GroupPage>(token, 'GET', params ? `/?${params}` : '/');
};

export const getGroup = (token: string, groupId: string) =>
	request<TeamGroup>(token, 'GET', `/${id(groupId)}`);

export const createGroup = (
	token: string,
	form: {
		goal: string;
		projects: string[];
		max_parallel: number;
		auto_release: boolean;
		workflow: TeamWorkflow;
		work_preset: WorkPreset;
		lead_model?: string | null;
		runner_prefs?: Record<string, string>;
		vault_mode?: TeamVaultMode;
		/** uploaded files (their ids); the plan says which repository gets which */
		files?: string[];
	}
) => request<TeamGroup>(token, 'POST', '/', form);

export const saveGroupPlan = (
	token: string,
	groupId: string,
	form: {
		/** the revision that was edited: a plan changed elsewhere meanwhile is refused, not overwritten */
		revision: number;
		contract: string;
		acceptance: string[];
		projects: Pick<GroupPlanProject, 'key' | 'path' | 'goal' | 'depends_on' | 'skip' | 'reason' | 'files'>[];
		max_parallel?: number;
		auto_release?: boolean;
	}
) => request<TeamGroup>(token, 'PUT', `/${id(groupId)}/plan`, form);

export const replanGroup = (token: string, groupId: string, feedback = '') =>
	request<TeamGroup>(token, 'POST', `/${id(groupId)}/replan`, { feedback });

export const approveGroup = (token: string, groupId: string) =>
	request<TeamGroup>(token, 'POST', `/${id(groupId)}/approve`);

export const cancelGroup = (token: string, groupId: string) =>
	request<TeamGroup>(token, 'POST', `/${id(groupId)}/cancel`);

export const deleteGroup = (token: string, groupId: string) =>
	request<{ ok: boolean }>(token, 'DELETE', `/${id(groupId)}`);

export const controlGroup = (token: string, groupId: string, action: 'pause' | 'resume' | 'stop' | 'continue') =>
	request<TeamGroup>(token, 'POST', `/${id(groupId)}/control`, { action });

/** One repository: do it again from the start, go on without it, or ask its team for more. */
export const groupPartAction = (
	token: string,
	groupId: string,
	key: string,
	action: 'retry' | 'skip' | 'rework',
	text = ''
) => request<TeamGroup>(token, 'POST', `/${id(groupId)}/projects/${id(key)}`, { action, text });

export const decideAcceptance = (
	token: string,
	groupId: string,
	action: 'again' | 'override' | 'rework',
	/** again: who checks this time ('' = the usual one); left out, the same as before */
	runner?: string
) =>
	request<TeamGroup>(token, 'POST', `/${id(groupId)}/acceptance`, {
		action,
		...(runner === undefined ? {} : { runner })
	});

export const releaseGroup = (token: string, groupId: string, action: 'start' | 'retry' | 'finish') =>
	request<TeamGroup>(token, 'POST', `/${id(groupId)}/release`, { action });

/** Take releases back out, the last released first (all of them without `projects`). */
export const rollbackGroup = (token: string, groupId: string, projects: string[] = []) =>
	request<TeamGroup>(token, 'POST', `/${id(groupId)}/rollback`, { projects });

export const listProjectSets = (token: string) =>
	request<{ sets: ProjectSet[] }>(token, 'GET', '/sets');

export const saveProjectSet = (token: string, name: string, projects: string[]) =>
	request<ProjectSet>(token, 'PUT', '/sets', { name, projects });

export const deleteProjectSet = (token: string, setId: string) =>
	request<{ ok: boolean }>(token, 'DELETE', `/sets/${id(setId)}`);
