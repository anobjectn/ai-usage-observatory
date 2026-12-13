import { createContext, useContext, useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { savedActivityDisplay, saveActivityDisplay, type ActivityDisplay } from "../app/preferences";

export type Layout = ActivityDisplay["layout"];
type Settings = ActivityDisplay & { events: boolean };

const initialSettings = (): Settings => ({ ...savedActivityDisplay(), events: true });
const SettingsContext = createContext<{
  showCache: boolean;
  state: [Settings, Dispatch<SetStateAction<Settings>>];
} | null>(null);

// The plotted points and pins belong to a date range. Chart preferences outlive
// that range, even when it has no activity or switches from days to hours.
export function ActivitySettingsProvider({ showCache, children }: { showCache: boolean; children: ReactNode }) {
  const state = useState(initialSettings);
  return <SettingsContext.Provider value={{ showCache, state }}>{children}</SettingsContext.Provider>;
}

export function useActivityCache() {
  return useContext(SettingsContext)?.showCache ?? true;
}

export function useActivitySettings() {
  const shared = useContext(SettingsContext);
  const local = useState(() => shared?.state[0] ?? initialSettings());
  const [settings, set] = shared?.state ?? local;
  const { layout, cost, headroom } = settings;
  useEffect(() => {
    saveActivityDisplay({ layout, cost, headroom });
  }, [layout, cost, headroom]);
  return {
    ...settings,
    setHeadroom: (headroom: ActivityDisplay["headroom"]) => set((prev) => ({ ...prev, headroom })),
    setCost: (cost: boolean) => set((prev) => ({ ...prev, cost })),
    setLayout: (layout: Layout) => set((prev) => ({ ...prev, layout })),
    setEvents: (events: boolean) => set((prev) => ({ ...prev, events })),
  };
}
