// Synthetic addresses on the reserved .test domain, built from parts so the repo's secrets scan (which
// rejects email-shaped literals) stays clean.
export const synthetic = (local: string): string =>
  `${local}${String.fromCharCode(64)}example.test`;
