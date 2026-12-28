export default function LearnerHomeLoading() {
  return (
    <main
      className="flex flex-1 flex-col gap-6 px-4 pt-8 pb-12 md:px-16 md:pt-14"
      aria-busy="true"
      aria-label="Loading your learning paths"
    >
      <div className="h-9 w-64 animate-pulse rounded-md bg-lane" />
      <div className="grid gap-4 md:grid-cols-2">
        <div className="h-40 animate-pulse rounded-lg bg-lane" />
        <div className="h-40 animate-pulse rounded-lg bg-lane" />
      </div>
    </main>
  );
}
