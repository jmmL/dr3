import type { GameAction, PlayerView, ReferenceCatalog } from '@/engine/types';
import { chooseCpuAction } from './cpu-driver';
import type { CpuWorkerRequest, CpuWorkerResponse } from './cpu-worker-protocol';

interface PendingWorkerJob {
  readonly requestId: number;
  readonly epoch: number;
  readonly resolve: (action: GameAction | null) => void;
}

/**
 * Coordinates async CPU evaluation inside a dedicated Web Worker with epoch-based cancellation
 * (so load/new-game/undo never apply a stale in-flight CPU action). Falls back synchronously when
 * `Worker` is unavailable (e.g. Node Vitest runs).
 */
export class CpuWorkerClient {
  private worker: Worker | null = null;
  private nextRequestId = 1;
  private epoch = 0;
  private pending: PendingWorkerJob | null = null;

  constructor(private readonly catalog: ReferenceCatalog) {}

  private ensureWorker(): Worker | null {
    if (typeof Worker === 'undefined') {
      return null;
    }
    if (this.worker) {
      return this.worker;
    }
    const w = new Worker(new URL('./cpu.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (event: MessageEvent<CpuWorkerResponse>) => {
      const job = this.pending;
      if (!job || event.data.requestId !== job.requestId || job.epoch !== this.epoch) {
        return;
      }
      this.pending = null;
      job.resolve(event.data.action);
    };
    w.onerror = () => {
      const job = this.pending;
      this.pending = null;
      this.terminateWorker();
      if (job && job.epoch === this.epoch) {
        job.resolve(null);
      }
    };
    this.worker = w;
    return w;
  }

  private terminateWorker(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }

  /**
   * Cancels any in-flight worker computation immediately and invalidates its callback epoch.
   */
  cancelPending(): void {
    this.epoch += 1;
    if (this.pending) {
      const job = this.pending;
      this.pending = null;
      this.terminateWorker();
      job.resolve(null);
    }
  }

  requestAction(
    view: PlayerView,
    legalActions: readonly GameAction[],
  ): Promise<GameAction | null> {
    this.cancelPending();
    const currentEpoch = this.epoch;
    const worker = this.ensureWorker();
    if (!worker) {
      return Promise.resolve(chooseCpuAction(view, legalActions, this.catalog));
    }

    const requestId = this.nextRequestId;
    this.nextRequestId += 1;

    return new Promise<GameAction | null>((resolve) => {
      this.pending = { requestId, epoch: currentEpoch, resolve };
      const req: CpuWorkerRequest = { requestId, view, legalActions };
      worker.postMessage(req);
    });
  }

  dispose(): void {
    this.cancelPending();
    this.terminateWorker();
  }
}
