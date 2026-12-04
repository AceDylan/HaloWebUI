import { writable } from 'svelte/store';

/** 抖音来源 for the next chat turns (输入框「+」菜单 → 抖音): the backend searches Douyin through
 * Hermes (utils/douyin_source.py) and the works join the reply's sources. Questions about Douyin
 * with 联网 on get it without the switch. */
export const douyinSearch = writable(false);
