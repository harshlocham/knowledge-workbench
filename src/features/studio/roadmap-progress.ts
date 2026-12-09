import type { RoadmapStep } from "#/db/schema/artifacts.ts";

/**
 * Progress belongs to (artifactId, userId, stepIndex). Regenerating a roadmap
 * inserts a new artifact — the new path starts incomplete. Old artifacts retain
 * their rows. Never transfer completion by step index across artifacts.
 *
 * `stepIndex` is `RoadmapStep.order` (1-based).
 */

export type RoadmapProgressSummary = {
	completed: number;
	total: number;
	/** Next incomplete step by ascending `order`, or null when all complete / empty. */
	next: RoadmapStep | null;
	allComplete: boolean;
};

/** Rejects indexes that are not a real `RoadmapStep.order` on this artifact. */
export function validateRoadmapStepIndex(
	steps: RoadmapStep[],
	stepIndex: number,
): void {
	if (!Number.isInteger(stepIndex) || stepIndex < 1) {
		throw new Error("Invalid roadmap step index.");
	}
	if (!steps.some((step) => step.order === stepIndex)) {
		throw new Error("That roadmap step does not exist on this artifact.");
	}
}

export function nextIncompleteStep(
	steps: RoadmapStep[],
	completedIndexes: Iterable<number>,
): RoadmapStep | null {
	const completed = new Set(completedIndexes);
	const ordered = [...steps].sort((a, b) => a.order - b.order);
	return ordered.find((step) => !completed.has(step.order)) ?? null;
}

export function roadmapProgressSummary(
	steps: RoadmapStep[],
	completedIndexes: Iterable<number>,
): RoadmapProgressSummary {
	const completedSet = new Set(completedIndexes);
	const total = steps.length;
	const completed = steps.filter((step) => completedSet.has(step.order)).length;
	const next = nextIncompleteStep(steps, completedSet);
	return {
		completed,
		total,
		next,
		allComplete: total > 0 && completed === total,
	};
}

/** In-memory complete helper for unit tests (mirrors INSERT ON CONFLICT). */
export function applyStepCompleted(
	completedIndexes: readonly number[],
	stepIndex: number,
): number[] {
	if (completedIndexes.includes(stepIndex)) {
		return [...completedIndexes];
	}
	return [...completedIndexes, stepIndex].sort((a, b) => a - b);
}

/** In-memory incomplete helper for unit tests (mirrors DELETE). */
export function applyStepIncomplete(
	completedIndexes: readonly number[],
	stepIndex: number,
): number[] {
	return completedIndexes.filter((index) => index !== stepIndex);
}

/**
 * Simulates ownership for pure tests. Production RPCs use `requireOwnedArtifact`.
 */
export function assertRoadmapProgressOwner(options: {
	requestUserId: string;
	artifactOwnerId: string;
}): void {
	if (options.requestUserId !== options.artifactOwnerId) {
		throw new Error("NOT_FOUND");
	}
}
