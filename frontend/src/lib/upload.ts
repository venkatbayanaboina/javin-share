/**
 * Uploads one file and carries on after a dropped connection.
 *
 * The bytes are sent as the whole request body. After a failure the server says how many bytes it
 * has, and the upload continues from there.
 */

const STALL_MS = 20 * 1000;
const GIVE_UP_MS = 4 * 60 * 1000;
const MAX_RETRY_DELAY_MS = 1500;

/** The message can be shown to the user. */
export class UploadError extends Error {}

interface Answer {
  status: number;
  body: { complete?: boolean; error?: string };
}

export interface Upload {
  /** Rejects with an UploadError. Never settles after cancel(). */
  done: Promise<void>;
  cancel(): void;
}

export function uploadFile(url: string, file: File, startAt: number): Upload {
  let xhr: XMLHttpRequest | null = null;
  let cancelled = false;
  let lastProgressAt = Date.now();

  async function askOffset(): Promise<{ offset: number; complete: boolean }> {
    const res = await fetch(url, { cache: 'no-store' });
    if (res.status === 401 || res.status === 404) {
      throw new UploadError('This transfer is no longer available. Send the file again.');
    }
    if (!res.ok) throw new Error(`Status ${res.status}`);
    const { bytesReceived, complete } = await res.json();
    return { offset: bytesReceived, complete };
  }

  /** Resolves with the server's answer, or null when the connection failed. */
  function send(offset: number): Promise<Answer | null> {
    return new Promise((resolve) => {
      const request = new XMLHttpRequest();
      xhr = request;
      let stallTimer: number | undefined;
      const watchForStall = () => {
        clearTimeout(stallTimer);
        stallTimer = window.setTimeout(() => request.abort(), STALL_MS);
      };

      request.open('POST', url);
      request.setRequestHeader('Content-Type', 'application/octet-stream');
      request.setRequestHeader('X-Upload-Offset', String(offset));
      request.upload.onprogress = () => {
        lastProgressAt = Date.now();
        watchForStall();
      };
      request.onloadend = () => {
        clearTimeout(stallTimer);
        if (!request.status) return resolve(null);
        let body = {};
        try {
          body = JSON.parse(request.responseText);
        } catch {
          // An error page without JSON. The status says enough.
        }
        resolve({ status: request.status, body });
      };
      watchForStall();
      request.send(offset > 0 ? file.slice(offset) : file);
    });
  }

  /** A file that was changed or deleted fails like a network error. Retrying cannot help. */
  async function assertReadable(): Promise<void> {
    try {
      await file.slice(0, 1).arrayBuffer();
    } catch {
      throw new UploadError(`${file.name} was changed or moved. Choose it again.`);
    }
  }

  function waitBeforeRetry(attempt: number): Promise<void> {
    const delay = Math.min(MAX_RETRY_DELAY_MS, 250 * 2 ** attempt);
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        window.removeEventListener('online', finish);
        resolve();
      };
      const timer = setTimeout(finish, delay);
      window.addEventListener('online', finish);
    });
  }

  async function run(): Promise<void> {
    let offset = startAt;
    let failures = 0;
    while (!cancelled) {
      try {
        if (failures > 0) {
          const known = await askOffset();
          if (known.complete) return;
          offset = known.offset;
          if (cancelled) return;
        }
        const answer = await send(offset);
        if (cancelled || answer?.body.complete) return;
        // 409 means the server has a different number of bytes: ask again and continue there.
        const canRetry = !answer || answer.status === 409 || answer.status === 200;
        if (!canRetry) {
          throw new UploadError(answer.body.error || 'The host refused the file.');
        }
      } catch (err) {
        if (err instanceof UploadError) throw err;
      }

      if (cancelled) return;
      await assertReadable();
      if (Date.now() - lastProgressAt > GIVE_UP_MS) {
        throw new UploadError('The connection was lost for too long.');
      }
      await waitBeforeRetry(failures++);
    }
  }

  return {
    done: new Promise((resolve, reject) => {
      run().then(
        () => cancelled || resolve(),
        (err) => cancelled || reject(err),
      );
    }),
    cancel() {
      cancelled = true;
      xhr?.abort();
    },
  };
}
