<script lang="ts">
	/**
	 * Deep-space backdrop (Halo sci-fi layer): three depths of stars drifting towards the
	 * viewer, a little twinkle, a few pixels of pointer parallax on desktop. In the dark a few
	 * near stars flare into four-point spikes and now and then a meteor crosses. A `halo:warp`
	 * window event turns the drift into a jump for a moment (stars streak, speed ramps up and
	 * down, the centre flashes). Hidden tabs and a page nobody is using (motion-rest.ts) stop
	 * drawing; reduced motion gets one still frame.
	 * The light theme has no stars: porcelain plates stand behind it instead (starcore-light.css),
	 * so an 'auto' field stays blank and idle there.
	 * Decoration only: aria-hidden, no input.
	 */
	import { onMount } from 'svelte';
	import { WARP_EVENT } from './scifi';
	import { motionRest } from './motion-rest';

	/** 'auto' follows the page (light → nothing, dark → starlight); 'dark' always starlight. */
	export let tone: 'auto' | 'dark' = 'auto';
	/** 0..1 overall strength (the chat page runs dimmer than the landing). */
	export let intensity = 1;

	let canvas: HTMLCanvasElement;

	onMount(() => {
		const ctx = canvas?.getContext?.('2d');
		if (!ctx) return;
		const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
		const fine = window.matchMedia('(pointer: fine) and (min-width: 768px)');
		let phone = !fine.matches;
		const TINTS = ['#ffffff', '#bfe9ff', '#9fd8ff', '#d7c8ff', '#ffe6c4'];

		type Star = { x: number; y: number; z: number; pz: number; tint: string; ph: number; flare: boolean };
		type Meteor = { x: number; y: number; vx: number; vy: number; age: number; life: number };
		const stars: Star[] = [];
		let meteors: Meteor[] = [];
		let nextMeteor = 0;
		let w = 0,
			h = 0,
			ratio = 1;
		let frame = 0,
			last = 0,
			warpFrom = 0,
			warpUntil = 0,
			resting = false;
		let px = 0,
			py = 0,
			tx = 0,
			ty = 0;

		// Seed inside the visible frustum at each depth. A still first frame never gets
		// a second chance to replace off-screen stars. Bias the sky towards distant lights.
		const spawn = (far = false): Star => {
			const z = far ? 1 : 1 - 0.85 * Math.random() ** 2;
			return {
				x: (Math.random() - 0.5) * z,
				y: (Math.random() - 0.5) * z,
				z,
				pz: z,
				tint: TINTS[(Math.random() * TINTS.length) | 0],
				ph: Math.random() * Math.PI * 2,
				flare: Math.random() < 0.035
			};
		};

		const root = document.documentElement;
		let isDark = tone === 'dark' || root.classList.contains('dark');
		let accent: string | null = null;
		let glow = '94 231 255';
		let core = '224 251 255';
		const readPalette = () => {
			accent = root.getAttribute('data-halo-accent');
			const style = getComputedStyle(root);
			glow = style.getPropertyValue('--halo-cyan-neon-rgb').trim() || '94 231 255';
			core = style.getPropertyValue('--halo-cyan-50-rgb').trim() || '224 251 255';
		};

		// a meteor enters from the top or a side and crosses about a third of the view
		const launch = (): Meteor => {
			const fromLeft = Math.random() < 0.5;
			const angle = (fromLeft ? 0.35 : Math.PI - 0.35) + (Math.random() - 0.5) * 0.4;
			const v = Math.max(w, h) * (0.9 + Math.random() * 0.5);
			return {
				x: fromLeft ? Math.random() * w * 0.5 : w * (0.5 + Math.random() * 0.5),
				y: Math.random() * h * 0.35,
				vx: Math.cos(angle) * v,
				vy: Math.sin(angle) * v,
				age: 0,
				life: 0.7 + Math.random() * 0.5
			};
		};

		// Retain extra height while mobile browser chrome slides. A width change
		// (folding, rotating, resizing a pane) starts a fresh buffer at the new size.
		const host = canvas.parentElement ?? canvas;
		let bw = 0,
			bh = 0;
		const resize = () => {
			const wasPhone = phone;
			phone = !fine.matches;
			if (!wasPhone && phone) px = py = tx = ty = 0;
			const width = host.clientWidth;
			const height = host.clientHeight;
			const nextRatio = Math.min(window.devicePixelRatio || 1, phone ? 1.5 : 2);
			if (wasPhone === phone && width === w && height === h && ratio === nextRatio) return;
			w = width;
			h = height;
			if (!w || !h) {
				stop();
				return;
			}
			const keepHeight = phone && w === bw && h >= bh * 0.7;
			const nextH = keepHeight ? Math.max(bh, h) : h;
			const changed = w !== bw || nextH !== bh || nextRatio !== ratio;
			if (changed) {
				bw = w;
				bh = nextH;
				ratio = nextRatio;
				canvas.style.width = `${bw}px`;
				canvas.style.height = `${bh}px`;
				canvas.width = Math.max(1, Math.round(bw * ratio));
				canvas.height = Math.max(1, Math.round(bh * ratio));
				ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
			}
			const n = Math.round(Math.min(phone ? 130 : 320, Math.max(70, (w * h) / 4300)));
			while (stars.length < n) stars.push(spawn());
			stars.length = n;
			// Canvas allocation clears every pixel. Paint immediately, even in still mode.
			// When just the browser chrome moves the regular loop can handle the resize.
			if (!frame || changed) draw(performance.now(), 0);
			start();
		};

		const draw = (now: number, dt: number) => {
			const warp = now >= warpFrom && now < warpUntil && dt > 0;
			// the jump eases in and out instead of switching on and off
			const k = warp ? Math.sin(Math.PI * Math.min(1, (now - warpFrom) / (warpUntil - warpFrom))) : 0;
			const speed = 0.035 + 1.6 * k;
			const cx = w / 2 + px,
				cy = h / 2 + py;
			ctx.clearRect(0, 0, bw, bh);
			if (!isDark) return;
			ctx.lineCap = 'round';
			for (const s of stars) {
				s.pz = s.z;
				s.z -= speed * dt;
				if (s.z <= 0.04) {
					Object.assign(s, spawn(true));
					s.pz = s.z;
					continue;
				}
				const x = cx + (s.x / s.z) * w,
					y = cy + (s.y / s.z) * h;
				if (x < -20 || x > w + 20 || y < -20 || y > h + 20) {
					Object.assign(s, spawn(true));
					s.pz = s.z;
					continue;
				}
				const near = 1 - s.z;
				const twinkle = warp ? 1 : 0.7 + 0.3 * Math.sin(now / 620 + s.ph);
				if (s.flare && !warp && near > 0.45) {
					// a near bright star wears diffraction spikes that breathe with its twinkle
					const len = (4 + near * near * 14) * twinkle * (phone ? 0.7 : 1);
					ctx.globalAlpha = 0.55 * near * twinkle * intensity;
					ctx.strokeStyle = s.tint;
					ctx.lineWidth = 0.6;
					ctx.beginPath();
					ctx.moveTo(x - len, y);
					ctx.lineTo(x + len, y);
					ctx.moveTo(x, y - len * 0.7);
					ctx.lineTo(x, y + len * 0.7);
					ctx.stroke();
				}
				const alpha = Math.min(1, (0.15 + near * 0.95) * twinkle) * intensity;
				const size = 0.35 + near * near * (phone ? 1.6 : 2.1);
				ctx.globalAlpha = alpha;
				if (warp) {
					const ox = cx + (s.x / s.pz) * w,
						oy = cy + (s.y / s.pz) * h;
					ctx.strokeStyle = s.tint;
					ctx.lineWidth = size;
					ctx.beginPath();
					ctx.moveTo(ox, oy);
					ctx.lineTo(x, y);
					ctx.stroke();
				} else {
					ctx.fillStyle = s.tint;
					ctx.beginPath();
					ctx.arc(x, y, size, 0, Math.PI * 2);
					ctx.fill();
				}
			}
			if (k > 0.05) {
				// the jump flashes at the vanishing point
				const r = Math.max(w, h) * (0.12 + 0.25 * k);
				const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
				g.addColorStop(0, `rgb(${core} / ${0.28 * k * intensity})`);
				g.addColorStop(0.4, `rgb(${glow} / ${0.1 * k * intensity})`);
				g.addColorStop(1, `rgb(${glow} / 0)`);
				ctx.globalAlpha = 1;
				ctx.fillStyle = g;
				ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
			}
			if (dt > 0) {
				if (!nextMeteor) nextMeteor = now + 2500 + Math.random() * 4000;
				if (now > nextMeteor && meteors.length < 2) {
					meteors.push(launch());
					nextMeteor = now + 4000 + Math.random() * 7000;
				}
				for (const m of meteors) {
					m.age += dt;
					m.x += m.vx * dt;
					m.y += m.vy * dt;
					const t = m.age / m.life;
					const a = Math.sin(Math.PI * Math.min(1, t)) * intensity;
					const tail = 0.16;
					const g = ctx.createLinearGradient(m.x, m.y, m.x - m.vx * tail, m.y - m.vy * tail);
					g.addColorStop(0, `rgb(${core} / ${0.95 * a})`);
					g.addColorStop(0.25, `rgb(${glow} / ${0.45 * a})`);
					g.addColorStop(1, 'rgba(167, 139, 250, 0)');
					ctx.globalAlpha = 1;
					ctx.strokeStyle = g;
					ctx.lineWidth = phone ? 1.1 : 1.4;
					ctx.beginPath();
					ctx.moveTo(m.x, m.y);
					ctx.lineTo(m.x - m.vx * tail, m.y - m.vy * tail);
					ctx.stroke();
				}
				if (meteors.length) meteors = meteors.filter((m) => m.age < m.life);
			}
			ctx.globalAlpha = 1;
		};

		// Drift at 30 fps on both 60 and 120 Hz panels. Desktop jumps, meteors and
		// pointer movement get 60 fps. Integrate actual time since the last *draw*.
		const loop = (now: number) => {
			const moving = Math.abs(tx - px) + Math.abs(ty - py) > 0.1;
			const fast = !phone && (now < warpUntil || meteors.length > 0 || moving);
			const elapsed = now - last;
			if (elapsed >= 1000 / (fast ? 60 : 30) - 0.5) {
				last = now;
				const dt = Math.min(0.05, elapsed / 1000);
				const follow = 1 - Math.pow(0.94, dt * 60);
				px += (tx - px) * follow;
				py += (ty - py) * follow;
				draw(now, dt);
			}
			frame = requestAnimationFrame(loop);
		};
		const start = () => {
			if (frame || !isDark || !w || !h || document.hidden || resting || reduced.matches) return;
			last = performance.now();
			frame = requestAnimationFrame(loop);
		};
		const stop = () => {
			if (frame) cancelAnimationFrame(frame);
			frame = 0;
		};

		const onPointer = (e: PointerEvent) => {
			if (phone || reduced.matches || e.pointerType !== 'mouse') return;
			tx = (e.clientX / window.innerWidth - 0.5) * -24;
			ty = (e.clientY / window.innerHeight - 0.5) * -24;
		};
		const onWarp = (e: Event) => {
			if (!isDark || reduced.matches || document.hidden || !w || !h) return;
			const now = performance.now();
			const ms = (e as CustomEvent).detail?.ms ?? 900;
			// a jump that arrives during another one extends it instead of restarting the ramp
			if (now >= warpUntil) warpFrom = now;
			warpUntil = Math.max(warpUntil, now + ms);
			start();
		};
		const onVisibility = () => (document.hidden ? stop() : start());
		const onReduced = () => {
			if (!reduced.matches) return start();
			stop();
			warpUntil = 0;
			meteors = [];
			px = py = tx = ty = 0;
			if (w && h) draw(performance.now(), 0);
		};
		// Read CSS only for a palette change, never in the frame loop. A paused or
		// reduced-motion canvas also needs to clear in the light and light up again in the dark.
		const palette = new MutationObserver(() => {
			const dark = tone === 'dark' || root.classList.contains('dark');
			if (dark === isDark && accent === root.getAttribute('data-halo-accent')) return;
			isDark = dark;
			readPalette();
			if (!dark) {
				stop();
				meteors = [];
				warpUntil = 0;
			} else start();
			if (!frame && w && h) draw(performance.now(), 0);
		});
		palette.observe(root, { attributes: true, attributeFilter: ['class', 'data-halo-accent'] });
		readPalette();
		const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
		ro?.observe(host);
		const stopResting = motionRest.subscribe((on) => {
			resting = on;
			if (on) stop();
			else start();
		});
		resize();
		fine.addEventListener?.('change', resize);
		window.addEventListener('pointermove', onPointer, { passive: true });
		window.addEventListener(WARP_EVENT, onWarp);
		document.addEventListener('visibilitychange', onVisibility);
		reduced.addEventListener?.('change', onReduced);
		return () => {
			stopResting();
			stop();
			ro?.disconnect();
			palette.disconnect();
			fine.removeEventListener?.('change', resize);
			window.removeEventListener('pointermove', onPointer);
			window.removeEventListener(WARP_EVENT, onWarp);
			document.removeEventListener('visibilitychange', onVisibility);
			reduced.removeEventListener?.('change', onReduced);
		};
	});
</script>

<canvas bind:this={canvas} class="halo-starfield" aria-hidden="true" />

<style>
	.halo-starfield {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		display: block;
		pointer-events: none;
	}
</style>
