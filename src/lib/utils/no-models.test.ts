import { describe, expect, it } from 'vitest';
import { hasNoModels, noModelsMessage } from './no-models';

describe('no models', () => {
	it('is only said once the list came back empty', () => {
		expect(hasNoModels([], 'ready')).toBe(true);
		expect(hasNoModels(null, 'ready')).toBe(true);
		expect(hasNoModels([], 'loading')).toBe(false);
		expect(hasNoModels([], 'idle')).toBe(false);
		expect(hasNoModels([], 'error')).toBe(false);
		expect(hasNoModels([{ id: 'gpt' }], 'ready')).toBe(false);
	});

	it('sends an admin to add an interface and anyone else to the admin', () => {
		expect(noModelsMessage({ role: 'admin' })).toContain('设置 → 模型接口');
		expect(noModelsMessage({ role: 'user' })).toContain('请联系管理员开通');
		expect(noModelsMessage(null)).toContain('请联系管理员开通');
	});
});
