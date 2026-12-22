// Hidden debug console (Phase 1): fires tool-style commands through the
// same registry the AI agent will use in Phase 4. Toggle with the ` key
// (backtick) outside of text inputs.
//
// This is deliberately the agent's dry-run harness: if a feature can't
// be driven from here, the agent won't be able to drive it either.

import { useCallback, useEffect, useRef, useState } from "react";
import { useAppStore } from "../../state/app-store";
import { COMMANDS, parseCommandLine, runCommand } from "../../state/commands";

const SOURCE_ICON = { user: "🖐", console: "⌨", agent: "🤖" };

function isTypingTarget(el) {
  if (!el) return false;
  const tag = el.tagName?.toLowerCase();
  return tag === "input" || tag === "textarea" || el.isContentEditable;
}

function DebugConsole() {
  const { activity } = useAppStore();
  const [visible, setVisible] = useState(false);
  const [line, setLine] = useState("");
  const [history, setHistory] = useState([]); // {input, output, error}
  const inputRef = useRef(null);
  const scrollRef = useRef(null);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === "`" && !isTypingTarget(e.target)) {
        e.preventDefault();
        setVisible((v) => !v);
      }
      if (e.key === "Escape") setVisible(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (visible) inputRef.current?.focus();
  }, [visible]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [history, visible]);

  const execute = useCallback(async () => {
    const input = line.trim();
    if (!input) return;
    setLine("");

    if (input === "help") {
      const usage = Object.values(COMMANDS)
        .map((c) => c.usage)
        .join("\n");
      setHistory((h) => [...h, { input, output: usage }]);
      return;
    }

    try {
      const parsed = parseCommandLine(input);
      const output = await runCommand(parsed.name, parsed.args, {
        source: "console",
      });
      setHistory((h) => [...h, { input, output }]);
    } catch (err) {
      setHistory((h) => [...h, { input, error: err.message ?? String(err) }]);
    }
  }, [line]);

  if (!visible) return null;

  return (
    <div className="spatial-console">
      <div className="spatial-console-header">
        <span>Command console — the agent's future tool surface</span>
        <button type="button" onClick={() => setVisible(false)}>
          ×
        </button>
      </div>

      <div className="spatial-console-scroll" ref={scrollRef}>
        {history.length === 0 && (
          <div className="spatial-console-entry">
            <pre className="spatial-console-output">
              {`Type "help" for commands. Examples:
  set_borough MN
  select_building 350 5 AVENUE
  brush_cluster 350 5 AVENUE 0.8
  set_layer height
  enter_human_scale`}
            </pre>
          </div>
        )}
        {history.map((entry, i) => (
          <div key={i} className="spatial-console-entry">
            <div className="spatial-console-input-echo">&gt; {entry.input}</div>
            {entry.output && (
              <pre className="spatial-console-output">{entry.output}</pre>
            )}
            {entry.error && (
              <pre className="spatial-console-error">{entry.error}</pre>
            )}
          </div>
        ))}

        {activity.length > 0 && (
          <div className="spatial-console-activity">
            {activity.slice(-8).map((a, i) => (
              <div key={`${a.ts}-${i}`}>
                {SOURCE_ICON[a.source] ?? "•"} {a.label}
              </div>
            ))}
          </div>
        )}
      </div>

      <input
        ref={inputRef}
        className="spatial-console-line"
        value={line}
        spellCheck={false}
        placeholder="command…  (help)"
        onChange={(e) => setLine(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") execute();
        }}
      />
    </div>
  );
}

// Always-visible one-liner showing the latest bus activity — plan §8's
// transparency requirement ("🤖 set layer → age"). Re-keys on each entry
// so the fade-in animation replays.
export function ActivityLine() {
  const { activity } = useAppStore();
  const last = activity[activity.length - 1];
  if (!last) return null;
  return (
    <div className="spatial-activity-line" key={last.ts}>
      {SOURCE_ICON[last.source] ?? "•"} {last.label}
    </div>
  );
}

export default DebugConsole;
