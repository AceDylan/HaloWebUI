/**
 * 模型图标和连接头像按原文件直接发给浏览器（模型列表一次要拉几十张），2026-12 曾有 2048×2048、
 * 1.6 MB 的 PNG 混在里面，手机走代理时把模型列表拖得很慢。界面上这些图最大约 77 CSS px
 * （首页轨道中心，88×0.58×1.5），最长边 256px 已够 3 倍屏；单张超过 100KB 基本就是没缩的原图。
 * 前端 static/static 和后端 backend/open_webui/static 两份都被 git 跟踪，一起检查。
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const DIRS = ['model-icons', 'connection-avatars'];
const STATIC_ROOTS = ['static/static', 'backend/open_webui/static'];
const MAX_BYTES = 100_000;
/** 确有理由超限的文件（相对 static 根的路径）写在这里并注明原因；目前没有。 */
const ALLOWED_LARGE = new Set<string>([]);
const IMAGE = /\.(png|jpe?g|webp|gif|svg|avif|ico)$/i;

describe('图标文件大小', () => {
	for (const root of STATIC_ROOTS) {
		for (const dir of DIRS) {
			const abs = join(ROOT, root, dir);
			it(`${root}/${dir} 里每张图不超过 100KB`, () => {
				expect(existsSync(abs)).toBe(true);
				const files = readdirSync(abs).filter((name) => IMAGE.test(name));
				expect(files.length).toBeGreaterThan(0);
				const tooLarge = files
					.filter((name) => !ALLOWED_LARGE.has(`${dir}/${name}`))
					.map((name) => ({ name, bytes: statSync(join(abs, name)).size }))
					.filter(({ bytes }) => bytes > MAX_BYTES)
					.map(({ name, bytes }) => `${dir}/${name} ${bytes} 字节`);
				expect(tooLarge, '请先等比缩到最长边 256px 再提交').toEqual([]);
			});
		}
	}
});
