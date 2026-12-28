"use client";
import { Button } from "@/components/ui/button";

export default function PathDetailError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="flex flex-1 flex-col gap-4 px-4 pt-8 pb-12 md:px-16 md:pt-14">
      <div role="alert" className="max-w-md rounded-lg border border-border bg-card p-6">
        <p className="text-[length:var(--text-ui)] font-medium">Something went wrong</p>
        <p className="mt-1 text-muted-foreground">This learning path could not load.</p>
        <Button variant="secondary" className="mt-3" onClick={reset}>
          Try again
        </Button>
      </div>
    </main>
  );
}
