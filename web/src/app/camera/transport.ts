import { ApiError, request } from "@/lib/api";

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

// Only retry explicit throttling. A timeout could mean a join or create already succeeded.
export async function cameraRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      return await request<T>(path, init);
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 429 || attempt >= 3) throw error;
      await wait(500 * 2 ** attempt + Math.random() * 400);
    }
  }
}

// Serialize trickled ICE candidates without delaying the initial offer or answer.
export function candidateQueue() {
  let tail = Promise.resolve();
  return (send: () => Promise<void>) => {
    const pending = tail.then(send);
    tail = pending.catch(() => {}).then(() => wait(180));
    return pending;
  };
}
