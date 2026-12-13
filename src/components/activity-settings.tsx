import { createContext, useCallback, useContext, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import type { HeadroomProvider } from "../quota-headroom";

export type Layout = "separate" | "overlay" | "agents";
type Choice = HeadroomProvider | "all";
type Settings = {
  layout: Layout;
  cost: boolean;
  events: boolean;
  headroom?: { scope: string; choice: Choice };
};

const defaults: Settings = { layout: "separate", cost: false, events: true };
const SettingsContext = createContext<{
  scope: string;
  showCache: boolean;
  state: [Settings, Dispatch<SetStateAction<Settings>>];
} | null>(null);

// The plotted points and pins belong to a date range. Chart preferences outlive
// that range, even when it has no activity or switches from days to hours.
export function ActivitySettingsProvider({ scope, showCache, children }: { scope: string; showCache: boolean; children: ReactNode }) {
  const state = useState(defaults);
  return <SettingsContext.Provider value={{ scope, showCache, state }}>{children}</SettingsContext.Provider>;
}

export function useActivityCache() {
  return useContext(SettingsContext)?.showCache ?? true;
}

export function useActivitySettings() {
  const shared = useContext(SettingsContext);
  const local = useState(defaults);
  const [settings, set] = shared?.state ?? local;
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
