// Reads the sign-in token from the URL fragment exactly once (T-158). React strict mode (next dev) runs a mount
// effect twice; the first run strips the fragment, so the second run must reuse what the first read. The ref holds
// null until the first read, then the token or "" (nothing valid found). The token is never sent anywhere here;
// redemption stays a POST on Continue.
export const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export type TokenRef = { current: string | null };
type Win = {
  location: { hash: string; pathname: string };
  history: { replaceState: (data: null, unused: string, url: string) => void };
};

export function takeFragmentToken(ref: TokenRef, win: Win): string {
  if (ref.current === null) {
    const t = new URLSearchParams(win.location.hash.slice(1)).get("t") ?? "";
    ref.current = TOKEN.test(t) ? t : "";
    // Drop the fragment from the address bar and history entry once read.
    win.history.replaceState(null, "", win.location.pathname);
  }
  return ref.current;
}
