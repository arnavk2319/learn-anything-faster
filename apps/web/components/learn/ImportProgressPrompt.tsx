"use client";
// Presentational one-time prompt (T-146 design 4.4): "Import progress from this browser?". The feature page owns
// the data and the calls; both buttons end up calling the import route (Skip sends an empty body to set the marker).
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

export type ImportPromptState = "idle" | "working" | "error";

export function ImportProgressPrompt({
  state,
  onImport,
  onSkip,
}: {
  state: ImportPromptState;
  onImport: () => void;
  onSkip: () => void;
}) {
  const busy = state === "working";
  return (
    <Card role="region" aria-label="Import progress">
      <p>Import progress from this browser?</p>
      <p>
        Only which topics you opened or finished is sent. Your company admin can see which topics
        you have opened or completed. Answers and favourites stay in this browser.
      </p>
      {state === "error" ? <p role="alert">Could not import. Try again.</p> : null}
      <div>
        <Button onClick={onImport} disabled={busy}>
          {busy ? "Importing..." : "Import"}
        </Button>
        <Button variant="ghost" onClick={onSkip} disabled={busy}>
          Skip
        </Button>
      </div>
    </Card>
  );
}
