// Intent line — the desktop face of the gesture-inference loop.
//
// The reduced fallback of the in-headset panel: the system's current
// inference (or question), its confidence, and the answers as buttons.
// Renders nothing while the engine is idle so the scene stays clean.

import {
  useIntentStore,
  acceptGeneralization,
  dismissInference,
  chooseReading,
} from "../../state/intent-engine";

function IntentLine() {
  const intent = useIntentStore();

  if (intent.status === "idle") return null;

  const confidence =
    intent.confidence != null && intent.status !== "inferring"
      ? Math.round(intent.confidence * 100)
      : null;

  return (
    <div className="intent-line" role="status">
      <div className="intent-line-text">
        {intent.status === "inferring" ? (
          <span className="intent-line-thinking">… reading that gesture</span>
        ) : (
          intent.say
        )}
        {confidence != null && (
          <span
            className={`intent-line-confidence ${
              confidence >= 70 ? "high" : "low"
            }`}
            title="The system's confidence in its own reading"
          >
            {confidence}%
          </span>
        )}
      </div>

      {intent.status === "proposed" &&
        intent.generalization?.ids?.length > 0 && (
          <div className="intent-line-actions">
            <button
              type="button"
              className="intent-line-accept"
              onClick={() => acceptGeneralization()}
            >
              Carry it on
            </button>
            <button type="button" onClick={() => dismissInference()}>
              Just these
            </button>
          </div>
        )}

      {intent.status === "asking" && intent.readings && (
        <div className="intent-line-actions">
          {intent.readings.map((r, i) => (
            <button
              key={r.key}
              type="button"
              className="intent-line-reading"
              style={{ borderColor: r.color, color: r.color }}
              onClick={() => chooseReading(i)}
            >
              {r.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default IntentLine;
