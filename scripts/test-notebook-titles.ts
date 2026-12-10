/**
 * Notebook auto-title + text source title tests.
 *
 * Usage:
 *   bun run test:titles
 *
 * Pure helpers only. Guards: the notebook auto-title is taken once from the
 * first READY source (never failed ones, never "A · B" combinations, never
 * after a rename), and pasted text gets a title from its first line/words.
 */

import assert from "node:assert/strict";

import type { SourceDTO } from "#/features/sources/sources.functions.ts";
import {
	deriveNotebookTitleFromSources,
	nextAutoNotebookTitle,
} from "#/lib/notebook-title.ts";
import { deriveTextSourceTitle } from "#/lib/source-title.ts";

let passed = 0;
const failures: string[] = [];

function test(name: string, fn: () => void) {
	try {
		fn();
		passed += 1;
		console.log(`  ok   ${name}`);
	} catch (error) {
		failures.push(name);
		const message = error instanceof Error ? error.message : String(error);
		console.log(`  FAIL ${name}`);
		console.log(`       ${message.split("\n").join("\n       ")}`);
	}
}

function group(name: string) {
	console.log(`\n${name}`);
}

let clock = Date.parse("2026-12-09T10:00:00.000Z");
function source(
	title: string,
	status: SourceDTO["status"],
	type: SourceDTO["type"] = "url",
): SourceDTO {
	clock += 60_000;
	const at = new Date(clock).toISOString();
	return {
		id: `id-${clock}`,
		notebookId: "nb",
		type,
		title,
		status,
		errorMessage: status === "failed" ? "HTTP 403" : null,
		originalUrl: null,
		charCount: null,
		chunkCount: null,
		pageCount: null,
		captionLanguage: null,
		indexProgress: null,
		createdAt: at,
		updatedAt: at,
	};
}

/** Simulates the workspace effect: apply the auto title whenever one is offered. */
function simulate(
	steps: SourceDTO[][],
	options: { renameAfterStep?: number; renameTo?: string } = {},
) {
	let title = "Untitled notebook";
	let userRenamed = false;
	const history: string[] = [];
	steps.forEach((sources, step) => {
		const next = nextAutoNotebookTitle({ currentTitle: title, sources, userRenamed });
		if (next && next !== title) title = next;
		if (options.renameAfterStep === step) {
			title = options.renameTo ?? "My research";
			userRenamed = true;
		}
		history.push(title);
	});
	return history;
}

group("item 6 · notebook auto-title");

const youtube = source("YouTube aircAruvnKk", "indexing", "youtube");
const wiki = source("en.wikipedia.org", "indexing");
const note = source("Privacy notes for the APP review", "ready", "text");
const oaic = source("www.oaic.gov.au", "failed");

test("reproduces the test notebook: title set once, never appended", () => {
	const nnTitle = "But what is a neural network? | Deep learning chapter 1";
	const history = simulate([
		[{ ...youtube }, { ...wiki }],
		[{ ...youtube, title: nnTitle, status: "ready" }, { ...wiki }],
		[
			{ ...youtube, title: nnTitle, status: "ready" },
			{ ...wiki, title: "Privacy Act 1988", status: "ready" },
		],
		[
			{ ...youtube, title: nnTitle, status: "ready" },
			{ ...wiki, title: "Privacy Act 1988", status: "ready" },
			note,
			oaic,
		],
	]);
	assert.deepEqual(history, ["Untitled notebook", nnTitle, nnTitle, nnTitle]);
	assert.ok(!history.some((title) => title.includes(" · ")));
});

test("failed sources never name the notebook", () => {
	assert.equal(deriveNotebookTitleFromSources([oaic]), null);
	assert.equal(
		simulate([[oaic], [oaic, { ...wiki, title: "Privacy Act 1988", status: "ready" }]]).at(-1),
		"Privacy Act 1988",
	);
});

test("uses the first source to become ready, in order added", () => {
	const first = source("First article", "ready");
	const second = source("Second article", "ready");
	assert.equal(deriveNotebookTitleFromSources([second, first]), "First article");
});

test("placeholder titles (e.g. 'YouTube <id>', 'Text source') are skipped", () => {
	assert.equal(
		deriveNotebookTitleFromSources([
			source("YouTube aircAruvnKk", "ready", "youtube"),
			source("Text source", "ready", "text"),
		]),
		null,
	);
});

test("never changes after the user renames", () => {
	const history = simulate([[], [note]], { renameAfterStep: 0, renameTo: "APP research" });
	assert.deepEqual(history, ["APP research", "APP research"]);
});

test("a user-renamed title stays even if it is literally 'Untitled notebook'", () => {
	const history = simulate([[], [note]], {
		renameAfterStep: 0,
		renameTo: "Untitled notebook",
	});
	assert.deepEqual(history, ["Untitled notebook", "Untitled notebook"]);
});

test("an already-titled notebook is left alone", () => {
	assert.equal(
		nextAutoNotebookTitle({ currentTitle: "Existing", sources: [note], userRenamed: false }),
		null,
	);
});

group("item 7 · text source titles");

test("explicit first line wins", () => {
	assert.equal(
		deriveTextSourceTitle("Meeting notes: APP review\nWe discussed the 13 principles."),
		"Meeting notes: APP review",
	);
});

test("markdown heading markers are stripped", () => {
	assert.equal(deriveTextSourceTitle("\n\n## Privacy reform timeline\n- 2020 review"), "Privacy reform timeline");
});

test("a long first line falls back to its first six words", () => {
	assert.equal(
		deriveTextSourceTitle(
			"The Australian Privacy Principles govern how personal information is collected, used, disclosed and stored by agencies and organisations covered by the Act.",
		),
		"The Australian Privacy Principles govern how…",
	);
});

test("empty input keeps the generic title", () => {
	assert.equal(deriveTextSourceTitle("   \n  "), "Text source");
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
	process.exit(1);
}
