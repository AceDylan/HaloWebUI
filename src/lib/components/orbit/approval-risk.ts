/** What the approval dialog says about a command before it is allowed (HermesApprovalDialog).
 * Only a hint: it never touches the command nor the guards. The green mark is the one that can do
 * harm when it is wrong, so it is for plain commands off a short list; whatever this cannot read
 * to the end is 黄牌. */
import { pilotOf } from './pilots';

export type ApprovalRiskLevel = 'low' | 'medium' | 'high';

export interface ApprovalRisk {
	level: ApprovalRiskLevel;
	badge: string;
	label: string;
	summary: string;
}

/** Where a command may begin: the start, after a separator, a bracket, a quote, or behind a path. */
const AT = '(?:^|[\\s;&|({`"\'/])';
const HIGH_PATTERNS: RegExp[] = [
	new RegExp(`${AT}(rm|unlink|rmdir|truncate|mkfs(\\.\\w+)?|dd|shred|wipefs|fdisk|parted|reboot|shutdown|poweroff|halt)(?=\\s|$)`, 'i'),
	new RegExp(`${AT}(sudo|su|chmod|chown|chgrp|kill|killall|pkill|crontab)(?=\\s|$)`, 'i'),
	/\bfind\b.*\s-delete\b/i,
	/\bgit\b[^;&|\n]*\s(push|reset\s+(\S+\s+)*--hard|clean\s+(\S+\s+)*-[a-z]*f|branch\s+(\S+\s+)*(-D|--delete)|checkout\s+--)/i,
	/\bdocker\b[^;&|\n]*\s(rm|rmi|stop|restart|kill|prune|up|down)\b/i,
	/\bsystemctl\b[^;&|\n]*\s(stop|start|restart|enable|disable|mask|reload|daemon-reload|edit)\b/i,
	/\bdeploy\.sh\b/i,
	/\b(drop\s+(table|database|index)|delete\s+from|truncate\s+table)\b/i,
	/\b(curl|wget)\b.*\|\s*(sudo\s+)?\S*\b(sh|bash|zsh|python3?|node|perl)\b/i,
	/>{1,2}\s*\/(etc|root|usr|var|boot|lib|home|opt)\b/i
];

/** Reading whatever their arguments are. Not here because an argument makes them write or run
 * something: env, awk, sed, sort -o, date -s, find -exec, journalctl --vacuum, ip, git branch… */
const READERS = new Set(
	'ls ll cat head tail wc grep egrep fgrep rg stat file which type pwd id whoami uname uptime df du free ps ss echo printf uniq cut tr jq printenv true'.split(' ')
);
const GIT_READS = new Set(['status', 'log', 'diff', 'show', 'rev-parse', 'blame', 'shortlog', 'describe', 'ls-files']);
const DOCKER_READS = new Set(['ps', 'logs', 'inspect', 'images', 'info', 'version', 'top', 'port']);
const SYSTEMD_READS = new Set(['status', 'is-active', 'is-enabled', 'is-failed', 'list-units', 'list-timers', 'show', 'cat']);

/** Runs something inside, writes to a file, or goes on in the background: nothing to call reading. */
const NOT_PLAIN = /[`<>]|\$\(|\$\{|\\\n|(^|[^&])&([^&]|$)/;

function reads(segment: string): boolean {
	const words = segment.trim().split(/\s+/);
	const [name, sub = ''] = words;
	if (READERS.has(name)) return !(name === 'rg' && words.some((w) => w.startsWith('--pre')));
	if (name === 'date') return words.length === 1 || (words.length === 2 && sub.startsWith('+'));
	if (name === 'git') return GIT_READS.has(sub) && !words.some((w) => w.startsWith('--output') || w === '--ext-diff');
	if (name === 'docker') return DOCKER_READS.has(sub);
	if (name === 'systemctl') return SYSTEMD_READS.has(sub);
	return false;
}

function readsOnly(command: string): boolean {
	// where the output of errors goes changes nothing
	const plain = command.replace(/\s2>(&1|\s*\/dev\/null)(?=\s|;|\||$)/g, '');
	if (NOT_PLAIN.test(plain)) return false;
	const parts = plain.split(/&&|\|\||;|\||\n/).map((part) => part.trim()).filter(Boolean);
	return parts.length > 0 && parts.every(reads);
}

/** Grade a command into low (reads only), medium (edits, scripts, unknown), or high (deletes, ships, restarts). */
export function classifyApprovalRisk(command: string | null | undefined, description?: string | null): ApprovalRisk {
	const cmd = String(command ?? '').trim();
	if (!cmd) return { level: 'medium', badge: '黄牌', label: '待核实', summary: '没有附带命令原文，看清说明再放行' };
	if (HIGH_PATTERNS.some((re) => re.test(cmd))) {
		return { level: 'high', badge: '红牌', label: '高危改动', summary: '涉及删除、推送、权限或服务重启，看清路径再放行' };
	}
	if (/(删除|重启|部署|推送|覆盖|清空|生产)/.test(description ?? '')) {
		return { level: 'high', badge: '红牌', label: '高危改动', summary: '说明里提到删除、重启或部署，核对后再放行' };
	}
	if (readsOnly(cmd)) return { level: 'low', badge: '绿牌', label: '只读检查', summary: '只查看状态或读取内容' };
	return { level: 'medium', badge: '黄牌', label: '常规执行', summary: '可能执行脚本、改文件或访问网络，看清再放行' };
}

/** Which of the crew (0=Claude, 1=Codex, 2=AGY) the request itself names; -1 when it does not say. */
export const inferApprovalPilot = (request: { title?: string; description?: string } | null | undefined): number =>
	pilotOf(`${request?.title ?? ''} ${request?.description ?? ''}`);
