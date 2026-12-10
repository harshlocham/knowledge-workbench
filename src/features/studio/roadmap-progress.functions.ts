import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import type { ArtifactContent, RoadmapStep } from "#/db/schema/artifacts.ts";
import { requireOwnedArtifact } from "./artifact-access.server.ts";
import {
	deleteCompletedStep,
	insertCompletedStep,
	listCompletedStepIndexes,
} from "./roadmap-progress.store.server.ts";
import { validateRoadmapStepIndex } from "./roadmap-progress.ts";

function requireLearningRoadmap(artifact: {
	type: string;
	content: ArtifactContent | null;
}): RoadmapStep[] {
	if (artifact.type !== "learning_roadmap") {
		throw new Error(
			"Progress is only available on Learning Roadmap artifacts.",
		);
	}
	return artifact.content?.learningRoadmap?.steps ?? [];
}

export const getRoadmapProgress = createServerFn({ method: "GET" })
	.validator(z.object({ artifactId: z.string().uuid() }))
	.handler(async ({ data }) => {
		const { userId, artifact } = await requireOwnedArtifact(data.artifactId);
		requireLearningRoadmap(artifact);

		const completedStepIndexes = await listCompletedStepIndexes({
			artifactId: artifact.id,
			userId,
		});

		return { completedStepIndexes };
	});

export const setRoadmapStepCompleted = createServerFn({ method: "POST" })
	.validator(
		z.object({
			artifactId: z.string().uuid(),
			stepIndex: z.number().int().positive(),
		}),
	)
	.handler(async ({ data }) => {
		const { userId, artifact } = await requireOwnedArtifact(data.artifactId);
		const steps = requireLearningRoadmap(artifact);
		validateRoadmapStepIndex(steps, data.stepIndex);

		await insertCompletedStep({
			artifactId: artifact.id,
			userId,
			stepIndex: data.stepIndex,
		});

		const completedStepIndexes = await listCompletedStepIndexes({
			artifactId: artifact.id,
			userId,
		});

		return { completedStepIndexes };
	});

export const setRoadmapStepIncomplete = createServerFn({ method: "POST" })
	.validator(
		z.object({
			artifactId: z.string().uuid(),
			stepIndex: z.number().int().positive(),
		}),
	)
	.handler(async ({ data }) => {
		const { userId, artifact } = await requireOwnedArtifact(data.artifactId);
		const steps = requireLearningRoadmap(artifact);
		validateRoadmapStepIndex(steps, data.stepIndex);

		await deleteCompletedStep({
			artifactId: artifact.id,
			userId,
			stepIndex: data.stepIndex,
		});

		const completedStepIndexes = await listCompletedStepIndexes({
			artifactId: artifact.id,
			userId,
		});

		return { completedStepIndexes };
	});
