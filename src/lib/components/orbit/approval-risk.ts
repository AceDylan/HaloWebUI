/** Static risk grading and pilot detection for Hermes command approvals (HermesApprovalDialog).
 * Purely deterministic client-side hints — never alters the command text or weakens approval guards. */
import { pilotOf } from './pilots';

export type ApprovalRiskLevel = 'low' | 'medium' | 'high';

export interface ApprovalRisk {
	level: ApprovalRiskLevel;
	badge: string;
	label: string;
	summary: string;
}

const HIGH_PATTERNS: RegExp[] = [
	/(?:^|[\s;&|])rm(?:\s|$)/i,
	/\b(mkfs|dd|shred|wipefs|fdisk|parted|reboot|shutdown|poweroff|halt)\b/i,
	/\bgit\s+(push|reset\s+--hard|clean\s+-[a-z]*f|branch\s+-D)\b/i,
	/\bdocker\s+(rm|rmi|stop|restart|kill|system\s+prune|volume\s+rm)\b/i,
	/\bdocker\s+compose\s+(up|down|restart|stop|rm)\b/i,
	/\bsystemctl\s+(stop|restart|disable|mask|reload|daemon-reload)\b/i,
	/(?:^|[\s;&|])(sudo|su|chmod|chown|chgrp|kill|killall|pkill)\b/i,
	/\bdeploy\.sh\b/i,
	/\b(drop\s+table|delete\s+from|truncate\s+table)\b/i,
	/>{1,2}\s*\/(etc|root|usr|var|boot|lib)\b/i
];

const READONLY_SINGLE =
	/^(ls|ll|cat|head|tail|wc|grep|egrep|fgrep|rg|ag|stat|file|which|type|pwd|id|whoami|uname|date|uptime|df|du|free|ps|ss|ip|env|printenv|echo|printf|sort|uniq|cut|tr|awk|jq|journalctl)\b/i;

const READONLY_COMPOUND =
	/^(git\s+(status|log|diff|show|branch|tag|rev-parse|remote\s+-v)|docker\s+(ps|logs|inspect|images|info|version)|systemctl\s+(status|is-active|list-units|list-timers)|find\b)/i;

const WRITE_OR_MUTATE_HINT =
	/(^|[^0-9])>{1,2}|\btee\b|\bsed\s+-[a-z]*i\b|\bfind\b.*\s-(delete|exec|execdir)\b|\bcurl\b.*(-X\s*(POST|PUT|DELETE|PATCH)|-d\b|--data)/i;

function isSegmentReadOnly(segment: string): boolean {
	const trimmed = segment.trim().replace(/^[A-Za-z_][A-Za-z0-9_]*=[^\s]+\s+/, '');
	if (!trimmed) return true;
	if (WRITE_OR_MUTATE_HINT.test(trimmed)) return false;
	return READONLY_SINGLE.test(trimmed) || READONLY_COMPOUND.test(trimmed);
}

/** Grade a command into low (read-only), medium (normal edit/script), or high (destructive/deploy/privileged). */
export function classifyApprovalRisk(
	command: string | null | undefined,
	description?: string | null
): ApprovalRisk {
	const cmd = String(command ?? '').trim();
	const combined = `${cmd}\n${description ?? ''}`;

	if (!cmd) {
		return {
			level: 'medium',
			badge: '黄牌',
			label: '待核实操作',
			summary: '没有附带命令原文，请结合说明确认后再放行'
		};
	}

	if (HIGH_PATTERNS.some((re) => re.test(cmd))) {
		return {
			level: 'high',
			badge: '红牌',
			label: '高危改动',
			summary: '涉及删除、推送、权限或服务重启，看清路径再放行'
		};
	}

	if (!WRITE_OR_MUTATE_HINT.test(cmd)) {
		const segments = cmd
			.split(/&&|\|\||;|\||\n/)
			.map((s) => s.trim())
			.filter(Boolean);
		if (segments.length > 0 && segments.every(isSegmentReadOnly)) {
			return {
				level: 'low',
				badge: '绿牌',
				label: '只读检查',
				summary: '看起来只是查看状态或读取内容，不会改文件'
			};
		}
	}

	if (/(删除|重启|部署|推送|覆盖|清空|sudo|生产)/.test(combined)) {
		return {
			level: 'high',
			badge: '红牌',
			label: '高危改动',
			summary: '说明里提到删除、重启或部署，请核对后再放行'
		};
	}

	return {
		level: 'medium',
		badge: '黄牌',
		label: '常规执行',
		summary: '会执行脚本、修改文件或访问网络，确认无误再放行'
	};
}

/** Infer which crew pilot (0=Claude, 1=Codex, 2=AGY, -1=unknown) asked for this approval. */
export function inferApprovalPilot(
	request: { title?: string; description?: string; command?: string } | null | undefined,
	chatBackgroundAgents: readonly string[] = []
): number {
	const direct = pilotOf(`${request?.title ?? ''} ${request?.description ?? ''}`);
	if (direct >= 0) return direct;
	for (const agent of chatBackgroundAgents) {
		const who = pilotOf(agent);
		if (who >= 0) return who;
	}
	return -1;
}
