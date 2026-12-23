import { colorToHex } from "../core/style.ts";

type Rgb = { r: number; g: number; b: number };

export interface TikzTerminalColors {
	foreground?: Rgb;
	background?: Rgb;
	palette?: readonly Rgb[];
}

function hex(color: Rgb | undefined): string | undefined {
	return color && colorToHex({ kind: "rgb", ...color });
}

function luminance({ r, g, b }: Rgb): number {
	const linear = (channel: number) => {
		const s = channel / 255;
		return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrast(a: Rgb, b: Rgb): number {
	const x = luminance(a);
	const y = luminance(b);
	return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const ANSI_NAMES = ["red", "green", "yellow", "blue", "magenta", "cyan"] as const;
const MIXES = {
	orange: "red!50!yellow",
	brown: "orange!60!black",
	lime: "green!65!yellow",
	olive: "yellow!60!black",
	pink: "magenta!40!white",
	purple: "magenta!60!blue",
	teal: "cyan!60!green",
	violet: "blue!60!magenta",
};

export function tikzColors({ foreground, background, palette }: TikzTerminalColors): { foreground?: string; preamble: string } {
	const colors = { foreground: hex(foreground), preamble: "" };
	if (palette?.length !== 16 || Array.from(palette).some((color) => !hex(color))) return colors;
	if (background && foreground && contrast(foreground, background) < 4.5) {
		const readable = palette.reduce((best, color) => contrast(color, background) > contrast(best, background) ? color : best, foreground);
		colors.foreground = hex(readable);
	}
	const swatch = (normal: number, alternate: number) => {
		const first = palette[normal]!;
		const second = palette[alternate]!;
		if (!background) return first;
		const ratio = contrast(first, background);
		return ratio < 4.5 && contrast(second, background) > ratio ? second : first;
	};
	const named = {
		black: palette[0],
		white: palette[15],
		darkgray: palette[8],
		gray: swatch(8, 7),
		lightgray: palette[7],
		...Object.fromEntries(ANSI_NAMES.map((name, i) => [name, swatch(i + 1, i + 9)])),
	};
	const definitions = Object.entries(named).map(([name, color]) => `\\definecolor{${name}}{HTML}{${hex(color)!.slice(1).toUpperCase()}}`);
	const blends = Object.entries(MIXES).map(([name, mix]) => `\\colorlet{${name}}{${mix}}`);
	return { ...colors, preamble: [...definitions, ...blends].join("\n") };
}
