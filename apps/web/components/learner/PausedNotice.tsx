// Static page for a deactivated member (T-154). Carries no tenant data: no company name, paths or member details.
export function PausedNotice() {
  return (
    <main className="flex flex-1 flex-col gap-4 px-4 pt-8 pb-12 md:px-16 md:pt-14">
      <div role="status" className="max-w-md rounded-lg border border-border bg-card p-6">
        <h1 className="text-[length:var(--text-h2)] font-semibold">Your access is paused</h1>
        <p className="mt-2 text-muted-foreground">Contact your company admin to restore it.</p>
      </div>
    </main>
  );
}
