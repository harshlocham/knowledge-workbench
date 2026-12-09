/**
 * Post-generation grounding check for chat answers.
 *
 * For every (sentence, cited chunk) pair we ask: does that chunk actually
 * support the sentence? Near-verbatim pairs pass a cheap lexical pre-filter;
 * everything else goes to ONE batched LLM judge call per answer. Citations a
 * chunk does not support are removed, and a sentence left with no supporting
 * citation gets an inline "[not found in sources]" marker.
 *
 * Marking (rather than deleting and regenerating) fits the streaming design:
 * the user has already watched the answer stream in, so the final message
 * only annotates it instead of rewriting it, and the cost is one extra
 * short call rather than a second generation.
 */

import {
	isNoAnswerSentence,
	sentenceClaimText,
	splitAnswerSentences,
	tidyAfterMarkerEdit,
	UNSUPPORTED_MARKER,
} from "#/lib/chat/answer-citations.ts";
import { getOpenAIClient } from "#/lib/rag/llm.ts";
import { numberTokens, tokenCoverage } from "#/lib/text/content-tokens.ts";

/** Pairs at or above this token coverage (with all numbers present) skip the judge. */
export const LEXICAL_PASS_COVERAGE = 0.9;
const MIN_CLAIM_TOKENS_FOR_LEXICAL_PASS = 4;
const DEFAULT_JUDGE_TIMEOUT_MS = 12_000;

export type GroundingContext = { index: number; text: string };

export type GroundingPair = {
	id: string;
	sentenceIndex: number;
	citation: number;
	claim: string;
};

/** Returns pair id → supported. Missing ids are treated as supported (fail open). */
export type GroundingJudge = (input: {
	pairs: GroundingPair[];
	sources: Map<number, string>;
}) => Promise<Map<string, boolean>>;

export type GroundingReport = {
	answer: string;
	/** Pairs considered (sentence × cited chunk). */
	pairs: number;
	/** Pairs accepted by the lexical pre-filter without a judge call. */
	lexicalPasses: number;
	/** Pairs sent to the judge. */
	judged: number;
	unsupportedPairs: number;
	/** Sentences that ended with no supporting citation. */
	unsupportedSentences: number;
	judgeMs: number;
	/** True if the judge failed or timed out and the answer was left as-is. */
	failedOpen: boolean;
};

/** Cheap pass: claim words (and every number) appear in the chunk. */
export function passesLexicalCheck(claim: string, chunk: string) {
	const coverage = tokenCoverage(claim, chunk);
	if (coverage < LEXICAL_PASS_COVERAGE) return false;
	const claimWords = claim.match(/[\p{L}\p{N}]+/gu) ?? [];
	if (claimWords.length < MIN_CLAIM_TOKENS_FOR_LEXICAL_PASS) return false;
	const chunkNumbers = new Set(numberTokens(chunk));
	return numberTokens(claim).every((n) => chunkNumbers.has(n));
}

/** Every (cited sentence, citation) pair worth checking. */
export function buildGroundingPairs(
	answer: string,
	contexts: GroundingContext[],
): GroundingPair[] {
	const known = new Set(contexts.map((ctx) => ctx.index));
	const pairs: GroundingPair[] = [];
	splitAnswerSentences(answer).forEach((sentence, sentenceIndex) => {
		if (sentence.citations.length === 0) return;
		// "The sources don't mention X [2]" is a refusal, not a claim.
		if (isNoAnswerSentence(sentence.text)) return;
		const claim = sentenceClaimText(sentence.text);
		if (!claim) return;
		for (const citation of new Set(sentence.citations)) {
			if (!known.has(citation)) continue;
			pairs.push({
				id: `s${sentenceIndex}c${citation}`,
				sentenceIndex,
				citation,
				claim,
			});
		}
	});
	return pairs;
}

/**
 * Rewrite the answer: drop unsupported `[n]` markers and mark sentences that
 * lost all their support. Offsets come from `splitAnswerSentences(answer)`.
 */
export function applyGroundingVerdicts(
	answer: string,
	pairs: GroundingPair[],
	supported: Map<string, boolean>,
) {
	const unsupportedBySentence = new Map<number, Set<number>>();
	for (const pair of pairs) {
		if (supported.get(pair.id) === false) {
			const set = unsupportedBySentence.get(pair.sentenceIndex) ?? new Set();
			set.add(pair.citation);
			unsupportedBySentence.set(pair.sentenceIndex, set);
		}
	}
	if (unsupportedBySentence.size === 0) {
		return { answer, unsupportedSentences: 0 };
	}

	const sentences = splitAnswerSentences(answer);
	let result = "";
	let cursor = 0;
	let unsupportedSentences = 0;

	sentences.forEach((sentence, index) => {
		const bad = unsupportedBySentence.get(index);
		if (!bad) return;

		const remaining = sentence.citations.filter((n) => !bad.has(n));
		let markerPlaced = remaining.length > 0;
		const rewritten = sentence.text.replace(
			/\[(\d+)\]/g,
			(marker, digits: string) => {
				if (!bad.has(Number(digits))) return marker;
				if (markerPlaced) return "";
				markerPlaced = true;
				return UNSUPPORTED_MARKER;
			},
		);
		if (remaining.length === 0) unsupportedSentences += 1;

		result +=
			answer.slice(cursor, sentence.start) + tidyAfterMarkerEdit(rewritten);
		cursor = sentence.end;
	});

	result += answer.slice(cursor);
	return { answer: result, unsupportedSentences };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new Error(`Grounding judge timed out after ${ms}ms`)),
			ms,
		);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error) => {
				clearTimeout(timer);
				reject(error);
			},
		);
	});
}

export function isGroundingCheckEnabled() {
	return !/^(0|false|off|no)$/i.test(process.env.GROUNDING_CHECK?.trim() ?? "");
}

function getGroundingModel() {
	return (
		process.env.OPENAI_GROUNDING_MODEL ??
		process.env.OPENAI_CHAT_MODEL ??
		"gpt-4o-mini"
	);
}

/** One batched LLM call: is each claim supported by its cited source text? */
export const llmGroundingJudge: GroundingJudge = async ({ pairs, sources }) => {
	const usedSources = [...new Set(pairs.map((pair) => pair.citation))].sort(
		(a, b) => a - b,
	);
	const sourceBlock = usedSources
		.map((n) => `[S${n}]\n${sources.get(n) ?? ""}`)
		.join("\n\n");
	const claimBlock = pairs
		.map((pair) =>
			JSON.stringify({
				id: pair.id,
				source: `S${pair.citation}`,
				claim: pair.claim,
			}),
		)
		.join("\n");

	const client = getOpenAIClient();
	const completion = await client.chat.completions.create({
		model: getGroundingModel(),
		temperature: 0,
		response_format: { type: "json_object" },
		messages: [
			{
				role: "system",
				content: `You check citations. For each claim, decide whether its cited source text supports it.
A claim is SUPPORTED only if every factual detail in it (entities, named laws/schemes/programs, numbers, dates, causal or "establishes/requires/created" relations) is stated in, or directly entailed by, that source text alone.
Related topic, shared keywords, or partial overlap is NOT support. Do not use outside knowledge, even if the claim is true in the real world.
Ignore wording, tone and formatting differences.
Return JSON: {"results":[{"id":string,"missing":string,"supported":boolean}]} with one entry per claim id. "missing" names the unsupported detail in a few words, or "" when supported.`,
			},
			{
				role: "user",
				content: `Sources:\n\n${sourceBlock}\n\nClaims (one JSON object per line):\n${claimBlock}`,
			},
		],
	});

	const raw = completion.choices[0]?.message?.content ?? "";
	const verdicts = new Map<string, boolean>();
	try {
		const parsed = JSON.parse(raw) as {
			results?: Array<{ id?: unknown; supported?: unknown }>;
		};
		for (const result of parsed.results ?? []) {
			if (
				typeof result.id === "string" &&
				typeof result.supported === "boolean"
			) {
				verdicts.set(result.id, result.supported);
			}
		}
	} catch {
		// Unparseable → no verdicts → fail open.
	}
	return verdicts;
};

/**
 * Verify every cited sentence against its cited chunk(s). Fails open: if the
 * judge errors or times out, the answer is returned unchanged.
 */
export async function checkAnswerGrounding(options: {
	answer: string;
	contexts: GroundingContext[];
	judge?: GroundingJudge;
	timeoutMs?: number;
}): Promise<GroundingReport> {
	const { answer, contexts } = options;
	const judge = options.judge ?? llmGroundingJudge;
	const sources = new Map(contexts.map((ctx) => [ctx.index, ctx.text]));

	const pairs = buildGroundingPairs(answer, contexts);
	const verdicts = new Map<string, boolean>();
	const toJudge: GroundingPair[] = [];
	for (const pair of pairs) {
		if (passesLexicalCheck(pair.claim, sources.get(pair.citation) ?? "")) {
			verdicts.set(pair.id, true);
		} else {
			toJudge.push(pair);
		}
	}

	const report: GroundingReport = {
		answer,
		pairs: pairs.length,
		lexicalPasses: pairs.length - toJudge.length,
		judged: toJudge.length,
		unsupportedPairs: 0,
		unsupportedSentences: 0,
		judgeMs: 0,
		failedOpen: false,
	};

	if (toJudge.length > 0) {
		const startedAt = Date.now();
		try {
			const judged = await withTimeout(
				judge({ pairs: toJudge, sources }),
				options.timeoutMs ?? DEFAULT_JUDGE_TIMEOUT_MS,
			);
			for (const [id, supported] of judged) verdicts.set(id, supported);
		} catch (error) {
			report.failedOpen = true;
			console.warn(
				"[grounding] judge failed; answer left unmarked:",
				error instanceof Error ? error.message : error,
			);
		}
		report.judgeMs = Date.now() - startedAt;
	}

	report.unsupportedPairs = pairs.filter(
		(pair) => verdicts.get(pair.id) === false,
	).length;
	const applied = applyGroundingVerdicts(answer, pairs, verdicts);
	report.answer = applied.answer;
	report.unsupportedSentences = applied.unsupportedSentences;
	return report;
}
