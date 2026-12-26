type Cleanup = (failed: boolean) => Promise<unknown>;

/** Release in reverse order, even after setup fails. Keep any check failure first. */
export async function withCleanup(check: (defer: (cleanup: Cleanup) => void) => Promise<void>) {
  const pending: Cleanup[] = [];
  const errors: unknown[] = [];
  try {
    await check((cleanup) => pending.push(cleanup));
  } catch (error) {
    errors.push(error);
  }
  const failed = errors.length > 0;
  for (const cleanup of pending.reverse()) {
    try {
      await cleanup(failed);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length) throw new AggregateError(errors, "Check teardown failed", { cause: errors[0] });
}
