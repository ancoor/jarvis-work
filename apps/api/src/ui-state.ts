/**
 * Small things about how the owner left the app, kept in a file in the data folder (so they survive a restart even if the window was
 * closed hard): at present, which workspace was open.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

interface State {
  activeWorkspaceId?: string;
}

export class UiState {
  readonly #file: string;
  constructor(dataDir: string) {
    this.#file = join(dataDir, 'ui-state.json');
  }

  async #read(): Promise<State> {
    try {
      const j = JSON.parse(await readFile(this.#file, 'utf8')) as State;
      return j && typeof j === 'object' ? j : {};
    } catch {
      return {};
    }
  }

  async activeWorkspace(): Promise<string | undefined> {
    const id = (await this.#read()).activeWorkspaceId;
    return typeof id === 'string' && id ? id : undefined;
  }

  async setActiveWorkspace(id: string): Promise<void> {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) throw new Error('That is not a workspace id.');
    await mkdir(dirname(this.#file), { recursive: true });
    await writeFile(this.#file, JSON.stringify({ ...(await this.#read()), activeWorkspaceId: id }, null, 2));
  }
}
