/** Quiet-hours settings for notifications, kept in a small file in the data folder (like the backup settings). */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DEFAULT_QUIET, validQuiet, type QuietHours } from '@jarvis/notifications';

export class NotificationSettings {
  readonly #file: string;
  constructor(dataDir: string) {
    this.#file = join(dataDir, 'notification-settings.json');
  }

  async quiet(): Promise<QuietHours> {
    try {
      const q = { ...DEFAULT_QUIET, ...(JSON.parse(await readFile(this.#file, 'utf8')) as Partial<QuietHours>) };
      return validQuiet(q) ? q : DEFAULT_QUIET;
    } catch {
      return DEFAULT_QUIET;
    }
  }

  async saveQuiet(q: QuietHours): Promise<QuietHours> {
    if (!validQuiet(q)) throw new Error('Quiet hours need an on/off choice and times like 22:00.');
    await mkdir(dirname(this.#file), { recursive: true });
    await writeFile(this.#file, JSON.stringify(q, null, 2));
    return q;
  }
}
