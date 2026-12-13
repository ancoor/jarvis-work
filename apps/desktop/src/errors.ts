/** The API's `{"error":{"code","message"}}` body, as shown to the user. */
export function friendlyError(raw: string): string {
  try {
    const j = JSON.parse(raw) as { error?: { message?: string } };
    if (j.error?.message) return j.error.message;
  } catch {
    // not JSON
  }
  return raw;
}
