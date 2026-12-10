type DirectoryEntry = {
	kind: 'directory';
	name: string;
	values(): AsyncIterable<DirectoryEntry | FileEntry>;
};
type FileEntry = { kind: 'file'; name: string; getFile(): Promise<File> };

/** Select and enumerate completely before the caller can change the knowledge base. */
export async function pickDirectoryFiles(): Promise<File[]> {
	const makeFile = (file: File, path: string) =>
		new File([file], path, { type: file.type, lastModified: file.lastModified });

	if ('showDirectoryPicker' in window) {
		const directory = await (
			window as Window & { showDirectoryPicker(): Promise<DirectoryEntry> }
		).showDirectoryPicker();
		const files: File[] = [];
		const collect = async (dir: DirectoryEntry, prefix: string) => {
			for await (const entry of dir.values()) {
				if (entry.name.startsWith('.')) continue;
				const path = prefix + entry.name;
				if (entry.kind === 'directory') await collect(entry, path + '/');
				else files.push(makeFile(await entry.getFile(), path));
			}
		};
		await collect(directory, '');
		return files;
	}

	return new Promise((resolve, reject) => {
		const input = document.createElement('input');
		input.type = 'file';
		input.webkitdirectory = true;
		input.multiple = true;
		input.hidden = true;
		document.body.appendChild(input);
		input.oncancel = () => {
			input.remove();
			resolve([]);
		};
		input.onerror = () => {
			input.remove();
			reject(new Error('无法读取所选目录'));
		};
		input.onchange = () => {
			try {
				const files = Array.from(input.files ?? [])
					.filter(
						(f) => !(f.webkitRelativePath || f.name).split('/').some((p) => p.startsWith('.'))
					)
					.map((f) => makeFile(f, f.webkitRelativePath || f.name));
				resolve(files);
			} catch (error) {
				reject(error);
			} finally {
				input.remove();
			}
		};
		try {
			input.click();
		} catch (error) {
			input.remove();
			reject(error);
		}
	});
}

type SyncOps<T> = {
	pick: () => Promise<File[]>;
	maxBytes?: number;
	upload: (file: File) => Promise<{ id?: string; error?: unknown } | null>;
	release: (id: string) => Promise<unknown>;
	publish: (ids: string[]) => Promise<T>;
	stillCurrent: () => boolean;
};

export async function replaceFromDirectory<T>(ops: SyncOps<T>): Promise<T | null> {
	const files = await ops.pick();
	if (!files.length) return null;
	for (const file of files) {
		if (!file.size) throw new Error('空文件：' + file.name);
		if (ops.maxBytes != null && file.size > ops.maxBytes) throw new Error('文件过大：' + file.name);
	}
	const staged: string[] = [];
	try {
		for (const file of files) {
			if (!ops.stillCurrent()) throw new Error('已切换知识库，同步已取消');
			const result = await ops.upload(file);
			if (result?.id) staged.push(result.id);
			if (!result?.id || result.error) throw new Error('文件未能读取或解析：' + file.name);
		}
		if (!ops.stillCurrent()) throw new Error('已切换知识库，同步已取消');
	} catch (error) {
		// publish has never been called; only these newly created standalone uploads are disposable.
		for (const id of staged) {
			try {
				await ops.release(id);
			} catch {
				/* best effort */
			}
		}
		throw error;
	}
	// The response may be lost after the server commits: never delete the uploads on error here.
	return await ops.publish(staged);
}
