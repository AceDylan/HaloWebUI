import { describe, expect, it } from 'vitest';
import { isPublicSharePath } from './public-share';

describe('isPublicSharePath', () => {
	it('matches a shared-chat or 阅后即焚 link only', () => {
		expect(isPublicSharePath('/burn/3q2-7wAb_c')).toBe(true);
		expect(isPublicSharePath('/s/1b2c-3d')).toBe(true);
		expect(isPublicSharePath('/s/1b2c-3d/')).toBe(true);
		for (const path of ['/', '/s', '/s/', '/c/abc', '/s/abc/more', '/settings/s/abc', '/burn', '/burn/a/b', null]) {
			expect(isPublicSharePath(path)).toBe(false);
		}
	});
});
