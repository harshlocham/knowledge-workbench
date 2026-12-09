import { useServerFn } from "@tanstack/react-start";
import { ArrowUpRight, Check, Clock, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "#/components/ui/button.tsx";
import { CitationChips } from "#/components/workspace/CitationChips.tsx";
import { MarkdownWithCitations } from "#/components/workspace/MarkdownWithCitations.tsx";
import { ArtifactSectionsView } from "#/components/workspace/studio/ArtifactSectionsView.tsx";
import type { MessageCitation } from "#/db/schema/messages.ts";
import type { ArtifactDTO } from "#/features/studio/artifacts.types.ts";
import {
	getRoadmapProgress,
	setRoadmapStepCompleted,
	setRoadmapStepIncomplete,
} from "#/features/studio/roadmap-progress.functions.ts";
import { roadmapProgressSummary } from "#/features/studio/roadmap-progress.ts";
import { cn } from "#/lib/utils.ts";

type CitationHandler = (citation: MessageCitation, ownerId: string) => void;

/**
 * Steps store clean prose plus their citation numbers separately, so markers
 * are re-attached here and rendered by the shared markdown renderer.
 */
function withMarkers(text: string, numbers: number[]) {
	return numbers.length > 0
		? `${text} ${numbers.map((n) => `[${n}]`).join(" ")}`
		: text;
}

function StepChip({
	icon: Icon,
	children,
}: {
	icon: typeof Clock;
	children: string;
}) {
	return (
		<span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
			<Icon className="size-3" aria-hidden />
			{children}
		</span>
	);
}

function stepDomId(order: number) {
	return `roadmap-step-${order}`;
}

export function LearningRoadmapView({
	artifact,
	activeCitationKey,
	onCitationClick,
	interactive = true,
}: {
	artifact: ArtifactDTO;
	activeCitationKey: string | null;
	onCitationClick: CitationHandler;
	/** Workspace only — share pages stay read-only. */
	interactive?: boolean;
}) {
	const roadmap = artifact.content?.learningRoadmap;
	const getProgressFn = useServerFn(getRoadmapProgress);
	const completeFn = useServerFn(setRoadmapStepCompleted);
	const incompleteFn = useServerFn(setRoadmapStepIncomplete);

	const [completedIndexes, setCompletedIndexes] = useState<number[]>([]);
	const [progressLoading, setProgressLoading] = useState(interactive);
	const [mutatingStep, setMutatingStep] = useState<number | null>(null);
	const [progressError, setProgressError] = useState<string | null>(null);

	useEffect(() => {
		if (!interactive || !roadmap || artifact.status !== "ready") {
			setProgressLoading(false);
			return;
		}

		let cancelled = false;
		setProgressLoading(true);
		setProgressError(null);

		void getProgressFn({ data: { artifactId: artifact.id } })
			.then((result) => {
				if (!cancelled) {
					setCompletedIndexes(result.completedStepIndexes);
				}
			})
			.catch(() => {
				if (!cancelled) {
					setProgressError("Could not load progress.");
				}
			})
			.finally(() => {
				if (!cancelled) {
					setProgressLoading(false);
				}
			});

		return () => {
			cancelled = true;
		};
	}, [interactive, roadmap, artifact.id, artifact.status, getProgressFn]);

	// Falls back to the generic projection rather than showing an empty document.
	if (!roadmap) {
		return (
			<ArtifactSectionsView
				artifact={artifact}
				activeCitationKey={activeCitationKey}
				onCitationClick={onCitationClick}
			/>
		);
	}

	const steps = roadmap.steps;
	const sections = artifact.content?.sections ?? [];
	const overview =
		sections.find((section) => section.heading === "Overview")?.body ??
		artifact.content?.summary ??
		"";
	const summary = roadmapProgressSummary(steps, completedIndexes);
	const completedSet = new Set(completedIndexes);

	async function toggleStep(stepIndex: number, currentlyComplete: boolean) {
		if (!interactive || mutatingStep !== null) return;

		const previous = completedIndexes;
		setProgressError(null);
		setMutatingStep(stepIndex);
		setCompletedIndexes(
			currentlyComplete
				? previous.filter((index) => index !== stepIndex)
				: [...new Set([...previous, stepIndex])].sort((a, b) => a - b),
		);

		try {
			const result = currentlyComplete
				? await incompleteFn({
						data: { artifactId: artifact.id, stepIndex },
					})
				: await completeFn({
						data: { artifactId: artifact.id, stepIndex },
					});
			setCompletedIndexes(result.completedStepIndexes);
		} catch {
			setCompletedIndexes(previous);
			setProgressError(
				currentlyComplete
					? "Could not mark step incomplete. Try again."
					: "Could not mark step complete. Try again.",
			);
		} finally {
			setMutatingStep(null);
		}
	}

	function scrollToNext() {
		if (!summary.next) return;
		const node = document.getElementById(stepDomId(summary.next.order));
		node?.scrollIntoView({ behavior: "smooth", block: "start" });
	}

	return (
		<div className="flex flex-col gap-6">
			{interactive && steps.length > 0 ? (
				<section className="rounded-lg border border-border bg-muted/30 px-4 py-3">
					{progressLoading ? (
						<p className="flex items-center gap-2 text-sm text-muted-foreground">
							<LoaderCircle className="size-4 animate-spin" aria-hidden />
							Loading progress…
						</p>
					) : summary.allComplete ? (
						<div>
							<h4 className="font-[Fraunces,serif] text-base font-semibold text-foreground">
								Learning path complete
							</h4>
							<p className="mt-1 text-sm text-muted-foreground">
								{summary.completed} of {summary.total} steps completed.
							</p>
						</div>
					) : (
						<div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
							<div>
								<h4 className="font-[Fraunces,serif] text-base font-semibold text-foreground">
									Continue learning
								</h4>
								<p className="mt-1 text-sm text-muted-foreground">
									{summary.completed} of {summary.total} steps completed
								</p>
								{summary.next ? (
									<p className="mt-2 text-sm text-foreground">
										<span className="text-muted-foreground">Next:</span> Step{" "}
										{summary.next.order} — {summary.next.title}
									</p>
								) : null}
							</div>
							{summary.next ? (
								<Button type="button" size="sm" onClick={scrollToNext}>
									Continue
								</Button>
							) : null}
						</div>
					)}
					{progressError ? (
						<p className="mt-2 text-sm text-destructive">{progressError}</p>
					) : null}
				</section>
			) : null}

			{overview ? (
				<section>
					<h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
						Overview
					</h4>
					<div className="mt-2">
						<MarkdownWithCitations
							content={overview}
							citations={artifact.citations}
							ownerId={artifact.id}
							activeCitationKey={activeCitationKey}
							onCitationClick={onCitationClick}
							className="text-sm"
						/>
					</div>
				</section>
			) : null}

			<section>
				<h4 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
					Your path
				</h4>
				{steps.length === 0 ? (
					<p className="mt-2 text-sm text-muted-foreground">
						This roadmap has no steps yet.
					</p>
				) : (
					<ol className="mt-2 flex flex-col gap-3">
						{steps.map((step) => {
							const isComplete = completedSet.has(step.order);
							const stepCitations = artifact.citations.filter((citation) =>
								step.citationNumbers.includes(citation.citationNumber ?? -1),
							);
							const isMutating = mutatingStep === step.order;

							return (
								<li
									key={step.order}
									id={stepDomId(step.order)}
									className={cn(
										"kw-card scroll-mt-4 p-4 transition-opacity",
										isComplete && interactive && "border-border/70 opacity-70",
									)}
								>
									<div className="flex gap-3">
										<span
											className={cn(
												"flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
												isComplete
													? "bg-muted text-muted-foreground"
													: "bg-accent text-primary",
											)}
										>
											{isComplete ? (
												<Check className="size-3.5" aria-hidden />
											) : (
												step.order
											)}
										</span>
										<div className="min-w-0 flex-1">
											<div className="flex flex-wrap items-start justify-between gap-2">
												<h5 className="font-[Fraunces,serif] text-base font-semibold text-foreground">
													{step.title}
												</h5>
												{interactive ? (
													<Button
														type="button"
														size="sm"
														variant={isComplete ? "secondary" : "outline"}
														disabled={
															progressLoading ||
															isMutating ||
															artifact.status !== "ready"
														}
														onClick={() =>
															void toggleStep(step.order, isComplete)
														}
														aria-pressed={isComplete}
													>
														{isMutating ? (
															<LoaderCircle className="animate-spin" />
														) : isComplete ? (
															<Check />
														) : null}
														{isComplete ? "Completed" : "Mark complete"}
													</Button>
												) : null}
											</div>

											{step.prerequisiteSteps?.length ||
											step.estimatedEffort ? (
												<div className="mt-1.5 flex flex-wrap gap-1.5">
													{step.prerequisiteSteps?.length ? (
														<StepChip icon={ArrowUpRight}>
															{`After step ${step.prerequisiteSteps.join(", ")}`}
														</StepChip>
													) : null}
													{step.estimatedEffort ? (
														<StepChip icon={Clock}>
															{step.estimatedEffort}
														</StepChip>
													) : null}
												</div>
											) : null}

											<div className="mt-1.5">
												<MarkdownWithCitations
													content={withMarkers(
														step.description,
														step.citationNumbers,
													)}
													citations={artifact.citations}
													ownerId={artifact.id}
													activeCitationKey={activeCitationKey}
													onCitationClick={onCitationClick}
													className="text-sm"
												/>
											</div>

											<p className="mt-2 border-t border-border pt-2 text-sm text-foreground/90">
												<span className="font-medium text-muted-foreground">
													Why it matters:{" "}
												</span>
												{step.whyItMatters}
											</p>

											{stepCitations.length > 0 ? (
												<div className="mt-3">
													<p className="mb-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
														Sources
													</p>
													<CitationChips
														citations={stepCitations}
														ownerId={artifact.id}
														activeCitationKey={activeCitationKey}
														onCitationClick={onCitationClick}
													/>
												</div>
											) : null}
										</div>
									</div>
								</li>
							);
						})}
					</ol>
				)}
			</section>
		</div>
	);
}
