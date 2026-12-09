/**
 * Sentence-level citation focus: inside a cited chunk, find the sentence(s)
 * that best match the claim that cited it. Simple lexical similarity — enough
 * to land the reader on the right line without an embedding call.
 */

import { contentTokens } from "#/lib/text/content-tokens.ts";

export type TextRange = { start: number; end: number };

/** Below this share of claim words, a sentence is not a confident match. */
const MIN_RECALL = 0.25;
/** Other sentences within this fraction of the best score are also shown. */
const NEAR_BEST = 0.8;
const MAX_SENTENCES = 3;

/** Sentence ranges (relative to `text`), split on terminal punctuation and line breaks. */
export function sentenceRanges(text: string): TextRange[] {
	const ranges: TextRange[] = [];
	const pattern = /[^.!?\n]+(?:[.!?]+["”’')\]]*|\n|$)/g;
	for (const match of text.matchAll(pattern)) {
		const raw = match[0];
		if (!raw.trim()) continue;
		const leading = raw.length - raw.trimStart().length;
		const start = (match.index ?? 0) + leading;
		const end = start + raw.trim().length;
		if (end > start) ranges.push({ start, end });
	}
	return mergeAbbreviationSplits(text, ranges);
}

/** "U.S. law" / "e.g. this" — re-join splits that land before a lowercase word or digit. */
function mergeAbbreviationSplits(text: string, ranges: TextRange[]) {
	const merged: TextRange[] = [];
	for (const range of ranges) {
		const previous = merged[merged.length - 1];
		const head = text.slice(range.start, range.start + 1);
		const gap = previous ? text.slice(previous.end, range.start) : "";
		// "U." / "e.g." — a lone letter before the period is an abbreviation.
		const endsWithInitial =
			previous !== undefined &&
			/(?:^|[\s.(])\p{L}\.$/u.test(text.slice(previous.start, previous.end));
		if (
			previous &&
			!gap.includes("\n") &&
			(/[\p{Ll}\d]/u.test(head) || endsWithInitial)
		) {
			previous.end = range.end;
		} else {
			merged.push({ ...range });
		}
	}
	return merged;
}

/** Pick the sentence(s) among `ranges` (offsets into `text`) that best match `claim`. */
function pickBestSentences(
	text: string,
	ranges: TextRange[],
	claim: string,
): TextRange[] {
	const claimTokens = new Set(contentTokens(claim));
	if (claimTokens.size === 0) return [];

	const scored = ranges.map((range) => {
		const tokens = new Set(contentTokens(text.slice(range.start, range.end)));
		let hits = 0;
		for (const token of tokens) if (claimTokens.has(token)) hits += 1;
		const recall = hits / claimTokens.size;
		const precision = tokens.size > 0 ? hits / tokens.size : 0;
		return { range, recall, score: recall + 0.25 * precision };
	});

	const best = scored.reduce<(typeof scored)[number] | null>(
		(winner, item) => (!winner || item.score > winner.score ? item : winner),
		null,
	);
	if (!best || best.recall < MIN_RECALL) return [];

	return scored
		.filter(
			(item) =>
				item === best ||
				(item.recall >= MIN_RECALL && item.score >= best.score * NEAR_BEST),
		)
		.sort((a, b) => b.score - a.score)
		.slice(0, MAX_SENTENCES)
		.map((item) => item.range)
		.sort((a, b) => a.start - b.start);
}

/**
 * Best-matching sentence ranges for `claim` within `text` (offsets relative to
 * `text`, in document order). Empty when nothing matches confidently.
 */
export function bestMatchingSentences(
	text: string,
	claim: string,
): TextRange[] {
	return pickBestSentences(text, sentenceRanges(text), claim);
}

/** How far outside the chunk to look for the edges of its first/last sentence. */
const SENTENCE_REACH = 600;

/**
 * Focus ranges (offsets into `content`) for a citation whose chunk spans
 * `chunk`. Sentences are taken from the whole document, not the chunk slice:
 * overlapping chunks can start or end mid-sentence (even mid-word), and the
 * reader should see the full sentence — "The OAIC’s powers include…", not
 * "owers include…".
 */
export function focusRangesInDocument(
	content: string,
	chunk: TextRange,
	claim: string,
): TextRange[] {
	const windowStart = Math.max(0, chunk.start - SENTENCE_REACH);
	const windowEnd = Math.min(content.length, chunk.end + SENTENCE_REACH);
	const candidates = sentenceRanges(content.slice(windowStart, windowEnd))
		.map((range) => ({
			start: windowStart + range.start,
			end: windowStart + range.end,
		}))
		.filter((range) => range.end > chunk.start && range.start < chunk.end);
	return pickBestSentences(content, candidates, claim);
}
