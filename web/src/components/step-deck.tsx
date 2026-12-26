"use client";

import { useState } from "react";

interface Event {
  tool: string;
  duration: number;
  code: number | null;
  state: string;
  adapted: boolean;
}

export function StepDeck({ events }: { events: Event[] }) {
  const [cursor, setCursor] = useState(0);
  const current = events[cursor];
  if (!current) return null;
  const isIssue = (event: Event) =>
    event.state === "Command failed" || event.state === "Malformed call";
  const nextIssue = events.findIndex((event, index) => index > cursor && isIssue(event));
  const control = "cursor-pointer rounded border border-line px-3 py-2 hover:bg-raised disabled:cursor-default disabled:opacity-50";
  return (
    <section aria-label="Run timeline" className="mt-4 rounded-md bg-sunken p-4 font-mono text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="tracking-widest text-muted">STEP REPLAY</span>
        <span>Step {cursor + 1} / {events.length}</span>
      </div>
      <div className="my-3 flex gap-1" aria-hidden="true">
        {events.map((event, index) => (
          <span key={index} className="h-3 flex-1 rounded-sm" style={{
            background: isIssue(event) ? "var(--bad)" : "var(--accent)",
            opacity: index <= cursor ? 1 : 0.27,
            outline: index === cursor ? "2px solid var(--fg)" : undefined,
          }} />
        ))}
      </div>
      <input
        aria-label="Inspect recorded step"
        className="block h-6 w-full cursor-pointer accent-current"
        type="range" min={1} max={events.length} value={cursor + 1}
        onChange={(event) => setCursor(event.target.valueAsNumber - 1)}
      />
      <div aria-live="polite" className="my-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <strong className="text-base [overflow-wrap:anywhere]">{current.tool}</strong>
        <span>{current.state}</span>
        {current.code != null && <span>Exit {current.code}</span>}
        <span>{current.duration} ms</span>
        {current.adapted && <span>Changed course within two steps</span>}
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={control} disabled={cursor === 0} onClick={() => setCursor(cursor - 1)}>Back one step</button>
        <button className={control} disabled={cursor === events.length - 1} onClick={() => setCursor(cursor + 1)}>Forward one step</button>
        <button className={control} disabled={nextIssue < 0} onClick={() => setCursor(nextIssue)}>Next failed or malformed call</button>
      </div>
      <p className="mt-3 text-muted">Each segment represents one call. Red marks a failed command or malformed call. Use the slider to inspect the recorded sequence.</p>
    </section>
  );
}
