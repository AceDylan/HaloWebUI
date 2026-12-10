import { afterEach, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';
installDominoDom('http://localhost/teams/id');
const mocks = vi.hoisted(() => ({
	repairTeamInputs: vi.fn(),
	uploadFileReliably: vi.fn(),
	error: vi.fn(),
	success: vi.fn()
}));
vi.mock('$lib/apis/teams', () => ({ repairTeamInputs: mocks.repairTeamInputs }));
vi.mock('$lib/utils/reliable-upload', () => ({
	uploadFileReliably: mocks.uploadFileReliably,
	uploadErrorText: String
}));
vi.mock('svelte-sonner', () => ({ toast: { error: mocks.error, success: mocks.success } }));
let component: { $destroy(): void };
afterEach(() => {
	component?.$destroy();
	document.body.innerHTML = '';
	vi.resetAllMocks();
});
it('requires a choice for every missing material and only saves those slots without starting', async () => {
	const { default: Repair } = await import('./TeamInputRepair.svelte');
	const { tick } = await import('svelte');
	localStorage.token = 'owner';
	mocks.uploadFileReliably.mockResolvedValue({ file: { id: 'new-owner-file' } });
	mocks.repairTeamInputs.mockResolvedValue({});
	component = new Repair({
		target: document.body,
		props: {
			teamId: 'team',
			receipt: {
				key: 'receipt',
				state: 'blocked',
				expected: 3,
				received: 0,
				missing: [
					{ slot: 1, name: 'A.pdf', reason: 'missing' },
					{ slot: 2, name: 'A.pdf', reason: 'copy' }
				]
			}
		}
	});
	const btn = document.querySelector('[data-team-input-save]') as HTMLButtonElement;
	const check = document.querySelector('input[type=checkbox]') as HTMLInputElement;
	expect(btn.disabled).toBe(true);
	check.checked = true;
	check.dispatchEvent(new Event('change'));
	await tick();
	expect(btn.disabled).toBe(true);
	const input = document.querySelectorAll('input[type=file]')[1] as HTMLInputElement;
	Object.defineProperty(input, 'files', { value: [{ name: 'replacement.pdf', size: 12 }] });
	input.dispatchEvent(new Event('change'));
	await tick();
	expect(btn.disabled).toBe(false);
	btn.click();
	await vi.waitFor(() =>
		expect(mocks.repairTeamInputs).toHaveBeenCalledWith('owner', 'team', 'receipt', {
			1: null,
			2: 'new-owner-file'
		})
	);
});
