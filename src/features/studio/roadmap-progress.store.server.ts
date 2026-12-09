import { and, asc, eq } from "drizzle-orm";

import { db } from "#/db/index.ts";
import { roadmapProgress } from "#/db/schema/roadmap-progress.ts";

export {
	applyStepCompleted,
	applyStepIncomplete,
	assertRoadmapProgressOwner,
	nextIncompleteStep,
	type RoadmapProgressSummary,
	roadmapProgressSummary,
	validateRoadmapStepIndex,
} from "./roadmap-progress.ts";

export async function listCompletedStepIndexes(options: {
	artifactId: string;
	userId: string;
}): Promise<number[]> {
	const rows = await db
		.select({ stepIndex: roadmapProgress.stepIndex })
		.from(roadmapProgress)
		.where(
			and(
				eq(roadmapProgress.artifactId, options.artifactId),
				eq(roadmapProgress.userId, options.userId),
			),
		)
		.orderBy(asc(roadmapProgress.stepIndex));

	return rows.map((row) => row.stepIndex);
}

/** Idempotent: duplicate completes are a no-op via unique constraint. */
export async function insertCompletedStep(options: {
	artifactId: string;
	userId: string;
	stepIndex: number;
}): Promise<void> {
	const now = new Date();
	await db
		.insert(roadmapProgress)
		.values({
			artifactId: options.artifactId,
			userId: options.userId,
			stepIndex: options.stepIndex,
			completedAt: now,
			createdAt: now,
			updatedAt: now,
		})
		.onConflictDoNothing({
			target: [
				roadmapProgress.artifactId,
				roadmapProgress.userId,
				roadmapProgress.stepIndex,
			],
		});
}

/** Idempotent: deleting a missing row is a no-op. */
export async function deleteCompletedStep(options: {
	artifactId: string;
	userId: string;
	stepIndex: number;
}): Promise<void> {
	await db
		.delete(roadmapProgress)
		.where(
			and(
				eq(roadmapProgress.artifactId, options.artifactId),
				eq(roadmapProgress.userId, options.userId),
				eq(roadmapProgress.stepIndex, options.stepIndex),
			),
		);
}
