/**
 * Answer grounding + citation tests.
 *
 * Usage:
 *   bun run test:grounding          # deterministic (stub judge, no network)
 *   bun run test:grounding --live   # also runs the real LLM judge (needs OPENAI_API_KEY)
 *
 * Guards:
 *   - the grounding check marks cited sentences their chunk does not support
 *     (the Privacy Act / notifiable data breaches regression);
 *   - "no answer" replies carry no citations or "Sources:" line;
 *   - citation chips are de-duplicated per (source, chunk);
 *   - citations are numbered per answer, starting at [1].
 */

import assert from "node:assert/strict";

import type { MessageCitation } from "#/db/schema/messages.ts";
import {
	type CitableContext,
	dedupeCitations,
	displayableAnswer,
	finalizeAnswerCitations,
	finalizeSummaryCitations,
	isNoAnswer,
	renumberCitations,
	splitAnswerSentences,
	UNSUPPORTED_MARKER,
} from "#/lib/chat/answer-citations.ts";
import { chunkPlainText } from "#/lib/rag/chunk.ts";
import {
	bestMatchingSentences,
	focusRangesInDocument,
} from "#/lib/text/best-sentences.ts";
import {
	buildGroundingPairs,
	checkAnswerGrounding,
	type GroundingJudge,
	llmGroundingJudge,
	passesLexicalCheck,
} from "#/lib/rag/grounding-check.server.ts";

const LIVE = process.argv.includes("--live");

let passed = 0;
const failures: string[] = [];
const pending: Array<Promise<void>> = [];

function test(name: string, fn: () => void | Promise<void>) {
	const run = async () => {
		try {
			await fn();
			passed += 1;
			console.log(`  ok   ${name}`);
		} catch (error) {
			failures.push(name);
			const message = error instanceof Error ? error.message : String(error);
			console.log(`  FAIL ${name}`);
			console.log(`       ${message.split("\n").join("\n       ")}`);
		}
	};
	pending.push(run());
}

async function group(name: string, body: () => void) {
	await Promise.all(pending.splice(0));
	console.log(`\n${name}`);
	body();
	await Promise.all(pending.splice(0));
}

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Real text of the Wikipedia "Privacy Act 1988" chunk the bad answer cited.
 * It talks about data breaches and penalties but never about a notifiable
 * data breaches scheme — keyword overlap without support.
 */
const PRIVACY_ACT_CHUNK = `The Australian Privacy Principles (APPs) replaced the National Privacy Principles and Information Privacy Principles on 12 March 2014 via the Privacy Amendment (Enhancing Privacy Protection) Act 2012, which amended the Privacy Act 1988. The act was further amended in 2017 and December 2022, significantly enhancing the protection of privacy in Australia. These amendments included increased maximum penalties for data breaches and enhanced enforcement powers for the Office of the Australian Information Commissioner (OAIC).

The Privacy Act creates an Office of the Privacy Commissioner and a Privacy Commissioner in Australia. The OAIC is responsible for investigating breaches of the Australian Privacy Principles (APPs) and credit reporting provisions.`;

const PRIVACY_ACT_CLAIM =
	"The Privacy Act 1988 establishes the notifiable data breaches scheme";

function ctx(
	index: number,
	chunkId: string,
	text = `chunk ${chunkId}`,
	sourceId = "src-wiki",
): CitableContext {
	return {
		index,
		chunkId,
		sourceId,
		sourceTitle: "Privacy Act 1988",
		text,
		locator: {},
	};
}

/** Stub judge: supported unless the claim is listed as unsupported. */
function stubJudge(unsupportedClaims: string[]): GroundingJudge {
	return async ({ pairs }) =>
		new Map(
			pairs.map((pair) => [
				pair.id,
				!unsupportedClaims.some((claim) => pair.claim.includes(claim)),
			]),
		);
}

/* -------------------------------------------------------------------------- */

await group("item 2 · grounding check — Privacy Act regression", () => {
	test("lexical pre-filter does NOT wave the notifiable-breaches claim through", () => {
		assert.equal(passesLexicalCheck(PRIVACY_ACT_CLAIM, PRIVACY_ACT_CHUNK), false);
	});

	test("lexical pre-filter passes a near-verbatim claim", () => {
		assert.equal(
			passesLexicalCheck(
				"The OAIC is responsible for investigating breaches of the Australian Privacy Principles (APPs) and credit reporting provisions",
				PRIVACY_ACT_CHUNK,
			),
			true,
		);
	});

	test("lexical pre-filter requires every number to appear", () => {
		assert.equal(
			passesLexicalCheck(
				"The Australian Privacy Principles replaced the National Privacy Principles on 12 March 2015",
				PRIVACY_ACT_CHUNK,
			),
			false,
		);
	});

	test("unsupported sentence loses its citation and gets the marker", async () => {
		const answer = `${PRIVACY_ACT_CLAIM} [1].`;
		const report = await checkAnswerGrounding({
			answer,
			contexts: [{ index: 1, text: PRIVACY_ACT_CHUNK }],
			judge: stubJudge(["notifiable data breaches"]),
		});
		assert.equal(report.judged, 1);
		assert.equal(report.unsupportedSentences, 1);
		assert.equal(report.answer, `${PRIVACY_ACT_CLAIM} ${UNSUPPORTED_MARKER}.`);

		const final = finalizeAnswerCitations(report.answer, [
			ctx(1, "wiki-3", PRIVACY_ACT_CHUNK),
		]);
		assert.equal(final.citations.length, 0, "no chip for an unsupported claim");
		assert.ok(final.content.includes(UNSUPPORTED_MARKER));
	});

	test("mixed answer: supported sentence keeps [1], unsupported one is marked", async () => {
		const answer = [
			"The OAIC is responsible for investigating breaches of the Australian Privacy Principles (APPs) [1].",
			`${PRIVACY_ACT_CLAIM} [1].`,
		].join(" ");
		let judgedClaims: string[] = [];
		const report = await checkAnswerGrounding({
			answer,
			contexts: [{ index: 1, text: PRIVACY_ACT_CHUNK }],
			judge: async (input) => {
				judgedClaims = input.pairs.map((p) => p.claim);
				return stubJudge(["notifiable data breaches"])(input);
			},
		});
		assert.equal(report.lexicalPasses, 1, "near-verbatim sentence skips the judge");
		assert.deepEqual(judgedClaims, [`${PRIVACY_ACT_CLAIM}.`]);
		assert.equal(
			report.answer,
			`The OAIC is responsible for investigating breaches of the Australian Privacy Principles (APPs) [1]. ${PRIVACY_ACT_CLAIM} ${UNSUPPORTED_MARKER}.`,
		);
		const final = finalizeAnswerCitations(report.answer, [
			ctx(1, "wiki-3", PRIVACY_ACT_CHUNK),
		]);
		assert.equal(final.citations.length, 1);
		assert.match(final.citations[0]!.claim ?? "", /^The OAIC is responsible/);
	});

	test("one of two citations unsupported → only that one is dropped, no marker", async () => {
		const report = await checkAnswerGrounding({
			answer: "Penalties for data breaches were increased [1][2].",
			contexts: [
				{ index: 1, text: "unrelated text about cookies and tracking" },
				{ index: 2, text: PRIVACY_ACT_CHUNK },
			],
			judge: async ({ pairs }) =>
				new Map(pairs.map((p) => [p.id, p.citation === 2])),
		});
		assert.equal(report.answer, "Penalties for data breaches were increased [2].");
		assert.equal(report.unsupportedSentences, 0);
	});

	test("judge failure fails open (answer unchanged)", async () => {
		const answer = `${PRIVACY_ACT_CLAIM} [1].`;
		const report = await checkAnswerGrounding({
			answer,
			contexts: [{ index: 1, text: PRIVACY_ACT_CHUNK }],
			judge: async () => {
				throw new Error("boom");
			},
		});
		assert.equal(report.failedOpen, true);
		assert.equal(report.answer, answer);
	});

	test("judge timeout fails open", async () => {
		const answer = `${PRIVACY_ACT_CLAIM} [1].`;
		const report = await checkAnswerGrounding({
			answer,
			contexts: [{ index: 1, text: PRIVACY_ACT_CHUNK }],
			timeoutMs: 20,
			judge: () => new Promise(() => undefined),
		});
		assert.equal(report.failedOpen, true);
		assert.equal(report.answer, answer);
	});

	test("refusal sentences and uncited sentences are not judged", () => {
		const pairs = buildGroundingPairs(
			"The sources don't mention a notifiable data breaches scheme [1]. Some context without a cite.",
			[{ index: 1, text: PRIVACY_ACT_CHUNK }],
		);
		assert.equal(pairs.length, 0);
	});

	test("no judge call when every pair passes lexically", async () => {
		let called = false;
		await checkAnswerGrounding({
			answer:
				"The Privacy Act creates an Office of the Privacy Commissioner and a Privacy Commissioner in Australia [1].",
			contexts: [{ index: 1, text: PRIVACY_ACT_CHUNK }],
			judge: async () => {
				called = true;
				return new Map();
			},
		});
		assert.equal(called, false);
	});
});

await group("sentence splitting", () => {
	test("keeps trailing [n] with its sentence; handles bullets", () => {
		const sentences = splitAnswerSentences(
			"First claim. [1] Second claim [2].\n- Bullet claim [3]\n- U.S. law applies [1].",
		);
		assert.deepEqual(
			sentences.map((s) => [s.text, s.citations]),
			[
				["First claim. [1]", [1]],
				["Second claim [2].", [2]],
				["- Bullet claim [3]", [3]],
				["- U.S. law applies [1].", [1]],
			],
		);
	});
});

await group("item 5 · no-answer replies", () => {
	const contexts = [ctx(1, "c1"), ctx(2, "c2")];

	for (const refusal of [
		"The sources do not contain information about the notifiable data breaches scheme.",
		"I couldn't find relevant information in this notebook's sources. Try adding more sources or rephrasing your question.",
		"The provided sources don't mention who wrote the Act [1].",
		"This is not mentioned in the sources.",
		"There is no information about fines in the provided sources [2].",
	]) {
		test(`refusal → no citations: "${refusal.slice(0, 48)}…"`, () => {
			assert.equal(isNoAnswer(refusal), true);
			const final = finalizeAnswerCitations(refusal, contexts);
			assert.equal(final.citations.length, 0);
			assert.ok(!/\[\d+\]/.test(final.content), "no stray [n] markers");
			assert.ok(!/Sources:/.test(final.content));
		});
	}

	test("partial answer (claim + gap) keeps its citations", () => {
		const answer =
			"The Act regulates personal information [1]. The sources don't mention fines.";
		assert.equal(isNoAnswer(answer), false);
		assert.equal(finalizeAnswerCitations(answer, contexts).citations.length, 1);
	});

	test("uncited answer gets no fallback 'Sources: [1] [2]' line", () => {
		const final = finalizeAnswerCitations(
			"The Act regulates personal information.",
			contexts,
		);
		assert.equal(final.citations.length, 0);
		assert.ok(!final.content.includes("Sources:"));
	});

	test("legacy stored refusal with 'Sources: [1] [2]' shows no chips", () => {
		const legacyCitations: MessageCitation[] = [
			{ chunkId: "c1", sourceId: "s", citationNumber: 1 },
			{ chunkId: "c2", sourceId: "s", citationNumber: 2 },
		];
		const shown = displayableAnswer(
			"The sources provided do not mention who signed the Act.\n\nSources: [1] [2]",
			legacyCitations,
		);
		assert.equal(shown.citations.length, 0);
		assert.equal(shown.content, "The sources provided do not mention who signed the Act.");
	});

	test("chips de-duplicate on (source, chunk)", () => {
		const chips = dedupeCitations([
			{ chunkId: "c1", sourceId: "s1", citationNumber: 1 },
			{ chunkId: "c1", sourceId: "s1", citationNumber: 2 },
			{ chunkId: "c2", sourceId: "s1", citationNumber: 3 },
			{ chunkId: "c1", sourceId: "s2", citationNumber: 4 },
		]);
		assert.deepEqual(
			chips.map((c) => c.citationNumber),
			[1, 3, 4],
		);
	});

	test("two retrieval slots holding the same chunk become one citation", () => {
		const final = finalizeAnswerCitations("A [3]. B [5].", [
			ctx(3, "same"),
			ctx(5, "same"),
		]);
		assert.equal(final.content, "A [1]. B [1].");
		assert.equal(final.citations.length, 1);
	});
});

await group("item 8 · per-answer citation numbering", () => {
	test("a single citation to retrieval slot 6 is shown as [1]", () => {
		const contexts = [1, 2, 3, 4, 5, 6].map((i) => ctx(i, `c${i}`));
		const final = finalizeAnswerCitations(
			"The OAIC investigates breaches [6].",
			contexts,
		);
		assert.equal(final.content, "The OAIC investigates breaches [1].");
		assert.deepEqual(
			final.citations.map((c) => [c.citationNumber, c.chunkId]),
			[[1, "c6"]],
		);
	});

	test("numbers follow first appearance: [4] [2] [4] [7] → [1] [2] [1] [3]", () => {
		const contexts = [2, 4, 7].map((i) => ctx(i, `c${i}`));
		const final = finalizeAnswerCitations("A [4]. B [2]. C [4]. D [7].", contexts);
		assert.equal(final.content, "A [1]. B [2]. C [1]. D [3].");
		assert.deepEqual(
			final.citations.map((c) => c.chunkId),
			["c4", "c2", "c7"],
		);
	});

	test("every answer starts again at [1]", () => {
		const contexts = [1, 2, 3, 4, 5, 6].map((i) => ctx(i, `c${i}`));
		const first = finalizeAnswerCitations("X [3]. Y [5].", contexts);
		const second = finalizeAnswerCitations("Z [6].", contexts);
		assert.deepEqual(first.citations.map((c) => c.citationNumber), [1, 2]);
		assert.deepEqual(second.citations.map((c) => c.citationNumber), [1]);
	});

	test("markers naming no retrieved chunk are dropped", () => {
		const final = finalizeAnswerCitations("A [1]. B [9].", [ctx(1, "c1")]);
		assert.equal(final.content, "A [1]. B.");
	});

	test("adjacent duplicate markers collapse", () => {
		assert.equal(renumberCitations("A [5] [5]. B [5][2].").text, "A [1]. B [1][2].");
	});

	test("streaming renumbering (no contexts) is stable as tokens arrive", () => {
		assert.equal(renumberCitations("The OAIC [6").text, "The OAIC [6");
		assert.equal(renumberCitations("The OAIC [6]").text, "The OAIC [1]");
		assert.equal(renumberCitations("The OAIC [6] and [2]").text, "The OAIC [1] and [2]");
	});

	test("each citation records the sentence that cites it (for highlighting)", () => {
		const final = finalizeAnswerCitations(
			"**Penalties** were increased for data breaches [2].",
			[ctx(2, "c2")],
		);
		assert.equal(final.citations[0]?.claim, "Penalties were increased for data breaches.");
	});
});

await group("item 4 · sentence-level citation focus", () => {
	test("highlights the sentence matching the claim, not the whole chunk", () => {
		const claim = "The OAIC is responsible for investigating breaches of the APPs.";
		const ranges = bestMatchingSentences(PRIVACY_ACT_CHUNK, claim);
		assert.equal(ranges.length, 1);
		const [range] = ranges;
		assert.equal(
			PRIVACY_ACT_CHUNK.slice(range!.start, range!.end),
			"The OAIC is responsible for investigating breaches of the Australian Privacy Principles (APPs) and credit reporting provisions.",
		);
	});

	test("abbreviations do not split sentences", () => {
		const text = "Rules differ in the U.S. and the EU. Australia has the APPs.";
		const [range] = bestMatchingSentences(text, "Rules differ between the U.S. and EU.");
		assert.equal(text.slice(range!.start, range!.end), "Rules differ in the U.S. and the EU.");
	});

	test("focus is the full sentence even when the chunk starts mid-word", () => {
		// Exactly what the viewer had: the cited chunk began at the "o" of
		// "powers", so the highlight read "owers include…".
		const doc = `${PRIVACY_ACT_CHUNK} The OAIC’s powers include accepting enforceable undertakings, seeking civil penalties in the case of serious or repeated breaches of privacy, and conducting assessments of privacy performance. Section 36 of the act states that Australians may appeal to the commissioner.`;
		const chunkStart = doc.indexOf("owers include");
		const chunk = { start: chunkStart, end: doc.length };
		assert.equal(doc[chunkStart - 1], "p", "fixture: chunk starts one character into 'powers'");

		const [focus] = focusRangesInDocument(
			doc,
			chunk,
			"The OAIC's powers include accepting enforceable undertakings and seeking civil penalties.",
		);
		const highlighted = doc.slice(focus!.start, focus!.end);
		assert.ok(
			highlighted.startsWith("The OAIC’s powers include"),
			`highlight starts at: ${JSON.stringify(highlighted.slice(0, 30))}`,
		);
		assert.ok(highlighted.endsWith("privacy performance."));
	});

	test("focus never reaches sentences outside the cited chunk", () => {
		const doc = `${PRIVACY_ACT_CHUNK} Unrelated closing sentence about the OAIC.`;
		const chunk = { start: doc.indexOf("The Privacy Act creates"), end: doc.indexOf(" Unrelated") };
		for (const range of focusRangesInDocument(doc, chunk, "The OAIC investigates breaches of the APPs.")) {
			assert.ok(range.end > chunk.start && range.start < chunk.end);
		}
	});

	test("no confident match → no focus (falls back to whole-chunk highlight)", () => {
		assert.deepEqual(bestMatchingSentences(PRIVACY_ACT_CHUNK, "Neural networks recognise digits."), []);
	});
});

await group("chunk boundaries (root cause of the mid-word highlight)", () => {
	const words = "privacy principles govern collection disclosure storage access correction powers include accepting enforceable undertakings";
	const text = Array.from({ length: 60 }, (_, i) => `${words} ${i}.`).join(" ");

	test("overlapping chunks start at a word boundary", () => {
		const chunks = chunkPlainText(text);
		assert.ok(chunks.length > 3);
		for (const chunk of chunks) {
			const start = chunk.locator.startOffset ?? 0;
			assert.equal(text.slice(start, chunk.locator.endOffset), chunk.content);
			assert.ok(
				start === 0 || /\s/.test(text[start - 1]!),
				`chunk ${chunk.chunkIndex} starts mid-word: ${JSON.stringify(text.slice(start - 3, start + 10))}`,
			);
		}
	});

	test("a long run without spaces still chunks (no stall)", () => {
		const blob = `intro ${"x".repeat(5000)} outro`;
		const chunks = chunkPlainText(blob);
		assert.ok(chunks.length >= 6 && chunks.length < 20, `got ${chunks.length} chunks`);
	});
});

await group("summary citations · per-message numbering", () => {
	const excerpts = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => ctx(i, `ex${i}`));
	const summary = [
		"The Privacy Act 1988 regulates personal information [1]. It created the APPs [2].",
		"",
		"## Key points",
		"- Applies to agencies [3]",
		"- OAIC investigates breaches [6]",
		"- Penalties increased [7]",
		"- Review began in 2020 [8]",
		"",
		"## Follow-up questions",
		"1. What did the 2022 amendments change?",
	].join("\n");

	test("gapped excerpt numbers [1][2][3][6][7][8] become [1]–[6]", () => {
		const { content, citations } = finalizeSummaryCitations(summary, excerpts);
		assert.deepEqual(
			[...content.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])),
			[1, 2, 3, 4, 5, 6],
		);
		assert.deepEqual(
			citations.map((c) => [c.citationNumber, c.chunkId]),
			[
				[1, "ex1"],
				[2, "ex2"],
				[3, "ex3"],
				[4, "ex6"],
				[5, "ex7"],
				[6, "ex8"],
			],
		);
		assert.ok(content.includes("## Follow-up questions\n1. What did"), "markdown intact");
	});

	test("a summary without inline citations still gets one openable chip", () => {
		const { citations } = finalizeSummaryCitations("A short overview.", excerpts);
		assert.deepEqual(citations.map((c) => [c.citationNumber, c.chunkId]), [[1, "ex1"]]);
	});

	test("already-stored gapped summary is renumbered on display, chips matched", () => {
		const stored: MessageCitation[] = [1, 2, 3, 6, 7, 8].map((n) => ({
			chunkId: `ex${n}`,
			sourceId: "src-wiki",
			citationNumber: n,
		}));
		const shown = displayableAnswer(summary, stored);
		assert.deepEqual(
			[...shown.content.matchAll(/\[(\d+)\]/g)].map((m) => Number(m[1])),
			[1, 2, 3, 4, 5, 6],
		);
		assert.deepEqual(
			shown.citations.map((c) => [c.citationNumber, c.chunkId]),
			[
				[1, "ex1"],
				[2, "ex2"],
				[3, "ex3"],
				[4, "ex6"],
				[5, "ex7"],
				[6, "ex8"],
			],
		);
	});

	test("display renumbering leaves sequential messages unchanged", () => {
		const content = "A [1]. B [2].";
		const citations: MessageCitation[] = [
			{ chunkId: "a", sourceId: "s", citationNumber: 1 },
			{ chunkId: "b", sourceId: "s", citationNumber: 2 },
		];
		const shown = displayableAnswer(content, citations);
		assert.equal(shown.content, content);
		assert.deepEqual(shown.citations, citations);
	});

	test("streaming bubble (no citations yet) is not touched", () => {
		assert.equal(displayableAnswer("Partial [1] answer", []).content, "Partial [1] answer");
	});
});

if (LIVE) {
	await group("item 2 · LIVE LLM judge (Privacy Act example)", () => {
		test("judge rejects the notifiable-breaches claim and accepts a supported one", async () => {
			if (!process.env.OPENAI_API_KEY) {
				throw new Error("OPENAI_API_KEY is not set");
			}
			const answer = [
				`${PRIVACY_ACT_CLAIM} [1].`,
				"Amendments increased the maximum penalties for data breaches [1].",
			].join(" ");
			const startedAt = Date.now();
			const report = await checkAnswerGrounding({
				answer,
				contexts: [{ index: 1, text: PRIVACY_ACT_CHUNK }],
				judge: llmGroundingJudge,
			});
			console.log(
				`       judged=${report.judged} lexical=${report.lexicalPasses} judgeMs=${report.judgeMs} totalMs=${Date.now() - startedAt}`,
			);
			assert.equal(report.failedOpen, false);
			assert.equal(
				report.answer,
				`${PRIVACY_ACT_CLAIM} ${UNSUPPORTED_MARKER}. Amendments increased the maximum penalties for data breaches [1].`,
			);
		});
	});
}

console.log(`\n${passed} passed, ${failures.length} failed${LIVE ? "" : " (run with --live for the real LLM judge)"}`);
if (failures.length > 0) {
	process.exit(1);
}
