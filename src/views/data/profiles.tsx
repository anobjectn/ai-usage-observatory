import { ShieldCheck } from "lucide-react";
import { type AllowancePolicy, type ProfileCard, type Provider, providerColor, providerLabel } from "./insights";

/** Profile ids end in their provider: `allowance-capture-antigravity`. */
const providerOf = (id: string): Provider =>
  id.endsWith("antigravity") ? "antigravity" : id.endsWith("anthropic") ? "anthropic" : "codex";

export function AllowanceProfiles({
  updating,
  profiles,
  policy,
  onPolicyChange,
}: {
  updating: boolean;
  profiles: ProfileCard[];
  policy: AllowancePolicy;
  onPolicyChange: (policy: AllowancePolicy) => void;
}) {
  return (
    <section className="data-section">
      <header className="data-section__head allowance-profiles__head">
        <div>
          <span className="overline">SUBSCRIPTION ALLOWANCE</span>
          <h3>
            {policy === "capture"
              ? "Did the included capacity get used?"
              : "Did the allowance stay clear for the next task?"}
          </h3>
          <div
            className="allowance-policy"
            role="group"
            aria-label="Allowance target policy"
          >
            <span>Target policy</span>
            <button
              type="button"
              aria-pressed={policy === "capture"}
              className={policy === "capture" ? "active" : ""}
              title="Score against burning the paid capacity — unused allowance at reset counts against you."
              onClick={() => onPolicyChange("capture")}
            >
              Maximize capture
            </button>
            <button
              type="button"
              aria-pressed={policy === "headroom"}
              className={policy === "headroom" ? "active" : ""}
              title="Score against keeping room free — a week that ends near its cap counts against you."
              onClick={() => onPolicyChange("headroom")}
            >
              Preserve headroom
            </button>
          </div>
        </div>
        <p className="allowance-profiles__intro">
          Graded per provider from locally observed quota history, never blended. The measurements
          never change with the policy — only what counts as a good number does.
        </p>
      </header>
      {updating && <p className="data-updating" role="status">Updating allowance scores…</p>}
      <div className="profile-grid" aria-busy={updating}>
        {profiles.map((profile) => {
          const provider = providerOf(profile.id);
          return (
            <article className="profile-card" key={profile.id} style={{ ["--provider" as string]: providerColor(provider) }}>
              <div className="profile-card__top">
                <span className="profile-provider">
                  <ShieldCheck /> {providerLabel(provider)}
                </span>
                <span className={`profile-band ${profile.band ?? "na"}`}>{profile.band ? profile.band.replace("-", " ") : "not graded"}</span>
              </div>
              <div className="profile-score">
                {profile.score ?? "—"}
                <span>/100 · {profile.confidence} confidence</span>
              </div>
              <h4>{profile.policy === "capture" ? "Allowance capture" : "Headroom preservation"}</h4>
              <p>{profile.explanation}</p>
              <dl>
                {profile.components.map((component) => (
                  <div key={component.id}>
                    <dt>
                      {component.label}
                      <small>{component.weight}% weight</small>
                    </dt>
                    <dd>
                      {component.normalized === null ? "N/A" : Math.round(component.normalized)}
                      {component.value !== null && <small>measured {Math.round(component.value)}</small>}
                    </dd>
                    {component.unavailableReason && <em>{component.unavailableReason}</em>}
                  </div>
                ))}
              </dl>
              <footer>rubric {profile.rubricVersion}</footer>
            </article>
          );
        })}
      </div>
    </section>
  );
}
