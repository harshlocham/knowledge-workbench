import {
	index,
	integer,
	pgTable,
	text,
	timestamp,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";

import { artifacts } from "./artifacts.ts";

/**
 * Per-user completion of Learning Roadmap steps.
 *
 * Progress is keyed by artifactId — regenerating a roadmap creates a new
 * artifact and starts at zero completion. Old artifacts keep their rows.
 * `stepIndex` is `RoadmapStep.order` (1-based), not an array index.
 */
export const roadmapProgress = pgTable(
	"roadmap_progress",
	{
		id: uuid("id").defaultRandom().primaryKey(),

		artifactId: uuid("artifact_id")
			.notNull()
			.references(() => artifacts.id, { onDelete: "cascade" }),

		userId: text("user_id").notNull(),

		/** Matches `RoadmapStep.order` (1-based). */
		stepIndex: integer("step_index").notNull(),

		completedAt: timestamp("completed_at", {
			withTimezone: true,
		})
			.defaultNow()
			.notNull(),

		createdAt: timestamp("created_at", {
			withTimezone: true,
		})
			.defaultNow()
			.notNull(),

		updatedAt: timestamp("updated_at", {
			withTimezone: true,
		})
			.defaultNow()
			.notNull(),
	},
	(table) => [
		uniqueIndex("roadmap_progress_artifact_user_step_uidx").on(
			table.artifactId,
			table.userId,
			table.stepIndex,
		),
		index("roadmap_progress_artifact_user_idx").on(
			table.artifactId,
			table.userId,
		),
	],
);
