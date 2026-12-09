/** Source row → client DTO (shared by server functions and the SSE route). */

import type { sources } from "#/db/schema/sources.ts";
import type { IndexProgress } from "#/lib/rag/index-source.server.ts";
import { formatCaptionLanguage } from "#/lib/rag/youtube-caption-tracks.ts";

export type SourceDTO = {
	id: string;
	notebookId: string;
	type: "pdf" | "text" | "url" | "youtube" | "vtt";
	title: string;
	status: "uploading" | "indexing" | "ready" | "failed";
	errorMessage: string | null;
	originalUrl: string | null;
	charCount: number | null;
	chunkCount: number | null;
	pageCount: number | null;
	/** YouTube only: chosen caption track, e.g. "en (auto)". */
	captionLanguage: string | null;
	indexProgress: IndexProgress | null;
	createdAt: string;
	updatedAt: string;
};

function readMetaNumber(metadata: unknown, key: string): number | null {
	if (!metadata || typeof metadata !== "object") {
		return null;
	}
	const value = (metadata as Record<string, unknown>)[key];
	return typeof value === "number" ? value : null;
}

function readIndexProgress(metadata: unknown): IndexProgress | null {
	if (!metadata || typeof metadata !== "object") {
		return null;
	}
	const value = (metadata as Record<string, unknown>).indexProgress;
	if (!value || typeof value !== "object") {
		return null;
	}
	const progress = value as Partial<IndexProgress>;
	if (
		typeof progress.phase !== "string" ||
		typeof progress.percent !== "number" ||
		typeof progress.message !== "string"
	) {
		return null;
	}
	return {
		phase: progress.phase as IndexProgress["phase"],
		percent: progress.percent,
		message: progress.message,
	};
}

function readMetaString(metadata: unknown, key: string): string | null {
	if (!metadata || typeof metadata !== "object") {
		return null;
	}
	const value = (metadata as Record<string, unknown>)[key];
	return typeof value === "string" && value ? value : null;
}

export function toSourceDTO(row: typeof sources.$inferSelect): SourceDTO {
	return {
		id: row.id,
		notebookId: row.notebookId,
		type: row.type,
		title: row.title,
		status: row.status,
		errorMessage: row.errorMessage,
		originalUrl: row.originalUrl,
		charCount: readMetaNumber(row.metadata, "charCount"),
		chunkCount: readMetaNumber(row.metadata, "chunkCount"),
		pageCount: readMetaNumber(row.metadata, "pageCount"),
		captionLanguage:
			row.type === "youtube"
				? formatCaptionLanguage(
						readMetaString(row.metadata, "language"),
						readMetaString(row.metadata, "captionKind"),
						readMetaString(row.metadata, "captionSourceLanguage"),
					)
				: null,
		indexProgress: readIndexProgress(row.metadata),
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}
