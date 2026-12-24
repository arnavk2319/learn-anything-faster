import { notFound } from "next/navigation";
import { PilotRequestForm } from "@/components/forms/PilotRequestForm";
import { APP_NAME } from "@/lib/brand";
import { b2bEnabled } from "@/lib/b2b/flag";
import { livePilotOptions } from "@/lib/b2b/pilot-transitions";
import { sharedDb } from "@/lib/roadmap/db";
import { siteNameFor } from "@/lib/site";

export const metadata = {
  title: "For teams",
  alternates: { canonical: "/for-teams" },
};
export const dynamic = "force-dynamic"; // flag and live moves are read at request time

// PLACEHOLDER COPY, taken from the prototype's tone. The human approves final copy before merge (T-150).
const STEPS = [
  {
    title: "Pick a role to role path",
    body: "Choose the move your people are making, for example Full-stack engineer to ML engineer. We show only what each person still needs to learn.",
  },
  {
    title: "Assign it to your company",
    body: "Invite your people by email and assign a path to everyone in one step.",
  },
  {
    title: "See progress",
    body: "Admins see who has started and how far they have got, in one list you can export.",
  },
];
const PILOT_INCLUDES = [
  "One company space with your name and accent colour",
  "Assigned learning paths for your whole company",
  "Member progress for admins, with CSV export",
  "Setup help from us during the pilot",
];

export default async function ForTeamsPage() {
  if (!b2bEnabled()) notFound();
  const options = await livePilotOptions(await sharedDb());
  const name = siteNameFor(APP_NAME);
  return (
    <main className="flex flex-1 flex-col gap-12 px-4 pt-8 pb-12 md:px-16 md:pt-14">
      <header className="max-w-2xl">
        <h1 className="text-[28px] leading-[1.15] font-bold md:text-[34px]">
          Help your team learn only what they still need
        </h1>
        <p className="mt-3 text-muted-foreground">
          {name} turns the role someone has into the role they want, as the shortest learning path.
          Run a pilot with your company.
        </p>
      </header>

      <section aria-labelledby="how" className="max-w-3xl">
        <h2 id="how" className="text-[length:var(--text-h2)] font-semibold">
          How it works
        </h2>
        <ol className="mt-4 grid gap-4 md:grid-cols-3">
          {STEPS.map((s, i) => (
            <li key={s.title} className="rounded-lg border border-border bg-card p-4">
              <p className="text-[length:var(--text-small)] text-muted-foreground">Step {i + 1}</p>
              <h3 className="mt-1 font-medium">{s.title}</h3>
              <p className="mt-2 text-muted-foreground">{s.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="includes" className="max-w-3xl">
        <h2 id="includes" className="text-[length:var(--text-h2)] font-semibold">
          What a pilot includes
        </h2>
        <ul className="mt-4 list-disc space-y-2 pl-5">
          {PILOT_INCLUDES.map((t) => (
            <li key={t}>{t}</li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="request" className="relative max-w-xl">
        <h2 id="request" className="text-[length:var(--text-h2)] font-semibold">
          Request a pilot
        </h2>
        <p className="mt-2 mb-4 text-muted-foreground">
          Tell us who you are and the move you care about. We reply by email.
        </p>
        <PilotRequestForm options={options} />
      </section>
    </main>
  );
}
