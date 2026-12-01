import { afterEach, describe, expect, it, vi } from 'vitest';
import { installDominoDom } from '$lib/test-support/domino-dom';

installDominoDom();
vi.mock('$app/environment', () => ({ browser: true }));
vi.mock('$lib/apis/images', () => ({ getImageGenerationModels: vi.fn(async () => []) }));
vi.mock('$lib/apis/functions', () => ({
	getUserValvesById: vi.fn(),
	getUserValvesSpecById: vi.fn(),
	updateUserValvesById: vi.fn()
}));
vi.mock('svelte-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { tick } = await import('svelte');
const { writable } = await import('svelte/store');
const { getImageGenerationModels } = await import('$lib/apis/images');
const { toast } = await import('svelte-sonner');
const { default: ImageGenerationPanel } = await import('./ImageGenerationPanel.svelte');

// The cch connection's gpt-image as the runtime list reports it: exact sizes, quality, background.
const gptImage = {
	id: 'gpt-image',
	name: 'gpt-image',
	provider: 'openai',
	size_mode: 'exact',
	supports_background: true,
	supports_quality: true
};

let app: InstanceType<typeof ImageGenerationPanel>;
let target: HTMLDivElement;
const settle = async () => {
	for (let i = 0; i < 4; i += 1) {
		await tick();
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
};
const mount = async (models: unknown[], options: Record<string, unknown> = {}) => {
	vi.mocked(getImageGenerationModels).mockResolvedValue(models as never);
	localStorage.setItem('token', 'test');
	target = document.createElement('div');
	document.body.appendChild(target);
	app = new ImageGenerationPanel({
		target,
		props: {
			imageGenerationEnabled: true,
			imageGenerationOptions: options,
			currentModel: { id: 'gpt-image', name: 'gpt-image' } as never
		},
		context: new Map([
			['i18n', writable({ t: (_key: string, o: { defaultValue?: string } = {}) => o.defaultValue })]
		])
	});
	await settle();
};
const options = () => app.$$.ctx[app.$$.props.imageGenerationOptions];
const pending = () => app.$$.ctx[app.$$.props.pendingTemplateConfig];
const remembered = () => app.$$.ctx[app.$$.props.rememberedConfig];

afterEach(() => {
	app?.$destroy();
	target?.remove();
	vi.mocked(toast.success).mockClear();
});

describe('animated GIF option in the chat image panel', () => {
	it('keeps the GIF choice for gpt-image', async () => {
		await mount([gptImage], { output_format: 'gif' });
		expect(options().output_format).toBe('gif');
	});

	it('drops the GIF choice for a model that cannot make one', async () => {
		await mount([{ ...gptImage, supports_quality: false }], { output_format: 'gif' });
		expect(options().output_format).toBeNull();
	});
});

describe('image template settings in the chat image panel', () => {
	it("applies a picked template's size and quality once the model is known", async () => {
		await mount([gptImage], { quality: 'low' });
		app.$set({
			pendingTemplateConfig: { prompt: 'p', size: '1024x1536', aspectRatio: '2:3', quality: 'high' }
		});
		await settle();
		expect(options()).toMatchObject({ size: '1024x1536', aspect_ratio: null, quality: 'high' });
		expect(pending()).toBeNull();
		expect(toast.success).toHaveBeenCalledTimes(1);
	});

	it('keeps what the model cannot take and stays quiet when nothing changes', async () => {
		await mount([{ ...gptImage, supports_quality: false }], { size: '1536x1024' });
		app.$set({ pendingTemplateConfig: { size: '1536x1024', quality: 'high' } });
		await settle();
		expect(options()).toEqual({ size: '1536x1024' });
		expect(pending()).toBeNull();
		expect(toast.success).not.toHaveBeenCalled();
	});
});

describe('a new chat starts with the last frame and quality', () => {
	it('takes the remembered size and quality quietly, and only once', async () => {
		await mount([gptImage]);
		app.$set({ rememberedConfig: { size: '1536x1024', quality: 'medium' } });
		await settle();
		expect(options()).toMatchObject({ size: '1536x1024', aspect_ratio: null, quality: 'medium' });
		expect(remembered()).toBeNull();
		expect(toast.success).not.toHaveBeenCalled();

		app.$set({ imageGenerationOptions: { size: '1024x1024' } });
		await settle();
		expect(options()).toEqual({ size: '1024x1024' });
	});

	it('gives way to a template picked at the same time', async () => {
		await mount([gptImage]);
		app.$set({
			rememberedConfig: { size: '1536x1024', quality: 'medium' },
			pendingTemplateConfig: { size: '1024x1536' }
		});
		await settle();
		expect(options()).toMatchObject({ size: '1024x1536' });
		expect(options().quality).toBeUndefined();
		expect(remembered()).toBeNull();
	});
});

describe('frames without a standard size on gpt-image', () => {
	const frameButton = (label: string) =>
		Array.from(document.body.querySelectorAll('button') as ArrayLike<HTMLButtonElement>).find(
			(button) => button.textContent?.replace(/\s+/g, ' ').trim().startsWith(label)
		) as HTMLButtonElement | undefined;

	it('故事版 and 宽屏 go as an aspect ratio alone; the prompt says the shape', async () => {
		await mount([gptImage], { size: '1024x1536' });
		app.$set({ open: true });
		await settle();
		const wide = frameButton('Wide');
		expect(wide?.disabled).toBe(false);
		wide?.click();
		await settle();
		expect(options()).toMatchObject({ aspect_ratio: '16:9', size: null });

		frameButton('Story')?.click();
		await settle();
		expect(options()).toMatchObject({ aspect_ratio: '9:16', size: null });

		frameButton('Portrait')?.click();
		await settle();
		expect(options()).toMatchObject({ size: '1024x1536', aspect_ratio: null });
	});

	it('takes a template or a remembered frame that only has a ratio, if it is one of the frames', async () => {
		await mount([gptImage]);
		app.$set({ pendingTemplateConfig: { prompt: 'p', aspectRatio: '16:9' } });
		await settle();
		expect(options()).toMatchObject({ aspect_ratio: '16:9', size: null });
		expect(toast.success).toHaveBeenCalledTimes(1);

		app.$set({ imageGenerationOptions: {}, pendingTemplateConfig: { prompt: 'p', aspectRatio: '4:3' } });
		await settle();
		expect(options().aspect_ratio).toBeUndefined();
		expect(pending()).toBeNull();

		app.$set({ rememberedConfig: { aspectRatio: '9:16' } });
		await settle();
		expect(options()).toMatchObject({ aspect_ratio: '9:16', size: null });
	});
});
