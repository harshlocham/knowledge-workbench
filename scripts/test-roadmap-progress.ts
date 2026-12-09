/**
 * Learning Roadmap progress tests.
 *
 * Usage:
 *   bun run test:roadmap-progress
 *
 * Pure helpers only — no database, no Clerk, no LLM. Guards completion
 * semantics, resume calculation, regeneration isolation, and ownership contract.
 */

import assert from "node:assert/strict";

import type { RoadmapStep } from "#/db/schema/artifacts.ts";
import {
	ARTIFACT_TYPE_LABELS,
	ARTIFACT_TYPES,
	ROADMAP_LIMITS,
	STUDY_GUIDE_LIMITS,
} from "#/features/studio/artifacts.types.ts";
import {
	applyStepCompleted,
	applyStepIncomplete,
	assertRoadmapProgressOwner,
	nextIncompleteStep,
	roadmapProgressSummary,
	validateRoadmapStepIndex,
} from "#/features/studio/roadmap-progress.ts";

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

function step(
	order: number,
	title: string,
	citationNumbers: number[] = [1],
): RoadmapStep {
	return {
		order,
		title,
		description: `Learn ${title}`,
		whyItMatters: "It matters.",
		citationNumbers,
	};
}

const STEPS = [
	step(1, "Pods"),
	step(2, "Services"),
	step(3, "Deployments"),
];

/** Simulates persisted progress keyed by artifactId (reload = re-read store). */
function createProgressStore() {
	const byArtifact = new Map<string, number[]>();
	return {
		load(artifactId: string) {
			return [...(byArtifact.get(artifactId) ?? [])];
		},
		complete(artifactId: string, stepIndex: number) {
			const next = applyStepCompleted(this.load(artifactId), stepIndex);
			byArtifact.set(artifactId, next);
			return next;
		},
		incomplete(artifactId: string, stepIndex: number) {
			const next = applyStepIncomplete(this.load(artifactId), stepIndex);
			byArtifact.set(artifactId, next);
			return next;
		},
	};
}

group("Completion mutations");

test("1. Complete step", () => {
	const after = applyStepCompleted([], 2);
	assert.deepEqual(after, [2]);
});

test("2. Uncomplete step", () => {
	const after = applyStepIncomplete([1, 2, 3], 2);
	assert.deepEqual(after, [1, 3]);
});

test("3. Duplicate completion is idempotent", () => {
	const once = applyStepCompleted([1], 1);
	const twice = applyStepCompleted(once, 1);
	assert.deepEqual(once, [1]);
	assert.deepEqual(twice, [1]);
});

group("Authorization");

test("4. User cannot modify another user's roadmap", () => {
	assert.throws(
		() =>
			assertRoadmapProgressOwner({
				requestUserId: "user_a",
				artifactOwnerId: "user_b",
			}),
		/NOT_FOUND/,
	);
	assert.doesNotThrow(() =>
		assertRoadmapProgressOwner({
			requestUserId: "user_a",
			artifactOwnerId: "user_a",
		}),
	);
});

group("Persistence and regeneration");

test("5. Progress survives reload through persistence", () => {
	const store = createProgressStore();
	store.complete("artifact-1", 1);
	store.complete("artifact-1", 2);
	// Simulate reload: new read from the same artifact key.
	assert.deepEqual(store.load("artifact-1"), [1, 2]);
});

test("6. New regenerated artifact has independent progress", () => {
	const store = createProgressStore();
	store.complete("artifact-old", 1);
	store.complete("artifact-old", 2);
	assert.deepEqual(store.load("artifact-new"), []);
	assert.deepEqual(store.load("artifact-old"), [1, 2]);
});

group("Resume calculation");

test("7. Next incomplete step is calculated correctly", () => {
	assert.equal(nextIncompleteStep(STEPS, [])?.order, 1);
	assert.equal(nextIncompleteStep(STEPS, [1])?.order, 2);
	assert.equal(nextIncompleteStep(STEPS, [1, 2])?.order, 3);
	assert.equal(nextIncompleteStep(STEPS, [2])?.order, 1);
});

test("8. All completed state works", () => {
	const summary = roadmapProgressSummary(STEPS, [1, 2, 3]);
	assert.equal(summary.completed, 3);
	assert.equal(summary.total, 3);
	assert.equal(summary.allComplete, true);
	assert.equal(summary.next, null);
});

group("Validation");

test("9. Invalid step index is rejected", () => {
	assert.throws(() => validateRoadmapStepIndex(STEPS, 0), /Invalid/);
	assert.throws(() => validateRoadmapStepIndex(STEPS, 99), /does not exist/);
	assert.throws(() => validateRoadmapStepIndex(STEPS, 1.5), /Invalid/);
	assert.doesNotThrow(() => validateRoadmapStepIndex(STEPS, 2));
});

group("Existing artifact types remain unaffected");

test("10. Existing artifact generation remains unaffected", () => {
	assert.deepEqual(ARTIFACT_TYPES, [
		"research_brief",
		"study_guide",
		"compare_sources",
		"learning_roadmap",
	]);
	assert.equal(ARTIFACT_TYPE_LABELS.learning_roadmap, "Learning Roadmap");
	assert.equal(ROADMAP_LIMITS.maxSteps, 10);
	assert.equal(STUDY_GUIDE_LIMITS.maxConcepts, 10);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
	process.exit(1);
}
