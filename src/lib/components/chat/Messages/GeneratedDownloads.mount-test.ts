import {expect,it} from 'vitest';
import {installDominoDom} from '$lib/test-support/domino-dom';
installDominoDom();
it('renders file-only tool deliveries, preserves identity and skips attachments already linked in the prose', async()=>{
	const View=(await import('./GeneratedDownloads.svelte')).default;
	const target=document.createElement('div');
	const files=[
		{id:'pdf1',name:'report.pdf',generated:true}, {id:'pdf1',name:'report.pdf',generated:true},
		{id:'pdf2',name:'report.pdf',source:'code_interpreter'},
		{id:'zip',name:'archive.zip',generated:true},
		{name:'missing.txt',generated:true}, {id:'normal',name:'source.bin'}
	];
	const app=new View({target,props:{files}});
	const urls=()=>Array.from(target.querySelectorAll('a')).map((el)=>el.getAttribute('href'));
	expect(urls()).toEqual(['pdf1','pdf2','zip'].map((id)=>'/api/v1/files/'+id+'/content?attachment=true'));
	expect(target.textContent).toContain('未提供下载链接');
	app.$set({content:'[下载归档](sandbox:/mnt/data/archive.zip)'}); await Promise.resolve();
	expect(urls()).toHaveLength(2); expect(target.textContent).not.toContain('archive.zip');
	app.$destroy();
});
