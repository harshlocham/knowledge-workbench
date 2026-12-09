/** Default titles for sources the user did not name. */

const MAX_FIRST_LINE_CHARS = 80;
const FALLBACK_WORDS = 6;

/**
 * Title for pasted text: its first line when that line is short enough to
 * read as a heading, otherwise its first ~6 words.
 */
export function deriveTextSourceTitle(content: string): string {
	const firstLine =
		content
			.split(/\r?\n/)
			.map((line) =>
				line
					.replace(/^\s*(?:#{1,6}|[-*•>]|\d+[.)])\s+/, "")
					.replace(/[*_`]+/g, "")
					.replace(/\s+/g, " ")
					.trim(),
			)
			.find((line) => /[\p{L}\p{N}]/u.test(line)) ?? "";

	if (!firstLine) return "Text source";

	if (firstLine.length <= MAX_FIRST_LINE_CHARS) {
		return firstLine.replace(/[\s:;,.–—-]+$/, "") || "Text source";
	}

	const words = firstLine.split(" ");
	const head = words
		.slice(0, FALLBACK_WORDS)
		.join(" ")
		.replace(/[\s:;,.–—-]+$/, "");
	return `${head}…`;
}
