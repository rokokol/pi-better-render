import { getCellDimensions } from "@earendil-works/pi-tui";
import { toBase64 } from "../core/base64.ts";
import { centeredCanvas } from "../core/math/mathjax.ts";
import { fenceClosed } from "../core/render/code.ts";
import type { DiagramRenderer, RenderContext } from "../core/render/context.ts";
import { bumpVersion, requestRender, state } from "../core/state.ts";
import { rememberFormulaSource } from "./copy.ts";
import { allocateId, imageMode, MAX_PLACEHOLDER_CELLS, placeholderRows, registerImage } from "./kitty.ts";
import { rasterizePiSvg } from "./math-backend.ts";
import { renderTikzSvg, tikzToolsAvailable } from "./tex-backend.ts";
import { tikzColors, type TikzTerminalColors } from "./tikz-colors.ts";

const MAX_SOURCE = 32 * 1024;
const MAX_ENTRIES = 32;
const MAX_JOBS = 8;
const MAX_ROWS = 24;
const MAX_PIXELS = 2048;

type Placed = { id: number; base64: string; columns: number; rows: number };
type Entry = {
	status: "pending" | "failed" | "ready";
	svg?: string;
	placement?: { key: string; image?: Placed };
};

const cache = new Map<string, Entry>();
let queue = Promise.resolve();
let jobs = 0;
let colors = tikzColors({});

export function setTikzTerminalColors(terminalColors: TikzTerminalColors): void {
	const next = tikzColors(terminalColors);
	if (next.foreground === colors.foreground && next.preamble === colors.preamble) return;
	colors = next;
	clearTikzCache();
	if (state.tikz) {
		bumpVersion();
		requestRender();
	}
}

export function hasTikzTerminalPalette(): boolean {
	return colors.preamble !== "";
}

export function clearTikzCache(): void {
	cache.clear();
}

export function isTexDiagram(lang: string): boolean {
	return /^(tikz|pgfplots)$/i.test(lang);
}

function load(key: string, source: string, color: string, plots: boolean): void {
	if (jobs >= MAX_JOBS || cache.size >= MAX_ENTRIES) return;
	const entry: Entry = { status: "pending" };
	const { preamble } = colors;
	cache.set(key, entry);
	jobs++;
	queue = queue.then(async () => {
		try {
			if (!state.tikz || cache.get(key) !== entry) {
				if (cache.get(key) === entry) cache.delete(key);
				return;
			}
			entry.svg = await renderTikzSvg(source, color, plots, preamble);
			entry.status = "ready";
		} catch {
			entry.status = "failed";
		} finally {
			jobs--;
			if (state.tikz) {
				bumpVersion();
				requestRender();
			}
		}
	});
}

function place(svg: string, width: number, cellW: number, cellH: number): Placed | undefined {
	const start = svg.indexOf("<svg ");
	if (start < 0) return;
	const tagEnd = svg.indexOf(">", start);
	const tag = svg.slice(start, tagEnd);
	const box = /\sviewBox=['"]([^'"]+)['"]/.exec(tag)?.[1];
	if (!box) return;
	const [, , w, h] = box.trim().split(/[\s,]+/).map(Number);
	if (!w || !h || !Number.isFinite(w) || !Number.isFinite(h) || w < 0 || h < 0) return;

	const maxW = Math.min(width * cellW, MAX_PIXELS / 2) - 2;
	const maxH = Math.min(MAX_ROWS * cellH, MAX_PIXELS / 2) - 2;
	const scale = Math.min(4 / 3, maxW / w, maxH / h);
	if (scale <= 0) return;
	const columns = Math.ceil((w * scale + 2) / cellW);
	const rows = Math.ceil((h * scale + 2) / cellH);
	const pixelW = w * scale * 2;
	const pixelH = h * scale * 2;
	const resized = tag.replace(/\s(?:width|height)=['"][^'"]*['"]/g, "")
		+ ` width="${pixelW}" height="${pixelH}"` + svg.slice(tagEnd);
	const canvas = centeredCanvas(resized, pixelW, pixelH, columns * cellW * 2, rows * cellH * 2, "#000000");
	const base64 = toBase64(rasterizePiSvg(canvas));
	return { id: allocateId(), base64, columns, rows };
}

function foreground(ctx: RenderContext): string {
	return colors.foreground ?? ctx.style.mathColor;
}

function sourceKey(lang: string, source: string, ctx: RenderContext): string {
	return `${lang.toLowerCase()}\0${foreground(ctx)}\0${source}`;
}

export const tikzDiagram: DiagramRenderer = {
	render(lang, source, ctx, raw) {
		if (!state.tikz || imageMode() === "off" || !tikzToolsAvailable()) return;
		if (!source.trim() || source.length > MAX_SOURCE || !fenceClosed(raw)) return;
		const plots = lang.toLowerCase() === "pgfplots";
		const hasPicture = source.includes("\\begin{tikzpicture}");
		if (!plots && !hasPicture) return;
		const key = sourceKey(lang, source, ctx);
		const entry = cache.get(key);
		if (!entry) {
			const picture = hasPicture ? source : `\\begin{tikzpicture}\n${source}\n\\end{tikzpicture}`;
			load(key, picture, foreground(ctx), plots);
			return;
		}
		if (!entry.svg) return;
		const { widthPx, heightPx } = getCellDimensions();
		const width = Math.min(ctx.width, MAX_PLACEHOLDER_CELLS);
		const layout = `${width}|${widthPx}x${heightPx}`;
		if (entry.placement?.key !== layout) {
			entry.placement = { key: layout };
			try {
				entry.placement.image = place(entry.svg, width, widthPx, heightPx);
			} catch {
				return;
			}
		}
		const image = entry.placement.image;
		if (!image) return;
		registerImage(image.id, image.base64, image.columns, image.rows);
		rememberFormulaSource(image.id, raw.trimEnd(), true);
		const pad = " ".repeat(Math.max(0, Math.floor((ctx.width - image.columns) / 2)));
		return placeholderRows(image.id, image.columns, image.rows).map((line) => pad + line);
	},
	note(lang, source, ctx) {
		if (!state.tikz || imageMode() === "off") return "";
		if (!tikzToolsAvailable()) return "needs latex and dvisvgm";
		const entry = cache.get(sourceKey(lang, source, ctx));
		if (entry?.status === "pending") return "rendering diagram…";
		if (entry?.status === "failed" || entry?.placement) return "render failed";
		if (!entry && cache.size >= MAX_ENTRIES) return "diagram cache full";
		return "";
	},
};
