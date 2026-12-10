import { LoaderCircle, Route } from "lucide-react";

import { Button } from "#/components/ui/button.tsx";

/**
 * Primary post-indexing action when ready sources exist but no Learning
 * Roadmap artifact has been created yet. Chat remains available separately.
 */
export function BuildLearningPathCta({
	busy,
	onBuild,
}: {
	busy: boolean;
	onBuild: () => void;
}) {
	return (
		<div className="rounded-xl border border-border bg-card px-4 py-4 sm:px-5">
			<div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
				<div className="min-w-0">
					<h3 className="flex items-center gap-2 font-[Fraunces,serif] text-base font-semibold text-foreground">
						<Route className="size-4 text-primary" aria-hidden />
						Ready to learn from your sources
					</h3>
					<p className="mt-1 text-sm text-muted-foreground">
						Turn indexed docs and courses into an ordered path you can resume
						tomorrow.
					</p>
				</div>
				<Button
					type="button"
					size="sm"
					disabled={busy}
					onClick={onBuild}
					className="shrink-0 self-start sm:self-center"
				>
					{busy ? <LoaderCircle className="animate-spin" /> : null}
					Build my learning path
				</Button>
			</div>
		</div>
	);
}
