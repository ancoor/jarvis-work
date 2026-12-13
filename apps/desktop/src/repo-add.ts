/** Adding a repository by its folder: tidy what was typed or pasted, suggest a name, and turn the server's errors into plain words. */

/** "Copy as path" in Windows puts quotes around the path; spaces at the ends are never wanted. */
export const cleanPath = (raw: string): string => raw.trim().replace(/^["']+|["']+$/g, '').trim();

/** The folder's own name: `D:\Coding\shop-backend\` gives `shop-backend`. */
export function nameFromPath(raw: string): string {
  const parts = cleanPath(raw).split(/[\\/]+/).filter(Boolean);
  const last = parts[parts.length - 1] ?? '';
  return /^[A-Za-z]:$/.test(last) ? '' : last;
}

/** The server's reason, in words that say what to do. Anything unknown is shown as the server wrote it (never a stack trace). */
export function repoAddError(message: string): string {
  if (/not inside a git repository|not a git repo/i.test(message)) return "That folder isn't a git repository. Check the path, or run git init there first.";
  if (/ENOENT|no such file|not found|cannot find|does not exist/i.test(message)) return "I can't find that folder. Check the path.";
  const first = message.split('\n')[0]!.trim();
  return first.length > 240 ? `${first.slice(0, 240)}…` : first || 'The repository could not be added.';
}

export interface ErrorInfo { code?: string; message: string; details?: { host?: string; helper?: boolean } }

/** The server's error body (JSON text) as its parts. Anything else is just a message. */
export function errorInfo(raw: string): ErrorInfo {
  try {
    const j = JSON.parse(raw) as { error?: { code?: unknown; message?: unknown; details?: { host?: unknown; helper?: unknown } } };
    const e = j.error;
    if (e && typeof e.message === 'string') {
      const d = e.details;
      const details = d && typeof d === 'object' ? { ...(typeof d.host === 'string' ? { host: d.host } : {}), ...(typeof d.helper === 'boolean' ? { helper: d.helper } : {}) } : undefined;
      return { message: e.message, ...(typeof e.code === 'string' ? { code: e.code } : {}), ...(details && Object.keys(details).length ? { details } : {}) };
    }
  } catch { /* not JSON */ }
  return { message: raw };
}

/** Hosts whose sign-in page this computer's git credential helper can open. Matches the server's list. */
export const BROWSER_HOSTS: readonly string[] = ['github.com', 'gitlab.com', 'bitbucket.org', 'dev.azure.com'];
export const canSignInWithBrowser = (host: string): boolean => BROWSER_HOSTS.includes(host.trim().toLowerCase());
/** The friendly name of a host for the button and the waiting text. */
export const hostLabel = (host: string): string => ({ 'github.com': 'GitHub', 'gitlab.com': 'GitLab', 'bitbucket.org': 'Bitbucket', 'dev.azure.com': 'Azure DevOps' } as Record<string, string>)[host.trim().toLowerCase()] ?? host;

/** What to say when a login was not accepted. */
export function loginFailure(host: string, code: string | undefined, serverMessage: string): string {
  if (code === 'login_rejected') return `${host} didn't accept that login. Check the username and ${host === 'github.com' ? 'token' : 'password or token'}.`;
  return serverMessage;
}
