/**
 * 后台出错 · 星舰急诊室 (FaultDoctor):
 * Deterministic error triage rendered alongside `HermesErrorRecovery.svelte` when a Hermes/runner
 * reply ends in error. Classifies common failure causes (quota, gateway restart, timeout, context
 * overflow, guard block) and recommends the safest recovery button — never auto-retries or alters
 * real recovery behavior. Awards a consolation salvage perk when the user initiates recovery.
 */
import type { OrbitSave } from '$lib/apis/hermes';
import { marked, MEDIC_COINS, takePerk } from './perk';
import { add, num } from './save';

export type FaultKind = 'quota' | 'gateway' | 'timeout' | 'context' | 'guard' | 'unknown';
export type RecoveryMove = 'continue' | 'switch' | 'fresh';

export interface FaultDiagnosis {
	kind: FaultKind;
	badge: string;
	title: string;
	summary: string;
	recommended: RecoveryMove;
	actionHint: string;
}

export function diagnoseHermesError(errorText: string): FaultDiagnosis {
	const raw = (errorText || '').trim();
	const low = raw.toLowerCase();

	if (/(429|rate\s*limit|quota|spending\s*limit|insufficient|额度|限流|配额|用完)/i.test(low)) {
		return {
			kind: 'quota',
			badge: '⛽',
			title: '燃料/额度受限',
			summary: '当前模型或账号触发了速率限制或额度上限。',
			recommended: 'switch',
			actionHint: '建议点「换模型重试」，切到另一条可用线路最快'
		};
	}

	if (/(context\s*length|maximum\s*context|too\s*long|token\s*limit|上下文|过长|超限)/i.test(low)) {
		return {
			kind: 'context',
			badge: '📦',
			title: '上下文记忆舱满载',
			summary: '本轮对话或工具输出超出了当前模型的上下文上限。',
			recommended: 'fresh',
			actionHint: '建议换更大窗口模型重试，或总结后新开对话继续'
		};
	}

	if (/(timeout|timed\s*out|deadline|504|gateway\s*timeout|超时)/i.test(low)) {
		return {
			kind: 'timeout',
			badge: '⏱️',
			title: '航段等待超时',
			summary: '上游模型或后台命令响应时间超过了单次等待窗口。',
			recommended: 'continue',
			actionHint: '建议直接点「继续」，沿当前会话进度无缝续跑'
		};
	}

	if (/(502|503|econnrefused|econnreset|broken\s*pipe|fetch\s*failed|disconnected|restart|重启|断连|断开|不可达|网关)/i.test(low)) {
		return {
			kind: 'gateway',
			badge: '📡',
			title: '中继信号波动或重启',
			summary: '网关/Hermes 服务刚经历短暂重启或网络抖动，上下文通常还在。',
			recommended: 'continue',
			actionHint: '直接点「继续」大概率即可原地接回'
		};
	}

	if (/(403|forbidden|permission|denied|blocked|estop|pause|权限|拒绝|暂停|拦截|护栏)/i.test(low)) {
		return {
			kind: 'guard',
			badge: '🛡️',
			title: '触发安全或权限护栏',
			summary: '命令执行被权限策略、暂停开关或审批护栏拦截。',
			recommended: 'continue',
			actionHint: '先确认上方拦截原因，再决定点「继续」或调整指令'
		};
	}

	return {
		kind: 'unknown',
		badge: '🩺',
		title: '航程中途异常',
		summary: raw ? raw.slice(0, 72) + (raw.length > 72 ? '…' : '') : '这次执行未能顺利收尾。',
		recommended: 'continue',
		actionHint: '可先点「继续」原地接回；若再次报错建议「换模型重试」'
	};
}

export const medicRewarded = (s: OrbitSave, key: string) => marked(s, 'medic', key);

/** Claim a salvage/recovery perk when the user starts fixing a failed reply (call inside `change`). */
export function claimMedicReward(s: OrbitSave, key: string, kind: FaultKind): number {
	if (!key) return 0;
	const fresh = !marked(s, 'medic', key);
	const paid = takePerk(s, 'medic', key, MEDIC_COINS);
	if (fresh) {
		add(s, 'medic.fixed');
		add(s, `medic.k.${kind}`);
	}
	return paid;
}

export function medicStatsOf(s: OrbitSave) {
	return {
		fixed: num(s, 'medic.fixed') || num(s, 'perk.medic')
	};
}
