import { describe, expect, it } from 'vitest';
import { deniedWorkspaceMessage, deniedWorkspacePage } from './workspace-access';

const member = (workspace: Record<string, boolean> = {}, features: Record<string, boolean> = {}) => ({
	role: 'user',
	permissions: { workspace, features }
});

describe('deniedWorkspacePage', () => {
	it('lets an admin open every page', () => {
		expect(deniedWorkspacePage('/workspace/functions', { role: 'admin' })).toBeNull();
	});

	it('names the page a family member may not open', () => {
		expect(deniedWorkspacePage('/workspace/models/edit', member())).toBe('助手管理');
		expect(deniedWorkspacePage('/workspace/knowledge', member())).toBe('知识库');
		expect(deniedWorkspacePage('/workspace/functions', member({ tools: true }))).toBe('函数');
		expect(deniedWorkspacePage('/workspace/images', member())).toBe('生图');
	});

	it('opens a page once the permission is there, and leaves the shared pages open', () => {
		expect(deniedWorkspacePage('/workspace/models', member({ models: true }))).toBeNull();
		expect(deniedWorkspacePage('/workspace/images', member({}, { image_generation: true }))).toBeNull();
		expect(deniedWorkspacePage('/workspace/assistants', member())).toBeNull();
		expect(deniedWorkspacePage('/workspace/notes', member())).toBeNull();
		// 定时任务: a member sees their own 协作定时 there (the Hermes jobs stay admin only)
		expect(deniedWorkspacePage('/workspace/schedules', member())).toBeNull();
	});

	it('words the notice in plain Chinese', () => {
		expect(deniedWorkspaceMessage('知识库')).toBe('你的账号还不能使用「知识库」，需要的话请找管理员开通。');
	});
});
