import { agentSelectionParams, familyToken, selectAgentRow, type AgentSelection } from "./agent-filter";
import { sessionDate } from "./app/analytics";
import { familyOf } from "./model-family";
import { providerFromAgent, type ActivityProvider } from "./provider";
import type { MetricRow, ProjectActivity, Session } from "./types";

export type TimelineProject = ProjectActivity & { tokenTypes?: TokenCounts };

// Match the collector's project buckets, including its reporting day for sessions
// spanning midnight. The daily graph has a different attribution rule.
function projectKey(day: string, provider: ActivityProvider, path: string) {
  return `${day}\0${provider}\0${path}`;
}

export function timelineProjects(
  activity: ProjectActivity[],
  selection: AgentSelection,
  pathTag: string,
  sessions: Session[],
  timeZone: string,
): TimelineProject[] {
  const paths = pathTag === "all" ? null : new Set(sessions.map((s) => s.cwd?.replace(/\/+$/, "")));
  const splits = new Map<string, { total: number; types: TokenCounts }>();
  for (const source of sessions) {
    if (!source.cwd) continue;
    const provider = providerFromAgent(source.agent);
    if (!provider || provider === "warp") continue;
    const day = sessionDate(source, timeZone);
    if (!day) continue;
    const session = selectAgentRow(source, selection);
    if (!session) continue;
    const key = projectKey(day, provider, source.cwd.replace(/\/+$/, ""));
    const split = splits.get(key) ?? { total: 0, types: emptyTokens() };
    split.total += session.totalTokens;
    addTokens(split.types, session);
    splits.set(key, split);
  }
  const { providers, modelFamilies } = agentSelectionParams(selection);
  const projects: ProjectActivity[] = [];
  for (const project of activity) {
    if (paths && !paths.has(project.projectId)) continue;
    if (!selection.length || providers.includes(project.provider)) {
      projects.push(project);
      continue;
    }
    const models = project.models.filter(({ model }) =>
      modelFamilies.includes(familyToken(project.provider, familyOf(model))),
    );
    if (models.length) projects.push({
      ...project,
      models,
      tokens: models.reduce((sum, model) => sum + model.tokens, 0),
      cost: models.reduce((sum, model) => sum + model.cost, 0),
    });
  }
  return projects.map((project) => {
    const split = splits.get(projectKey(project.date, project.provider, project.projectId));
    // Keep a partial or older snapshot's recorded total without guessing its mix.
    return split?.total === project.tokens ? { ...project, tokenTypes: split.types } : project;
  });
}

type Counts = Partial<Record<ActivityProvider, number>>;
export type TokenCounts = Pick<MetricRow, "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheCreationTokens">;
export type ProviderTokens = Partial<Record<ActivityProvider, TokenCounts>>;
type ActivityPoint = Counts & { projectGroups?: Record<string, TimelineProject[]>; tokenTypes?: ProviderTokens };
export type ProjectTotal = { id: string; name: string; total: number; counts: Counts; byProvider: ProviderTokens };

export function emptyTokens(): TokenCounts {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
}

export function addTokens(target: TokenCounts, source: TokenCounts) {
  target.inputTokens += source.inputTokens;
  target.outputTokens += source.outputTokens;
  target.cacheReadTokens += source.cacheReadTokens;
  target.cacheCreationTokens += source.cacheCreationTokens;
}

export function addProviderTokens(types: ProviderTokens, key: ActivityProvider, source: TokenCounts) {
  // Warp's generic token count is not evidence of input or output.
  if (key !== "warp") addTokens(types[key] ??= emptyTokens(), source);
}

/** The chart is authoritative. Project attribution may be missing or indexed separately. */
export function activityTotals(rows: ActivityPoint[], providers: ActivityProvider[]) {
  const projects = new Map<string, ProjectTotal>();
  const counts: Counts = {};
  const types = emptyTokens();
  const byProvider: ProviderTokens = {};
  let total = 0;
  for (const row of rows) {
    for (const key of providers) {
      const tokens = row[key] ?? 0;
      counts[key] = (counts[key] ?? 0) + tokens;
      total += tokens;
      const split = row.tokenTypes?.[key];
      if (split && key !== "warp") {
        addTokens(types, split);
        addProviderTokens(byProvider, key, split);
      }
      for (const item of row.projectGroups?.[key] ?? []) {
        if (item.tokens <= 0) continue;
        const project: ProjectTotal = projects.get(item.projectId) ?? {
          id: item.projectId, name: item.projectName, total: 0, counts: {}, byProvider: {},
        };
        project.total += item.tokens;
        project.counts[key] = (project.counts[key] ?? 0) + item.tokens;
        if (item.tokenTypes) addProviderTokens(project.byProvider, key, item.tokenTypes);
        projects.set(project.id, project);
      }
    }
  }
  return { total, counts, types, byProvider,
    projects: [...projects.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)) };
}
