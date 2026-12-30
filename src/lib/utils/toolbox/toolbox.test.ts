import { describe, expect, it } from 'vitest';
import {
	chinesePunctuation,
	countText,
	defaultTidy,
	joinBrokenLines,
	spaceMixed,
	stripEmoji,
	stripMarkdown,
	tidyText
} from './text';
import { parseLyrics, shiftCues, writeLyrics } from './lyrics';
import { pinCode, randomPassword, secretKey, spokenPassword, strength } from './password';
import {
	addTo,
	between,
	clockText,
	cronRuns,
	dayText,
	fromNow,
	fromWallClock,
	holidayOn,
	isWorkday,
	nextHoliday,
	parseDay,
	parseMoment,
	unknownYears
} from './dates';
import {
	decode,
	decodeJwt,
	encode,
	formatJson,
	hashes,
	JsonError,
	jsonErrorAt,
	textBytes
} from './codec';
import { findOverlap, toRows } from './stitch';
import { cutChannels, parseTime, peaks, timeText, writeMp3, writeWav } from './audio';
import { parseWifi, wifiText } from './wifi';
import { TOOLS } from './tools';

const day = (text: string) => parseDay(text)!;

describe('文字整理', () => {
	it('takes Markdown apart and leaves the words', () => {
		expect(
			stripMarkdown(
				'## 标题 ##\n\n**重点**：用 *斜体* 和 `npm run a_b_c`\n\n- [x] 做完\n- 第一\n  - 第二\n\n> 引用\n\n---\n\n[官网](https://a.com/x_y_z)'
			)
		).toBe(
			'标题\n\n重点：用 斜体 和 npm run a_b_c\n\n☑ 做完\n• 第一\n  • 第二\n\n引用\n\n官网（https://a.com/x_y_z）'
		);
	});
	it('keeps code as written and tables as columns', () => {
		expect(stripMarkdown('```sh\n# 注释\nls **\n```\n后面')).toBe('# 注释\nls **\n后面');
		expect(stripMarkdown('| 名 | 值 |\n| --- | --: |\n| a | 1 |')).toBe('名\t值\na\t1');
	});
	it('does not eat what only looks like Markdown', () => {
		expect(stripMarkdown('3 * 4 * 5，snake_case_name，C# 和 1. 第一')).toBe(
			'3 * 4 * 5，snake_case_name，C# 和 1. 第一'
		);
		expect(stripMarkdown('\\*不是斜体\\*')).toBe('*不是斜体*');
	});
	it('drops stickers, not symbols', () => {
		expect(stripEmoji('🎉 完成 ✅ ©2026 A→B 1️⃣ 🇨🇳 👨‍👩‍👧')).toBe('完成 ©2026 A→B ');
	});
	it('spaces mixed text and turns punctuation, leaving links alone', () => {
		expect(spaceMixed('用AI写10个，见https://a.com/中a')).toBe(
			'用 AI 写 10 个，见https://a.com/中a'
		);
		expect(chinesePunctuation('你好,世界. 对吗?见 v1.2 (测试) f(x)')).toBe(
			'你好，世界。对吗？见 v1.2 （测试） f(x)'
		);
		expect(chinesePunctuation('第1.2节，文件.txt')).toBe('第1.2节，文件.txt');
	});
	it('joins a sentence broken by a PDF, not a list', () => {
		expect(joinBrokenLines('这是一句\n断开的话\n\nhello\nworld\n- 甲\n- 乙')).toBe(
			'这是一句断开的话\n\nhello world\n- 甲\n- 乙'
		);
	});
	it('applies what is ticked', () => {
		const all = { ...defaultTidy(), markdown: false, blankLines: true, dedupe: true, width: true };
		expect(tidyText('ＡＢ１\r\n\r\n重复\n重复\n', all)).toBe('AB1\n重复');
		expect(tidyText('a\n\n\n\nb', { ...defaultTidy(), markdown: false })).toBe('a\n\nb');
	});
	it('counts like Word', () => {
		expect(countText('用 AI 写 10 个字。\n\nv1.2')).toEqual({
			words: 7,
			chars: 13,
			lines: 2,
			seconds: 2
		});
	});
});

describe('歌词字幕', () => {
	const lrc = '[ti:歌]\n[offset:500]\n[00:10.50][01:00.00]副歌\n[00:12.00]第二句\n[00:15.00]';
	it('reads LRC: repeats, tags, offset', () => {
		const parsed = parseLyrics(lrc);
		expect(parsed.format).toBe('lrc');
		expect(parsed.tags).toEqual(['[ti:歌]']);
		expect(parsed.cues.map((c) => [c.start, c.text])).toEqual([
			[10, '副歌'],
			[11.5, '第二句'],
			[14.5, ''],
			[59.5, '副歌']
		]);
	});
	it('gives LRC lines an end in SRT', () => {
		const srt = writeLyrics(parseLyrics(lrc), 'srt');
		expect(srt).toBe(
			'1\n00:00:10,000 --> 00:00:11,500\n副歌\n\n2\n00:00:11,500 --> 00:00:14,500\n第二句\n\n3\n00:00:59,500 --> 00:01:04,500\n副歌\n'
		);
	});
	it('goes SRT → VTT → SRT unchanged, and to LRC and text', () => {
		const srt =
			'1\n00:00:01,000 --> 00:00:02,500\n<i>你好</i>\n世界\n\n2\n01:02:03,040 --> 01:02:04,000\n完\n';
		const parsed = parseLyrics(srt);
		expect(parsed.format).toBe('srt');
		const vtt = writeLyrics(parsed, 'vtt');
		expect(vtt).toContain('WEBVTT\n\n00:00:01.000 --> 00:00:02.500\n你好\n世界');
		expect(writeLyrics(parseLyrics(vtt), 'srt')).toBe(srt.replace(/<\/?i>/g, ''));
		expect(writeLyrics(parsed, 'lrc')).toBe('[00:01.00]你好 世界\n[62:03.04]完');
		expect(writeLyrics(parsed, 'txt')).toBe('你好\n世界\n完');
	});
	it('reads cues that run on without a blank line', () => {
		expect(
			parseLyrics(
				'1\n00:00:01,000 --> 00:00:02,000\n甲\n2\n00:00:03,000 --> 00:00:04,000\n乙'
			).cues.map((c) => c.text)
		).toEqual(['甲', '乙']);
	});
	it('moves the time line and stops at zero; plain words have no times', () => {
		expect(shiftCues([{ start: 1, end: 2, text: '' }], -1.5)).toEqual([
			{ start: 0, end: 0.5, text: '' }
		]);
		expect(parseLyrics('就是\n歌词').format).toBe('txt');
	});
});

describe('密码生成', () => {
	it('has the length, one of each kind, and no look-alikes', () => {
		for (let i = 0; i < 200; i++) {
			const { text } = randomPassword({
				length: 8,
				upper: true,
				digits: true,
				symbols: true,
				clear: true
			});
			expect(text).toHaveLength(8);
			expect(text).toMatch(/[a-z]/);
			expect(text).toMatch(/[A-Z]/);
			expect(text).toMatch(/[2-9]/);
			expect(text).toMatch(/[^a-zA-Z0-9]/);
			expect(text).not.toMatch(/[0Oo1lI]/);
		}
	});
	it('makes the other kinds', () => {
		expect(spokenPassword(3).text).toMatch(/^[A-Z][a-z]+-[a-z]+-[a-z]+-\d\d$/);
		expect(spokenPassword(3).bits).toBeGreaterThan(55);
		expect(pinCode(6).text).toMatch(/^\d{6}$/);
		expect(secretKey('hex').text).toMatch(/^[0-9a-f]{64}$/);
		expect(secretKey('base64').text).toMatch(/^[\w-]{43}$/);
		expect(secretKey('uuid').text).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
		);
		expect([20, 50, 70, 128].map((bits) => strength(bits).level)).toEqual([0, 1, 2, 3]);
	});
});

describe('日期', () => {
	it('knows holidays and make-up days', () => {
		expect(isWorkday(day('2027-02-14'))).toBe(true); // Sunday, made up
		expect(isWorkday(day('2027-02-08'))).toBe(false); // Monday, 春节
		expect(holidayOn(day('2027-10-01'))?.name).toBe('国庆节');
		expect(nextHoliday(day('2026-12-31'))).toMatchObject({ name: '元旦', days: 3 });
		expect(nextHoliday(day('2027-01-04'))).toMatchObject({ name: '春节', days: 9 });
		expect(unknownYears(day('2026-01-01'), day('2028-05-01'))).toEqual([2028]);
	});
	it('counts between two days, either way round', () => {
		const span = between(day('2027-02-01'), day('2027-02-28'));
		// 20 weekdays − 6 (春节 08–12 and Friday the 5th) + 1 made up
		expect(span).toMatchObject({ days: 27, work: 15, rest: 13, years: 0, months: 0, rem: 27 });
		expect(between(day('2027-02-28'), day('2027-02-01'))).toEqual(span);
		expect(between(day('2024-01-31'), day('2026-03-01'))).toMatchObject({
			years: 2,
			months: 1,
			rem: 1
		});
	});
	it('adds days, months and working days', () => {
		expect(dayText(addTo(day('2027-01-31'), 1, 'month'))).toBe('2027-02-28');
		expect(dayText(addTo(day('2027-02-04'), 1, 'work'))).toBe('2027-02-14');
		expect(dayText(addTo(day('2027-02-14'), -1, 'work'))).toBe('2027-02-04');
		expect(dayText(addTo(day('2024-02-29'), 1, 'year'))).toBe('2025-02-28');
		expect(parseDay('2027-02-30')).toBeNull();
	});
});

describe('时间戳、时区、Cron', () => {
	const at = Date.UTC(2026, 11, 31, 0, 0, 0);
	it('reads times in a zone', () => {
		expect(parseMoment('1798675200', 'UTC')).toBe(at);
		expect(parseMoment('1798675200000', 'UTC')).toBe(at);
		expect(parseMoment('2026-12-31 08:00', 'Asia/Shanghai')).toBe(at);
		expect(parseMoment('2026/12/30 16:00:00', 'America/Los_Angeles')).toBe(at);
		expect(parseMoment('2026-12-31T08:00:00+08:00', 'America/Los_Angeles')).toBe(at);
		expect(parseMoment('2026-12-31T00:00:00.250Z', 'Asia/Tokyo')).toBe(at + 250);
		expect(parseMoment('2026-13-01', 'UTC')).toBeNull();
		expect(parseMoment('明天', 'UTC')).toBeNull();
	});
	it('writes them, daylight saving included', () => {
		expect(clockText(at, 'Asia/Shanghai')).toBe('2026-12-31 08:00:00 周四');
		expect(clockText(Date.UTC(2026, 6, 1, 12), 'America/Los_Angeles')).toBe(
			'2026-07-01 05:00:00 周三'
		);
		expect(clockText(fromWallClock(Date.UTC(2026, 6, 1, 5), 'America/Los_Angeles'), 'UTC')).toBe(
			'2026-07-01 12:00:00 周三'
		);
		expect(fromNow(at + 90061000, at)).toBe('1 天 1 小时后');
		expect(fromNow(at - 65000, at)).toBe('1 分钟前');
	});
	it('lists the next runs', () => {
		const runs = (expr: string, zone = 'Asia/Shanghai', n = 3) =>
			cronRuns(expr, zone, at, n).map((t) => clockText(t, zone).slice(0, 16));
		expect(runs('*/20 8 * * *')).toEqual([
			'2026-12-31 08:20',
			'2026-12-31 08:40',
			'2027-01-01 08:00'
		]);
		expect(runs('0 9 * * mon-fri')).toEqual([
			'2026-12-31 09:00',
			'2027-01-01 09:00',
			'2027-01-04 09:00'
		]);
		expect(runs('30 2 1 * 0')).toEqual([
			'2027-01-01 02:30',
			'2027-01-03 02:30',
			'2027-01-10 02:30'
		]);
		expect(runs('0 0 29 2 *', 'UTC', 1)).toEqual(['2028-02-29 00:00']);
		expect(runs('@weekly', 'UTC', 1)).toEqual(['2027-01-03 00:00']);
		expect(cronRuns('0 0 31 2 *', 'UTC', at)).toEqual([]);
	});
	it('skips the hour daylight saving skips', () => {
		const from = Date.UTC(2027, 2, 13, 12);
		expect(
			cronRuns('30 2 * * *', 'America/Los_Angeles', from, 2).map((t) =>
				clockText(t, 'America/Los_Angeles').slice(0, 16)
			)
		).toEqual(['2027-03-15 02:30', '2027-03-16 02:30']);
	});
	it('says what is wrong', () => {
		expect(() => cronRuns('0 9 * *', 'UTC', at)).toThrow('现在是 4 段');
		expect(() => cronRuns('0 25 * * *', 'UTC', at)).toThrow('「小时」写的 25 不对');
		expect(() => cronRuns('*/0 * * * *', 'UTC', at)).toThrow('看不懂');
		expect(() => cronRuns('5-1 * * * *', 'UTC', at)).toThrow('前面比后面大');
	});
});

describe('JSON 与编码', () => {
	it('indents without touching long numbers or strings', () => {
		const raw = '{"id":1234567890123456789,"a":[1,{"b":"x, {y}: \\"z\\""}],"e":{},"n":[],"f":1.10}';
		const pretty = formatJson(raw);
		expect(pretty).toBe(
			'{\n  "id": 1234567890123456789,\n  "a": [\n    1,\n    {\n      "b": "x, {y}: \\"z\\""\n    }\n  ],\n  "e": {},\n  "n": [],\n  "f": 1.10\n}'
		);
		expect(formatJson(pretty, '')).toBe(raw);
		expect(formatJson('["{",{}]', '')).toBe('["{",{}]');
	});
	it('points at the mistake', () => {
		const problem = (text: string) => {
			try {
				formatJson(text);
			} catch (error) {
				return (error as JsonError).problem;
			}
		};
		expect(problem('{\n  "a": 1,\n}')).toMatchObject({
			line: 3,
			column: 1,
			message: '} 前面多了一个逗号'
		});
		expect(problem("{'a': 1}")).toMatchObject({
			line: 1,
			column: 2,
			message: '要用双引号，不能用单引号'
		});
		expect(problem('{"a": 1 "b": 2}')?.message).toContain('少了逗号');
		expect(problem('{"a": [1, 2')?.message).toContain('少了结尾的 ]');
		expect(problem('')?.message).toBe('内容到这里就断了');
		expect(jsonErrorAt('{"a": [true, null, -1.5e3, "\\u4f60"]}')).toBeNull();
	});
	it('encodes and decodes', async () => {
		for (const codec of ['base64', 'url', 'unicode', 'html'] as const) {
			expect(await decode(encode('你好 <a href="x">&\'😀</a>', codec), codec)).toBe(
				'你好 <a href="x">&\'😀</a>'
			);
		}
		expect(await decode('5L2g5aW9', 'base64')).toBe('你好');
		expect(await decode('5L2g\n5aW9_-8', 'base64').catch((e) => e.message)).toContain('不是文字');
		await expect(decode('abc!', 'base64')).rejects.toThrow('不是完整的 Base64');
		await expect(decode('%E4%BD', 'url')).rejects.toThrow('解不开');
	});
	it('opens a JWT', () => {
		const part = (value: object) => encode(JSON.stringify(value), 'base64').replace(/=+$/, '');
		const jwt = decodeJwt(
			`Bearer ${part({ alg: 'HS256' })}.${part({ sub: '张三', exp: 1798675200 })}.sig`
		);
		expect(jwt.payload?.sub).toBe('张三');
		expect(jwt.times).toEqual([{ label: '过期', at: 1798675200000 }]);
		expect(() => decodeJwt('a.b')).toThrow('三段');
	});
	it('hashes', async () => {
		const list = await hashes(textBytes('abc'));
		expect(list[0].hex).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
		expect(list[1].hex).toBe('a9993e364706816aba3e25717850c26c9cd0d89d');
	});
});

describe('拼长图', () => {
	const W = 48;
	// a page of 900 rows, seen through a 400-row screen with a moving clock and fixed bars
	const noise = (n: number) => Math.floor((Math.abs(Math.sin(n * 12.9898) * 43758.5453) % 1) * 250);
	const page = (y: number, x: number) => (y % 9 < 6 ? noise(y * 100 + Math.floor(x / 4)) : 0);
	const screen = (scroll: number, clock: number, content = page) => {
		const pixels = new Uint8ClampedArray(W * 400 * 4);
		for (let y = 0; y < 400; y++) {
			for (let x = 0; x < W; x++) {
				const v =
					y < 20
						? clock * 40 + x
						: y < 50
							? 200 - x
							: y >= 370
								? 90 + ((x * 3) % 80)
								: content(y - 50 + scroll, x);
				pixels.fill(v, (y * W + x) * 4, (y * W + x) * 4 + 3);
			}
		}
		return toRows(pixels, W, 400);
	};
	it('joins two screens where the content meets', () => {
		// content rows 0–319 are on the first screen, 200–519 on the second
		const found = findOverlap(screen(0, 1), screen(200, 2))!;
		expect(found.upper - 50).toBe(found.lower - 50 + 200);
		expect(found.upper).toBe(370);
	});
	it('leaves unrelated or identical pictures whole', () => {
		expect(
			findOverlap(
				screen(0, 1),
				screen(0, 2, (y, x) => noise(y * 100 + x + 7e6))
			)
		).toBeNull();
		expect(findOverlap(screen(0, 1), screen(700, 1))).toBeNull();
		const blank = toRows(new Uint8ClampedArray(W * 400 * 4).fill(255), W, 400);
		expect(findOverlap(blank, blank)).toBeNull();
	});
});

describe('音频剪辑', () => {
	const rate = 44100;
	const tone = Float32Array.from(
		{ length: rate * 2 },
		(_, i) => 0.25 * Math.sin((i / rate) * 440 * 2 * Math.PI)
	);
	it('cuts, fades and levels', () => {
		const [out] = cutChannels([tone], rate, {
			start: 0.5,
			end: 1.5,
			fadeIn: 0.1,
			fadeOut: 0.1,
			normalize: true
		});
		expect(out).toHaveLength(rate);
		expect(out[0]).toBe(0);
		expect(Math.abs(out.at(-1)!)).toBe(0);
		expect(Math.max(...out.slice(10000, 11000))).toBeCloseTo(0.891, 2);
		expect(Math.max(...tone.slice(0, 1000))).toBeCloseTo(0.25, 2); // the source is left alone
	});
	it('writes WAV and MP3', async () => {
		const wav = new DataView(await writeWav([tone, tone], rate).arrayBuffer());
		expect(wav.byteLength).toBe(44 + tone.length * 4);
		expect(wav.getUint32(24, true)).toBe(rate);
		const mp3 = (await writeMp3([tone, tone], rate))!;
		expect(new Uint8Array(await mp3.arrayBuffer())[0]).toBe(0xff);
		expect(mp3.size).toBeGreaterThan(44000);
		expect(mp3.size).toBeLessThan(52000);
	});
	it('shows and reads times', () => {
		expect(timeText(83.44)).toBe('1:23.4');
		expect(timeText(59.96)).toBe('1:00.0');
		expect([
			parseTime('1:23.4'),
			parseTime('83.4'),
			parseTime('1:02:03'),
			parseTime('一分')
		]).toEqual([83.4, 83.4, 3723, null]);
		expect(peaks(tone, 10)).toHaveLength(10);
	});
});

describe('二维码 Wi-Fi', () => {
	it('escapes and reads back', () => {
		const wifi = { ssid: '我家;5G', password: 'a:b\\c,"d"', hidden: false };
		expect(wifiText(wifi)).toBe('WIFI:T:WPA;S:我家\\;5G;P:a\\:b\\\\c\\,\\"d\\";;');
		expect(parseWifi(wifiText(wifi))).toEqual(wifi);
		expect(parseWifi('https://a.com')).toBeNull();
	});
});

describe('the page', () => {
	it('has twelve cards, which fill rows of two, three and four', () => {
		expect(new Set(TOOLS.map((t) => t.key)).size).toBe(12);
	});
});
