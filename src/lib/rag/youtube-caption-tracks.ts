/**
 * Caption-track selection for YouTube sources (pure; safe for client + server).
 *
 * YouTube lists caption tracks alphabetically by language name, so "first
 * track" is usually Arabic. We rank tracks instead:
 *
 *   1. manual captions in the video's original language
 *   2. manual English captions
 *   3. auto-generated (ASR) captions in the original language
 *   4. auto-generated English captions
 *   5. any other manual track, then any other auto-generated track
 *   6. machine-translated tracks (`&tlang=`), original language first, then English
 *
 * The caller fetches candidates in order and keeps the first that yields text,
 * so later tiers only matter when earlier fetches fail.
 */

export type CaptionKind = "manual" | "auto" | "translated";

export type CaptionTrack = {
	baseUrl: string;
	languageCode: string;
	/** "asr" for auto-generated tracks. */
	kind?: string;
	/** ".en" for manual, "a.en" for auto-generated. */
	vssId?: string;
	isTranslatable?: boolean;
};

export type CaptionCandidate = {
	/** URL to fetch (includes `tlang` for translated candidates). */
	url: string;
	/** Language of the text the candidate returns. */
	languageCode: string;
	kind: CaptionKind;
	/** Language of the underlying track (differs from languageCode when translated). */
	sourceLanguageCode: string;
};

type RawCaptionTrack = {
	baseUrl?: unknown;
	languageCode?: unknown;
	kind?: unknown;
	vssId?: unknown;
	isTranslatable?: unknown;
};

type RawTracklist = {
	captionTracks?: RawCaptionTrack[];
	audioTracks?: Array<{ audioTrackId?: unknown }>;
	defaultAudioTrackIndex?: unknown;
};

/** "en-US" → "en"; "iw" stays "iw". */
export function baseLanguage(code: string | undefined | null): string {
	return (code ?? "").trim().toLowerCase().split(/[-_.]/)[0] ?? "";
}

export function isAutoCaptionTrack(track: CaptionTrack) {
	return track.kind === "asr" || (track.vssId ?? "").startsWith("a.");
}

export function captionTracklistFromPlayerResponse(
	player: Record<string, unknown> | null | undefined,
): RawTracklist | null {
	const captions = player?.captions as
		| { playerCaptionsTracklistRenderer?: RawTracklist }
		| undefined;
	return captions?.playerCaptionsTracklistRenderer ?? null;
}

export function captionTracksFromTracklist(
	tracklist: RawTracklist | null | undefined,
): CaptionTrack[] {
	const tracks = Array.isArray(tracklist?.captionTracks)
		? tracklist.captionTracks
		: [];
	return tracks
		.filter(
			(t): t is RawCaptionTrack & { baseUrl: string } =>
				typeof t?.baseUrl === "string" && t.baseUrl.length > 0,
		)
		.map((t) => ({
			baseUrl: t.baseUrl,
			languageCode:
				typeof t.languageCode === "string" && t.languageCode
					? t.languageCode
					: "und",
			kind: typeof t.kind === "string" ? t.kind : undefined,
			vssId: typeof t.vssId === "string" ? t.vssId : undefined,
			isTranslatable:
				typeof t.isTranslatable === "boolean" ? t.isTranslatable : undefined,
		}));
}

export function captionTracksFromPlayerResponse(
	player: Record<string, unknown> | null | undefined,
): CaptionTrack[] {
	return captionTracksFromTracklist(captionTracklistFromPlayerResponse(player));
}

/**
 * Best guess at the spoken (original) language:
 *  - the default audio track id ("en-US.4") on multi-audio (dubbed) videos;
 *  - otherwise the auto-generated track, since ASR runs on the original audio.
 */
export function detectOriginalLanguage(
	tracklist: RawTracklist | null | undefined,
	tracks: CaptionTrack[] = captionTracksFromTracklist(tracklist),
): string | undefined {
	const audioTracks = Array.isArray(tracklist?.audioTracks)
		? tracklist.audioTracks
		: [];
	const defaultIndex =
		typeof tracklist?.defaultAudioTrackIndex === "number"
			? tracklist.defaultAudioTrackIndex
			: undefined;
	const defaultAudioId =
		defaultIndex !== undefined
			? audioTracks[defaultIndex]?.audioTrackId
			: undefined;
	if (typeof defaultAudioId === "string" && defaultAudioId.includes(".")) {
		const lang = baseLanguage(defaultAudioId);
		if (lang) return lang;
	}

	const asr = tracks.find(isAutoCaptionTrack);
	if (asr) {
		const lang = baseLanguage(asr.languageCode);
		if (lang && lang !== "und") return lang;
	}

	return undefined;
}

function withTranslation(baseUrl: string, tlang: string) {
	try {
		const url = new URL(baseUrl);
		url.searchParams.set("tlang", tlang);
		return url.toString();
	} catch {
		return `${baseUrl}${baseUrl.includes("?") ? "&" : "?"}tlang=${encodeURIComponent(tlang)}`;
	}
}

/**
 * Rank caption tracks into an ordered list of fetch candidates (see module doc).
 */
export function rankCaptionCandidates(
	tracks: CaptionTrack[],
	options: { originalLanguage?: string } = {},
): CaptionCandidate[] {
	const original = baseLanguage(options.originalLanguage) || undefined;
	const isLang = (track: CaptionTrack, lang: string | undefined) =>
		Boolean(lang) && baseLanguage(track.languageCode) === lang;
	/** Exact codes ("en") before regional variants ("en-GB"). */
	const byExactness = (a: CaptionTrack, b: CaptionTrack) =>
		Number(a.languageCode.includes("-")) - Number(b.languageCode.includes("-"));

	const manual = tracks.filter((t) => !isAutoCaptionTrack(t));
	const auto = tracks.filter(isAutoCaptionTrack);

	const tiers: CaptionTrack[][] = [
		manual.filter((t) => isLang(t, original)).sort(byExactness),
		manual.filter((t) => isLang(t, "en")).sort(byExactness),
		auto.filter((t) => isLang(t, original)).sort(byExactness),
		auto.filter((t) => isLang(t, "en")).sort(byExactness),
		manual,
		auto,
	];

	const seen = new Set<string>();
	const candidates: CaptionCandidate[] = [];
	for (const tier of tiers) {
		for (const track of tier) {
			if (seen.has(track.baseUrl)) continue;
			seen.add(track.baseUrl);
			candidates.push({
				url: track.baseUrl,
				languageCode: track.languageCode,
				sourceLanguageCode: track.languageCode,
				kind: isAutoCaptionTrack(track) ? "auto" : "manual",
			});
		}
	}

	// Last resort: machine translation of the best translatable track.
	const translatable = [...manual, ...auto].find(
		(t) => t.isTranslatable !== false,
	);
	if (translatable) {
		const targets = [...new Set([original, "en"].filter(Boolean))] as string[];
		for (const target of targets) {
			if (baseLanguage(translatable.languageCode) === target) continue;
			candidates.push({
				url: withTranslation(translatable.baseUrl, target),
				languageCode: target,
				sourceLanguageCode: translatable.languageCode,
				kind: "translated",
			});
		}
	}

	return candidates;
}

/** "en (auto)", "en", "fr (translated from es)". */
export function formatCaptionLanguage(
	languageCode: string | undefined | null,
	kind: CaptionKind | string | undefined | null,
	sourceLanguageCode?: string | null,
): string | null {
	if (!languageCode) return null;
	if (kind === "auto") return `${languageCode} (auto)`;
	if (kind === "translated") {
		return sourceLanguageCode && sourceLanguageCode !== languageCode
			? `${languageCode} (translated from ${sourceLanguageCode})`
			: `${languageCode} (translated)`;
	}
	return languageCode;
}
