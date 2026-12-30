// 密码生成. Every choice comes from crypto.getRandomValues, without the bias of a bare `%`.

export const randomBelow = (limit: number): number => {
	const ceiling = Math.floor(0x100000000 / limit) * limit;
	const box = new Uint32Array(1);
	do crypto.getRandomValues(box);
	while (box[0] >= ceiling);
	return box[0] % limit;
};
const pick = <T>(list: ArrayLike<T>): T => list[randomBelow(list.length)];
const shuffle = <T>(list: T[]): T[] => {
	for (let i = list.length - 1; i > 0; i--) {
		const j = randomBelow(i + 1);
		[list[i], list[j]] = [list[j], list[i]];
	}
	return list;
};

export type Secret = { text: string; /** bits of entropy */ bits: number };

export type RandomOptions = {
	length: number;
	upper: boolean;
	digits: boolean;
	symbols: boolean;
	/** leave out 0 O o 1 l I | , which look alike */
	clear: boolean;
};

export const randomPassword = (options: RandomOptions): Secret => {
	const sets = [
		'abcdefghijklmnopqrstuvwxyz',
		options.upper ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ' : '',
		options.digits ? '0123456789' : '',
		options.symbols ? '!@#$%^&*-_=+?.' : ''
	]
		.map((set) => (options.clear ? set.replace(/[0Oo1lI]/g, '') : set))
		.filter(Boolean);
	const all = sets.join('');
	// one of each kind, since sites ask for it, the rest from everything
	const chars = sets.map((set) => pick(set));
	while (chars.length < options.length) chars.push(pick(all));
	return {
		text: shuffle(chars).slice(0, options.length).join(''),
		bits: options.length * Math.log2(all.length)
	};
};

// Pinyin of everyday characters: easy to read out, and typed without switching the keyboard.
const SYLLABLES =
	'an bai ban bao bei ben bi bian biao bing bo bu cai can cao ceng cha chang chao che chen cheng chi chong chu chuan chuang chun ci cong cun da dai dan dao deng di dian diao ding dong dou du duan dui duo en fan fang fei fen feng fu gan gang gao ge gen gong gou gu gua guan guang gui guo hai han hao he hei hong hou hu hua huan huang hui huo ji jia jian jiang jiao jie jin jing jiu ju juan jue jun kai kan kang kao ke kong kou ku kuai kuan kuang lai lan lang lao le lei leng li lian liang liao lin ling liu long lou lu luan lun luo ma mai man mang mao mei men meng mi mian miao min ming mo mu nan nao nei neng ni nian niao ning niu nong nuan pai pan pang pao pei peng pi pian piao pin ping po pu qi qian qiang qiao qie qin qing qiu qu quan que qun ran rang rao re ren ri rong rou ru ruan run san sao sen sha shan shang shao she shen sheng shi shou shu shua shuang shui shun shuo si song su suan sui sun suo tai tan tang tao te teng ti tian tiao ting tong tou tu tuan tui tuo wa wai wan wang wei wen wo wu xi xia xian xiang xiao xie xin xing xiong xiu xu xuan xue xun ya yan yang yao ye yi yin ying yong you yu yuan yue yun zai zao ze zeng zhan zhang zhao zhe zhen zheng zhi zhong zhou zhu zhuan zhuang zhui zi zong zou zu zuan zui zun zuo'.split(
		' '
	);

/** "Qing-shan-lu-yun-duo-57": `words` groups of two syllables, a capital and two digits. */
export const spokenPassword = (words: number): Secret => {
	const parts = Array.from({ length: words }, () => pick(SYLLABLES) + pick(SYLLABLES));
	parts[0] = parts[0][0].toUpperCase() + parts[0].slice(1);
	const number = String(10 + randomBelow(90));
	return {
		text: [...parts, number].join('-'),
		bits: words * 2 * Math.log2(SYLLABLES.length) + Math.log2(90)
	};
};

export const pinCode = (length: number): Secret => ({
	text: Array.from({ length }, () => randomBelow(10)).join(''),
	bits: length * Math.log2(10)
});

export type KeyKind = 'hex' | 'base64' | 'uuid';
export const secretKey = (kind: KeyKind): Secret => {
	const bytes = crypto.getRandomValues(new Uint8Array(kind === 'uuid' ? 16 : 32));
	const hex = (list: Uint8Array) =>
		Array.from(list, (b) => b.toString(16).padStart(2, '0')).join('');
	if (kind === 'uuid') {
		bytes[6] = (bytes[6] & 0x0f) | 0x40;
		bytes[8] = (bytes[8] & 0x3f) | 0x80;
		return { text: hex(bytes).replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-'), bits: 122 };
	}
	if (kind === 'hex') return { text: hex(bytes), bits: 256 };
	return {
		text: btoa(String.fromCharCode(...bytes))
			.replace(/\+/g, '-')
			.replace(/\//g, '_')
			.replace(/=+$/, ''),
		bits: 256
	};
};

/** How long a stolen password file would hold out, in plain words. */
export const strength = (bits: number): { level: 0 | 1 | 2 | 3; label: string; hint: string } => {
	if (bits < 40) return { level: 0, label: '弱', hint: '只适合输错几次就锁的地方，比如锁屏' };
	if (bits < 60) return { level: 1, label: '一般', hint: '普通网站够用，重要账号请加长' };
	if (bits < 80) return { level: 2, label: '强', hint: '重要账号也够用' };
	return { level: 3, label: '很强', hint: '可以用在服务器和主密码上' };
};
