// Platform admin CLI (T-138): tenant create | suspend | resume | invite. Human-run only, no HTTP route.
// Run: tsx scripts/tenant.ts create --slug acme --name "Acme" --admin-email <email>
// Reads DATABASE_URL_RUNTIME (runtime role) only; never the owner connection string.
import { createInterface } from "node:readline";
import { assertRuntimeRole } from "../apps/web/lib/db/assert-runtime-role";
import { closeRuntimePool, getRuntimeHandle } from "../apps/web/lib/db/pool";
import { runCli } from "../apps/web/lib/tenant/cli";
import { defaultRandom } from "../apps/web/lib/tenant/platform-admin";
import { defaultNewId } from "../apps/web/lib/tenant/provision";

// Loaded by a computed specifier: the adapter files use DOM types the scripts program does not have (typecheck only).
type Send = (m: { to: string[]; subject: string; text: string }) => Promise<unknown>;
const adaptersPath = "../apps/web/lib/adapters/index.ts";
const { getAdapters } = (await import(adaptersPath)) as {
  getAdapters(): { mailer: { send: Send } };
};
const mailer = { send: ((m) => getAdapters().mailer.send(m)) as Send };
const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: false });
const lines = rl[Symbol.asyncIterator]();

const code = await runCli(
  process.argv.slice(2),
  { out: (s) => console.log(s), err: (s) => console.error(s) },
  {
    env: process.env,
    provision: {
      now: () => new Date(),
      newId: defaultNewId,
      appOrigin: process.env.APP_ORIGIN,
      mailer,
    },
    proof: {
      isTTY: Boolean(process.stdin.isTTY),
      now: () => new Date(),
      random: defaultRandom,
      mailer,
      readLine: async (prompt) => {
        process.stderr.write(prompt);
        const r = await lines.next();
        return r.done ? null : r.value;
      },
    },
    assertRole: async () => assertRuntimeRole(await getRuntimeHandle()),
  },
);
rl.close();
await closeRuntimePool();
process.exit(code);
