import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getCapabilities, getImageDimensions, Image } from "@earendil-works/pi-tui";
import type { LocalFile } from "../core/render/context.ts";

const MAX_PREVIEWS = 8;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_PIXELS = 16_000_000;
const mimeTypes = new Map([
	[".png", "image/png"],
	[".jpeg", "image/jpeg"],
	[".jpg", "image/jpeg"],
	[".gif", "image/gif"],
	[".webp", "image/webp"],
]);

export function resolveLocalFile(href: string, cwd: string): LocalFile | undefined {
	if (!href || href.startsWith("#")) return;
	try {
		const fileUrl = /^file:/i.test(href);
		if (!fileUrl && /^[a-z][a-z\d+.-]*:/i.test(href)) return;
		const path = fileUrl ? fileURLToPath(href) : decodeURIComponent(href);
		if (!path || path.startsWith("//") || /[\x00-\x1f\x7f-\x9f]/.test(path)) return;
		const absolute = path.startsWith("~/") ? resolve(homedir(), `.${path.slice(1)}`) : resolve(cwd, path);
		return { path: absolute, url: pathToFileURL(absolute).href };
	} catch {
		return undefined;
	}
}

type Source = { base64: string; mime: string; dimensions: NonNullable<ReturnType<typeof getImageDimensions>> };

async function readImage(path: string, mime: string): Promise<Source | undefined> {
	const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
	try {
		const stat = await file.stat();
		if (!stat.isFile() || stat.size === 0 || stat.size > MAX_BYTES) return;
		const bytes = Buffer.alloc(stat.size);
		let offset = 0;
		while (offset < bytes.length) {
			const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
			if (!bytesRead) return;
			offset += bytesRead;
		}
		const base64 = bytes.toString("base64");
		const dimensions = getImageDimensions(base64, mime);
		if (!dimensions?.widthPx || !dimensions.heightPx || dimensions.widthPx * dimensions.heightPx > MAX_PIXELS) return;
		return { base64, mime, dimensions };
	} finally {
		await file.close();
	}
}

export class LocalPreviews {
	private sources = new Map<string, Source | undefined>();
	private slots: { source: Source; image: Image }[] = [];
	private slot = 0;

	constructor(private readonly refresh: () => void) {}

	beginFrame(): void {
		this.slot = 0;
	}

	render(path: string, width: number): string[] | undefined {
		if (!getCapabilities().images) return;
		const source = this.sources.get(path);
		if (source) {
			const slot = this.slot++;
			const old = this.slots[slot];
			if (old?.source === source) return old.image.render(width);
			const image = new Image(source.base64, source.mime, { fallbackColor: (text) => text }, {}, source.dimensions);
			this.slots[slot] = { source, image };
			return image.render(width);
		}
		if (this.sources.has(path) || this.sources.size >= MAX_PREVIEWS) return;
		const mime = mimeTypes.get(extname(path).toLowerCase());
		if (!mime) return;
		this.sources.set(path, undefined);
		void readImage(path, mime).then((result) => {
			if (!result) return;
			this.sources.set(path, result);
			this.refresh();
		}).catch(() => undefined);
	}
}
