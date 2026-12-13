import { createContext, useCallback, useContext, useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { savedActivityDisplay, saveActivityDisplay, type ActivityDisplay } from "../app/preferences";
import type { HeadroomProvider } from "../quota-headroom";

export type Layout = ActivityDisplay["layout"];
type Choice = HeadroomProvider | "all";
type Settings = ActivityDisplay & {
  events: boolean;
  headroom?: { scope: string; choice: Choice };
};

const initialSettings = (): Settings => ({ ...savedActivityDisplay(), events: true });
const SettingsContext = createContext<{
  scope: string;
  showCache: boolean;
  state: [Settings, Dispatch<SetStateAction<Settings>>];
} | null>(null);

// The plotted points and pins belong to a date range. Chart preferences outlive
// that range, even when it has no activity or switches from days to hours.
export function ActivitySettingsProvider({ scope, showCache, children }: { scope: string; showCache: boolean; children: ReactNode }) {
  const state = useState(initialSettings);
  return <SettingsContext.Provider value={{ scope, showCache, state }}>{children}</SettingsContext.Provider>;
}

export function useActivityCache() {
  return useContext(SettingsContext)?.showCache ?? true;
}

export function useActivitySettings() {
  const shared = useContext(SettingsContext);
  const local = useState(() => shared?.state[0] ?? initialSettings());
  const [settings, set] = shared?.state ?? local;
  const { layout, cost } = settings;
  useEffect(() => {
    saveActivityDisplay({ layout, cost });
  }, [layout, cost]);
  const scope = shared?.scope ?? "";
  const setChoice = useCallback((choice: Choice) => {
    set((prev) => ({ ...prev, headroom: { scope, choice } }));
  }, [scope, set]);
  return {
    ...settings,
    choice: settings.headroom?.scope === scope ? settings.headroom.choice : undefined,
    setChoice,
    setCost: (cost: boolean) => set((prev) => ({ ...prev, cost })),
    setLayout: (layout: Layout) => set((prev) => ({ ...prev, layout })),
    setEvents: (events: boolean) => set((prev) => ({ ...prev, events })),
  };
}
