import { useState } from "react";
import { AwardsPanel } from "./AwardsPanel";
import { Toolkit } from "./Toolkit";
import "./fun.css";

/** Re-exported so the tab registry needs a single import for this feature. */
export { FunOverviewCard } from "./FunOverviewCard";

type Section = "awards" | "toolkit";

/** "Awards & fun" tab: office awards plus a client-only party toolkit. */
export function FunTab() {
	const [section, setSection] = useState<Section>("awards");
	return (
		<div className="fun">
			<div className="fun-toggle fun-section-toggle" role="group" aria-label="Show">
				<button type="button" aria-pressed={section === "awards"} onClick={() => setSection("awards")}>
					<span aria-hidden="true">🏆</span> Office awards
				</button>
				<button type="button" aria-pressed={section === "toolkit"} onClick={() => setSection("toolkit")}>
					<span aria-hidden="true">🎉</span> Party toolkit
				</button>
			</div>
			{section === "awards" ? <AwardsPanel /> : <Toolkit />}
		</div>
	);
}
