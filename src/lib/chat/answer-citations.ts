/**
 * Answer-level citation helpers (client + server safe).
 *
 * - Sentence splitting that keeps `[n]` markers with the sentence they follow.
 * - "No answer" detection, so refusals never carry citation chips.
 * - Per-answer renumbering: citations start at [1] in order of first use,
 *   whatever retrieval slot the model cited, and two slots that hold the same
 *   chunk collapse into one number.
 */

import type { MessageCitation } from "#/db/schema/messages.ts";

/** Inline marker for a cited sentence its source does not support. */
export const UNSUPPORTED_MARKER = "[not found in sources]";

const CITATION_MARKER = /\[(\d+)\]/g;

export type AnswerSentence = {
	/** Offsets into the answer string; `text` is the trimmed slice. */
	start: number;
	end: number;
	text: string;
	citations: number[];
};

function citationsIn(text: string) {
	return [...text.matchAll(CITATION_MARKER)].map((match) => Number(match[1]));
}

/** Sentence end: terminal punctuation, optional closing quotes and trailing `[n]` markers. */
const SENTENCE_END =
	/[.!?]["”’')\]]*(?:\s*\[\d+\])*(?=\s+["“‘'(*_]?[\p{Lu}\p{N}]|\s*$)/gu;

/**
 * Split an answer into sentences. Lines are split first (bullets, headings),
 * then each line on terminal punctuation. Segments without letters are dropped.
 */
export function splitAnswerSentences(answer: string): AnswerSentence[] {
	const sentences: AnswerSentence[] = [];
	let lineStart = 0;

	for (const line of answer.split("\n")) {
		let segmentStart = 0;
		const boundaries: number[] = [];
		for (const match of line.matchAll(SENTENCE_END)) {
			boundaries.push((match.index ?? 0) + match[0].length);
		}
		boundaries.push(line.length);

		for (const boundary of boundaries) {
			if (boundary <= segmentStart) continue;
			const raw = line.slice(segmentStart, boundary);
			const leading = raw.length - raw.trimStart().length;
			const text = raw.trim();
			if (/\p{L}/u.test(text)) {
				const start = lineStart + segmentStart + leading;
				sentences.push({
					start,
					end: start + text.length,
					text,
					citations: citationsIn(text),
				});
			}
			segmentStart = boundary;
		}

		lineStart += line.length + 1;
	}

	return sentences;
}

/** Remove `[n]` markers (and the unsupported marker) and tidy whitespace. */
export function stripCitationMarkers(text: string) {
	return tidyAfterMarkerEdit(
		text.replaceAll(UNSUPPORTED_MARKER, "").replace(CITATION_MARKER, ""),
	);
}

/** Collapse gaps left behind when markers are removed or replaced. */
export function tidyAfterMarkerEdit(text: string) {
	return text
		.replace(/[ \t]{2,}/g, " ")
		.replace(/[ \t]+([.,;:!?])/g, "$1")
		.replace(/[ \t]+$/gm, "");
}

/** Plain-text claim for a sentence: markdown + markers removed. */
export function sentenceClaimText(sentence: string) {
	return stripCitationMarkers(sentence)
		.replace(/^\s*(?:[-*•]|\d+[.)]|#{1,6})\s+/, "")
		.replace(/[*_`]+/g, "")
		.trim();
}

const NO_ANSWER_PATTERNS = [
	/\b(?:can(?:no|')t|could(?:n'?t| not)|unable to|did(?:n'?t| not)) (?:find|locate|identify|see)\b/i,
	/\b(?:sources?|notebook|documents?|materials?|excerpts?|context|provided (?:text|information))\b[^.!?]{0,80}?\b(?:do(?:es)?(?:n'?t| not)|did(?:n'?t| not)|never) (?:contain|include|mention|provide|cover|say|discuss|specify|address|state|describe|explain|have|offer|give)\b/i,
	/\bnot (?:found|mentioned|covered|available|included|present|stated|addressed|discussed|described|specified) (?:in|by|within) (?:the |any of the |these |your |this notebook'?s? )?(?:provided |available |given )?(?:sources?|notebook|documents?|materials?|excerpts?|context)\b/i,
	/\b(?:no|nothing) (?:relevant |specific |direct )?(?:information|details?|mention|data|evidence)\b[^.!?]{0,60}?\b(?:in|from|within) (?:the |these |your |provided )*(?:sources?|notebook|documents?|materials?|excerpts?)\b/i,
	/\bthere (?:is|are) no (?:information|mention|details?|data|evidence)\b/i,
	/\b(?:the )?sources? (?:are|is) silent\b/i,
];

/** True if a sentence says the sources lack the requested information. */
export function isNoAnswerSentence(sentence: string) {
	const text = sentenceClaimText(sentence);
	return NO_ANSWER_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * True when the answer as a whole is a refusal: it states the sources lack
 * the information and makes no cited claim besides that statement.
 * ("X is Y [1]. The sources don't mention Z." is a partial answer, not a refusal.)
 */
export function isNoAnswer(answer: string) {
	const sentences = splitAnswerSentences(answer);
	if (!sentences.some((s) => isNoAnswerSentence(s.text))) return false;
	// Any cited sentence that is not itself a refusal means real content.
	return !sentences.some(
		(s) => s.citations.length > 0 && !isNoAnswerSentence(s.text),
	);
}

export type CitableContext = {
	index: number;
	chunkId: string;
	sourceId: string;
	sourceTitle: string;
	text: string;
	locator: MessageCitation["locator"];
};

/**
 * Renumber `[n]` markers to 1..k in order of first appearance.
 *
 * With `contexts`, markers that name no retrieved context are dropped and
 * contexts holding the same chunk share one number. Without, numbers are
 * remapped purely by first appearance (used while tokens stream in).
 * Adjacent duplicates (`[1][1]`, `[1] [1]`) collapse to one marker.
 */
export function renumberCitations(
	answer: string,
	contexts?: Array<Pick<CitableContext, "index" | "chunkId" | "sourceId">>,
) {
	const byIndex = contexts
		? new Map(contexts.map((ctx) => [ctx.index, ctx]))
		: null;
	const numberByKey = new Map<string, number>();
	const mapping = new Map<number, number>();

	const keyFor = (original: number) => {
		const ctx = byIndex?.get(original);
		return ctx ? `${ctx.sourceId}:${ctx.chunkId}` : `n:${original}`;
	};

	for (const match of answer.matchAll(CITATION_MARKER)) {
		const original = Number(match[1]);
		if (byIndex && !byIndex.has(original)) continue;
		const key = keyFor(original);
		let next = numberByKey.get(key);
		if (next === undefined) {
			next = numberByKey.size + 1;
			numberByKey.set(key, next);
		}
		mapping.set(original, next);
	}

	let dropped = false;
	let text = answer.replace(CITATION_MARKER, (marker, digits: string) => {
		const next = mapping.get(Number(digits));
		if (next !== undefined) return `[${next}]`;
		if (!byIndex) return marker;
		dropped = true;
		return "";
	});
	text = text.replace(/\[(\d+)\](?:\s*\[\1\])+/g, "[$1]");
	// Only tidy when a marker was removed (keeps markdown hard breaks intact).
	if (dropped) text = tidyAfterMarkerEdit(text);

	return { text, mapping };
}

/**
 * Final answer text + citation list for a grounded answer.
 * Refusals get no citations (and their stray markers are removed).
 */
export function finalizeAnswerCitations(
	answer: string,
	contexts: CitableContext[],
): { content: string; citations: MessageCitation[]; noAnswer: boolean } {
	if (isNoAnswer(answer)) {
		return {
			content: stripCitationMarkersKeepUnsupported(answer),
			citations: [],
			noAnswer: true,
		};
	}

	const { text, mapping } = renumberCitations(answer, contexts);

	const contextByNumber = new Map<number, CitableContext>();
	for (const ctx of contexts) {
		const next = mapping.get(ctx.index);
		if (next !== undefined && !contextByNumber.has(next)) {
			contextByNumber.set(next, ctx);
		}
	}

	const claimsByNumber = new Map<number, string[]>();
	for (const sentence of splitAnswerSentences(text)) {
		const claim = sentenceClaimText(sentence.text);
		if (!claim) continue;
		for (const citationNumber of new Set(sentence.citations)) {
			const list = claimsByNumber.get(citationNumber) ?? [];
			list.push(claim);
			claimsByNumber.set(citationNumber, list);
		}
	}

	const citations: MessageCitation[] = [...contextByNumber.entries()]
		.sort(([a], [b]) => a - b)
		.map(([citationNumber, ctx]) => ({
			chunkId: ctx.chunkId,
			sourceId: ctx.sourceId,
			sourceTitle: ctx.sourceTitle,
			quote: ctx.text.slice(0, 280),
			locator: ctx.locator,
			citationNumber,
			claim: claimsByNumber.get(citationNumber)?.join(" ").slice(0, 1000),
		}));

	return { content: text, citations, noAnswer: false };
}

/**
 * Source-added summaries: numbered per message exactly like chat answers
 * ([1], [2]… in order of first use, not the excerpt slot the model cited,
 * which left gaps like [1][2][3][6][7][8]). A summary with no inline citation
 * still gets one chip for its first excerpt so it stays openable.
 */
export function finalizeSummaryCitations(
	summary: string,
	excerpts: CitableContext[],
): { content: string; citations: MessageCitation[] } {
	const { content, citations } = finalizeAnswerCitations(summary, excerpts);
	const first = excerpts[0];
	if (citations.length === 0 && first) {
		citations.push({
			chunkId: first.chunkId,
			sourceId: first.sourceId,
			sourceTitle: first.sourceTitle,
			quote: first.text.slice(0, 280),
			locator: first.locator ?? {},
			citationNumber: 1,
		});
	}
	return { content, citations };
}

function stripCitationMarkersKeepUnsupported(text: string) {
	return tidyAfterMarkerEdit(text.replace(CITATION_MARKER, ""));
}

/** One chip per (source, chunk); the first citation number wins. */
export function dedupeCitations(citations: MessageCitation[]) {
	const seen = new Set<string>();
	return citations.filter((citation) => {
		const key = `${citation.sourceId}:${citation.chunkId}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/** Answers saved before per-answer grounding appended "Sources: [1] [2]". */
const LEGACY_SOURCES_LINE = /\n+Sources:(?:\s*\[\d+\])+\s*$/;

/**
 * What a chat bubble should show for a stored assistant message: refusals
 * (including legacy ones with a fallback "Sources:" line) get no markers and
 * no chips; everything else gets one chip per (source, chunk).
 */
export function displayableAnswer(
	content: string,
	citations: MessageCitation[],
): { content: string; citations: MessageCitation[] } {
	const withoutLegacyLine = content.replace(LEGACY_SOURCES_LINE, "");
	if (isNoAnswer(withoutLegacyLine)) {
		return {
			content: stripCitationMarkersKeepUnsupported(withoutLegacyLine),
			citations: [],
		};
	}
	return renumberStoredCitations(content, citations);
}

/**
 * Per-message numbering for messages saved before it existed (chat answers and
 * source summaries stored with retrieval-slot numbers like [1][2][3][6][7][8]).
 * Content markers and citation numbers are remapped together, so badges and
 * chips stay matched. Already-sequential messages come back unchanged.
 */
export function renumberStoredCitations(
	content: string,
	citations: MessageCitation[],
): { content: string; citations: MessageCitation[] } {
	const numbered = citations.filter(
		(c): c is MessageCitation & { citationNumber: number } =>
			typeof c.citationNumber === "number",
	);
	// Unnumbered (very old) citations resolve by list position — leave them.
	if (numbered.length === 0 || numbered.length !== citations.length) {
		return { content, citations: dedupeCitations(citations) };
	}

	const slots = new Map<number, MessageCitation & { citationNumber: number }>();
	for (const citation of numbered) {
		if (!slots.has(citation.citationNumber)) {
			slots.set(citation.citationNumber, citation);
		}
	}
	const { text, mapping } = renumberCitations(
		content,
		[...slots.values()].map((c) => ({
			index: c.citationNumber,
			chunkId: c.chunkId,
			sourceId: c.sourceId,
		})),
	);

	// Chips with no inline marker (e.g. a summary's "openable" first excerpt)
	// follow the referenced ones.
	let next = Math.max(0, ...mapping.values());
	const renumbered = numbered.map((citation) => {
		const mapped = mapping.get(citation.citationNumber);
		if (mapped !== undefined) return { ...citation, citationNumber: mapped };
		next += 1;
		return { ...citation, citationNumber: next };
	});
	renumbered.sort((a, b) => a.citationNumber - b.citationNumber);

	return { content: text, citations: dedupeCitations(renumbered) };
}
