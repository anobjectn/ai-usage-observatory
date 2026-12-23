import type { ReactNode } from "react";
import { X } from "lucide-react";
import { useModalFocusTrap } from "../app/preferences";
import { useBackgroundService } from "../hooks/use-background-service";
import type { BackgroundServiceOption, BackgroundServiceStatus } from "../types";

const guideUrl = "https://github.com/anobjectn/ai-usage-observatory/blob/main/docs/RUNNING.md";

const optionText: { key: BackgroundServiceOption; label: string; detail: (status: BackgroundServiceStatus) => string }[] = [
  { key: "atLogin", label: "Start at login", detail: () => "Start the app when you log in to this computer." },
  {
    key: "restartOnCrash", label: "Restart after a crash",
    detail: (status) => `Start the app again, at most 5 times in 10 minutes.${status.crashOptionRestarts ? " Changing this restarts the app, which takes a few seconds." : ""}`,
  },
];

function Summary({ status }: { status: BackgroundServiceStatus }): ReactNode {
  switch (status.state) {
    case "active": return <p>The app runs in the background, so you can close the terminal that started it.</p>;
    case "unsupported": return <p>This needs macOS, or Linux with systemd. The app stops when the terminal or coding agent that started it closes.</p>;
    case "failed": return <p>The state of the background service could not be read. {status.message}</p>;
    case "inactive": return status.message
      ? <p>{status.message}</p>
      : <p>This copy does not run in the background. It stops when the terminal or coding agent that started it closes. To change that, stop it, then run <code>bun run service start</code> in its folder.</p>;
  }
}

/** Status and startup options of `bun run service`. Setting it up and removing it stay in the terminal. */
export function BackgroundServiceModal({ onClose }: { onClose: () => void }) {
  const dialogRef = useModalFocusTrap(onClose);
  const { status, pending, restarting, error, refresh, change } = useBackgroundService();
  const locked = pending !== null || restarting;
  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={dialogRef} className="modal service-modal" role="dialog" aria-modal="true" aria-labelledby="service-modal-title" tabIndex={-1}>
        <button type="button" className="modal-close" onClick={onClose} aria-label="Close background service"><X /></button>
        <span className="overline">STARTUP</span>
        <h2 id="service-modal-title">Background service</h2>
        {status ? <Summary status={status} /> : !error && <p>Reading the current settings…</p>}
        {status?.state === "active" && (
          <div className="service-options">
            {optionText.map(({ key, label, detail }) => (
              <div className="effect-row" key={key}>
                <div>
                  <b id={`service-${key}`}>{label}</b>
                  <small id={`service-${key}-detail`}>{detail(status)}</small>
                </div>
                {/* `aria-disabled` keeps the focus on the switch while its change is applied. */}
                <button
                  type="button" role="switch" className="effect-switch"
                  aria-checked={status[key]} aria-labelledby={`service-${key}`} aria-describedby={`service-${key}-detail`}
                  aria-disabled={locked || !status.canChange}
                  onClick={() => { if (!locked && status.canChange) void change(key, !status[key]); }}
                />
              </div>
            ))}
            {!status.canChange && <p className="update-note">You can change these only from the computer that runs the app.</p>}
          </div>
        )}
        <p className="service-progress" role="status">{restarting ? "Restarting the app…" : pending ? "Saving…" : ""}</p>
        {error && <p className="update-warning" role="alert">{error}</p>}
        {error && !status && <button type="button" className="secondary-button" onClick={() => void refresh()}>Try again</button>}
        <p className="service-guide"><a className="text-link" href={guideUrl} target="_blank" rel="noreferrer">Commands and troubleshooting</a></p>
      </div>
    </div>
  );
}
