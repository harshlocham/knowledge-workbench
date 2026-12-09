/**
 * YouTube caption-track selection tests.
 *
 * Usage:
 *   bun run test:youtube-captions
 *
 * Pure helpers only — no network. Guards the ranking that decides which
 * caption track a YouTube source is indexed from: original language →
 * English → auto-generated → translated. The many-language fixture is the
 * real track list of the 3Blue1Brown video that used to index in Arabic
 * (YouTube lists tracks alphabetically by language name).
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
	type CaptionTrack,
	captionTracksFromTracklist,
	detectOriginalLanguage,
	formatCaptionLanguage,
	rankCaptionCandidates,
} from "#/lib/rag/youtube-caption-tracks.ts";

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

const FIXTURE = join(
	dirname(fileURLToPath(import.meta.url)),
	"fixtures",
	"youtube-captions",
	"aircAruvnKk-tracklist.json",
);
const tracklist = JSON.parse(readFileSync(FIXTURE, "utf8"));

function manual(lang: string): CaptionTrack {
	return {
		baseUrl: `https://www.youtube.com/api/timedtext?lang=${lang}`,
		languageCode: lang,
		vssId: `.${lang}`,
		isTranslatable: true,
	};
}

function asr(lang: string): CaptionTrack {
	return {
		baseUrl: `https://www.youtube.com/api/timedtext?lang=${lang}&kind=asr`,
		languageCode: lang,
		kind: "asr",
		vssId: `a.${lang}`,
		isTranslatable: true,
	};
}

function summary(tracks: CaptionTrack[], originalLanguage?: string) {
	return rankCaptionCandidates(tracks, { originalLanguage }).map(
		(c) => `${c.languageCode}:${c.kind}`,
	);
}

group("many-language video (3Blue1Brown, 31 tracks, Arabic listed first)");

test("fixture really lists Arabic first and has manual + auto English", () => {
	const tracks = captionTracksFromTracklist(tracklist);
	assert.equal(tracks.length, 31);
	assert.equal(tracks[0]?.languageCode, "ar");
	assert.ok(tracks.some((t) => t.languageCode === "en" && !t.kind));
	assert.ok(tracks.some((t) => t.languageCode === "en" && t.kind === "asr"));
});

test("original language is detected from the default audio track", () => {
	assert.equal(detectOriginalLanguage(tracklist), "en");
});

test("selects manual English, not Arabic", () => {
	const tracks = captionTracksFromTracklist(tracklist);
	const [first, second] = rankCaptionCandidates(tracks, {
		originalLanguage: detectOriginalLanguage(tracklist, tracks),
	});
	assert.equal(first?.languageCode, "en");
	assert.equal(first?.kind, "manual");
	assert.ok(!first?.url.includes("kind=asr"));
	// Auto English is the next fallback, ahead of the 29 other languages.
	assert.equal(second?.languageCode, "en");
	assert.equal(second?.kind, "auto");
});

test("every track stays reachable as a fallback, translations last", () => {
	const tracks = captionTracksFromTracklist(tracklist);
	const ranked = rankCaptionCandidates(tracks, { originalLanguage: "en" });
	const untranslated = ranked.filter((c) => c.kind !== "translated");
	assert.equal(untranslated.length, 31);
	const firstTranslated = ranked.findIndex((c) => c.kind === "translated");
	assert.ok(
		firstTranslated === -1 || firstTranslated >= untranslated.length,
		"translated candidates must come after every real track",
	);
});

group("ranking tiers");

test("original-language manual beats English manual", () => {
	assert.deepEqual(summary([manual("ar"), manual("en"), asr("es"), manual("es")], "es").slice(0, 2), [
		"es:manual",
		"en:manual",
	]);
});

test("English manual beats auto-generated original", () => {
	assert.deepEqual(summary([asr("de"), manual("en")]), ["en:manual", "de:auto"]);
});

test("auto-generated original beats auto English and other manual tracks", () => {
	assert.deepEqual(summary([manual("ar"), asr("fr")], "fr").slice(0, 2), [
		"fr:auto",
		"ar:manual",
	]);
});

test("without an original language, English is preferred", () => {
	const ranked = rankCaptionCandidates([manual("ar"), manual("bn"), manual("en")]);
	assert.equal(ranked[0]?.languageCode, "en");
});

test("regional variants match their base language, exact code first", () => {
	const ranked = rankCaptionCandidates(
		[manual("ar"), manual("en-GB"), manual("en")],
		{ originalLanguage: "en-US" },
	);
	assert.deepEqual(
		ranked.slice(0, 2).map((c) => c.languageCode),
		["en", "en-GB"],
	);
});

test("translated tracks are offered only after real tracks", () => {
	const ranked = rankCaptionCandidates([manual("ar")], { originalLanguage: "ja" });
	assert.deepEqual(
		ranked.map((c) => `${c.languageCode}:${c.kind}`),
		["ar:manual", "ja:translated", "en:translated"],
	);
	const ja = ranked[1]!;
	assert.equal(new URL(ja.url).searchParams.get("tlang"), "ja");
	assert.equal(ja.sourceLanguageCode, "ar");
});

test("original language falls back to the ASR track when there is no audio-track id", () => {
	const tracks = [manual("ar"), asr("pt"), manual("en")];
	assert.equal(
		detectOriginalLanguage({ captionTracks: tracks }, tracks),
		"pt",
	);
});

test("no tracks → no candidates", () => {
	assert.deepEqual(rankCaptionCandidates([]), []);
});

group("display label");

test("formats language + kind for the source metadata", () => {
	assert.equal(formatCaptionLanguage("en", "auto"), "en (auto)");
	assert.equal(formatCaptionLanguage("en", "manual"), "en");
	assert.equal(
		formatCaptionLanguage("en", "translated", "ar"),
		"en (translated from ar)",
	);
	assert.equal(formatCaptionLanguage(null, "auto"), null);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
	process.exit(1);
}
