import { describe, expect, it } from 'vitest';
import {
	EMPTY_HERMES_RUN_OPTIONS,
	NEW_CHAT_HERMES_RUN_OPTIONS,
	getUpstreamModelId,
	getRunReportRunId,
	hermesRunOptionsForRequest,
	isHermesAgentModel,
	isHermesAgentModelId,
	isHermesRunSteerable,
	normalizeHermesRunOptions,
	describeHermesReply,
	describeHermesInternalNotice,
	describeHermesRunNotice,
	describeModeNotice,
	describeTeamNotice,
	isModeDispatch,
	isPortableModeDispatch,
	dispatchForModel,
	dispatchLabel,
	modeOptionsForMessage,
	modeOptionsForRequest,
	findHermesContinuation,
	hermesHandoffRunners,
	hermesHandoffText,
	withRunCommand,
	hermesQuickReplies,
	hermesSuggestions,
	hermesQuestions,
	hermesReviewReplies,
	hermesReportLinks,
	reportProposes,
	hermesDispatchToRestore,
	hermesOptionsForMessage,
	hermesOptionsForReply,
	hermesOptionsToKeep,
	parseHermesRunNotice,
	reportDurationSeconds,
	splitRunReport,
	splitTeamReport,
	describeReportFigures
} from './hermes';

describe('isHermesAgentModelId', () => {
	it('matches the bare id, the selection id and the legacy prefixed id', () => {
		expect(isHermesAgentModelId('hermes-agent')).toBe(true);
		expect(isHermesAgentModelId('modelref::openai::personal::id:ee5e02db::hermes-agent')).toBe(
			true
		);
		expect(isHermesAgentModelId('ee5e02db.hermes-agent')).toBe(true);
	});

	it('rejects other models and empty values', () => {
		expect(isHermesAgentModelId('modelref::openai::personal::id:13c104eb::gpt-chat')).toBe(false);
		expect(isHermesAgentModelId('gpt-image')).toBe(false);
		expect(isHermesAgentModelId('')).toBe(false);
		expect(isHermesAgentModelId(undefined)).toBe(false);
	});

	it('honours the configured id list and falls back to the default when it is empty', () => {
		expect(isHermesAgentModelId('my-agent', ['my-agent'])).toBe(true);
		expect(isHermesAgentModelId('hermes-agent', ['my-agent'])).toBe(false);
		expect(isHermesAgentModelId('hermes-agent', [])).toBe(true);
	});

	it('extracts the upstream id from a selection id', () => {
		expect(getUpstreamModelId('modelref::openai::personal::id:ee5e02db::hermes-agent')).toBe(
			'hermes-agent'
		);
		expect(getUpstreamModelId('plain')).toBe('plain');
	});
});

describe('isHermesAgentModel', () => {
	it('reads the upstream id of a resolved model entry, even behind a prefixed id', () => {
		expect(
			isHermesAgentModel({
				id: 'modelref::openai::personal::id:ee5e02db::hermes-agent',
				model_id: 'hermes-agent'
			})
		).toBe(true);
		expect(isHermesAgentModel({ id: 'ee5e02db.hermes-agent', original_id: 'hermes-agent' })).toBe(
			true
		);
		expect(isHermesAgentModel({ id: 'x', model_ref: { model_id: 'hermes-agent' } })).toBe(true);
		expect(isHermesAgentModel({ id: 'ee5e02db.hermes-agent' })).toBe(true);
	});

	it('rejects other models, missing entries and ids outside the configured list', () => {
		expect(
			isHermesAgentModel({
				id: 'modelref::openai::personal::id:13c104eb::gpt-chat',
				model_id: 'gpt-chat'
			})
		).toBe(false);
		expect(isHermesAgentModel(null)).toBe(false);
		expect(isHermesAgentModel({})).toBe(false);
		expect(isHermesAgentModel({ id: 'hermes-agent' }, ['my-agent'])).toBe(false);
		expect(isHermesAgentModel({ id: 'my-agent' }, ['my-agent'])).toBe(true);
	});
});

describe('isHermesRunSteerable', () => {
	const running = { role: 'assistant', done: false, model: 'ee5e02db.hermes-agent' };

	it('offers to steer an unfinished hermes reply', () => {
		expect(isHermesRunSteerable(running)).toBe(true);
		expect(
			isHermesRunSteerable({ role: 'assistant', done: false }, undefined, 'hermes-agent')
		).toBe(true);
	});

	it('stops once the backend says the run ended, even though the message still streams', () => {
		expect(isHermesRunSteerable({ ...running, hermesRun: { active: false } })).toBe(false);
		expect(
			isHermesRunSteerable({ ...running, hermesRun: { active: false, reason: 'steer_rejected' } })
		).toBe(false);
		expect(isHermesRunSteerable({ ...running, hermesRun: { active: true } })).toBe(true);
	});

	it('never offers to steer a finished reply, a user message or another model', () => {
		expect(isHermesRunSteerable({ ...running, done: true })).toBe(false);
		expect(isHermesRunSteerable({ ...running, role: 'user' })).toBe(false);
		expect(isHermesRunSteerable({ ...running, model: 'gpt-chat' })).toBe(false);
		expect(isHermesRunSteerable(null)).toBe(false);
	});
});

describe('hermes run options', () => {
	it('keeps only valid choices', () => {
		expect(
			normalizeHermesRunOptions({
				dispatch: 'reclaude',
				model: ' claude-opus-5 ',
				provider: 'anthropic',
				// Saved before the thinking level followed the chat's own.
				reasoning_effort: 'high'
			})
		).toEqual({
			dispatch: 'reclaude',
			model: 'claude-opus-5',
			provider: 'anthropic'
		});
		expect(normalizeHermesRunOptions({ provider: 'anthropic' }).provider).toBe('');
		expect(normalizeHermesRunOptions(null)).toEqual(EMPTY_HERMES_RUN_OPTIONS);
	});

	it("keeps the chat's own thinking level with the chat, never an unknown one", () => {
		expect(normalizeHermesRunOptions({ effort: ' XHigh ' }).effort).toBe('xhigh');
		expect('effort' in normalizeHermesRunOptions({ effort: 'minimal' })).toBe(false);
		expect('effort' in normalizeHermesRunOptions({ effort: '' })).toBe(false);
		// kept between messages like the model, sent only when picked
		expect(hermesOptionsToKeep({ dispatch: 'codex', effort: 'low' })).toEqual({
			...EMPTY_HERMES_RUN_OPTIONS,
			effort: 'low'
		});
		expect(hermesRunOptionsForRequest({ ...EMPTY_HERMES_RUN_OPTIONS, effort: 'max' })).toEqual({
			effort: 'max'
		});
		expect(hermesRunOptionsForRequest(EMPTY_HERMES_RUN_OPTIONS)).toBeNull();
	});

	it('knows cchclaude as a runner of its own', () => {
		expect(normalizeHermesRunOptions({ dispatch: 'cchclaude' }).dispatch).toBe('cchclaude');
		expect(
			normalizeHermesRunOptions({ dispatch: 'cchclaude', continue_run: '20260928-031629-59f293d2' })
		).toEqual({
			dispatch: 'cchclaude',
			model: '',
			provider: '',
			continue_run: '20260928-031629-59f293d2'
		});
		expect(normalizeHermesRunOptions({ dispatch: 'claude' }).dispatch).toBe('');
	});

	it('knows anyclaude as a runner of its own', () => {
		expect(normalizeHermesRunOptions({ dispatch: 'anyclaude' }).dispatch).toBe('anyclaude');
		expect(
			normalizeHermesRunOptions({ dispatch: 'anyclaude', continue_run: '20260930-112556-677bec3c' })
		).toEqual({
			dispatch: 'anyclaude',
			model: '',
			provider: '',
			continue_run: '20260930-112556-677bec3c'
		});
		expect(
			hermesRunOptionsForRequest({ ...EMPTY_HERMES_RUN_OPTIONS, dispatch: 'anyclaude' })
		).toEqual({
			dispatch: 'anyclaude'
		});
	});

	it('knows officlaude as a runner of its own', () => {
		expect(normalizeHermesRunOptions({ dispatch: 'officlaude' }).dispatch).toBe('officlaude');
		expect(
			normalizeHermesRunOptions({
				dispatch: 'officlaude',
				continue_run: '20260930-112556-677bec3c'
			})
		).toEqual({
			dispatch: 'officlaude',
			model: '',
			provider: '',
			continue_run: '20260930-112556-677bec3c'
		});
		expect(
			hermesRunOptionsForRequest({ ...EMPTY_HERMES_RUN_OPTIONS, dispatch: 'officlaude' })
		).toEqual({
			dispatch: 'officlaude'
		});
	});

	it('knows 协作台 as a dispatch that starts a team (never a run to continue)', () => {
		expect(normalizeHermesRunOptions({ dispatch: 'team' }).dispatch).toBe('team');
		expect(
			normalizeHermesRunOptions({ dispatch: 'team', continue_run: '20260930-112556-677bec3c' })
		).toEqual({ dispatch: 'team', model: '', provider: '' });
		expect(hermesRunOptionsForRequest({ ...EMPTY_HERMES_RUN_OPTIONS, dispatch: 'team' })).toEqual({
			dispatch: 'team'
		});
		expect(hermesOptionsToKeep({ dispatch: 'team', model: 'gpt-chat' }).dispatch).toBe('');
		const reply = describeHermesReply(null, { dispatch: 'team' });
		expect(reply?.label).toBe('协作');
		expect(reply?.title).toContain('结果会发回这个对话');
	});

	it('knows offiagy as a runner dispatch of its own', () => {
		expect(normalizeHermesRunOptions({ dispatch: 'offiagy' }).dispatch).toBe('offiagy');
		expect(isModeDispatch('offiagy')).toBe(false);
	});

	it('knows 精答 and 讨论 as dispatches to another mode, like 协作台', () => {
		for (const dispatch of ['auto', 'answer', 'discuss', 'team'] as const) {
			expect(isModeDispatch(dispatch)).toBe(true);
			expect(normalizeHermesRunOptions({ dispatch }).dispatch).toBe(dispatch);
			expect(
				normalizeHermesRunOptions({ dispatch, continue_run: '20260930-112556-677bec3c' })
			).toEqual({ dispatch, model: '', provider: '' });
			expect(hermesOptionsToKeep({ dispatch, model: 'gpt-chat' })).toEqual({
				dispatch: '',
				model: 'gpt-chat',
				provider: ''
			});
			expect(hermesDispatchToRestore({ dispatch })).toBe(dispatch);
		}
		expect(isModeDispatch('reclaude')).toBe(false);
		expect(isModeDispatch('')).toBe(false);
	});

	it('a command typed into the message wins over 精答 / 讨论 / 协作台: it goes to Hermes', () => {
		const run = {
			runner: 'reclaude' as const,
			runId: '20260927-005655-f2dd355f',
			status: 'success'
		};
		for (const dispatch of ['auto', 'answer', 'discuss', 'team'] as const) {
			const options = { ...EMPTY_HERMES_RUN_OPTIONS, dispatch };
			expect(hermesOptionsForMessage(options, null, '租房押金多久退').dispatch).toBe(dispatch);
			expect(hermesOptionsForMessage(options, run, '租房押金多久退').dispatch).toBe(dispatch);
			expect(hermesOptionsForMessage(options, null, '/reclaude 修登录').dispatch).toBe('');
			// a path is not a command
			expect(hermesOptionsForMessage(options, null, '/root/app/x.txt 是什么').dispatch).toBe(
				dispatch
			);
		}
	});

	it('a reply handed to another mode names the mode, never the model picked for Hermes', () => {
		const answer = describeHermesReply(null, { dispatch: 'answer', model: 'gpt-chat' });
		expect(answer).toEqual({
			label: '精答',
			title: expect.stringContaining('答完发回这个对话'),
			fallback: false
		});
		expect(describeHermesReply(null, { dispatch: 'discuss', model: 'gpt-chat' })?.label).toBe(
			'讨论'
		);
		const team = describeHermesReply(null, { dispatch: 'team', model: 'gpt-chat' });
		expect(team?.label).toBe('协作');
		expect(team?.title).not.toContain('runner');
		expect(describeHermesReply(null, { dispatch: 'auto' })?.label).toBe('自动');
	});

	it('names every dispatch the way the composer does', () => {
		expect(dispatchLabel('auto')).toBe('自动');
		expect(dispatchLabel('team')).toBe('协作');
		expect(dispatchLabel('answer')).toBe('精答');
		expect(dispatchLabel('discuss')).toBe('讨论');
		expect(dispatchLabel('officlaude')).toBe('官方 Claude');
		expect(dispatchLabel('codex')).toBe('codex');
	});

	it('sends nothing when every choice is the default', () => {
		expect(hermesRunOptionsForRequest(EMPTY_HERMES_RUN_OPTIONS)).toBeNull();
		expect(hermesRunOptionsForRequest({ ...EMPTY_HERMES_RUN_OPTIONS, dispatch: 'codex' })).toEqual({
			dispatch: 'codex'
		});
	});
});

describe('per-message hermes options', () => {
	it('keeps the model for the chat but never a dispatch', () => {
		expect(
			hermesOptionsToKeep({ dispatch: 'reclaude', model: 'claude-chat', provider: 'p' })
		).toEqual({
			dispatch: '',
			model: 'claude-chat',
			provider: 'p'
		});
	});

	it('regenerates with what the message was sent with', () => {
		const panel = { dispatch: 'codex', model: 'deepseek-chat', provider: 'd' } as const;
		expect(hermesOptionsForReply({ dispatch: 'agy', model: '', provider: '' }, panel)).toEqual({
			dispatch: 'agy',
			model: '',
			provider: ''
		});
		// Sent before options were recorded: the panel's model, no dispatch.
		expect(hermesOptionsForReply(undefined, panel)).toEqual({
			dispatch: '',
			model: 'deepseek-chat',
			provider: 'd'
		});
	});
});

describe('describeHermesReply', () => {
	it('names the runner and the model hermes actually used', () => {
		expect(describeHermesReply({ dispatch: 'codex', model: 'claude-chat' }, null)?.label).toBe(
			'codex · claude-chat'
		);
		const fallback = describeHermesReply(
			{ model: 'deepseek-chat', fallback_from: 'gemini-chat' },
			{ model: 'gemini-chat' }
		);
		expect(fallback?.label).toBe('gemini-chat → deepseek-chat');
		expect(fallback?.fallback).toBe(true);
		expect(fallback?.title).toContain('gemini-chat 不可用，已改用 deepseek-chat');
	});

	it('labels a cchclaude reply with its own name', () => {
		expect(describeHermesReply({ dispatch: 'cchclaude', progress_check: true }, null)?.label).toBe(
			'cchclaude · 进度'
		);
	});

	it('labels an anyclaude reply with its own name', () => {
		expect(describeHermesReply({ dispatch: 'anyclaude', progress_check: true }, null)?.label).toBe(
			'anyclaude · 进度'
		);
	});

	it('labels an officlaude reply with its own name', () => {
		expect(describeHermesReply({ dispatch: 'officlaude', progress_check: true }, null)?.label).toBe(
			'官方 Claude · 进度'
		);
	});

	it('falls back to what was asked for, and says nothing for a plain default reply', () => {
		expect(describeHermesReply(null, { dispatch: '', model: 'claude-chat' })?.label).toBe(
			'claude-chat'
		);
		expect(describeHermesReply({ active: false } as any, { dispatch: '', model: '' })).toBeNull();
		const fast = describeHermesReply(
			{ dispatch: 'reclaude', fast_dispatch: true, runner_run_id: 'r1', model: 'x' },
			null
		);
		expect(fast?.label).toBe('reclaude');
		expect(fast?.title).toContain('没有经过模型');
		// "/reclaude 进度": a status read, not a launch.
		const progress = describeHermesReply(
			{ dispatch: 'reclaude', fast_dispatch: true, progress_check: true },
			null
		);
		expect(progress?.label).toBe('reclaude · 进度');
		expect(progress?.title).toContain('没有启动新任务');
		// "服务器健康吗": the fleet report, even when sent with 派发方式 reclaude.
		const health = describeHermesReply(
			{ dispatch: 'reclaude', fast_dispatch: true, health_check: true },
			{ dispatch: 'reclaude', continue_run: '20260928-144702-78fff71c' }
		);
		expect(health?.label).toBe('服务器体检');
		expect(health?.title).toContain('没有经过模型');
		expect(health?.fallback).toBe(false);
		expect(describeHermesReply({ fast_dispatch: true, health_check: true }, null)?.label).toBe(
			'服务器体检'
		);
	});
});

describe('runner completion notices', () => {
	const content =
		'[后台任务完成通知] reclaude 运行 20260926-214156-38f80bb8 已结束，状态：success，Claude 会话：f11131eb-4cc9-44a4-929b-c0c5b3cef3b6。';

	it('recognises the notice the runner writes', () => {
		const notice = parseHermesRunNotice({ role: 'user', content });
		expect(notice).toEqual({
			agent: 'reclaude',
			runId: '20260926-214156-38f80bb8',
			status: 'success',
			sessionLabel: 'Claude 会话',
			sessionId: 'f11131eb-4cc9-44a4-929b-c0c5b3cef3b6'
		});
		expect(describeHermesRunNotice(notice!)).toBe('✅ reclaude 已完成');
		expect(
			describeHermesRunNotice(
				parseHermesRunNotice({ role: 'user', content: content.replace('success', 'question') })!
			)
		).toBe('❓ reclaude 等你决定');
		expect(
			describeHermesRunNotice(
				parseHermesRunNotice({ role: 'user', content: content.replace('success', 'stopped') })!
			)
		).toBe('⏹️ reclaude 已停止');
	});

	it('takes the runner report headline over the status word', () => {
		const notice = parseHermesRunNotice({
			role: 'user',
			content: content.replace('success', 'error')
		})!;
		expect(describeHermesRunNotice(notice)).toBe('❌ reclaude 没有正常完成（error）');
		expect(
			describeHermesRunNotice(
				notice,
				'⏳ reclaude 运行 20260926-214156-38f80bb8 · 额度用完，暂停中，约 04:31 自动接着跑（不用管）\nClaude 会话 f11131eb · 3m\n\n正文'
			)
		).toBe('⏳ reclaude 额度用完，暂停中，约 04:31 自动接着跑');
		// Another run's report, or no runner headline at all: the status word.
		expect(
			describeHermesRunNotice(
				notice,
				'⏳ reclaude 运行 20260926-000000-00000000 · 额度用完，暂停中'
			)
		).toBe('❌ reclaude 没有正常完成（error）');
		expect(describeHermesRunNotice(notice, '<div>card</div>')).toBe(
			'❌ reclaude 没有正常完成（error）'
		);
	});

	it("names Hermes' own notices from an imported session, whatever the reply says", () => {
		const delegation = parseHermesRunNotice({
			role: 'user',
			content: '[ASYNC DELEGATION BATCH COMPLETE — deleg_d2df0e09]',
			hermes_notice: { source: 'hermes-delegation', run_id: 'deleg_d2df0e09' }
		})!;
		expect(delegation.runId).toBe('deleg_d2df0e09');
		expect(
			describeHermesRunNotice(delegation, '✅ reclaude 运行 deleg_d2df0e09 · 已完成\n\n正文')
		).toBe('🧩 后台委派已完成');
		const process = { ...delegation, agent: 'hermes-process', runId: 'proc_1ab3' };
		expect(describeHermesRunNotice(process)).toBe('⚙️ 后台进程有结果');
		const system = { ...delegation, agent: 'hermes-system', runId: '' };
		expect(describeHermesRunNotice(system)).toBe('🔔 Hermes 系统提示');
		// a runner's notice is not one of them
		expect(describeHermesInternalNotice({ ...delegation, agent: 'reclaude' })).toBeNull();
	});

	it("leaves the person's own messages alone", () => {
		expect(parseHermesRunNotice({ role: 'user', content: '后台任务完成通知是什么？' })).toBeNull();
		expect(parseHermesRunNotice({ role: 'assistant', content })).toBeNull();
		expect(
			parseHermesRunNotice({
				role: 'user',
				content: 'x',
				hermes_notice: { source: 'codex-runner' }
			})?.agent
		).toBe('codex-runner');
	});

	it('reads the duration from the report', () => {
		expect(
			reportDurationSeconds('✅ reclaude 运行 r · 已完成\nClaude 会话 s · 116 轮 · 27m47s\n\n正文')
		).toBe(27 * 60 + 47);
		expect(reportDurationSeconds('✅ codex 运行 r · 已完成\ncodex thread t · 1h2m\n')).toBe(3720);
		expect(reportDurationSeconds('<div>card</div>')).toBeNull();
	});

	it('reads the report figures for the notice details', () => {
		expect(
			describeReportFigures('claude-opus-5-5[1m] · Claude 会话 c6fe25fb · $4.18 · 52 轮 · 20m47s')
		).toBe('claude-opus-5-5 · $4.18 · 52 轮 · 用时 20 分 47 秒');
		expect(
			describeReportFigures(
				'claude-opus-5-5 · 思考强度 高 · Claude 会话 c6fe25fb · $4.18 · 52 轮 · 20m47s'
			)
		).toBe('claude-opus-5-5 · 思考强度 高 · $4.18 · 52 轮 · 用时 20 分 47 秒');
		expect(describeReportFigures('gpt-6.3-astra · 思考强度 高 · 1 轮 · 15 分 49 秒')).toBe(
			'gpt-6.3-astra · 思考强度 高 · 1 轮 · 15 分 49 秒'
		);
		expect(
			reportDurationSeconds(
				'✅ officlaude 运行 r · 已完成\nclaude-opus-5-5 · 思考强度 高 · Claude 会话 s · 12 轮 · 2m05s\n\n正文'
			)
		).toBe(125);
		expect(
			describeReportFigures(
				'claude-opus-5-5 · Claude 会话 b0f4 · 自动续跑 1 次 · 共 $48.92 · 388 轮 · 2h00m00s'
			)
		).toBe('claude-opus-5-5 · 自动续跑 1 次 · 共 $48.92 · 388 轮 · 用时 2 小时');
		expect(describeReportFigures('AGY conversation e8721069 · 1 轮')).toBe('1 轮');
		expect(describeReportFigures('codex thread t · 1h2m')).toBe('用时 1 小时 2 分');
	});

	it('parses the official report display name while keeping the runner id', () => {
		const runId = '20261008-101500-0badcafe';
		const headline = `✅ 官方 Claude 运行 ${runId} · 已完成`;
		const report = `${headline}\nClaude 会话 s · 3 轮\n\n正文`;
		expect(getRunReportRunId(report)).toBe(runId);
		expect(splitRunReport(report, runId)).toEqual({
			headline,
			details: 'Claude 会话 s · 3 轮',
			body: '正文'
		});
		const notice = parseHermesRunNotice({
			role: 'user',
			content: `[后台任务完成通知] officlaude 运行 ${runId} 已结束，状态：success，Claude 会话：s。`
		})!;
		expect(describeHermesRunNotice(notice, report)).toBe('✅ 官方 Claude 已完成');
		expect(describeHermesRunNotice(notice)).toBe('✅ 官方 Claude 已完成');
	});

	it('splits the runner header off its report for the page', () => {
		const report =
			'✅ agy 运行 20261003-141945-01dcc758 · 已完成\nAGY conversation e8721069 · 1 轮\n\n本机负载如下：\n\n- ok';
		expect(splitRunReport(report, '20261003-141945-01dcc758')).toEqual({
			headline: '✅ agy 运行 20261003-141945-01dcc758 · 已完成',
			details: 'AGY conversation e8721069 · 1 轮',
			body: '本机负载如下：\n\n- ok'
		});
		// No details line: the body starts right after the headline.
		expect(splitRunReport('⏹️ reclaude 运行 r1 · 已停止（你停的）\n\n## 做到哪了', 'r1')).toEqual({
			headline: '⏹️ reclaude 运行 r1 · 已停止（你停的）',
			details: '',
			body: '## 做到哪了'
		});
		// Another run's report, or no header at all: left alone.
		expect(splitRunReport(report, 'other')).toBeNull();
		expect(splitRunReport('正文', 'r1')).toBeNull();
	});
});

describe('接着上次: a follow-up goes back to the run whose report ends the chat', () => {
	const runId = '20260927-005655-f2dd355f';
	const chat = (extra: Record<string, any> = {}, status = 'success') => ({
		currentId: 'report',
		messages: {
			ask: {
				id: 'ask',
				role: 'user',
				content: '如何破局呢',
				hermesOptions: { dispatch: 'reclaude' }
			},
			launch: {
				id: 'launch',
				parentId: 'ask',
				role: 'assistant',
				done: true,
				content: 'reclaude 已启动'
			},
			notice: {
				id: 'notice',
				parentId: 'launch',
				role: 'user',
				content: `[后台任务完成通知] reclaude 运行 ${runId} 已结束，状态：${status}，Claude 会话：s-1。`,
				hermes_notice: { source: 'reclaude-runner', run_id: runId }
			},
			report: { id: 'report', parentId: 'notice', role: 'assistant', done: true, content: '✅ …' },
			...extra
		}
	});

	it('finds the run from the report at the end of the chat', () => {
		expect(findHermesContinuation(chat())).toEqual({
			runner: 'reclaude',
			runId,
			status: 'success'
		});
		expect(findHermesContinuation(chat({}, 'question'))?.status).toBe('question');
		// A run stopped from the banner: the next message takes it up with new instructions.
		expect(findHermesContinuation(chat({}, 'stopped'))?.status).toBe('stopped');
		// Stopped before it had a session (agy before its first result): nothing to go back to.
		const early = chat({}, 'stopped');
		early.messages.notice.content = `[后台任务完成通知] agy 运行 ${runId} 已结束，状态：stopped。`;
		early.messages.notice.hermes_notice = { source: 'agy-runner', run_id: runId };
		expect(findHermesContinuation(early)).toBeNull();
		// The notice as the backend stores it, without the text the runner wrote.
		const stored = chat();
		stored.messages.notice.content = '通知';
		stored.messages.notice.hermes_notice = { source: 'codex-runner', run_id: `${runId}-a1` };
		expect(findHermesContinuation(stored)).toEqual({
			runner: 'codex',
			runId: `${runId}-a1`,
			status: ''
		});
	});

	it('a team conclusion posted into the chat is not a run to go back to', () => {
		const stored = chat();
		stored.messages.notice.content =
			'[协作任务结论] 「看板调研」已完成，下面是负责人写的结论。；团队工作目录：/root/work/agent-teams/halo-x';
		stored.messages.notice.hermes_notice = { source: 'team', run_id: 'team:abc-123:1790900000' };
		expect(findHermesContinuation(stored)).toBeNull();
		const notice = parseHermesRunNotice(stored.messages.notice)!;
		expect(describeTeamNotice(notice, stored.messages.notice.content)).toEqual({
			headline: '🤝 协作「看板调研」已完成 · 负责人的结论',
			teamId: 'abc-123'
		});
		const runner = parseHermesRunNotice(chat().messages.notice)!;
		expect(describeTeamNotice(runner, chat().messages.notice.content)).toBeNull();
	});

	it('a 精答 answer or a discussion conclusion sent back to the chat reads as the mode, links to it', () => {
		const stored = chat();
		stored.messages.notice.content =
			'[精答结果] 「押金多久退？」由「⚖️合同审查」回答，下面是它的回答。精答：/answer/run-1';
		stored.messages.notice.hermes_notice = { source: 'answer', run_id: 'answer:run-1:m-9' };
		expect(findHermesContinuation(stored)).toBeNull();
		const notice = parseHermesRunNotice(stored.messages.notice)!;
		expect(describeTeamNotice(notice, stored.messages.notice.content)).toBeNull();
		expect(describeModeNotice(notice, stored.messages.notice.content)).toEqual({
			kind: 'answer',
			headline: '🎯 精答「押金多久退？」 · ⚖️合同审查 的回答',
			href: '/answer/run-1',
			label: '精答'
		});
		const discussed = {
			role: 'user',
			content:
				'[讨论结论] 「该用哪个库？」：3 个模型圆桌讨论（a、b、c），下面是 c 整理的结论。讨论台：/discuss/room-2',
			hermes_notice: { source: 'discuss', run_id: 'discuss:room-2:m-3' }
		};
		expect(describeModeNotice(parseHermesRunNotice(discussed)!, discussed.content)).toEqual({
			kind: 'discuss',
			headline: '💬 圆桌讨论「该用哪个库？」 · 主持人的结论',
			href: '/discuss/room-2',
			label: '讨论台'
		});
		const runner = parseHermesRunNotice(chat().messages.notice)!;
		expect(describeModeNotice(runner, chat().messages.notice.content)).toBeNull();
	});

	it("a team's result loses its link line (the chat shows it as buttons)", () => {
		const page = '/teams/abc-123/conclusion';
		const now = `# 报告\n\n正文\n\n---\n在协作台看：[结果页](${page}) · [产出文件](${page}#files) · [过程记录](${page}#process)`;
		expect(splitTeamReport(now, 'abc-123')).toEqual({ body: '# 报告\n\n正文' });
		// the older single link, under the lead's acceptance: the acceptance stays with its rule
		const older = `正文\n\n---\n> 🎯 负责人验收：目标已达成\n\n[在协作台看结果页、产出文件和过程记录](${page})\n`;
		expect(splitTeamReport(older, 'abc-123')).toEqual({
			body: '正文\n\n---\n> 🎯 负责人验收：目标已达成'
		});
		// another team's page, or no link at the end: as written
		expect(splitTeamReport(now, 'other')).toBeNull();
		expect(
			splitTeamReport('正文\n\n[结果页](/teams/abc-123/conclusion)\n\n还有一段', 'abc-123')
		).toBeNull();
		expect(splitTeamReport('', 'abc-123')).toBeNull();
	});

	it('goes back to a cchclaude run like any other', () => {
		const stored = chat();
		stored.messages.notice.content = `[后台任务完成通知] cchclaude 运行 ${runId} 已结束，状态：question，Claude 会话：s-1。`;
		stored.messages.notice.hermes_notice = { source: 'cchclaude-runner', run_id: runId };
		expect(findHermesContinuation(stored)).toEqual({
			runner: 'cchclaude',
			runId,
			status: 'question'
		});
	});

	it('goes back to an anyclaude run like any other', () => {
		const stored = chat();
		stored.messages.notice.content = `[后台任务完成通知] anyclaude 运行 ${runId} 已结束，状态：error，Claude 会话：s-1。`;
		stored.messages.notice.hermes_notice = { source: 'anyclaude-runner', run_id: runId };
		expect(findHermesContinuation(stored)).toEqual({ runner: 'anyclaude', runId, status: 'error' });
	});

	it('goes back to an officlaude run like any other', () => {
		const stored = chat();
		stored.messages.notice.content = `[后台任务完成通知] officlaude 运行 ${runId} 已结束，状态：error，Claude 会话：s-1。`;
		stored.messages.notice.hermes_notice = { source: 'officlaude-runner', run_id: runId };
		expect(findHermesContinuation(stored)).toEqual({
			runner: 'officlaude',
			runId,
			status: 'error'
		});
	});

	it('finds nothing once anything else ends the chat', () => {
		// Still going: the launch reply is the last message.
		expect(findHermesContinuation({ ...chat(), currentId: 'launch' })).toBeNull();
		// Said since: hermes answered the next message.
		const answered = chat({
			next: { id: 'next', parentId: 'report', role: 'user', content: '多久一次？' },
			reply: { id: 'reply', parentId: 'next', role: 'assistant', done: true, content: '每季度' }
		});
		expect(findHermesContinuation({ ...answered, currentId: 'reply' })).toBeNull();
		// A report still streaming, a run that never started, a malformed id.
		const streaming = chat();
		streaming.messages.report.done = false;
		expect(findHermesContinuation(streaming)).toBeNull();
		expect(findHermesContinuation(chat({}, 'quota_blocked'))).toBeNull();
		const odd = chat();
		odd.messages.notice.content = '[后台任务完成通知] reclaude 运行 ../x 已结束，状态：success。';
		expect(findHermesContinuation(odd)).toBeNull();
		expect(findHermesContinuation(null)).toBeNull();
	});

	it('sends "直接" back to the run, and anything picked as picked', () => {
		const continuation = findHermesContinuation(chat());
		const panel = { dispatch: '', model: 'claude-chat', provider: 'p' } as const;
		expect(hermesOptionsForMessage(panel, continuation, '多久一次？')).toEqual({
			dispatch: 'reclaude',
			model: 'claude-chat',
			provider: 'p',
			continue_run: runId
		});
		// "直接" picked on purpose: hermes answers.
		expect(hermesOptionsForMessage({ ...panel, dispatch: 'hermes' }, continuation, 'x')).toEqual(
			panel
		);
		// A runner picked: a new task, as before.
		expect(hermesOptionsForMessage({ ...panel, dispatch: 'codex' }, continuation, 'x')).toEqual({
			...panel,
			dispatch: 'codex'
		});
		// A typed command wins; no report at the end: hermes, as before.
		expect(
			hermesOptionsForMessage(panel, continuation, '/codex 新任务').continue_run
		).toBeUndefined();
		expect(hermesOptionsForMessage(panel, null, 'x')).toEqual(panel);
	});

	it('offers one-tap replies under the report: 按推荐做 (and 发布) or 继续', () => {
		const replies = (history: Parameters<typeof findHermesContinuation>[0]) =>
			hermesQuickReplies(findHermesContinuation(history), history).map((r) => r.text);
		const withReport = (content: string, status = 'success', runner = 'reclaude') => {
			const history = chat({}, status);
			history.messages.notice.content = `[后台任务完成通知] ${runner} 运行 ${runId} 已结束，状态：${status}，Claude 会话：s-1。`;
			history.messages.notice.hermes_notice = { source: `${runner}-runner`, run_id: runId };
			history.messages.report.content = content;
			return history;
		};
		const recommend = ['按你推荐的做', '按你推荐的做，按发布流程做'];
		const list = '\n\n建议清单：\n- [ ] 1. 加监控：掉线时提醒';
		// Done, with a suggestion list: both; the publishing one says so on its label.
		expect(replies(withReport(`✅ reclaude 运行 x · 已完成\n\n全部上线。${list}`))).toEqual(recommend);
		const offered = hermesQuickReplies(findHermesContinuation(withReport(list)), withReport(list));
		expect(offered.map((r) => r.label)).toEqual(['按推荐做', '按推荐做并发布']);
		expect(offered[1].release).toBe(true);
		expect(offered[1].label).toContain('发布');
		// Without a list, none. The text is not read for hints: all of these were taken for open
		// work once, the last by the report that explained the rule (2026-12-31).
		for (const text of [
			'全部完成，已上线。',
			'- **改动**：标题、自动分组和追问建议不受影响。\n- **清理**：建议 #303 已标为做完。',
			'- **剩余**：\n  - 没有数据库迁移，没有已知风险。',
			'已提交，未推送',
			'明确写了“未部署”“需要你决定”这类话时才出现，不列清单的要你自己回一句。'
		]) {
			expect(replies(withReport(`✅ officlaude 运行 x · 已完成\n\n${text}`)), text).toEqual([]);
		}
		// It asked: both, whatever the wording.
		expect(replies(withReport('❓ 等你决定\n\nQUESTION: 用 A 还是 B？', 'question'))).toEqual(recommend);
		// Ran out of turns, stopped, failed, timed out: 继续, or another runner takes it over.
		const handoffs = ['officlaude', 'offiagy', 'codex'].map((to) => `/${to} 接手 ${runId}`);
		for (const status of ['max_turns', 'stopped', 'error', 'timeout']) {
			expect(replies(withReport('⏸ 没跑完，建议继续', status))).toEqual(['继续', ...handoffs]);
		}
		// Never from a runner to itself.
		expect(replies(withReport('⏸ 没跑完', 'error', 'codex'))).toEqual(['继续', ...handoffs.slice(0, 2)]);
		// Parked until the quota resets: it goes on by itself, unless somebody else is to do it now.
		const parked = withReport('⏳ reclaude 运行 x · 额度用完，暂停中，约 21:00 自动接着跑（不用管）', 'error');
		expect(replies(parked)).toEqual(handoffs);
		const [first] = hermesQuickReplies(findHermesContinuation(parked), parked);
		expect(first.label).toBe('换 官方 Claude 接手');
		expect(first.hint).toContain('不等额度重置');
		expect(first.release).toBeUndefined();
		// Sent as typed: a command, so it does not go back to the old run as a follow-up.
		expect(
			hermesOptionsForMessage(EMPTY_HERMES_RUN_OPTIONS, findHermesContinuation(parked), first.text)
				.continue_run
		).toBeUndefined();
		// A codex review: a verdict, not a plan to carry out — even with 建议 in it.
		for (const verdict of ['审计通过', '审计发现问题', '审计受阻（环境阻断）']) {
			expect(
				replies(withReport(`✅ codex 运行 ${runId} · ${verdict}\ngpt-5\n\n建议：补测试`, 'success', 'codex'))
			).toEqual([]);
		}
		// codex doing work (not a review) recommends like any runner.
		expect(replies(withReport(`✅ codex 运行 x · 已完成${list}`, 'success', 'codex'))).toEqual(
			recommend
		);
		// The session copy: the digest rides on the notice after its own lines.
		const session = withReport('', 'success', 'codex');
		session.messages.notice.content += `\n（下面的报告已由 runner 直接发给用户）\n\n✅ codex 运行 ${runId} · 审计发现问题\n\n建议修复`;
		expect(replies(session)).toEqual([]);
		const sessionWork = withReport('');
		sessionWork.messages.notice.content += `\n（下面的报告已由 runner 直接发给用户）\n\n✅ 已完成${list}`;
		expect(replies(sessionWork)).toEqual(recommend);
		// No run to go back to, or the status unknown (a notice stored without its text): none.
		expect(hermesQuickReplies(null, chat())).toEqual([]);
		const stored = chat();
		stored.messages.notice.content = '通知';
		stored.messages.notice.hermes_notice = { source: 'codex-runner', run_id: runId };
		stored.messages.report.content = '建议部署';
		expect(replies(stored)).toEqual([]);
		expect(replies({ ...withReport('建议部署'), currentId: 'launch' })).toEqual([]);
	});

	it('puts the command of a running task in front of the draft, one at a time', () => {
		const handoff = `/offiagy 接手 ${runId} `;
		expect(withRunCommand(handoff, '')).toBe(handoff);
		expect(withRunCommand('/codex 补充 ', '先别动首页')).toBe('/codex 补充 先别动首页');
		// Another button, or the same again: the command is replaced, the words stay.
		expect(withRunCommand(handoff, '/codex 补充 先别动首页')).toBe(`${handoff}先别动首页`);
		expect(withRunCommand(`/officlaude 接手 ${runId}-a1 `, `${handoff}先别动首页`)).toBe(
			`/officlaude 接手 ${runId}-a1 先别动首页`
		);
		expect(withRunCommand('/codex 改 ', '/codex 改')).toBe('/codex 改 ');
		// Anything else the draft starts with is the user's own.
		expect(withRunCommand('/codex 改 ', '/codex 改一下标题')).toBe('/codex 改 /codex 改一下标题');
		expect(withRunCommand('/codex 改 ', '第一行\n/codex 补充 引用')).toBe(
			'/codex 改 第一行\n/codex 补充 引用'
		);
	});

	it('finds the suggestion list in the report, or in the digest its notice carries', () => {
		const list = '看过了。\n\n建议清单：\n- [x] 1. 加监控：掉线时提醒\n- [ ] 2. 重构设置页';
		const titles = (history: ReturnType<typeof chat>) =>
			hermesSuggestions(findHermesContinuation(history), history).map((item) => item.title);
		const history = chat();
		history.messages.report.content = list;
		expect(titles(history)).toEqual(['加监控', '重构设置页']);
		history.messages.report.content = '看过了。';
		expect(titles(history)).toEqual([]);
		history.messages.notice.content += `\n（下面的报告已由 runner 直接发给用户）\n\n${list}`;
		expect(titles(history)).toEqual(['加监控', '重构设置页']);
		// A run that broke off is taken up with 继续, not picked from.
		const failed = chat({}, 'error');
		failed.messages.report.content = list;
		expect(titles(failed)).toEqual([]);
	});

	it('offers the choices of a run that stopped to ask, and of no other', () => {
		const asked = 'QUESTION:\n1. 旧配置？\n   - A. 保留（推荐）\n   - B. 清理';
		const count = (history: ReturnType<typeof chat>) =>
			hermesQuestions(findHermesContinuation(history), history).length;
		const question = chat({}, 'question');
		question.messages.report.content = asked;
		expect(count(question)).toBe(1);
		question.messages.report.content = '看过了。';
		expect(count(question)).toBe(0);
		question.messages.notice.content += `\n（下面的报告已由 runner 直接发给用户）\n\n${asked}`;
		expect(count(question)).toBe(1);
		const done = chat();
		done.messages.report.content = asked;
		expect(count(done)).toBe(0);
	});

	// Same cases as Hermes tests/gateway/test_runner_buttons.py (proposes): both sides keep one
	// rule, so a change here goes there too.
	it('tells a report that proposes something from one that does not', () => {
		for (const text of [
			'建议先修侧栏搜索',
			'这次没有改任何配置。要我改第 1 条的话，回一句就行',
			'- **剩余**：QQ 端还没适配',
			'已提交，未推送',
			'如果同意就回「做」，我按这个顺序改',
			'- **待你决定**：听完告诉我选哪个'
		]) {
			expect(reportProposes(text), text).toBe(true);
		}
		for (const text of [
			'都做完并上线了',
			'按上次的推荐，`conclusion.py` 没有改。',
			'已经按建议改好并上线',
			'**ark 渠道不用再调**：上次我建议把它排到最后',
			'- **剩余风险**：真机没看过',
			'- **剩余**：无',
			'没有遗留问题，也没有其他建议',
			'可以放行，没有需要你拍板的问题',
			'会自动接着跑，不需要你来做什么',
			'**官方 Claude 额度**：5 小时 剩余 **84%**',
			'全部完成。\n\n**Obsidian 归档（项目/HaloWebUI）**\n建议以后定期复查'
		]) {
			expect(reportProposes(text), text).toBe(false);
		}
	});

	it('offers the model still to be asked, and one summary once two gave an opinion', () => {
		const about = `（对象 officlaude 运行 ${runId}）`;
		const ids = ['20260927-010000-aaaaaaaa', '20260927-020000-bbbbbbbb', '20260927-030000-cccccccc'];
		const history: {
			currentId: string;
			messages: Record<string, { content: string; [key: string]: unknown }>;
		} = { currentId: '', messages: {} };
		const add = (runner: string, n: number, end: string, status = 'success') => {
			const parentId = history.currentId || null;
			history.messages[`n${n}`] = {
				id: `n${n}`,
				parentId,
				role: 'user',
				content: `[后台任务完成通知] ${runner} 运行 ${ids[n]} 已结束，状态：${status}。`,
				hermes_notice: { source: `${runner}-runner`, run_id: ids[n] }
			};
			history.messages[`r${n}`] = {
				id: `r${n}`,
				parentId: `n${n}`,
				role: 'assistant',
				done: true,
				content: `🔍 ${runner} 运行 ${ids[n]} · ${end}\n\n建议清单：\n- [x] 1. 加监控`
			};
			history.currentId = `r${n}`;
		};
		const reviews = () => hermesReviewReplies(findHermesContinuation(history), history);
		add('codex', 0, `复核完成${about}`);
		expect(reviews()).toEqual([{ label: '再让 Gemini 复核', text: `/offiagy 复核 ${runId}` }]);
		add('offiagy', 1, `复核完成${about}`);
		expect(reviews()).toEqual([
			{ label: '汇总 2 份复核', text: `/officlaude 汇总复核 ${runId}` }
		]);
		// Another version of the first one was about another report: not counted.
		history.messages.r0.content = history.messages.r0.content.replace(runId, ids[2]);
		expect(reviews()).toEqual([{ label: '再让 Codex 复核', text: `/codex 复核 ${runId}` }]);
		// The two of a 联合复核: the second one and the summary come by themselves.
		const going = (end: string) => `复核完成${about.replace('）', `，${end}）`)}`;
		add('codex', 0, going('等另一份'));
		expect(reviews()).toEqual([]);
		add('offiagy', 1, going('正在汇总'));
		expect(reviews()).toEqual([]);
		add('officlaude', 2, `复核汇总完成${about}`);
		expect(reviews()).toEqual([]);
	});

	it('hands picked suggestions to another runner', () => {
		expect(hermesHandoffRunners('codex')).toEqual(['officlaude', 'offiagy']);
		expect(hermesHandoffRunners('reclaude')).toHaveLength(3);
		expect(hermesHandoffText('codex', runId, '做建议清单第 1 项')).toBe(
			`/codex 接手 ${runId} 做建议清单第 1 项`
		);
	});

	it('offers other models for a second opinion, and the pages the report says to open', () => {
		const history = chat();
		const reviews = () => hermesReviewReplies(findHermesContinuation(history), history);
		const report = (text: string) => (history.messages.report.content = text);
		report('✅ reclaude 运行 x · 已完成\n\n建议清单：\n- [x] 1. 加监控：掉线时提醒');
		expect(reviews()).toEqual([
			{ label: '🔍 联合复核（Codex + Gemini）', text: `/officlaude 联合复核 ${runId}` },
			{ label: '让 Codex 复核', text: `/codex 复核 ${runId}` },
			{ label: '让 Gemini 复核', text: `/offiagy 复核 ${runId}` }
		]);
		report('✅ 已完成\n\nRESULT: 改好并上线了。\n\n使用说明：\n- 反馈\n  - 打开：https://chat.example.com/');
		expect(reviews()).toHaveLength(3);
		expect(hermesReportLinks(findHermesContinuation(history), history)).toEqual([
			{ title: '反馈', url: 'https://chat.example.com/' }
		]);
		// A plain answer, and a second opinion itself: none.
		report('✅ reclaude 运行 x · 已完成\n\n现在是 25 度。');
		expect(reviews()).toEqual([]);
		report('🔍 reclaude 运行 x · 复核完成\n\n建议清单：\n- [x] 1. 加监控');
		expect(reviews()).toEqual([]);
		report('🔍 reclaude 运行 x · 审计通过\n\n建议清单：\n- [x] 1. 加监控');
		expect(reviews()).toEqual([]);
		const failed = chat({}, 'error');
		failed.messages.report.content = 'RESULT: 没做完';
		expect(hermesReviewReplies(findHermesContinuation(failed), failed)).toEqual([]);
	});

	it('keeps the resolved choice on the message, never in the chat', () => {
		const sent = { dispatch: 'reclaude', model: '', provider: '', continue_run: runId } as const;
		expect(normalizeHermesRunOptions(sent)).toEqual(sent);
		expect(hermesRunOptionsForRequest(sent)).toEqual({ dispatch: 'reclaude', continue_run: runId });
		// Regenerating goes back to the same run.
		expect(hermesOptionsForReply(sent, EMPTY_HERMES_RUN_OPTIONS)).toEqual(sent);
		expect(hermesOptionsToKeep(sent)).toEqual(EMPTY_HERMES_RUN_OPTIONS);
		expect(hermesOptionsToKeep({ dispatch: 'hermes', model: '', provider: '' })).toEqual(
			EMPTY_HERMES_RUN_OPTIONS
		);
		// Only a run id, and only with a runner.
		expect(normalizeHermesRunOptions({ dispatch: 'reclaude', continue_run: '../x' })).toEqual({
			dispatch: 'reclaude',
			model: '',
			provider: ''
		});
		expect(
			normalizeHermesRunOptions({ dispatch: '', continue_run: runId }).continue_run
		).toBeUndefined();
		// Taken back into the input: the panel goes back to following the chat.
		expect(hermesDispatchToRestore(sent)).toBe('');
		expect(hermesDispatchToRestore({ dispatch: 'agy' })).toBe('agy');
	});

	it('labels the reply with the run it went back to', () => {
		const continued = describeHermesReply(
			{
				active: false,
				dispatch: 'reclaude',
				fast_dispatch: true,
				runner_run_id: `${runId}-a1`,
				continued_from: runId
			},
			{ dispatch: 'reclaude', model: '', provider: '', continue_run: runId }
		);
		expect(continued?.label).toBe('reclaude · 接着上次');
		expect(continued?.title).toContain(`交回 reclaude 运行 ${runId} 的原会话继续`);
		// Hermes' model took it after all (the run was still going): say who answered.
		const answered = describeHermesReply(
			{ active: false, dispatch: 'reclaude', model: 'gpt-chat' },
			{ dispatch: 'reclaude', model: '', provider: '', continue_run: runId }
		);
		expect(answered?.label).toBe('未交回 reclaude · gpt-chat');
		expect(answered?.fallback).toBe(true);
		expect(answered?.title).toContain(`没能直接交回 reclaude 运行 ${runId}，由 Hermes 处理`);
		expect(answered?.title).not.toContain('模型只管 Hermes 这一轮');
		// No model recorded either: the header still says it.
		expect(
			describeHermesReply(
				{ active: false, dispatch: 'reclaude' },
				{ dispatch: 'reclaude', model: '', provider: '', continue_run: runId }
			)?.label
		).toBe('未交回 reclaude');
	});
});

describe('a new chat defaults to direct Hermes', () => {
	it('sends its first message directly to Hermes, while manual 自动分流 remains single-message', () => {
		expect(NEW_CHAT_HERMES_RUN_OPTIONS).toEqual({ dispatch: '', model: '', provider: '' });
		expect(hermesOptionsForMessage(NEW_CHAT_HERMES_RUN_OPTIONS, null, '看下日志').dispatch).toBe('');
		expect(hermesRunOptionsForRequest(NEW_CHAT_HERMES_RUN_OPTIONS)).toBeNull();
		// Manual 自动分流 still dispatches that message, respects /commands, and resets afterward.
		const autoOptions = { ...NEW_CHAT_HERMES_RUN_OPTIONS, dispatch: 'auto' as const };
		expect(hermesOptionsForMessage(autoOptions, null, '看下日志').dispatch).toBe('auto');
		expect(hermesOptionsForMessage(autoOptions, null, '/reclaude 修 bug').dispatch).toBe('');
		expect(hermesOptionsToKeep(autoOptions).dispatch).toBe('');
		expect(hermesRunOptionsForRequest(autoOptions)).toEqual({ dispatch: 'auto' });
	});
});

describe('方式 with a model other than Hermes', () => {
	const options = (dispatch: string, model = 'gpt-chat') =>
		({ dispatch, model, provider: model ? 'custom' : '' }) as any;

	it('only 精答, 讨论 and 协作 work with every model; 自动 and the runners stay Hermes\'', () => {
		for (const dispatch of ['answer', 'discuss', 'team']) {
			expect(isPortableModeDispatch(dispatch)).toBe(true);
		}
		for (const dispatch of ['auto', 'hermes', 'reclaude', 'codex', 'officlaude', '', undefined]) {
			expect(isPortableModeDispatch(dispatch)).toBe(false);
		}
	});

	it('a message carries the 方式 alone: no Hermes model, no runner, no 自动', () => {
		expect(modeOptionsForMessage(options('answer'), '租房押金多久退')).toEqual({
			dispatch: 'answer',
			model: '',
			provider: ''
		});
		expect(modeOptionsForMessage(options('team'), 'x')?.dispatch).toBe('team');
		for (const dispatch of ['auto', 'codex', 'hermes', '']) {
			expect(modeOptionsForMessage(options(dispatch), 'x')).toBeNull();
		}
		expect(modeOptionsForMessage(null, 'x')).toBeNull();
	});

	it('a command typed into the message wins, a path does not', () => {
		expect(modeOptionsForMessage(options('discuss'), '/model gpt-5')).toBeNull();
		expect(modeOptionsForMessage(options('discuss'), '  /work 做个页面')).toBeNull();
		expect(modeOptionsForMessage(options('discuss'), '/root/app/x.txt 是什么')?.dispatch).toBe(
			'discuss'
		);
	});

	it('the request body gets {dispatch} only, and nothing for anything else', () => {
		expect(modeOptionsForRequest(options('discuss'))).toEqual({ dispatch: 'discuss' });
		expect(
			modeOptionsForRequest({ dispatch: 'team', continue_run: '20260930-112556-677bec3c' })
		).toEqual({ dispatch: 'team' });
		// 协作 says what becomes of the code it changes; nothing else carries that
		expect(modeOptionsForRequest({ dispatch: 'team', delivery: 'manual' })).toEqual({ dispatch: 'team', delivery: 'manual' });
		expect(modeOptionsForMessage({ dispatch: 'team', model: 'm', provider: '', delivery: 'analysis' }, '看下')?.delivery).toBe('analysis');
		expect(modeOptionsForRequest({ dispatch: 'team', delivery: 'push' })).toEqual({ dispatch: 'team' });
		expect(modeOptionsForRequest({ dispatch: 'discuss', delivery: 'manual' })).toEqual({ dispatch: 'discuss' });
		expect(hermesOptionsToKeep({ dispatch: 'team', delivery: 'manual' })).not.toHaveProperty('delivery');
		expect(modeOptionsForRequest(options('codex'))).toBeNull();
		expect(modeOptionsForRequest(options('auto'))).toBeNull();
		expect(modeOptionsForRequest(null)).toBeNull();
	});

	it('switching away from Hermes takes a runner, 自动 and "Hermes 自己" back to 直接', () => {
		for (const dispatch of ['reclaude', 'codex', 'offiagy', 'auto', 'hermes'] as const) {
			expect(dispatchForModel(dispatch, false)).toBe('');
			expect(dispatchForModel(dispatch, true)).toBe(dispatch);
		}
		for (const dispatch of ['answer', 'discuss', 'team', ''] as const) {
			expect(dispatchForModel(dispatch, false)).toBe(dispatch);
			expect(dispatchForModel(dispatch, true)).toBe(dispatch);
		}
	});
});
