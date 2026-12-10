import type { ChunkLocator } from "#/db/schema/chunks.ts";

export type TextChunk = {
	content: string;
	chunkIndex: number;
	locator: ChunkLocator;
};

const DEFAULT_CHUNK_SIZE = 800;
const DEFAULT_OVERLAP = 120;

/** Split plain text into overlapping chunks with character offsets for highlighting. */
export function chunkPlainText(
	text: string,
	options?: { chunkSize?: number; overlap?: number },
): TextChunk[] {
	const chunkSize = options?.chunkSize ?? DEFAULT_CHUNK_SIZE;
	const overlap = options?.overlap ?? DEFAULT_OVERLAP;
	const normalized = text.replace(/\r\n/g, "\n").trim();

	if (!normalized) {
		return [];
	}

	if (normalized.length <= chunkSize) {
		return [
			{
				content: normalized,
				chunkIndex: 0,
				locator: { startOffset: 0, endOffset: normalized.length },
			},
		];
	}

	const chunks: TextChunk[] = [];
	let start = 0;
	let index = 0;

	while (start < normalized.length) {
		let end = Math.min(start + chunkSize, normalized.length);

		if (end < normalized.length) {
			const window = normalized.slice(start, end);
			const breakAt = Math.max(
				window.lastIndexOf("\n\n"),
				window.lastIndexOf("\n"),
				window.lastIndexOf(". "),
				window.lastIndexOf(" "),
			);

			if (breakAt > chunkSize * 0.4) {
				end = start + breakAt + (window[breakAt] === "." ? 1 : 0);
			}
		}

		const content = normalized.slice(start, end).trim();
		if (content) {
			const trimmedStart = normalized.indexOf(content, start);
			chunks.push({
				content,
				chunkIndex: index,
				locator: {
					startOffset: trimmedStart,
					endOffset: trimmedStart + content.length,
				},
			});
			index += 1;
		}

		if (end >= normalized.length) {
			break;
		}

		start = overlapStart(normalized, end - overlap, start + 1);
	}

	return chunks;
}

/** A word longer than this (URLs, hashes) is cut rather than walked back over. */
const MAX_WORD_SNAP = 40;

/**
 * Where the next chunk starts: `end - overlap`, moved back to the start of the
 * word it lands in so chunks never begin mid-word ("owers include…"). Never
 * before `minStart`, which guarantees progress.
 */
function overlapStart(text: string, target: number, minStart: number) {
	const start = Math.max(target, minStart);
	const floor = Math.max(minStart, start - MAX_WORD_SNAP);
	let snapped = start;
	while (snapped > floor && /\S/.test(text[snapped - 1] ?? "")) {
		snapped -= 1;
	}
	const atWordStart = snapped === 0 || !/\S/.test(text[snapped - 1] ?? "");
	// No word boundary within reach (URLs, hashes): keep the raw offset.
	return atWordStart ? snapped : start;
}
