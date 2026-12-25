import type { LocalStore } from './store';
import type { Op, OpResult, PullPage } from './types';

export interface SyncApi {
  uploadPhoto(id: string, bytes: Uint8Array, sha256: string): Promise<void>;
  push(ops: Op[]): Promise<{ results: OpResult[]; missingPhotos: string[] }>;
  pull(since: number): Promise<PullPage>;
}

const BATCH = 20;

/**
 * Push, then pull. Every step is safe to repeat, so the only recovery logic
 * needed after a dropped connection or a killed app is "run sync again".
 */
export class SyncEngine {
  private running: Promise<void> | null = null;
  private again = false;

  constructor(private readonly store: LocalStore, private readonly api: SyncApi) {}

  /** Single flight. A call made during a run schedules one more run after it. */
  sync(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.push();
        await this.pull();
      } while (this.again);
    })().finally(() => { this.running = null; });
    return this.running;
  }

  private async push(): Promise<void> {
    for (;;) {
      const ops = await this.store.nextOps(BATCH);
      if (ops.length === 0) return;
      for (const op of ops) {
        // Bytes go first, so the server never lists a photo it does not have.
        if (op.kind === 'add_photo') await this.upload(op.photoId);
      }
      const { results, missingPhotos } = await this.api.push(ops);
      for (const result of results) await this.store.settle(result);
      for (const id of missingPhotos) await this.store.setPhotoUploaded(id, false);
      if (results.length === 0) throw new Error('Server made no progress; will retry');
    }
  }

  private async upload(id: string): Promise<void> {
    const photo = await this.store.photo(id);
    if (!photo || photo.uploaded) return;
    await this.api.uploadPhoto(id, photo.bytes, photo.sha256);
    await this.store.setPhotoUploaded(id, true);
  }

  private async pull(): Promise<void> {
    for (;;) {
      const page = await this.api.pull(await this.store.cursor());
      await this.store.applyPage(page);
      if (!page.hasMore) return;
    }
  }
}
