import { loadReferenceCatalog } from '@/data/load-refs';
import { chooseCpuAction } from './cpu-driver';
import type { CpuWorkerRequest, CpuWorkerResponse } from './cpu-worker-protocol';

const catalog = loadReferenceCatalog();

interface WorkerGlobalLike {
  onmessage: ((event: MessageEvent<CpuWorkerRequest>) => void) | null;
  postMessage: (message: CpuWorkerResponse) => void;
}

const workerScope = self as unknown as WorkerGlobalLike;

workerScope.onmessage = (event: MessageEvent<CpuWorkerRequest>) => {
  const { requestId, view, legalActions } = event.data;
  try {
    const action = chooseCpuAction(view, legalActions, catalog);
    workerScope.postMessage({ requestId, action });
  } catch (err) {
    workerScope.postMessage({
      requestId,
      action: null,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
