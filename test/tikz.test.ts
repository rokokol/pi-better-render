import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test, type TestContext } from "node:test";
import { getPngDimensions, setCellDimensions, visibleWidth } from "@earendil-works/pi-tui";
import { Resvg } from "@resvg/resvg-js";
import { noMath } from "../src/core/render/context.ts";
import { bumpVersion, state } from "../src/core/state.ts";
import { plainStyle } from "../src/core/style.ts";
import { PLACEHOLDER, installFrameHook } from "../src/pi/kitty.ts";
import { renderMarkdown } from "../src/pi/rich-markdown.ts";
import * as tikz from "../src/pi/tikz.ts";

const source = String.raw`\begin{tikzpicture}
\draw[blue, very thick, ->] (0,0) -- (2,1) node[right] {$x$};
\end{tikzpicture}`;
const open = "```tikz\n" + source;
const closed = open + "\n```";
const render = (md: string, streaming = false) => renderMarkdown(md, 50, { style: plainStyle(), math: noMath, streaming });
const hasTool = (tool: string) => spawnSync(tool, ["--version"]).status === 0;
const hasPackage = (pkg: string) => spawnSync("kpsewhich", [pkg]).status === 0;
const hasTex = hasTool("latex") && hasTool("dvisvgm") && hasPackage("tikz.sty") && hasPackage("preview.sty");

function until(predicate: () => boolean, timeout = 3000): Promise<void> {
	return new Promise((resolve, reject) => {
		const end = Date.now() + timeout;
		const check = () => {
			if (predicate()) resolve();
			else if (Date.now() >= end) reject(new Error("TikZ did not update the rendered block"));
			else setTimeout(check, 20);
		};
		check();
	});
}

test("TikZ shows the source until the user enables local TeX", () => {
	assert.ok(render(closed).join("\n").includes("\\draw"));
});

function useGraphics(t: TestContext) {
	const previous = process.env.PI_BETTER_RENDER_IMAGES;
	process.env.PI_BETTER_RENDER_IMAGES = "placeholder";
	state.tikz = true;
	bumpVersion();
	setCellDimensions({ widthPx: 10, heightPx: 20 });
	const frames: string[] = [];
	const terminal = { write: (data: string) => { frames.push(data); } };
	const uninstall = installFrameHook(terminal, "placeholder");
	t.after(() => {
		uninstall();
		state.tikz = false;
		bumpVersion();
		if (previous === undefined) delete process.env.PI_BETTER_RENDER_IMAGES;
		else process.env.PI_BETTER_RENDER_IMAGES = previous;
	});
	return { frames, terminal };
}

function pixelsFromFrame(frame: string): Uint8Array {
	const png = [...frame.matchAll(/\x1b_G[^;]+;([A-Za-z0-9+/=]+)\x1b\\/g)].map((chunk) => chunk[1]).join("");
	const size = getPngDimensions(png);
	assert.ok(size, "the frame transmits a PNG");
	const { widthPx: w, heightPx: h } = size;
	return new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><image href="data:image/png;base64,${png}" width="${w}" height="${h}"/></svg>`).render().pixels;
}

function hasColor(pixels: Uint8Array, { r, g, b }: { r: number; g: number; b: number }): boolean {
	return pixels.some((red, i) => i % 4 === 0 && pixels[i + 3] === 255 && red === r && pixels[i + 1] === g && pixels[i + 2] === b);
}

async function preview(md: string, graphics: ReturnType<typeof useGraphics>): Promise<Uint8Array> {
	graphics.frames.length = 0;
	await until(() => render(md).join("").includes(PLACEHOLDER));
	graphics.terminal.write(render(md).join("\n"));
	return pixelsFromFrame(graphics.frames.join(""));
}

test("TikZ renders a closed fence as a Kitty image and leaves other blocks as code", {
	skip: hasTex ? false : "Requires latex, dvisvgm, TikZ and preview",
}, async (t) => {
	const { frames, terminal } = useGraphics(t);
	const pending = render(open, true).join("\n");
	assert.ok(pending.includes("\\draw"));
	assert.doesNotMatch(pending, /rendering diagram/);
	assert.ok(render(closed, true).join("\n").includes("\\draw"));
	await until(() => render(closed, true).join("").includes(PLACEHOLDER));
	const lines = render(closed, true);
	assert.ok(!lines.join("").includes("\\draw"));
	assert.ok(lines.every((line) => visibleWidth(line) <= 50));
	terminal.write(lines.join("\n"));
	assert.ok(frames.join("").includes("\x1b_Ga=T"));
	assert.ok(hasColor(pixelsFromFrame(frames.join("")), { r: 0, g: 0, b: 255 }), "the blue stroke is visible");
	assert.ok(render(open).join("\n").includes("\\draw"), "an unclosed fence stays code after streaming");

	const broken = closed.replace("\\draw", "\\unknownCommand");
	await until(() => render(broken).join("\n").includes("render failed"));
	assert.ok(render(broken).join("\n").includes("\\unknownCommand"));
	assert.ok(render(closed.replace("```tikz", "```latex")).join("\n").includes("\\draw"));

	state.tikz = false;
	bumpVersion();
	assert.ok(render(closed, true).join("\n").includes("\\draw"));
});

test("PGFPlots renders an axis without an outer tikzpicture", {
	skip: hasTex && hasPackage("pgfplots.sty") ? false : "Requires latex, dvisvgm, PGFPlots and preview",
}, async (t) => {
	useGraphics(t);
	const plot = "```pgfplots\n" + String.raw`\begin{axis}[xlabel={$x$},ylabel={$y$}]
\addplot[red] coordinates {(0,0) (1,1) (2,4)};
\end{axis}` + "\n```";
	await until(() => render(plot, true).join("").includes(PLACEHOLDER));
	assert.ok(!render(plot, true).join("").includes("\\addplot"));
});

const dark = { r: 18, g: 18, b: 18 };
const fg = { r: 236, g: 225, b: 200 };
const normalBlue = { r: 9, g: 28, b: 70 };
const brightBlue = { r: 100, g: 180, b: 248 };
const brightRed = { r: 244, g: 150, b: 132 };

function terminalColors(blue = brightBlue) {
	const palette = Array.from({ length: 16 }, () => dark);
	palette[4] = normalBlue;
	palette[12] = blue;
	palette[9] = brightRed;
	palette[15] = fg;
	return { foreground: fg, background: dark, palette };
}

test("TikZ adapts color names and mixes but preserves local colors", {
	skip: hasTex ? false : "Requires latex, dvisvgm, TikZ and preview",
}, async (t) => {
	const graphics = useGraphics(t);
	t.after(() => tikz.setTikzTerminalColors({}));
	tikz.setTikzTerminalColors(terminalColors());
	const diagram = "```tikz\n" + String.raw`\begin{tikzpicture}
\definecolor{custom}{HTML}{0000FF}
\fill[blue] (0,0) rectangle (1,1);
\fill[blue!50!black] (1,0) rectangle (2,1);
\fill[custom] (2,0) rectangle (3,1);
\fill (3,0) rectangle (4,1);
\end{tikzpicture}` + "\n```";
	const pixels = await preview(diagram, graphics);
	assert.ok(hasColor(pixels, brightBlue), "blue uses the visible ANSI swatch");
	assert.ok(hasColor(pixels, { r: 59, g: 99, b: 133 }), "the mix uses palette blue and black");
	assert.ok(hasColor(pixels, { r: 0, g: 0, b: 255 }), "an explicit HTML color stays blue");
	assert.ok(hasColor(pixels, fg), "an uncolored fill uses the terminal foreground");
	const replacement = { r: 150, g: 160, b: 255 };
	tikz.setTikzTerminalColors(terminalColors(replacement));
	const updated = await preview(diagram, graphics);
	assert.ok(hasColor(updated, replacement), "the same block re-renders when the palette changes");
	assert.ok(!hasColor(updated, brightBlue));
});

test("TikZ labels can request a readable foreground independently of their path", {
	skip: hasTex ? false : "Requires latex, dvisvgm, TikZ and preview",
}, async (t) => {
	const graphics = useGraphics(t);
	t.after(() => tikz.setTikzTerminalColors({}));
	tikz.setTikzTerminalColors({ ...terminalColors(), foreground: dark });
	const diagram = "```tikz\n" + String.raw`\begin{tikzpicture}
\draw[blue, very thick] (0,0) -- (2,0)
  node[right, text=terminalforeground, font=\Large\bfseries] {Label};
\end{tikzpicture}` + "\n```";
	const pixels = await preview(diagram, graphics);
	assert.ok(hasColor(pixels, fg), "the label uses the most readable swatch when the foreground is unreadable");
	assert.ok(hasColor(pixels, brightBlue), "the path keeps its own color");
});

test("PGFPlots uses the terminal palette for the default plot cycle", {
	skip: hasTex && hasPackage("pgfplots.sty") ? false : "Requires latex, dvisvgm, PGFPlots and preview",
}, async (t) => {
	const graphics = useGraphics(t);
	t.after(() => tikz.setTikzTerminalColors({}));
	tikz.setTikzTerminalColors(terminalColors());
	const plot = "```pgfplots\n" + String.raw`\begin{axis}
\addplot coordinates {(0,0) (1,1) (2,4)};
\addplot coordinates {(0,4) (1,3) (2,0)};
\end{axis}` + "\n```";
	const pixels = await preview(plot, graphics);
	assert.ok(hasColor(pixels, brightBlue), "the first series uses ANSI blue");
	assert.ok(hasColor(pixels, brightRed), "the second series uses ANSI red");
});
