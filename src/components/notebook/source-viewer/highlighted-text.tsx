import { type ReactNode, useEffect, useMemo, useRef } from "react";

import { focusRangesInDocument } from "#/lib/text/best-sentences.ts";

import type { ViewerHighlight } from "./types.ts";

function resolveRange(content: string, highlight: ViewerHighlight | null) {
	if (!highlight) {
		return null;
	}

	const start = highlight.locator?.startOffset;
	const end = highlight.locator?.endOffset;

	if (
		typeof start === "number" &&
		typeof end === "number" &&
		start >= 0 &&
		end > start &&
		end <= content.length
	) {
		return { start, end };
	}

	const needle = highlight.content.trim();
	if (!needle) {
		return null;
	}

	const index = content.indexOf(needle);
	if (index === -1) {
		return null;
	}

	return { start: index, end: index + needle.length };
}

const STRONG_MARK =
	"citation-highlight rounded-sm bg-[color-mix(in_oklab,var(--lagoon)_40%,transparent)] px-0.5 text-[var(--sea-ink)]";
const FAINT_MARK =
	"rounded-sm bg-[color-mix(in_oklab,var(--lagoon)_10%,transparent)] text-[var(--sea-ink)]";

/**
 * Renders `content` with the cited chunk marked. When the citation carries
 * the answer sentence that cited it (`highlight.claim`), only the best-matching
 * sentence(s) get the strong highlight (and the scroll); the rest of the chunk
 * stays faintly marked for context.
 */
export function HighlightedText({
	content,
	highlight,
	className,
	animateKey,
}: {
	content: string;
	highlight: ViewerHighlight | null;
	className?: string;
	animateKey?: string;
}) {
	const markRef = useRef<HTMLElement | null>(null);
	const range = resolveRange(content, highlight);
	const rangeStart = range?.start;
	const rangeEnd = range?.end;
	const claim = highlight?.claim;

	// Focus sentences come from the full document, so they may extend past the
	// chunk edges (chunks can start mid-sentence or even mid-word).
	const focus = useMemo(() => {
		if (rangeStart === undefined || rangeEnd === undefined || !claim) {
			return [];
		}
		return focusRangesInDocument(
			content,
			{ start: rangeStart, end: rangeEnd },
			claim,
		);
	}, [content, rangeStart, rangeEnd, claim]);

	useEffect(() => {
		const node = markRef.current;
		if (!node) {
			return;
		}

		node.scrollIntoView({ behavior: "smooth", block: "center" });
		node.classList.remove("citation-highlight-pulse");
		// Restart CSS animation
		void node.offsetWidth;
		node.classList.add("citation-highlight-pulse");
	}, [animateKey, highlight?.chunkId, rangeStart, rangeEnd, focus]);

	if (!range) {
		return <span className={className}>{content}</span>;
	}

	if (focus.length === 0) {
		return (
			<span className={className}>
				{content.slice(0, range.start)}
				<mark ref={markRef} data-highlight className={STRONG_MARK}>
					{content.slice(range.start, range.end)}
				</mark>
				{content.slice(range.end)}
			</span>
		);
	}

	// The faint context mark covers the chunk plus any sentence it cuts into.
	const outerStart = Math.min(range.start, focus[0]?.start ?? range.start);
	const outerEnd = Math.max(range.end, focus.at(-1)?.end ?? range.end);

	const inner: ReactNode[] = [];
	let cursor = outerStart;
	focus.forEach((part, index) => {
		if (part.start > cursor) inner.push(content.slice(cursor, part.start));
		inner.push(
			<mark
				key={part.start}
				ref={index === 0 ? markRef : undefined}
				data-highlight
				data-highlight-focus
				className={STRONG_MARK}
			>
				{content.slice(part.start, part.end)}
			</mark>,
		);
		cursor = part.end;
	});
	if (cursor < outerEnd) inner.push(content.slice(cursor, outerEnd));

	return (
		<span className={className}>
			{content.slice(0, outerStart)}
			<mark data-highlight-context className={FAINT_MARK}>
				{inner}
			</mark>
			{content.slice(outerEnd)}
		</span>
	);
}
