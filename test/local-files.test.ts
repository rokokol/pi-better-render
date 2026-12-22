import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { setCapabilities, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { noMath } from "../src/core/render/context.ts";
import { plainStyle } from "../src/core/style.ts";
import { RichMarkdown, type RichMarkdownOptions } from "../src/pi/rich-markdown.ts";

const options = { style: plainStyle(), math: noMath, streaming: false, paddingX: 1 };
const component = (markdown: string, cwd: string, extra?: Partial<RichMarkdownOptions>) =>
	new RichMarkdown(markdown, { ...options, cwd, ...extra });
const plain = (lines: string[]) => lines.map((line) => stripTerminalSequences(line).trim()).join("\n");
const remoteImage = "![Remote](https://example.com/image.png)";
const localImage = "![Preview](preview%20image.png)";

test("keep complete local file paths without changing web links or plain paths", () => {
	setCapabilities({ images: null, trueColor: true, hyperlinks: true });
	const cwd = tmpdir();
	const path = join(cwd, "reports", "a-very-long-output-name-that-must-not-disappear-from-the-terminal.pdf");
	const url = pathToFileURL(path).href;
	const lines = component(`[Report](${url})`, cwd).render(48);
	assert.ok(lines.join("").includes(`\x1b]8;;${url}`));
	assert.ok(plain(lines).replace(/\n/g, "").includes(path));
	assert.ok(lines.every((line) => visibleWidth(line) <= 48));
	assert.ok(plain(component("[Report](reports/report.pdf)", cwd).render(120)).includes(join(cwd, "reports", "report.pdf")));
	assert.equal(plain(component("`preview image.png` and /tmp/raw.png", cwd).render(120)), "preview image.png and /tmp/raw.png");
	assert.equal(plain(component("[Site](https://example.com)", cwd).render(120)), "Site ‹https://example.com›");
});

test("keep the path when no image protocol is available", () => {
	setCapabilities({ images: null, trueColor: true, hyperlinks: true });
	const cwd = tmpdir();
	assert.ok(plain(component(localImage, cwd).render(120)).includes(join(cwd, "preview image.png")));
	assert.equal(plain(component(remoteImage, cwd).render(120)), "[image: Remote]");
});

test("place the image and its path between the adjacent paragraphs", { timeout: 5000 }, async (t) => {
	setCapabilities({ images: "kitty", trueColor: true, hyperlinks: true });
	const cwd = await mkdtemp(join(tmpdir(), "better-render-media-"));
	t.after(() => rm(cwd, { force: true, recursive: true }));
	const path = join(cwd, "preview image.png");
	await writeFile(path, Buffer.from(
		"iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVQI12P8z8DAwMDAxMDAwMDAAAANHQEDK+mmyAAAAABJRU5ErkJggg==",
		"base64",
	));
	let redraw = () => {};
	const ready = new Promise<void>((resolve) => { redraw = resolve; });
	const message = component(`Before ${localImage} after`, cwd, { requestRender: redraw });
	assert.ok(plain(message.render(120)).includes(path));
	await ready;
	const lines = message.render(120);
	const preview = lines.findIndex((line) => line.includes("\x1b_G"));
	const caption = lines.findIndex((line) => stripTerminalSequences(line).includes(path));
	assert.ok(preview > 0 && caption > preview && caption < lines.length - 1);
	assert.match(plain(lines.slice(0, preview)), /Before/);
	assert.match(plain(lines.slice(caption + 1)), /after/);
	assert.ok(!component(localImage, cwd, { streaming: true }).render(120).join("").includes("\x1b_G"));
});
