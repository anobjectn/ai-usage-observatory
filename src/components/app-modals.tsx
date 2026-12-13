import { useCallback, useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  Clock3,
  ExternalLink,
  Copy,
  Gauge,
  LayoutGrid,
  Layers,
  Minimize2,
  PencilLine,
  PictureInPicture2,
  PanelsTopLeft,
  RefreshCw,
  RotateCcw,
  Tag,
  Timer,
  Trash2,
  X,
} from "lucide-react";
import type { ProviderColors, SceneEffects } from "../scene";
import type { DashboardData, Session, AnthropicWebCredits } from "../types";
import {
  useModalFocusTrap,
  defaultFavoriteAccents,
  textScaleBounds,
  type QuickOverviewMode,
  useVisibleViewportHeight,
  appearanceModalSizeBounds,
  benchmarkModalSizeBounds,
  quickOverviewModalSizeBounds,
  normalizeModalSize,
  type ModalSize,
  type ModalSizeBounds,
} from "../app/preferences";
import { formatCompact, remainingLabel } from "../app/format";
import { resetCountdownParts, quickOverviewCards, type QuotaBucket } from "../app/analytics";
import { CLAUDE_USAGE_URL, QuotaNoticeCallout, SplitArc, glanceLeft, shortWindowLabel } from "./quota-cards";
import { fitQuotaPopout, useQuotaPopout } from "../hooks/use-quota-popout";
import { PieGlyph } from "./pie-glyph";
import { type BenchmarkSiteId, BENCHMARK_LINKS, BENCHMARK_SITES, benchmarkFaviconClass } from "./benchmark-launcher";
import { benchmarkSiteTitle, useBenchmarkStatus } from "../hooks/use-benchmark-status";

const sceneEffectOptions: {
  key: "starfield" | "parallax" | "twinkle" | "tesseract";
  label: string;
  detail: string;
}[] = [
  {
    key: "starfield",
    label: "Starfield",
    detail: "Generative star field behind the content on every view",
  },
  {
    key: "parallax",
    label: "Depth parallax",
    detail: "Stars at different distances drift at different rates",
  },
  {
    key: "twinkle",
    label: "Twinkle & tint",
    detail: "Star flicker with accent and aqua tinted highlights",
  },
  {
    key: "tesseract",
    label: "Tesseract core",
    detail:
      "Replace the telescope icon with a 4D hypercube that contorts as the scene rotates, and use it on the loading screen",
  },
];

const starDensityLabels = [
  "",
  "Minimal",
  "Sparse",
  "Balanced",
  "Dense",
  "Dark Sky",
  "Oh My!",
];

const unchangedDismissals = [
  "fine, leaving it as is then",
  "nothing then? cool",
  "maybe next time?",
  "later",
];

const changedDismissals = ["Gotcha!", "You Got It", "Done"];

const maxDismissals = ["Nice!!", "Oh, I see!", "Oh, its like that?"];

const minDismissals = ["Chillin", "ok then"];

function randomDismissal(options: string[]) {
  return options[Math.floor(Math.random() * options.length)];
}

function ColorControl({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {}
  };
  return (
    <label className="appearance-color-setting">
      <span>{label}</span>
      <div className="accent-control">
        <input
          aria-label={`${label} color`}
          type="color"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <code>{value.toUpperCase()}</code>
        <button
          type="button"
          className="accent-copy-button"
          onClick={() => void copy()}
          aria-label={
            copied
              ? `${label} color copied`
              : `Copy ${label.toLowerCase()} color`
          }
          title={copied ? "Copied" : "Copy color"}
        >
          {copied ? <Check /> : <Copy />}
        </button>
      </div>
    </label>
  );
}

function TextScaleSetting({
  label,
  detail,
  value,
  bounds,
  onChange,
}: {
  label: string;
  detail: string;
  value: number;
  bounds: { min: number; max: number };
  onChange: (value: number) => void;
}) {
  return (
    <div className="data-text-setting">
      <div>
        <b>{label}</b>
        <small>{detail}</small>
      </div>
      <div className="data-text-control">
        <button
          type="button"
          onClick={() => onChange(Math.max(bounds.min, value - 10))}
          disabled={value <= bounds.min}
          aria-label={`Decrease ${label.toLowerCase()}`}
        >
          −
        </button>
        <output aria-live="polite">{value}%</output>
        <button
          type="button"
          onClick={() => onChange(Math.min(bounds.max, value + 10))}
          disabled={value >= bounds.max}
          aria-label={`Increase ${label.toLowerCase()}`}
        >
          +
        </button>
      </div>
    </div>
  );
}

/** Space the backdrop keeps free around a window, so a drag cannot push it off screen. */
const modalViewportMargin = 40;

const modalKeyboardResizeStep = 32;

/** Corner grip for a modal. Drag or use the arrow keys to resize; double-click restores the
 * default size. Modals are centered unless `topAnchoredMargin` gives the vertical space a
 * top-anchored one keeps free. */
function ModalResizeHandle({
  dialogRef,
  bounds,
  onSizeChange,
  topAnchoredMargin,
}: {
  dialogRef: RefObject<HTMLDivElement | null>;
  bounds: ModalSizeBounds;
  onSizeChange?: (size: ModalSize | null) => void;
  topAnchoredMargin?: number;
}) {
  const start = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const resizeTo = (width: number, height: number) => {
    onSizeChange?.(
      normalizeModalSize(
        {
          width: Math.min(width, Math.max(bounds.minWidth, window.innerWidth - modalViewportMargin)),
          height: Math.min(height, Math.max(bounds.minHeight, window.innerHeight - (topAnchoredMargin ?? modalViewportMargin))),
        },
        bounds,
      ),
    );
  };
  return (
    <button
      type="button"
      className="modal-resize-handle"
      aria-label="Resize window. Use the arrow keys, or double-click to restore the default size."
      title="Drag to resize. Double-click to restore the default size."
      onPointerDown={(e) => {
        const rect = dialogRef.current?.getBoundingClientRect();
        if (!rect) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = { x: e.clientX, y: e.clientY, width: rect.width, height: rect.height };
      }}
      onPointerMove={(e) => {
        const from = start.current;
        if (!from) return;
        // A centered axis moves each edge half the growth: double the pointer travel keeps the
        // corner under the cursor.
        const heightScale = topAnchoredMargin === undefined ? 2 : 1;
        resizeTo(from.width + 2 * (e.clientX - from.x), from.height + heightScale * (e.clientY - from.y));
      }}
      onPointerUp={() => {
        start.current = null;
      }}
      onPointerCancel={() => {
        start.current = null;
      }}
      onDoubleClick={() => onSizeChange?.(null)}
      onKeyDown={(e) => {
        const rect = dialogRef.current?.getBoundingClientRect();
        if (!rect) return;
        const step = modalKeyboardResizeStep;
        const delta: Record<string, [number, number]> = {
          ArrowLeft: [-step, 0],
          ArrowRight: [step, 0],
          ArrowUp: [0, -step],
          ArrowDown: [0, step],
        };
        const change = delta[e.key];
        if (!change) return;
        e.preventDefault();
        resizeTo(rect.width + change[0], rect.height + change[1]);
      }}
    />
  );
}

export function AppearanceModal({
  accent,
  onChange,
  providerColors,
  onProviderColorsChange,
  favoriteAccents,
  onFavoriteAccentsChange,
  dataTextScale,
  onDataTextScaleChange,
  interfaceTextScale,
  onInterfaceTextScaleChange,
  sceneEffects,
  onSceneEffectsChange,
  reducedMotion,
  size = null,
  onSizeChange,
  onReset,
  onClose,
}: {
  accent: string;
  onChange: (value: string) => void;
  providerColors: ProviderColors;
  onProviderColorsChange: (value: ProviderColors) => void;
  favoriteAccents: string[];
  onFavoriteAccentsChange: (value: string[]) => void;
  dataTextScale: number;
  onDataTextScaleChange: (value: number) => void;
  interfaceTextScale: number;
  onInterfaceTextScaleChange: (value: number) => void;
  sceneEffects: SceneEffects;
  onSceneEffectsChange: (value: SceneEffects) => void;
  reducedMotion: boolean;
  /** Saved window size, or null for the automatic default. */
  size?: ModalSize | null;
  onSizeChange?: (size: ModalSize | null) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const [editingFavorites, setEditingFavorites] = useState(false);
  const [dismissal, setDismissal] = useState<string | null>(null);
  const closeTimer = useRef<number | null>(null);
  const initial = useRef({
    accent,
    providerColors: { ...providerColors },
    favoriteAccents: [...favoriteAccents],
    dataTextScale,
    interfaceTextScale,
    sceneEffects: { ...sceneEffects },
  });
  const starting = initial.current;
  const changeCount =
    Number(accent !== starting.accent) +
    Number(providerColors.anthropic !== starting.providerColors.anthropic) +
    Number(providerColors.openai !== starting.providerColors.openai) +
    Number(providerColors.warp !== starting.providerColors.warp) +
    Number(providerColors.antigravity !== starting.providerColors.antigravity) +
    Number(providerColors.google !== starting.providerColors.google) +
    Number(
      favoriteAccents.length !== starting.favoriteAccents.length ||
        favoriteAccents.some(
          (color, index) => color !== starting.favoriteAccents[index],
        ),
    ) +
    Number(dataTextScale !== starting.dataTextScale) +
    Number(interfaceTextScale !== starting.interfaceTextScale) +
    Object.keys(starting.sceneEffects).reduce(
      (count, key) =>
        count +
        Number(
          sceneEffects[key as keyof SceneEffects] !==
            starting.sceneEffects[key as keyof SceneEffects],
        ),
      0,
    );
  const revertChanges = () => {
    onChange(starting.accent);
    onProviderColorsChange({ ...starting.providerColors });
    onFavoriteAccentsChange([...starting.favoriteAccents]);
    onDataTextScaleChange(starting.dataTextScale);
    onInterfaceTextScaleChange(starting.interfaceTextScale);
    onSceneEffectsChange({ ...starting.sceneEffects });
    setEditingFavorites(false);
  };
  const replaceFavorite = (index: number) => {
    onFavoriteAccentsChange(
      favoriteAccents.map((color, colorIndex) =>
        colorIndex === index ? accent : color,
      ),
    );
    setEditingFavorites(false);
  };
  const dismiss = useCallback(() => {
    if (dismissal) return;
    const setToMax =
      (sceneEffects.speed !== starting.sceneEffects.speed &&
        sceneEffects.speed === 3) ||
      (sceneEffects.starDensity !== starting.sceneEffects.starDensity &&
        sceneEffects.starDensity === 6);
    const setToMin =
      (sceneEffects.speed !== starting.sceneEffects.speed &&
        sceneEffects.speed === 0.1) ||
      (sceneEffects.starDensity !== starting.sceneEffects.starDensity &&
        sceneEffects.starDensity === 1);
    const options = changeCount === 0
      ? unchangedDismissals
      : setToMax
        ? maxDismissals
        : setToMin
          ? minDismissals
          : changedDismissals;
    setDismissal(randomDismissal(options));
    closeTimer.current = window.setTimeout(onClose, 3050);
  }, [
    accent,
    changeCount,
    dataTextScale,
    interfaceTextScale,
    dismissal,
    favoriteAccents,
    onClose,
    providerColors,
    sceneEffects,
  ]);
  useEffect(
    () => () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    },
    [],
  );
  const dialogRef = useModalFocusTrap(dismiss);

  return (
    <div
      className={`modal-backdrop appearance-backdrop${dismissal ? " modal-backdrop--dismissing" : ""}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      <div
        ref={dialogRef}
        className={`modal appearance-modal${size ? " appearance-modal--sized" : ""}${dismissal ? " appearance-modal--dismissing" : ""}`}
        style={size ? { width: size.width, height: size.height } : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby="appearance-modal-title"
        tabIndex={-1}
      >
        <div className="appearance-content">
          <button
            className="modal-close"
            onClick={dismiss}
            aria-label="Close appearance settings"
          >
            <X />
          </button>
          <span className="overline">LOCAL APPEARANCE</span>
          <h2 id="appearance-modal-title">Appearance</h2>
          <p>
            Adjust visual signals and data readability. These preferences stay
            on this device.
          </p>
          <span className="appearance-label">Signal colors</span>
          <div className="appearance-color-grid">
            <ColorControl label="Accent" value={accent} onChange={onChange} />
            <ColorControl
              label="Anthropic"
              value={providerColors.anthropic}
              onChange={(value) =>
                onProviderColorsChange({ ...providerColors, anthropic: value })
              }
            />
            <ColorControl
              label="OpenAI"
              value={providerColors.openai}
              onChange={(value) =>
                onProviderColorsChange({ ...providerColors, openai: value })
              }
            />
            <ColorControl
              label="Warp"
              value={providerColors.warp}
              onChange={(value) =>
                onProviderColorsChange({ ...providerColors, warp: value })
              }
            />
            <ColorControl
              label="Antigravity"
              value={providerColors.antigravity}
              onChange={(value) =>
                onProviderColorsChange({ ...providerColors, antigravity: value })
              }
            />
            <ColorControl
              label="Google"
              value={providerColors.google}
              onChange={(value) =>
                onProviderColorsChange({ ...providerColors, google: value })
              }
            />
          </div>
          <p className="signal-color-note">
            Provider colors identify quota headroom across satellites, charts,
            and limit cards. Google marks Gemini run by agents other than
            Antigravity.
          </p>
          <div
            className={`accent-favorites${editingFavorites ? " editing" : ""}`}
            aria-label="Favorite accent colors"
          >
            {favoriteAccents.map((color, index) => (
              <button
                type="button"
                key={`${color}-${index}`}
                className={
                  accent.toLowerCase() === color.toLowerCase() ? "selected" : ""
                }
                style={{ backgroundColor: color }}
                aria-label={
                  editingFavorites
                    ? `Replace ${color} with ${accent}`
                    : `Use ${color} accent`
                }
                aria-pressed={
                  !editingFavorites &&
                  accent.toLowerCase() === color.toLowerCase()
                }
                onClick={() =>
                  editingFavorites ? replaceFavorite(index) : onChange(color)
                }
              >
                {editingFavorites ? <PencilLine /> : <Check />}
              </button>
            ))}
            <button
              type="button"
              className="accent-favorite-edit"
              onClick={() => setEditingFavorites((editing) => !editing)}
              aria-label={
                editingFavorites
                  ? "Finish editing favorite colors"
                  : "Edit favorite colors"
              }
              aria-pressed={editingFavorites}
              title={editingFavorites ? "Done editing" : "Edit favorites"}
            >
              <PencilLine />
            </button>
          </div>
          {editingFavorites && (
            <div className="accent-favorite-editor">
              <p>
                Pick a new color above, then choose the favorite chip to
                replace.
              </p>
              <button
                type="button"
                onClick={() => {
                  onFavoriteAccentsChange(defaultFavoriteAccents);
                  setEditingFavorites(false);
                }}
              >
                <RotateCcw /> Reset favorites
              </button>
            </div>
          )}
          <TextScaleSetting
            label="Data text size"
            detail="Tables and dense data rows across every view"
            value={dataTextScale}
            bounds={textScaleBounds.data}
            onChange={onDataTextScaleChange}
          />
          <TextScaleSetting
            label="Interface text size"
            detail="Labels, captions, headings, and controls; data text keeps its own size"
            value={interfaceTextScale}
            bounds={textScaleBounds.interface}
            onChange={onInterfaceTextScaleChange}
          />
          <div className="scene-effects">
            <span className="appearance-label">Observatory scene effects</span>
            {sceneEffectOptions.map((option) => {
              const systemSuppressed =
                option.key === "starfield" &&
                reducedMotion &&
                sceneEffects.starfield;
              return (
                <div className="effect-row" key={option.key}>
                  <div>
                    <b>{option.label}</b>
                    <small>{option.detail}</small>
                    {systemSuppressed && (
                      <small className="system-motion-note">
                        Off because Reduce Motion is enabled in system settings.
                      </small>
                    )}
                  </div>
                  <button
                    type="button"
                    role="switch"
                    className="effect-switch"
                    aria-checked={
                      systemSuppressed ? false : sceneEffects[option.key]
                    }
                    aria-label={option.label}
                    onClick={() =>
                      onSceneEffectsChange({
                        ...sceneEffects,
                        [option.key]: !sceneEffects[option.key],
                      })
                    }
                  />
                </div>
              );
            })}
            <div className="effect-row">
              <div>
                <b>Star density</b>
                <small>
                  Six fixed levels, from a visible floor to extreme depth
                </small>
              </div>
              <div className="speed-control density-control">
                <input
                  type="range"
                  min={1}
                  max={6}
                  step={1}
                  value={sceneEffects.starDensity}
                  disabled={!sceneEffects.starfield || reducedMotion}
                  aria-label="Star density"
                  aria-valuetext={starDensityLabels[sceneEffects.starDensity]}
                  onChange={(event) =>
                    onSceneEffectsChange({
                      ...sceneEffects,
                      starDensity: Number(event.target.value),
                    })
                  }
                />
                <output aria-live="polite">
                  {starDensityLabels[sceneEffects.starDensity]}
                </output>
              </div>
            </div>
            <div className="effect-row">
              <div>
                <b>Animation speed</b>
                <small>Rate of auto-rotation, orbits, and twinkle — 0 pauses</small>
              </div>
              <div className="speed-control">
                <input
                  type="range"
                  min={0}
                  max={3}
                  step={0.05}
                  value={sceneEffects.speed}
                  aria-label="Animation speed"
                  onChange={(event) =>
                    onSceneEffectsChange({
                      ...sceneEffects,
                      speed: Number(event.target.value),
                    })
                  }
                />
                <output aria-live="polite">
                  {sceneEffects.speed === 0
                    ? "Paused"
                    : `${sceneEffects.speed.toFixed(2)}x`}
                </output>
              </div>
            </div>
            <small>
              Motion effects pause automatically when your system prefers
              reduced motion.
            </small>
          </div>
          <div className="appearance-change-trail" aria-live="polite">
            <span>
              {changeCount === 0
                ? "No changes yet"
                : changeCount === 1
                  ? "1 change will apply when you close this"
                  : `${changeCount} changes will apply when you close this`}
            </span>
            {changeCount > 0 && (
              <button type="button" onClick={revertChanges}>
                Revert changes
              </button>
            )}
          </div>
          <button
            type="button"
            className="reset-appearance"
            onClick={() => {
              onReset();
              setEditingFavorites(false);
            }}
          >
            <RotateCcw /> Reset all appearance settings
          </button>
        </div>
        <ModalResizeHandle dialogRef={dialogRef} bounds={appearanceModalSizeBounds} onSizeChange={onSizeChange} />
      </div>
      {dismissal && (
        <div
          className={`appearance-dismissal${maxDismissals.includes(dismissal) ? " appearance-dismissal--max" : ""}`}
          role="status"
        >
          <h2>{dismissal}</h2>
        </div>
      )}
    </div>
  );
}

export function AnnotationModal({
  session,
  onClose,
  onSaved,
}: {
  session: Session;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [note, setNote] = useState(session.annotation.note);
  const [tags, setTags] = useState(session.annotation.tags.join(", "));
  const [saving, setSaving] = useState(false);
  const dirty =
    note !== session.annotation.note ||
    tags !== session.annotation.tags.join(", ");
  const requestClose = useCallback(() => {
    if (
      !dirty ||
      window.confirm("Discard your unsaved annotation changes?")
    ) {
      onClose();
    }
  }, [dirty, onClose]);
  const dialogRef = useModalFocusTrap(requestClose);
  const [error, setError] = useState<string | null>(null);
  // A failed save keeps the editor open with the draft intact, so the user can retry.
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/sessions/${encodeURIComponent(session.sessionId)}/annotations`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            note,
            tags: tags
              .split(",")
              .map((t) => t.trim())
              .filter(Boolean),
          }),
        },
      );
      if (!response.ok) throw new Error(`Server returned ${response.status}`);
    } catch (reason) {
      const detail = reason instanceof Error ? reason.message : String(reason);
      setError(`The annotation was not saved (${detail}). Your draft is kept; try again.`);
      setSaving(false);
      return;
    }
    setSaving(false);
    onSaved();
    onClose();
  };
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        ref={dialogRef}
        className="modal annotation-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="annotation-modal-title"
        tabIndex={-1}
      >
        <button
          type="button"
          className="modal-close"
          onClick={requestClose}
          aria-label="Close annotation editor"
        >
          <X />
        </button>
        <span className="overline">LOCAL ANNOTATION</span>
        <h2 id="annotation-modal-title">Mark this session</h2>
        <p>
          {session.modelsUsed.join(", ")} · {formatCompact(session.totalTokens)}{" "}
          tokens
        </p>
        <label>
          Tags
          <input
            autoFocus
            data-autofocus
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            placeholder="feature, research, client-work"
          />
          <small>
            Comma separated. Manual tags remain distinct from derived path tags.
          </small>
        </label>
        <label>
          Notes
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What was this session about?"
            rows={5}
          />
        </label>
        {error && <p className="web-import-error" role="alert">{error}</p>}
        <button className="primary-button" onClick={save} disabled={saving}>
          {saving ? <RefreshCw className="spin" /> : <Check />}{" "}
          {error ? "Retry save" : "Save annotation"}
        </button>
      </div>
    </div>
  );
}

function numField(value: number | null | undefined): string {
  return value === null || value === undefined ? "" : String(value);
}

function dateField(ms: number | null | undefined): string {
  return ms === null || ms === undefined ? "" : new Date(ms).toISOString().slice(0, 10);
}


/** Compact form for the user-imported Claude Web credit snapshot. Prefills from
 * the current observation, submits to AIUO's localhost proxy (never to Claude
 * directly, never with cookies), and refreshes on success. A failed submit
 * keeps the entered values and shows an inline error. */
export function AnthropicWebImportModal({
  credits,
  onClose,
  onSaved,
}: {
  credits: AnthropicWebCredits | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const tranche = credits?.promotionalTranches?.[0] ?? null;
  const [currentBalance, setCurrentBalance] = useState(numField(credits?.currentBalance));
  const [promoRemaining, setPromoRemaining] = useState(numField(tranche?.remainingAmount));
  const [promoGranted, setPromoGranted] = useState(
    numField(tranche?.grantedAmount ?? credits?.campaign?.amount),
  );
  const [promoExpiresAt, setPromoExpiresAt] = useState(
    tranche?.expiresOn ?? credits?.campaign?.expiresOn ?? credits?.nextExpiresOn ?? "",
  );
  const [capturedAt, setCapturedAt] = useState(
    dateField(credits?.capturedAt) || new Date().toISOString().slice(0, 10),
  );
  const [campaignId, setCampaignId] = useState(credits?.campaign?.id ?? "fable_transition");
  const [campaignGranted, setCampaignGranted] = useState(credits?.campaign?.granted ?? false);
  const [autoReloadEnabled, setAutoReloadEnabled] = useState(credits?.autoReloadEnabled ?? false);
  const [purchasedThisMonth, setPurchasedThisMonth] = useState(
    numField(credits?.purchases?.purchasedThisMonthAmount),
  );
  const [monthlyCap, setMonthlyCap] = useState(numField(credits?.purchases?.monthlyCapAmount));
  const [purchasesResetAt, setPurchasesResetAt] = useState(dateField(credits?.purchases?.resetsAt));
  const [maxDiscount, setMaxDiscount] = useState(numField(credits?.purchases?.maxDiscountPercent));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useModalFocusTrap(onClose);

  const submit = async () => {
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/quotas/anthropic-web-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          capturedAt: capturedAt || undefined,
          currency: "USD",
          currentBalance: currentBalance,
          promoRemaining,
          promoGranted,
          promoExpiresAt,
          campaignId: campaignId.trim() || null,
          campaignGranted,
          autoReloadEnabled,
          purchasedThisMonthAmount: purchasedThisMonth,
          monthlyCapAmount: monthlyCap,
          purchasesResetAt,
          maxDiscountPercent: maxDiscount,
        }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(payload?.error ?? `Import failed (${response.status})`);
      }
      onSaved();
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="modal web-import-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="web-import-title"
        tabIndex={-1}
      >
        <button type="button" className="modal-close" onClick={onClose} aria-label="Close credit import">
          <X />
        </button>
        <span className="overline">CLAUDE WEB IMPORT</span>
        <h2 id="web-import-title">Update Claude Web snapshot</h2>
        <p>
          Claude Code&apos;s login can&apos;t read prepaid balances. Copy the values from
          Claude Settings → Usage. Nothing here touches your browser session.
        </p>
        <a
          className="secondary-button web-import-open"
          href={CLAUDE_USAGE_URL}
          target="_blank"
          rel="noreferrer"
        >
          <ExternalLink /> Open Claude Usage
        </a>
        <div className="web-import-grid">
          <label>
            Current balance
            <input
              autoFocus
              data-autofocus
              type="number"
              step="0.01"
              min="0"
              value={currentBalance}
              onChange={(e) => setCurrentBalance(e.target.value)}
              placeholder="84.97"
            />
          </label>
          <label>
            Fable remaining
            <input
              type="number"
              step="0.01"
              min="0"
              value={promoRemaining}
              onChange={(e) => setPromoRemaining(e.target.value)}
              placeholder="84.96"
            />
          </label>
          <label>
            Original Fable grant
            <input
              type="number"
              step="0.01"
              min="0"
              value={promoGranted}
              onChange={(e) => setPromoGranted(e.target.value)}
              placeholder="100.00"
            />
          </label>
          <label>
            Fable expiry
            <input
              type="date"
              value={promoExpiresAt}
              onChange={(e) => setPromoExpiresAt(e.target.value)}
            />
          </label>
        </div>
        <details className="web-import-more">
          <summary>More details</summary>
          <div className="web-import-grid">
            <label>
              Observed on
              <input type="date" value={capturedAt} onChange={(e) => setCapturedAt(e.target.value)} />
            </label>
            <label>
              Campaign
              <input value={campaignId} onChange={(e) => setCampaignId(e.target.value)} />
            </label>
            <label>
              Purchased this month
              <input
                type="number"
                step="0.01"
                min="0"
                value={purchasedThisMonth}
                onChange={(e) => setPurchasedThisMonth(e.target.value)}
              />
            </label>
            <label>
              Monthly purchase cap
              <input
                type="number"
                step="0.01"
                min="0"
                value={monthlyCap}
                onChange={(e) => setMonthlyCap(e.target.value)}
              />
            </label>
            <label>
              Purchase cap resets
              <input
                type="date"
                value={purchasesResetAt}
                onChange={(e) => setPurchasesResetAt(e.target.value)}
              />
            </label>
            <label>
              Max bundle discount %
              <input
                type="number"
                step="1"
                min="0"
                value={maxDiscount}
                onChange={(e) => setMaxDiscount(e.target.value)}
              />
            </label>
          </div>
          <div className="web-import-toggles">
            <label className="web-import-check">
              <input
                type="checkbox"
                checked={campaignGranted}
                onChange={(e) => setCampaignGranted(e.target.checked)}
              />
              Campaign granted
            </label>
            <label className="web-import-check">
              <input
                type="checkbox"
                checked={autoReloadEnabled}
                onChange={(e) => setAutoReloadEnabled(e.target.checked)}
              />
              Auto-reload on
            </label>
          </div>
        </details>
        {error && <p className="web-import-error" role="alert">{error}</p>}
        <button className="primary-button" onClick={submit} disabled={saving}>
          {saving ? <RefreshCw className="spin" /> : <Check />} Save snapshot
        </button>
      </div>
    </div>
  );
}

export function benchmarkLoadedAtLabel(loadedAt: number | null, siteLabel: string) {
  if (loadedAt === null) return `Loading ${siteLabel}...`;
  return `Loaded ${new Date(loadedAt).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })}`;
}

export function BenchmarkModal({
  onClose,
  initialSiteId,
  open = true,
  size = null,
  onSizeChange,
}: {
  onClose: () => void;
  initialSiteId?: BenchmarkSiteId;
  open?: boolean;
  /** Saved window size, or null for the automatic default. */
  size?: ModalSize | null;
  onSizeChange?: (size: ModalSize | null) => void;
}) {
  const dialogRef = useModalFocusTrap(onClose, open);
  const [siteId, setSiteId] = useState<BenchmarkSiteId>(initialSiteId ?? BENCHMARK_SITES[0].id);
  const siteStatus = useBenchmarkStatus();
  const [visitedSites, setVisitedSites] = useState<Set<BenchmarkSiteId>>(
    () => new Set([initialSiteId ?? BENCHMARK_SITES[0].id]),
  );
  const [loadedAt, setLoadedAt] = useState<Partial<Record<BenchmarkSiteId, number>>>({});
  const [refreshVersions, setRefreshVersions] = useState<Record<BenchmarkSiteId, number>>({
    slopalytics: 0,
    aicharts: 0,
  });
  useEffect(() => {
    if (!initialSiteId) return;
    setSiteId(initialSiteId);
    setVisitedSites((current) => {
      if (current.has(initialSiteId)) return current;
      const next = new Set(current);
      next.add(initialSiteId);
      return next;
    });
  }, [initialSiteId]);
  const site = BENCHMARK_SITES.find((entry) => entry.id === siteId) ?? BENCHMARK_SITES[0];
  const activeLoadedAt = loadedAt[site.id] ?? null;
  const chooseSite = (nextSiteId: BenchmarkSiteId) => {
    setSiteId(nextSiteId);
    setVisitedSites((current) => {
      if (current.has(nextSiteId)) return current;
      const next = new Set(current);
      next.add(nextSiteId);
      return next;
    });
  };
  const hardRefresh = () => {
    setLoadedAt((current) => ({ ...current, [site.id]: undefined }));
    setRefreshVersions((current) => ({
      ...current,
      [site.id]: current[site.id] + 1,
    }));
  };
  return createPortal(
    <div
      className={`modal-backdrop benchmark-backdrop${open ? "" : " benchmark-backdrop--closed"}`}
      aria-hidden={!open || undefined}
      onMouseDown={(e) => {
        if (open && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className={`modal benchmark-modal${size ? " benchmark-modal--sized" : ""}`}
        style={size ? { width: size.width, height: size.height } : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby="benchmark-title"
        tabIndex={-1}
      >
        <button type="button" className="modal-close" onClick={onClose} aria-label="Close benchmark comparison">
          <X />
        </button>
        <span className="overline">EXTERNAL BENCHMARKS</span>
        <h2 id="benchmark-title">Compare cost and efficiency</h2>
        <div className="benchmark-tabs">
          <div className="benchmark-tabs__list" role="tablist" aria-label="Embedded benchmarks">
            {BENCHMARK_SITES.map((entry) => {
              const unreachable = siteStatus[entry.id]?.state === "unreachable";
              return (
                <button
                  key={entry.id}
                  type="button"
                  role="tab"
                  aria-selected={entry.id === siteId}
                  className={entry.id === siteId ? "active" : ""}
                  onClick={() => chooseSite(entry.id)}
                  title={unreachable ? benchmarkSiteTitle(entry.label, siteStatus[entry.id]) : undefined}
                >
                  <img className={benchmarkFaviconClass(entry.id, unreachable)} src={entry.favicon} alt="" loading="lazy" />
                  {entry.label}
                </button>
              );
            })}
          </div>
          {BENCHMARK_LINKS.map((entry) => (
            <a
              key={entry.id}
              className="benchmark-tabs__link"
              href={entry.url}
              target="_blank"
              rel="noreferrer"
              title={`${entry.description} Opens in a new tab: the site does not allow embedding.`}
            >
              <img className={`benchmark-favicon benchmark-favicon--${entry.id}`} src={entry.favicon} alt="" loading="lazy" />
              {entry.label}
              <ExternalLink aria-hidden="true" />
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          ))}
        </div>
        <div className="benchmark-toolbar">
          <p>{site.description}</p>
          <div className="benchmark-toolbar__actions">
            <time
              className="benchmark-loaded-at"
              dateTime={activeLoadedAt === null ? undefined : new Date(activeLoadedAt).toISOString()}
              aria-live="polite"
            >
              {benchmarkLoadedAtLabel(activeLoadedAt, site.label)}
            </time>
            <button
              type="button"
              className="secondary-button benchmark-hard-refresh"
              onClick={hardRefresh}
              aria-label={`Hard refresh ${site.label}`}
              title={`Reload ${site.label} and reset its current selections`}
            >
              <RefreshCw /> Hard refresh
            </button>
            <a className="secondary-button" href={site.url} target="_blank" rel="noreferrer">
              <ExternalLink /> Open in new tab
            </a>
          </div>
        </div>
        <div className="benchmark-frame">
          {BENCHMARK_SITES.map((entry) =>
            visitedSites.has(entry.id) ? (
              <iframe
                key={`${entry.id}-${refreshVersions[entry.id]}`}
                className={entry.id === site.id ? "is-active" : ""}
                src={entry.url}
                title={entry.label}
                loading="lazy"
                onLoad={() => setLoadedAt((current) => ({ ...current, [entry.id]: Date.now() }))}
              />
            ) : null,
          )}
        </div>
        <ModalResizeHandle dialogRef={dialogRef} bounds={benchmarkModalSizeBounds} onSizeChange={onSizeChange} />
      </div>
    </div>,
    document.body,
  );
}

function QuickWindow({ bucket, now, showSeconds }: {
  bucket: QuotaBucket;
  now: number;
  showSeconds: boolean;
}) {
  const left = glanceLeft(bucket);
  const headroom = quickHeadroomState(left);
  const reset = left !== null && bucket.resetAt !== null
    ? resetCountdownParts(bucket.resetAt, now, showSeconds)
    : null;
  return (
    <div className={`quick-overview__row ${bucket.state}`}>
      <b>
        {headroom && left !== null && (
          <PieGlyph share={left / 100} className={`quick-overview__headroom-dot ${headroom.tone}`} label={headroom.label} />
        )}
        {bucket.windowLabel}
      </b>
      <strong>{left === null ? bucket.state : `${remainingLabel(left)} left`}</strong>
      {reset && (
        <small className="quick-overview__reset">
          <span>{bucket.resetVerb} in <b>{reset.countdown}</b></span>
          <span>{reset.stamp}</span>
        </small>
      )}
    </div>
  );
}

/** The gauge already contains the balance and window label. The line below
 * each half gives its reset, with the full reading available on hover. */
function DenseWindow({ bucket, now, gauge }: {
  bucket: QuotaBucket;
  now: number;
  gauge: boolean;
}) {
  const left = glanceLeft(bucket);
  const reset = left !== null && bucket.resetAt !== null
    ? resetCountdownParts(bucket.resetAt, now, false) : null;
  const status = bucket.state === "unavailable" ? "n/a" : bucket.state;
  const value = left === null ? "—" : remainingLabel(left);
  const label = [
    bucket.windowLabel,
    left === null ? bucket.state : value + " left",
    reset && `${bucket.resetVerb} in ${reset.countdown} · ${reset.stamp}`,
    !bucket.historyWindow && bucket.detail,
  ].filter(Boolean).join(" · ");
  return (
    <div className="quick-balance" title={label} data-tone={quickHeadroomState(left)?.tone}>
      <span className="sr-only">{label}</span>
      {!gauge && <><span aria-hidden>{shortWindowLabel(bucket)}</span><strong aria-hidden>{value}</strong></>}
      <span aria-hidden>{left === null ? status : reset?.countdown.split(" ").slice(0, 2).join("")}</span>
    </div>
  );
}

function quickHeadroomState(left: number | null) {
  if (left === null) return null;
  if (left > 50) return { tone: "go", label: "Plenty remaining" } as const;
  if (left > 20) return { tone: "coast", label: "Use with care" } as const;
  return { tone: "low", label: "Very low remaining" } as const;
}

/** The backdrop's top and bottom padding (.quick-overview-backdrop). */
const quickOverviewVerticalMargin = 92;

const densePopout = { minWidth: 320, column: 124, gutters: 12, gauges: 172, grid: 128 };
const regularPopout = { minWidth: 360, column: 168, gutters: 16, gauges: 400, grid: 300 };

export function QuickOverviewModal({
  quotas,
  popoutRef,
  dockBlocked = false,
  dense = false,
  onDenseChange,
  mode,
  onModeChange,
  showSeconds = false,
  onShowSecondsChange,
  refreshing = false,
  onRefresh,
  size = null,
  onSizeChange,
  onClose,
}: {
  quotas: DashboardData["quotas"];
  popoutRef?: RefObject<Window | null>;
  dockBlocked?: boolean;
  dense?: boolean;
  onDenseChange?: (dense: boolean) => void;
  mode: QuickOverviewMode;
  onModeChange: (mode: QuickOverviewMode) => void;
  showSeconds?: boolean;
  onShowSecondsChange?: (show: boolean) => void;
  refreshing?: boolean;
  onRefresh?: () => void;
  /** Saved window size, or null for the automatic default. */
  size?: ModalSize | null;
  onSizeChange?: (size: ModalSize | null) => void;
  onClose: () => void;
}) {
  const [modelsOpen, setModelsOpen] = useState(false);
  const [denseSize, setDenseSize] = useState<ModalSize | null>(null);
  const { child, pending, error, canPin, open, dock } = useQuotaPopout(onClose);
  useImperativeHandle<Window | null, Window | null>(popoutRef, () => child, [child]);
  const dialogRef = useModalFocusTrap(onClose, !child);
  const visibleViewportHeight = useVisibleViewportHeight();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const host = child ?? window;
    const interval = host.setInterval(() => setNow(Date.now()), 1000);
    return () => host.clearInterval(interval);
  }, [child]);
  const cards = quickOverviewCards(quotas).map(card => ({
    ...card,
    windows: card.buckets.filter(bucket => bucket.historyWindow || card.provider === "warp"),
    models: card.buckets.filter(bucket => !bucket.historyWindow && card.provider !== "warp"),
  }));
  const windowRow = (bucket: QuotaBucket) => (
    <QuickWindow key={bucket.id} bucket={bucket} now={now} showSeconds={!dense && showSeconds} />
  );
  const modelCount = cards.reduce((sum, card) => sum + card.models.length, 0);
  const showingModels = dense && modelsOpen && modelCount > 0;
  // Aim for one row with a little more than the CSS minimum per card (108/144px).
  // Browser chrome and text scaling can change the usable space, so the body can scroll.
  const popoutSize = (compact: boolean, layout: QuickOverviewMode) => {
    const target = compact ? densePopout : regularPopout;
    return {
      width: Math.max(target.minWidth, cards.length * target.column + target.gutters),
      height: target[layout],
    };
  };
  const changeMode = (layout: QuickOverviewMode) => {
    setModelsOpen(false);
    if (dense && child && layout !== mode) fitQuotaPopout(child, popoutSize(true, layout));
    onModeChange(layout);
  };
  const toggleDense = () => {
    onDenseChange?.(!dense);
    setModelsOpen(false);
    if (child) fitQuotaPopout(child, popoutSize(!dense, mode));
  };
  const controls = (
    <>
      <div className="quick-overview__actions">
        <button
          type="button"
          className="accent-icon-button"
          onClick={() => onRefresh?.()}
          disabled={refreshing}
          aria-label="Refresh" title="Refresh quota and usage data"
        >
          <RefreshCw className={refreshing ? "spin" : ""} />
          {!dense && (refreshing ? "Refreshing" : "Refresh")}
        </button>
        {!dense && <button
          type="button"
          className="accent-icon-button"
          aria-pressed={showSeconds}
          onClick={() => onShowSecondsChange?.(!showSeconds)}
        >
          <Timer /> Show seconds
        </button>}
      </div>
      <div
        className="quick-overview__mode"
        role="group"
        aria-label="Overview layout"
      >
        <button
          type="button"
          className="accent-icon-button"
          aria-label="Gauges" title="Gauges"
          aria-pressed={mode === "gauges"}
          onClick={() => changeMode("gauges")}
        >
          <Gauge />{!dense && " Gauges"}
        </button>
        <button
          type="button"
          className="accent-icon-button"
          aria-label="Grid" title="Grid"
          aria-pressed={mode === "grid"}
          onClick={() => changeMode("grid")}
        >
          <LayoutGrid />{!dense && " Grid"}
        </button>
      </div>
    </>
  );
  const dialogSize = dense ? denseSize : size;
  const blocked = Boolean(child && dockBlocked);
  const detachLabel = child ? "Dock" : canPin ? "Pin on top" : "Pop out";
  const dockReason = blocked ? "Close the dashboard dialog before docking" : undefined;
  const panel = (
    <div
      ref={dialogRef}
      className={`${child ? "quick-overview-window" : "modal"} quick-overview-modal quick-overview-modal--${mode}${!child && dialogSize ? " quick-overview-modal--sized" : ""}`}
      data-dense={dense || undefined}
      style={child ? undefined : dialogSize ?? (dense ? { width: popoutSize(true, mode).width } : undefined)}
      role={child ? "main" : "dialog"}
      aria-modal={child ? undefined : true}
      aria-label="Quick quota overview"
      tabIndex={-1}
    >
      <div className="quick-overview__title">
        <h2>{dense ? "Quota" : "Quick quota overview"}</h2>
        {dense && child && (
          <button type="button" className="accent-icon-button quick-overview__fit"
            title="Fit window to compact layout" onClick={() => fitQuotaPopout(child, popoutSize(true, mode))}>
            Fit
          </button>
        )}
        {dense && controls}
        {dense && modelCount > 0 && (
          <button type="button" className="accent-icon-button" aria-pressed={showingModels}
            aria-label="Model limits" title="Model limits" onClick={() => setModelsOpen(!modelsOpen)}>
            <Layers /> {modelCount}
          </button>
        )}
        <button type="button" className="accent-icon-button quick-overview__density"
          aria-label="Dense" title="Dense layout" aria-pressed={dense} onClick={toggleDense}>
          <Minimize2 /><span>Dense</span>
        </button>
        <button
          type="button"
          className="accent-icon-button quick-overview__detach"
          aria-label={detachLabel}
          aria-description={dockReason}
          disabled={pending || blocked}
          title={dockReason ?? (child ? "Return to dashboard" : canPin ? "Pop out in an always-on-top window" : "Open in a separate window")}
          onClick={() => {
            if (child) return dock();
            void open(popoutSize(dense, mode), dense);
          }}
        >
          {child ? <PanelsTopLeft /> : canPin ? <PictureInPicture2 /> : <ExternalLink />}
          {!dense && <span>{detachLabel}</span>}
        </button>
        <button type="button" className="modal-close" onClick={onClose} aria-label="Close quick overview">
          <X />
        </button>
      </div>
      {error && <div className="quick-overview__error" role="alert">{error}</div>}
      <div className="quick-overview__body" key={showingModels ? "models" : "providers"}>
        {cards.length === 0 ? (
          <p className="quick-overview__empty">No provider quota windows are currently reported.</p>
        ) : !showingModels && (
          <div className="quick-overview__providers">
            {cards.map((card) => (
              <section className={`quick-overview__provider ${card.provider} ${card.state}`} key={card.provider}>
                <header>
                  <span title={dense ? card.providerLabel : undefined}>{card.providerLabel}</span>
                  {card.notice && <QuotaNoticeCallout notice={card.notice} compact />}
                  {(!dense || card.state !== "ok") && (
                    <i title={card.stateLabel} aria-label={card.stateLabel}>
                      {dense && !card.notice && card.state === "stale" && <Clock3 />}
                      {dense ? card.stateLabel.replace(/^stale · /, "") : card.stateLabel}
                    </i>
                  )}
                </header>
                {mode === "gauges" && <SplitArc card={card} compact={dense} />}
                {dense ? (
                  <div className="quick-balances">
                    {card.windows.filter(bucket => bucket.state !== "suspended").map(bucket => (
                      <DenseWindow key={bucket.id} bucket={bucket} now={now} gauge={mode === "gauges"} />
                    ))}
                  </div>
                ) : card.windows.map(windowRow)}
                {!dense && card.provider === "warp" && card.windows[0] && glanceLeft(card.windows[0]) !== null && (
                  <small className="quick-overview__requests">{card.windows[0].detail}</small>
                )}
              </section>
            ))}
          </div>
        )}
        {(!dense || showingModels) && cards.map(card => card.models.length > 0 && (
          <section key={card.provider} className={`quick-overview__models ${card.provider}`}>
            <h3>{card.providerLabel} model limits
              {showingModels && card.state !== "ok" && <small>{card.stateLabel}</small>}
            </h3>
            {showingModels && card.notice && <QuotaNoticeCallout notice={card.notice} />}
            <div>{card.models.map(windowRow)}</div>
          </section>
        ))}
      </div>
      {!dense && <div className="quick-overview__footer">{controls}</div>}
      {!child && (
        <ModalResizeHandle
          dialogRef={dialogRef}
          bounds={dense ? { minWidth: 288, minHeight: 112, max: 4000 } : quickOverviewModalSizeBounds}
          onSizeChange={dense ? setDenseSize : onSizeChange}
          topAnchoredMargin={quickOverviewVerticalMargin}
        />
      )}
    </div>
  );
  if (child) return createPortal(panel, child.document.body);
  return (
    <div
      className="modal-backdrop quick-overview-backdrop"
      style={visibleViewportHeight === null ? undefined : {
        "--quick-overview-visible-height": `${visibleViewportHeight}px`,
      } as CSSProperties}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {panel}
    </div>
  );
}

export function RulesModal({
  data,
  onClose,
  onSaved,
}: {
  data: DashboardData;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [tag, setTag] = useState("");
  const [pattern, setPattern] = useState("");
  const [kind, setKind] = useState<"glob" | "regex">("glob");
  const add = async () => {
    if (!tag || !pattern) return;
    await fetch("/api/rules", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tag, pattern, kind }),
    });
    setTag("");
    setPattern("");
    onSaved();
  };
  const remove = async (id: number) => {
    await fetch(`/api/rules/${id}`, { method: "DELETE" });
    onSaved();
  };
  const dialogRef = useModalFocusTrap(onClose);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="modal rules-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rules-modal-title"
        tabIndex={-1}
      >
        <button
          type="button"
          className="modal-close"
          onClick={onClose}
          aria-label="Close path rules"
        >
          <X />
        </button>
        <span className="overline">DERIVED METADATA</span>
        <h2 id="rules-modal-title">Working-directory rules</h2>
        <p>
          Rules are re-evaluated over indexed paths. Only path strings are
          stored; transcript content is never copied.
        </p>
        <div className="rules-list">
          {data.rules.map((rule) => (
            <div key={rule.id}>
              <Tag />
              <span>
                <b>{rule.tag}</b>
                <small>
                  {rule.kind} · {rule.pattern}
                </small>
              </span>
              <button
                onClick={() => remove(rule.id)}
                aria-label={`Delete ${rule.tag}`}
              >
                <Trash2 />
              </button>
            </div>
          ))}
        </div>
        <div className="rule-form">
          <input
            value={tag}
            onChange={(e) => setTag(e.target.value)}
            placeholder="Tag name"
          />
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as "glob" | "regex")}
          >
            <option value="glob">Glob</option>
            <option value="regex">Regex</option>
          </select>
          <input
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            placeholder="**/project-worktree*"
          />
          <button className="primary-button" onClick={add}>
            <Tag /> Add rule
          </button>
        </div>
      </div>
    </div>
  );
}
