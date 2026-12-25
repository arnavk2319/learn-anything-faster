// Default guard instance bound to Next.js and the real session provider, DB and slug lookup.
// Kept apart from guard.ts so unit and security tests never load Next types.
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { createGuard } from "./guard";

const guard = createGuard({
  next: {
    cookieHeader: async () => (await cookies()).toString(),
    notFound: () => notFound(),
    redirect: (url) => redirect(url),
  },
});

export const withAuthz = guard.withAuthz;
export const withAuthzAction = guard.withAuthzAction;
export const withAuthzPage = guard.withAuthzPage;
