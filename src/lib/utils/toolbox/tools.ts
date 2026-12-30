// 工具 (/workspace/toolbox): the page's cards, and what ⌘K finds them by. No components in here: the
// sidebar and ⌘K import it on every page (components/toolbox/registry.ts loads the tools themselves).

export type ToolMeta = {
	key: string;
	label: string;
	desc: string;
	/** other words someone would type for it */
	keywords: string;
};

export const TOOLS: ToolMeta[] = [
	{
		key: 'digest',
		label: '链接要点',
		desc: '读出文章、视频或 GitHub 仓库的要点',
		keywords: 'link digest 总结 摘要 公众号 抖音 youtube github'
	},
	{
		key: 'burn',
		label: '阅后即焚',
		desc: '把密码、密钥发给别人，看一次就销毁',
		keywords: 'burn 一次性链接 销毁 密钥 发密码'
	},
	{
		key: 'image',
		label: '图片压缩',
		desc: '压到指定大小、改尺寸、换格式，可批量',
		keywords: 'image compress resize webp jpg png heic 转格式 改尺寸 缩小'
	},
	{
		key: 'stitch',
		label: '拼长图',
		desc: '几张截图接成一张，重叠部分自动去掉',
		keywords: 'stitch 拼图 拼接 长截图 滚动截图'
	},
	{
		key: 'watermark',
		label: '图片水印',
		desc: '给证件、截图铺一层「仅供某某使用」',
		keywords: 'watermark 证件 身份证 防盗用'
	},
	{
		key: 'audio',
		label: '音频剪辑',
		desc: '截一段音乐，或把视频里的声音存成 MP3',
		keywords: 'audio mp3 wav 裁剪 提取音频 淡入 淡出 铃声'
	},
	{
		key: 'lyrics',
		label: '歌词字幕',
		desc: 'LRC、SRT、VTT 互转，时间轴整体前后挪',
		keywords: 'lyrics subtitle lrc srt vtt 时间轴 对轴'
	},
	{
		key: 'text',
		label: '文字整理',
		desc: '去 Markdown 符号、理顺换行、统计字数',
		keywords: 'text markdown 字数统计 去格式 排版 空格 标点'
	},
	{
		key: 'qr',
		label: '二维码',
		desc: '生成链接或 Wi-Fi 二维码，也能识别图片里的',
		keywords: 'qrcode wifi 扫码 识别'
	},
	{
		key: 'time',
		label: '日期时间',
		desc: '相差几天、工作日、时间戳、时区和 Cron',
		keywords: 'date timestamp timezone cron 时间戳 倒计时 节假日 调休 放假'
	},
	{
		key: 'password',
		label: '密码生成',
		desc: '随机密码、好记口令、PIN 和密钥',
		keywords: 'password uuid 随机 口令 api key token'
	},
	{
		key: 'dev',
		label: 'JSON 与编码',
		desc: 'JSON 格式化、Base64、URL、JWT、哈希',
		keywords: 'json yaml base64 url jwt sha256 hash 解码 校验'
	}
];

export const toolHref = (key: string) => `/workspace/toolbox?tool=${key}`;
export const findTool = (key: string | null | undefined) =>
	TOOLS.find((tool) => tool.key === key) ?? null;
