/**
 * Screenshots attached to a task (or staged for a coding task). Images only, checked by what is inside the file and not by its
 * name, small enough to keep in the database. They are shown back to the owner and handed to a coding agent as files.
 */
export interface AttachmentMeta {
  id: string;
  name: string;
  mime: string;
  size: number;
  taskId?: string;
  createdAt: string;
}

export interface StoredAttachment extends AttachmentMeta {
  data: Uint8Array;
}

export interface AttachmentRepo {
  add(userId: string, a: { taskId?: string; name: string; mime: string; data: Uint8Array }): Promise<AttachmentMeta>;
  /** Of one task, or with no task id the staged ones. */
  list(userId: string, taskId?: string): Promise<AttachmentMeta[]>;
  get(userId: string, id: string): Promise<StoredAttachment | undefined>;
  remove(userId: string, id: string): Promise<boolean>;
  /** Removes staged uploads older than this instant. */
  purgeStaged(userId: string, olderThan: string): Promise<void>;
}

export class AttachmentError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export const MAX_BYTES = 5 * 1024 * 1024;
export const MAX_PER_TASK = 6;
export const MAX_STAGED = 12;
const DAY = 86_400_000;

const startsWith = (d: Uint8Array, sig: readonly number[], at = 0): boolean => sig.every((b, i) => d[at + i] === b);

/** The image type the bytes really are, or undefined. */
export function sniffImage(d: Uint8Array): string | undefined {
  if (startsWith(d, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(d, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(d, [0x47, 0x49, 0x46, 0x38])) return 'image/gif';
  if (startsWith(d, [0x52, 0x49, 0x46, 0x46]) && startsWith(d, [0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return undefined;
}

export class AttachmentService {
  readonly #repo: AttachmentRepo;
  readonly #now: () => Date;
  constructor(repo: AttachmentRepo, now: () => Date = () => new Date()) {
    this.#repo = repo;
    this.#now = now;
  }

  async add(userId: string, input: { name: unknown; dataBase64: unknown; taskId?: unknown }): Promise<AttachmentMeta> {
    if (typeof input.dataBase64 !== 'string' || input.dataBase64.length === 0) throw new AttachmentError('Choose an image to attach.');
    if (input.dataBase64.length > Math.ceil((MAX_BYTES * 4) / 3) + 8) throw new AttachmentError('That image is over 5 MB. Use a smaller screenshot.', 413);
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(input.dataBase64)) throw new AttachmentError('That is not a valid image upload.');
    const data = new Uint8Array(Buffer.from(input.dataBase64, 'base64'));
    if (data.byteLength === 0 || data.byteLength > MAX_BYTES) throw new AttachmentError('That image is over 5 MB. Use a smaller screenshot.', 413);
    const mime = sniffImage(data);
    if (!mime) throw new AttachmentError('Only PNG, JPEG, WebP and GIF images can be attached.', 415);
    const taskId = typeof input.taskId === 'string' && input.taskId ? input.taskId : undefined;
    const name = (typeof input.name === 'string' ? input.name : '').trim().slice(0, 120) || 'screenshot';
    await this.#repo.purgeStaged(userId, new Date(this.#now().getTime() - DAY).toISOString());
    const have = (await this.#repo.list(userId, taskId)).length;
    if (taskId ? have >= MAX_PER_TASK : have >= MAX_STAGED) throw new AttachmentError(taskId ? `A task can have up to ${MAX_PER_TASK} screenshots.` : `Attach up to ${MAX_STAGED} screenshots at a time.`, 409);
    return this.#repo.add(userId, { ...(taskId ? { taskId } : {}), name, mime, data });
  }

  list(userId: string, taskId?: string): Promise<AttachmentMeta[]> {
    return this.#repo.list(userId, taskId);
  }

  async get(userId: string, id: string): Promise<StoredAttachment> {
    const a = await this.#repo.get(userId, id);
    if (!a) throw new AttachmentError('No such attachment.', 404);
    return a;
  }

  async remove(userId: string, id: string): Promise<void> {
    if (!(await this.#repo.remove(userId, id))) throw new AttachmentError('No such attachment.', 404);
  }

  /** The files for the ids given (staged ones or a task's), in order. Unknown ids are an error: something the owner attached must not vanish silently. */
  async files(userId: string, ids: readonly string[]): Promise<{ name: string; mime: string; data: Uint8Array }[]> {
    const out: { name: string; mime: string; data: Uint8Array }[] = [];
    for (const id of ids) {
      const a = await this.#repo.get(userId, id);
      if (!a) throw new AttachmentError('A screenshot you attached is no longer available. Attach it again.', 404);
      out.push({ name: a.name, mime: a.mime, data: a.data });
    }
    return out;
  }

  /** Every screenshot of a task as files, for sending it to the coding agents. */
  async taskFiles(userId: string, taskId: string): Promise<{ name: string; mime: string; data: Uint8Array }[]> {
    return this.files(userId, (await this.#repo.list(userId, taskId)).map((a) => a.id));
  }

  /** Staged uploads are used once; after a coding task has them in its worktree they are removed. */
  async consumeStaged(userId: string, ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      const a = await this.#repo.get(userId, id);
      if (a && !a.taskId) await this.#repo.remove(userId, id).catch(() => false);
    }
  }
}
