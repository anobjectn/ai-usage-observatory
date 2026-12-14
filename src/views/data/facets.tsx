import { SlidersHorizontal } from "lucide-react";
import { effortFacetLabel } from "./effort";
import { Segmented } from "../chrome";
import type { DataFacets, Insights } from "./insights";
import { ComboFacetSelect } from "../../components/effort";
import { dateRangeLabel, type DateRange } from "../../time-range";

export function FacetBar({
  changingScope,
  effortDisabled,
  facets,
  onChange,
  insights,
  agentSummary,
  days,
  dateRange,
  pathTag,
  showCache,
}: {
  changingScope: boolean;
  effortDisabled: boolean;
  facets: DataFacets;
  onChange: (next: Partial<DataFacets>) => void;
  insights: Insights;
  /** Read-only echo of the global Agent filter, so this row still states its full scope without
   * offering a second control that could disagree with the one in the topbar. */
  agentSummary: string;
  days: string;
  dateRange: DateRange | null;
  pathTag: string;
  showCache: boolean;
}) {
  const { sessionsInScope, sessionsShown, outlierCount, effortLevels, effortCombos } = insights.facets;
  const scopeParts = [
    `${days === "all" ? "all history" : days === "custom" ? dateRangeLabel(dateRange) : `${days} days`}`,
    agentSummary,
    pathTag === "all" ? "all path tags" : pathTag,
    showCache ? "cache included" : "cache excluded",
  ];
  return (
    <section aria-busy={changingScope} className="data-facets" aria-label="Session analysis facets">
      <div className="data-facets__lead">
        <SlidersHorizontal />
        <div>
          {!changingScope && <><b>{sessionsShown.toLocaleString()}</b> of {sessionsInScope.toLocaleString()} sessions</>}
          <small>{scopeParts.join(" · ")}</small>
        </div>
      </div>
      <div className="data-facets__controls">
        <label>
          <span>Session type</span>
          <Segmented
            label="Session type"
            value={facets.outliers}
            onChange={(value) => onChange({ outliers: value as DataFacets["outliers"] })}
            options={[
              { value: "all", label: "All" },
              { value: "typical", label: "Typical" },
              { value: "only", label: changingScope ? "Outliers" : `Outliers (${outlierCount})` },
            ]}
          />
        </label>
        <label>
          <span>Model × effort</span>
          {!effortDisabled ? (
            <ComboFacetSelect
              value={facets.effort}
              onChange={(effort) => onChange({ effort })}
              effortLevels={effortLevels}
              combos={effortCombos}
            />
          ) : (
            <select disabled>
              <option value={facets.effort}>{facets.effort === "all" ? "Indexing off" : effortFacetLabel(facets.effort)}</option>
            </select>
          )}
        </label>
      </div>
    </section>
  );
}
