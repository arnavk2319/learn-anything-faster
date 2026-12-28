export default function PathDetailLoading() {
  return (
    <main
      className="flex flex-1 flex-col gap-6 px-4 pt-8 pb-12 md:px-16 md:pt-14"
      aria-busy="true"
      aria-label="Loading your learning path"
    >
      <div className="h-9 w-64 animate-pulse rounded-md bg-lane" />
      <div className="h-4 w-48 animate-pulse rounded-md bg-lane" />
      <div className="flex flex-col gap-3">
        <div className="h-16 animate-pulse rounded-lg bg-lane" />
        <div className="h-16 animate-pulse rounded-lg bg-lane" />
        <div className="h-16 animate-pulse rounded-lg bg-lane" />
      </div>
    </main>
  );
}
