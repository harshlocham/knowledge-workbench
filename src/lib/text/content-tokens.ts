/**
 * Tiny lexical helpers (client + server safe) used for the grounding
 * pre-filter and sentence-level citation highlighting. Deliberately simple:
 * lowercase word tokens, stopwords dropped, naive plural folding.
 */

const STOPWORDS = new Set(
	`a an and are as at be been being but by can could did do does for from had has have he her his how i if in into is it its itself just may might more most must of on or our over she should so some such than that the their them then there these they this those to under up was we were what when where which while who whom why will with would you your also about after again all any because before between both during each few further here once only other own same too very via per`.split(
		/\s+/,
	),
);

/** Negations change meaning — never treat them as stopwords. */
const KEEP = new Set(["no", "not", "nor", "never", "without"]);

function fold(token: string) {
	if (token.length > 4 && token.endsWith("ies"))
		return `${token.slice(0, -3)}y`;
	if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) {
		return token.slice(0, -1);
	}
	return token;
}

/** Content-bearing tokens of `text` (lowercased, stopwords removed). */
export function contentTokens(text: string): string[] {
	const raw = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
	return raw
		.filter((token) => KEEP.has(token) || !STOPWORDS.has(token))
		.filter((token) => token.length > 1 || /\d/.test(token))
		.map(fold);
}

export function numberTokens(text: string): string[] {
	return text.match(/\d+(?:[.,]\d+)*/g) ?? [];
}

/** Share of `claim`'s content tokens that also occur in `evidence` (0–1). */
export function tokenCoverage(claim: string, evidence: string): number {
	const claimTokens = [...new Set(contentTokens(claim))];
	if (claimTokens.length === 0) return 0;
	const evidenceTokens = new Set(contentTokens(evidence));
	const hits = claimTokens.filter((token) => evidenceTokens.has(token)).length;
	return hits / claimTokens.length;
}
