import { WEBUI_API_BASE_URL } from '$lib/constants';
import { parseJsonResponse } from '../response';

const STUDIO_PREP_API_BASE_URL = `${WEBUI_API_BASE_URL}/studio-prep`;

export type StudioPrepKind = 'video' | 'image';
export type StudioPrepStepKey = 'plan' | 'search' | 'answer' | 'discuss' | 'enhance' | 'review' | 'revise' | 'feedback';

/** One step of 提示词增强 (backend utils/studio_prep.py). */
export type StudioPrepStep = {
	key: StudioPrepStepKey;
	label: string;
	status: 'running' | 'done' | 'skipped' | 'error';
	detail?: string;
};

/** The 精答 / 讨论 it asked first: a chat of its own, open on its page. */
export type StudioPrepRun = { kind: 'answer' | 'discuss'; chatId: string; href: string; label: string };

export type StudioPrepSource = { n: number; title: string; url: string };

/** 视频剧本流程's review of the draft: with issues the writer revised once (`applied`). */
export type StudioPrepReview = {
	verdict: 'pass' | 'revise';
	summary: string;
	issues: string[];
	/** Who reviewed. */
	by: string;
	applied?: boolean;
};

export type StudioPrepResult = {
	/** The enhanced request. */
	idea: string;
	/** The key facts it rests on (from the web or the 精答 / 讨论), '' without material. */
	notes: string;
	sources: StudioPrepSource[];
	run?: StudioPrepRun;
	/** Who wrote it (the flow's writer, or the enhancement model). */
	by?: string;
	review?: StudioPrepReview;
};

/** Who writes and reviews a video script and who approves it (设置 → 界面 → 视频剧本流程). */
export type VideoScriptFlow = {
	/** '' = the enhancement model (gpt-chat); 'hermes:<model>' | 'runner:<name>' | 'model:<id>' */
	writer: string;
	/** '' = no review; else as the writer */
	reviewer: string;
	/** 'user': the studio shows the script first, 开始制作 is the go-ahead */
	approval: 'auto' | 'user';
};

export type VideoScriptFlowOption = {
	ref: string;
	name: string;
	group: 'hermes' | 'runner' | 'model';
	available: boolean;
	reason?: string;
};

export type VideoScriptFlowState = {
	flow: VideoScriptFlow;
	/** Stored choices that are not offered now (gone, or Hermes unreachable). */
	missing?: string[];
	options?: VideoScriptFlowOption[];
	hermes_error?: string;
};

export type StudioPrepJob = {
	id: string;
	kind: StudioPrepKind;
	status: 'running' | 'done' | 'error' | 'cancelled';
	/** The request as the user wrote it. */
	idea: string;
	steps: StudioPrepStep[];
	run: StudioPrepRun | null;
	result: StudioPrepResult | null;
	error: string;
	/** The model that analyses and rewrites (gpt-chat when the user has it). */
	model: string;
	/** Video: who writes / reviews this job (names) and who approves. */
	flow?: { writer: string; reviewer: string; approval: VideoScriptFlow['approval'] } | null;
	createdAt: number;
};

export type StudioPrepForm = {
	kind: StudioPrepKind;
	idea: string;
	/** The decided settings in words (做法, 画幅, 时长 …). */
	settings?: string;
	/** May it look things up on the web (it decides whether the request needs it). */
	research?: boolean;
	/** Video: may it ask 精答 / 讨论 first (it decides whether the request needs it). */
	deeper?: boolean;
	/** Video, the user's revision: the script in the box, what to change, the earlier result. */
	draft?: string;
	feedback?: string;
	previous?: StudioPrepResult | null;
};

const headers = (token: string) => ({
	Accept: 'application/json',
	'Content-Type': 'application/json',
	authorization: `Bearer ${token}`
});

export const startStudioPrep = async (token: string, form: StudioPrepForm): Promise<StudioPrepJob> =>
	fetch(`${STUDIO_PREP_API_BASE_URL}/`, {
		method: 'POST',
		headers: headers(token),
		body: JSON.stringify(form)
	}).then(parseJsonResponse<StudioPrepJob>);

export const getStudioPrep = async (token: string, id: string): Promise<StudioPrepJob> =>
	fetch(`${STUDIO_PREP_API_BASE_URL}/${encodeURIComponent(id)}`, {
		method: 'GET',
		headers: headers(token)
	}).then(parseJsonResponse<StudioPrepJob>);

export const cancelStudioPrep = async (token: string, id: string): Promise<StudioPrepJob> =>
	fetch(`${STUDIO_PREP_API_BASE_URL}/${encodeURIComponent(id)}/cancel`, {
		method: 'POST',
		headers: headers(token)
	}).then(parseJsonResponse<StudioPrepJob>);

export const getVideoScriptFlow = async (token: string, options = true): Promise<VideoScriptFlowState> =>
	fetch(`${STUDIO_PREP_API_BASE_URL}/flow${options ? '' : '?options=false'}`, {
		method: 'GET',
		headers: headers(token)
	}).then(parseJsonResponse<VideoScriptFlowState>);

export const setVideoScriptFlow = async (token: string, flow: VideoScriptFlow): Promise<VideoScriptFlowState> =>
	fetch(`${STUDIO_PREP_API_BASE_URL}/flow`, {
		method: 'POST',
		headers: headers(token),
		body: JSON.stringify(flow)
	}).then(parseJsonResponse<VideoScriptFlowState>);
