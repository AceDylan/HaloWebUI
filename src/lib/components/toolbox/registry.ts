// What draws each card of utils/toolbox/tools.ts, and the tool behind it: loaded when it is opened.
import AudioLines from 'lucide-svelte/icons/audio-lines';
import Braces from 'lucide-svelte/icons/braces';
import CalendarClock from 'lucide-svelte/icons/calendar-clock';
import Captions from 'lucide-svelte/icons/captions';
import Flame from 'lucide-svelte/icons/flame';
import GalleryVertical from 'lucide-svelte/icons/gallery-vertical';
import ImageDown from 'lucide-svelte/icons/image-down';
import KeyRound from 'lucide-svelte/icons/key-round';
import Link2 from 'lucide-svelte/icons/link-2';
import Pilcrow from 'lucide-svelte/icons/pilcrow';
import QrCode from 'lucide-svelte/icons/qr-code';
import Stamp from 'lucide-svelte/icons/stamp';
import type { ComponentType } from 'svelte';

export const REGISTRY: Record<
	string,
	{ icon: ComponentType; load: () => Promise<{ default: ComponentType }> }
> = {
	digest: { icon: Link2, load: () => import('$lib/components/links/LinkDigest.svelte') },
	burn: { icon: Flame, load: () => import('$lib/components/links/BurnComposer.svelte') },
	image: { icon: ImageDown, load: () => import('./ImageCompress.svelte') },
	stitch: { icon: GalleryVertical, load: () => import('./ImageStitch.svelte') },
	watermark: { icon: Stamp, load: () => import('./ImageWatermark.svelte') },
	audio: { icon: AudioLines, load: () => import('./AudioCut.svelte') },
	lyrics: { icon: Captions, load: () => import('./LyricsConvert.svelte') },
	text: { icon: Pilcrow, load: () => import('./TextTidy.svelte') },
	qr: { icon: QrCode, load: () => import('./QrTool.svelte') },
	time: { icon: CalendarClock, load: () => import('./TimeTool.svelte') },
	password: { icon: KeyRound, load: () => import('./PasswordMaker.svelte') },
	dev: { icon: Braces, load: () => import('./DevTool.svelte') }
};
