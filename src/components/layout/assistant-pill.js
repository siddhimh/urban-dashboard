// Assistant pill — the ONLY assistant chrome on page two.
//
// A compact floating pill: undo back-arrow, mic, input, send, and
// three suggestions that rotate contextually after every action. No
// side panel, no scrolling menu of canned commands — a menu of eight
// things convinces users those eight things are all it does.
//
// The interpreted command is echoed AS EDITABLE TEXT while it applies
// (a misheard word can be caught before it lands), the assistant's
// one-sentence reply appears as a transient line above the pill, and
// voice runs the identical pipeline with the reply spoken back.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { askAssistant, getSuggestions } from "../../state/assistant";
import {
  undo,
  redo,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  useOpsStore,
} from "../../state/ops-engine";

const ICON_STROKE = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.8,
  strokeLinecap: "round",
  strokeLinejoin: "round",
};

const Icon = {
  mic: (
    <svg viewBox="0 0 24 24" width="17" height="17" {...ICON_STROKE}>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </svg>
  ),
  send: (
    <svg viewBox="0 0 24 24" width="16" height="16" {...ICON_STROKE} strokeWidth={2}>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  ),
  undo: (
    <svg viewBox="0 0 24 24" width="16" height="16" {...ICON_STROKE} strokeWidth={2}>
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h10a6 6 0 0 1 0 12h-3" />
    </svg>
  ),
  redo: (
    <svg viewBox="0 0 24 24" width="16" height="16" {...ICON_STROKE} strokeWidth={2}>
      <path d="M15 14l5-5-5-5" />
      <path d="M20 9H10a6 6 0 0 0 0 12h3" />
    </svg>
  ),
};

function getRecognition() {
  const Ctor =
    typeof window !== "undefined"
      ? window.SpeechRecognition || window.webkitSpeechRecognition
      : null;
  if (!Ctor) return null;
  const rec = new Ctor();
  rec.lang = "en-US";
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  return rec;
}

function speak(text) {
  try {
    if (!window.speechSynthesis || !text) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 1.05;
    window.speechSynthesis.speak(u);
  } catch {
    // Speech output is a nicety — never let it break the pill.
  }
}

function AssistantPill() {
  const ops = useOpsStore();
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [say, setSay] = useState("");
  const recRef = useRef(null);
  const sayTimer = useRef(null);
  const inputRef = useRef(null);
  const voiceSupported =
    typeof window !== "undefined" &&
    !!(window.SpeechRecognition || window.webkitSpeechRecognition);

  // Suggestions recompute after every applied envelope / question.
  const suggestions = useMemo(
    () => getSuggestions(),
    [ops.stack.length, ops.question, ops.highlights, ops.ghosts]
  );

  const showSay = useCallback((text) => {
    if (!text) return;
    setSay(text);
    clearTimeout(sayTimer.current);
    sayTimer.current = setTimeout(() => setSay(""), 8000);
  }, []);

  // A pending question stays visible until answered.
  useEffect(() => {
    if (ops.question?.text) {
      clearTimeout(sayTimer.current);
      setSay(ops.question.text);
    }
  }, [ops.question]);

  useEffect(() => () => clearTimeout(sayTimer.current), []);

  const send = useCallback(
    async (text, viaVoice = false) => {
      const trimmed = String(text ?? "").trim();
      if (!trimmed || busy) return;
      // Echo the interpreted command as editable text while it
      // applies — edit + resend catches a misheard word.
      setInput(trimmed);
      setBusy(true);
      try {
        const { say: reply } = await askAssistant(trimmed);
        showSay(reply);
        if (viaVoice) speak(reply);
        setInput("");
      } catch (err) {
        showSay("Something went wrong — try again.");
        console.warn("assistant failed", err);
      } finally {
        setBusy(false);
      }
    },
    [busy, showSay]
  );

  const toggleListening = useCallback(() => {
    if (listening) {
      recRef.current?.stop();
      setListening(false);
      return;
    }
    const rec = getRecognition();
    if (!rec) return;
    recRef.current = rec;
    rec.onresult = (e) => {
      const transcript = e.results?.[0]?.[0]?.transcript;
      setListening(false);
      if (transcript) send(transcript, true);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    setListening(true);
    try {
      rec.start();
    } catch {
      setListening(false);
    }
  }, [listening, send]);

  useEffect(() => () => recRef.current?.stop(), []);

  const handleUndo = useCallback(() => {
    const label = undoLabel();
    if (undo()) showSay(label ? `Undid “${label}”.` : "Undone.");
  }, [showSay]);

  const handleRedo = useCallback(() => {
    const label = redoLabel();
    if (redo()) showSay(label ? `Redid “${label}”.` : "Redone.");
  }, [showSay]);

  return (
    <div className="assistant-dock">
      {say && <div className="assistant-say">{say}</div>}

      <div className="assistant-suggestions">
        {suggestions.map((s) => (
          <button
            key={s}
            type="button"
            className="assistant-suggestion"
            onClick={() => send(s)}
            disabled={busy}
          >
            {s}
          </button>
        ))}
      </div>

      <div className={`assistant-bar ${busy ? "assistant-bar-busy" : ""}`}>
        <button
          type="button"
          className="assistant-undo"
          onClick={handleUndo}
          disabled={!canUndo()}
          title={canUndo() ? `Undo “${undoLabel()}”` : "Nothing to undo"}
          aria-label="Undo"
        >
          {Icon.undo}
        </button>
        <button
          type="button"
          className="assistant-redo"
          onClick={handleRedo}
          disabled={!canRedo()}
          title={canRedo() ? `Redo “${redoLabel()}”` : "Nothing to redo"}
          aria-label="Redo"
        >
          {Icon.redo}
        </button>
        {voiceSupported && (
          <button
            type="button"
            className={`assistant-mic ${listening ? "listening" : ""}`}
            onClick={toggleListening}
            title={listening ? "Stop listening" : "Speak"}
            aria-label="Voice input"
          >
            {Icon.mic}
          </button>
        )}
        <input
          ref={inputRef}
          value={input}
          placeholder={
            listening ? "Listening…" : "Ask for a change to this street…"
          }
          spellCheck={false}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") send(input);
          }}
        />
        <button
          type="button"
          className="assistant-send"
          onClick={() => send(input)}
          disabled={!input.trim() || busy}
          aria-label="Send"
        >
          {Icon.send}
        </button>
      </div>
    </div>
  );
}

export default AssistantPill;
