import { FileUp, Plus, SendHorizontal, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Device } from '../../../backend/src/protocol.ts';
import { countFiles, formatSize, nameDevices } from '../lib/format.ts';
import type { SessionClient } from '../lib/session-client.ts';
import { FileRow } from './FileRow.tsx';

/** Lets files be dropped anywhere on the page. */
function useFileDrop(onFiles: (files: File[]) => void): boolean {
  const [over, setOver] = useState(false);
  const handler = useRef(onFiles);
  useEffect(() => {
    handler.current = onFiles;
  });
  useEffect(() => {
    // Enter and leave also fire for every element on the way, so they are counted.
    let depth = 0;
    const stop = new AbortController();
    const listen = (type: string, handle: (e: DragEvent) => void) =>
      window.addEventListener(
        type,
        (e) => {
          const drag = e as DragEvent;
          if (!drag.dataTransfer?.types.includes('Files')) return;
          drag.preventDefault();
          handle(drag);
        },
        { signal: stop.signal },
      );
    listen('dragenter', () => setOver(++depth > 0));
    listen('dragleave', () => setOver(--depth > 0));
    listen('dragover', () => {});
    listen('drop', (e) => {
      depth = 0;
      setOver(false);
      // Folders arrive as entries without a readable file.
      const files = [...e.dataTransfer!.items]
        .filter((item) => item.kind === 'file' && item.webkitGetAsEntry()?.isFile !== false)
        .map((item) => item.getAsFile())
        .filter((file) => file !== null);
      if (files.length > 0) handler.current(files);
    });
    return () => stop.abort();
  }, []);
  return over;
}

export function Send(props: { client: SessionClient; others: Device[] }) {
  const { client, others } = props;
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const add = (more: File[]) => {
    setError('');
    setFiles((now) => [...now, ...more]);
  };
  const over = useFileDrop(add);
  const size = files.reduce((sum, file) => sum + file.size, 0);
  const online = others.filter((d) => d.online);

  async function send() {
    setBusy(true);
    const problem = await client.offer(files);
    setBusy(false);
    setError(problem ?? '');
    if (!problem) setFiles([]);
  }

  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          add([...(e.target.files ?? [])]);
          // Choosing the same file again should count as a change.
          e.target.value = '';
        }}
      />
      {files.length === 0 ? (
        <div className={over ? 'drop over' : 'drop'}>
          <FileUp size={34} strokeWidth={1.6} aria-hidden />
          <div>
            <h2>
              <span className="mouse-only">Drop files here</span>
              <span className="touch-only">Send photos, videos or files</span>
            </h2>
            <p className="muted">
              {online.length > 0
                ? `${nameDevices(online.map((d) => d.name))} will be asked to accept them.`
                : 'You can choose them now and send them once a device is connected.'}
            </p>
          </div>
          <button className="btn btn-primary" onClick={() => input.current!.click()}>
            Choose files
          </button>
        </div>
      ) : (
        <div className="enter">
          <div className="row spread">
            <h2>
              {countFiles(files.length)} <span className="muted num">{formatSize(size)}</span>
            </h2>
            <button className="btn btn-plain btn-small" onClick={() => setFiles([])}>
              Clear
            </button>
          </div>
          <ul className="files">
            {files.map((file, i) => (
              <FileRow key={`${i}-${file.name}`} name={file.name} size={file.size}>
                <button
                  className="btn btn-plain btn-icon"
                  aria-label={`Remove ${file.name}`}
                  onClick={() => setFiles(files.filter((_, at) => at !== i))}
                >
                  <X size={18} />
                </button>
              </FileRow>
            ))}
          </ul>
          <div className="actions">
            <button
              className="btn btn-primary grow"
              disabled={busy || online.length === 0}
              onClick={() => void send()}
            >
              <SendHorizontal size={19} aria-hidden />
              {online.length === 0
                ? 'Waiting for a device'
                : `Send to ${nameDevices(online.map((d) => d.name))}`}
            </button>
            <button className="btn" onClick={() => input.current!.click()}>
              <Plus size={19} aria-hidden />
              Add more
            </button>
          </div>
        </div>
      )}
      <div role="alert">
        {error && (
          <p className="notice error" style={{ marginTop: 16 }}>
            {error}
          </p>
        )}
      </div>
    </>
  );
}
