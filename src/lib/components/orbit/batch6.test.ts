// Unit tests for 玩法融入正事第六批:
// 对话分拣快闪赛 (chat-sort), 出征沙盘体检 (plan-audit), 舰桥清舱值班 (inbox-sweep),
// 星舰急诊室 (fault-doctor), 暗房配方预热与盲盒 (prompt-forge), 记忆舱压舱 (memory-vault),
// and plays registry.
import { describe, expect, it } from 'vitest';
import { emptySave } from './save';
import {
	claimSortReward,
	sortStatsOf,
	suggestFolderForChat,
	unfiledChatsOf
} from './chat-sort';
import {
	auditTeamPlan,
	buildPlanReplanNote,
	claimAuditReward,
	auditStatsOf
} from './plan-audit';
import {
	analyzeInboxSweep,
	claimSweepReward,
	sweepClaimedToday,
	sweepStatsOf
} from './inbox-sweep';
import {
	claimMedicReward,
	diagnoseHermesError,
	medicStatsOf
} from './fault-doctor';
import {
	buildUpgradedPrompt,
	claimForgeReward,
	dealForgeCards,
	forgeStatsOf,
	pickBlindBoxItems
} from './prompt-forge';
import {
	claimVaultHandoffReward,
	vaultStatsOf,
	vaultStatusOf
} from './memory-vault';
import { plays } from './plays';
import {
	AUDIT_COINS,
	FORGE_COINS,
	MEDIC_COINS,
	SORT_COINS,
	SWEEP_COINS,
	VAULT_COINS
} from './perk';

describe('chat-sort (对话分拣快闪赛 #386)', () => {
	it('matches folders by direct name token or curated topic hints and tracks streak + coins', () => {
		const folders = [
			{ id: 'f-halo', name: 'HaloWebUI 开发' },
			{ id: 'f-img', name: '图片生成' },
			{ id: 'f-ops', name: '服务器与 Hermes 运维' },
			{ id: 'f-code', name: '编程与技术问答' }
		];

		expect(suggestFolderForChat({ id: 'c1', title: '修复 HaloWebUI 折叠屏动画闪烁' }, folders)?.folderId).toBe('f-halo');
		expect(suggestFolderForChat({ id: 'c2', title: '画一张赛博朋克风格的海报' }, folders)?.folderId).toBe('f-img');
		expect(suggestFolderForChat({ id: 'c3', title: '排查 nginx 与 docker 容器磁盘告警' }, folders)?.folderId).toBe('f-ops');
		expect(suggestFolderForChat({ id: 'c4', title: 'SQLite WAL checkpoint 慢查询优化' }, folders)?.folderId).toBe('f-code');

		const unfiled = unfiledChatsOf(
			[
				{ id: 'a', folder_id: null },
				{ id: 'b', folder_id: 'f-halo' },
				{ id: 'c', folder_id: null }
			],
			new Set(['c'])
		);
		expect(unfiled.map((x) => x.id)).toEqual(['a']);

		const s = emptySave();
		expect(claimSortReward(s, 'sort-r1', 5, 4)).toBe(SORT_COINS);
		expect(claimSortReward(s, 'sort-r1', 5, 4)).toBe(0);
		expect(sortStatsOf(s)).toEqual({ rounds: 1, moved: 5, bestStreak: 4 });
	});
});

describe('plan-audit (协作台出征沙盘体检)', () => {
	it('detects structural blind spots, builds replan note, and settles reward once per team', () => {
		const report = auditTeamPlan({
			teamId: 'tm-1',
			tasks: [
				{ key: '1', title: '写前端组件', description: '实现表单', member: 'A' },
				{ key: '2', title: '改后端接口', description: '新增字段', member: 'A' },
				{ key: '3', title: '改样式布局', description: '调间距', member: 'A' },
				{ key: '4', title: '更新文案', description: '改提示语', member: 'B' }
			],
			members: [
				{ name: 'A', executor: 'claude', blocked: false, changed: true },
				{ name: 'B', executor: 'codex', blocked: true, changed: false }
			],
			layersCount: 4,
			widestLayer: 1,
			repoChange: true,
			autoDeploy: true,
			hasReview: false
		});

		expect(report.tone).toBe('alert');
		const ids = report.findings.map((f) => f.id);
		expect(ids).toContain('blocked-runner');
		expect(ids).toContain('missing-verify');
		expect(ids).toContain('deploy-no-review');
		expect(ids).toContain('runner-fallback');
		expect(ids).toContain('member-overload');
		expect(ids).toContain('serial-chain');

		const note = buildPlanReplanNote(report.findings, {
			'missing-verify': 'fix',
			'deploy-no-review': 'fix',
			'serial-chain': 'ok'
		});
		expect(note).toContain('测试与回归验收');
		expect(note).toContain('独立审查');
		expect(note).not.toContain('并行执行');

		const s = emptySave();
		expect(claimAuditReward(s, 'tm-1', report.findings.length, 2)).toBe(AUDIT_COINS);
		expect(claimAuditReward(s, 'tm-1', report.findings.length, 2)).toBe(0);
		expect(auditStatsOf(s)).toEqual({ runs: 1, flagged: 2 });
	});
});

describe('inbox-sweep (任务收件箱舰桥清舱)', () => {
	it('tracks session clearing progress and grants once-daily Inbox Zero reward', () => {
		const busy = analyzeInboxSweep({ attention: 2, running: 1, unread: 1, ended: 10, failed: 0 }, 5);
		expect(busy.isZero).toBe(false);
		expect(busy.pendingTotal).toBe(3);
		expect(busy.tone).toBe('busy');
		expect(busy.progressPct).toBe(40);

		const clear = analyzeInboxSweep({ attention: 0, running: 2, unread: 0, ended: 12, failed: 0 }, 5);
		expect(clear.isZero).toBe(true);
		expect(clear.tone).toBe('clear');

		const s = emptySave();
		const now = Date.UTC(2027, 0, 1, 12, 0, 0);
		expect(sweepClaimedToday(s, now)).toBe(false);
		expect(claimSweepReward(s, 3, now)).toBe(SWEEP_COINS);
		expect(sweepClaimedToday(s, now)).toBe(true);
		expect(claimSweepReward(s, 3, now)).toBe(0);
		expect(sweepStatsOf(s)).toEqual({ days: 1, cleared: 3 });
	});
});

describe('fault-doctor (星舰急诊室)', () => {
	it('diagnoses quota, gateway, timeout, context, guard errors and awards medic perk once', () => {
		expect(diagnoseHermesError('HTTP 429 rate limit exceeded').kind).toBe('quota');
		expect(diagnoseHermesError('HTTP 429 rate limit exceeded').recommended).toBe('switch');
		expect(diagnoseHermesError('Gateway 502 bad gateway / service restart').kind).toBe('gateway');
		expect(diagnoseHermesError('Request timed out after 180s').kind).toBe('timeout');
		expect(diagnoseHermesError('maximum context length exceeded').kind).toBe('context');
		expect(diagnoseHermesError('command blocked by permission guard').kind).toBe('guard');

		const s = emptySave();
		expect(claimMedicReward(s, 'msg-err-1', 'quota')).toBe(MEDIC_COINS);
		expect(claimMedicReward(s, 'msg-err-1', 'quota')).toBe(0);
		expect(medicStatsOf(s)).toEqual({ fixed: 1 });
	});
});

describe('prompt-forge (暗房预热手牌 & 灵感盲盒)', () => {
	it('deals 3 cards prioritizing missing visual dimensions, upgrades prompt, and picks 3 blind-box items', () => {
		const cards = dealForgeCards('一只在书桌上打盹的小橘猫', 0);
		expect(cards).toHaveLength(3);
		expect(new Set(cards.map((c) => c.dim)).size).toBe(3);

		const upgraded = buildUpgradedPrompt('一只小橘猫，', cards.slice(0, 2));
		expect(upgraded).toContain('一只小橘猫');
		expect(upgraded).toContain(cards[0].snippet);

		const box = pickBlindBoxItems(
			[{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }, { id: '5' }],
			42,
			3
		);
		expect(box).toHaveLength(3);
		expect(new Set(box.map((x) => x.id)).size).toBe(3);

		const s = emptySave();
		expect(claimForgeReward(s, 'fg-1')).toBe(FORGE_COINS);
		expect(claimForgeReward(s, 'fg-1')).toBe(0);
		expect(forgeStatsOf(s)).toEqual({ mixes: 1 });
	});
});

describe('memory-vault (长对话记忆舱压舱)', () => {
	it('maps context ratios to pressure levels and rewards safe handoff above 65%', () => {
		expect(vaultStatusOf(0.2).level).toBe('safe');
		expect(vaultStatusOf(0.55).level).toBe('steady');
		expect(vaultStatusOf(0.72).level).toBe('warn');
		expect(vaultStatusOf(0.91).level).toBe('critical');

		const s = emptySave();
		// Low ratio handoff does not pay
		expect(claimVaultHandoffReward(s, 'chat-low', 0.3)).toBe(0);
		// High pressure handoff pays once
		expect(claimVaultHandoffReward(s, 'chat-hi', 0.78)).toBe(VAULT_COINS);
		expect(claimVaultHandoffReward(s, 'chat-hi', 0.78)).toBe(0);
		expect(vaultStatsOf(s)).toEqual({ handoffs: 1 });
	});
});

describe('plays registry includes all 6 batch 6 modules', () => {
	it('registers chat-sort, plan-audit, inbox-sweep, fault-doctor, prompt-forge, memory-vault', () => {
		const ids = new Set(plays.map((p) => p.id));
		for (const id of ['chat-sort', 'plan-audit', 'inbox-sweep', 'fault-doctor', 'prompt-forge', 'memory-vault']) {
			expect(ids.has(id)).toBe(true);
		}
	});
});
