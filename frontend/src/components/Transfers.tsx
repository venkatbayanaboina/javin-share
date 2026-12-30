import { ArrowDown, ArrowUp, Check, ChevronDown, CircleAlert, Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { Transfer, TransferFile } from '../../../backend/src/protocol.ts';
import { countFiles, formatDuration, formatSize, formatTime, nameDevices } from '../lib/format.ts';
import { arrivedBytes, receivedBytes, totalBytes } from '../lib/session-client.ts';
import type { SessionClient, Snapshot } from '../lib/session-client.ts';
import { DeviceIcon } from './icons.tsx';
import { FileName, FileRow } from './FileRow.tsx';

function Bar(props: { value: number; label: string; warm?: boolean }) {
  return (
    <div
      className={props.warm ? 'bar warm' : 'bar'}
      role="progressbar"
      aria-label={props.label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(props.value * 100)}
    >
      <span style={{ transform: `scaleX(${props.value})` }} />
    </div>
  );
}

const accepted = (t: Transfer) => t.receivers.filter((r) => r.answer === 'accepted');

/** Whose progress this device follows: its own, or that of everyone it sends to. */
function followed(t: Transfer, me: string): string[] {
  return accepted(t)
    .map((r) => r.id)
    .filter((id) => id === me || t.sender.id === me);
}

const isMissing = (file: TransferFile, id: string) => (file.received[id] ?? 0) < file.size;

/** Whether anything still moves in this transfer, as far as this device is concerned. */
export function isActive(t: Transfer, me: string): boolean {
  const ids = followed(t, me);
  if (t.status === 'offered' || t.status === 'sending') {
    return t.sender.id === me || ids.length > 0;
  }
  return t.files.some((f) => f.status === 'uploaded' && ids.some((id) => isMissing(f, id)));
}

function fileNote(file: TransferFile, id: string | null): string {
  const size = formatSize(file.size);
  if (file.status === 'failed') return `${size}, not sent`;
  if (id && file.status === 'gone' && isMissing(file, id)) return `${size}, not received`;
  const bytes = id ? (file.received[id] ?? 0) : file.uploaded;
  if (file.size > 0 && bytes >= file.size) return `${size}, done`;
  return bytes > 0 ? `${formatSize(bytes)} of ${size}` : size;
}

function FileList({ transfer, me }: { transfer: Transfer; me: string }) {
  if (transfer.files.length === 1) return null;
  const receiving = transfer.sender.id !== me;
  return (
    <details>
      <summary>
        Show files <ChevronDown size={16} />
      </summary>
      <ul className="files">
        {transfer.files.map((file) => (
          <FileRow
            key={file.id}
            name={file.name}
            size={file.size}
            warm={receiving}
            note={fileNote(file, receiving ? me : null)}
          />
        ))}
      </ul>
    </details>
  );
}

function Head(props: {
  tone: 'warm' | 'bad' | '';
  icon: ReactNode;
  title: ReactNode;
  note: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="transfer-head">
      <span className={`transfer-icon ${props.tone}`}>{props.icon}</span>
      <div style={{ minWidth: 0 }}>
        <h3>{props.title}</h3>
        <div className="muted small">{props.note}</div>
      </div>
      {props.children}
    </div>
  );
}

function What({ files }: { files: TransferFile[] }) {
  return files.length === 1 ? <FileName name={files[0].name} /> : <>{countFiles(files.length)}</>;
}

function SecondsLeft({ transfer }: { transfer: Transfer }) {
  const [end, setEnd] = useState(0);
  const [now, setNow] = useState(0);
  useEffect(() => {
    setEnd(performance.now() + (transfer.answerWithinMs ?? 0));
    setNow(performance.now());
    const timer = setInterval(() => setNow(performance.now()), 500);
    return () => clearInterval(timer);
  }, [transfer.answerWithinMs]);
  return <span className="num">{formatDuration(Math.max(0, end - now) / 1000)}</span>;
}

function Waiting({ client, transfer }: { client: SessionClient; transfer: Transfer }) {
  const ready = accepted(transfer).length;
  const missing = transfer.receivers.filter((r) => r.answer === 'pending');
  return (
    <>
      <Head
        tone=""
        icon={<ArrowUp size={22} />}
        title={<What files={transfer.files} />}
        note={
          <>
            Waiting for {nameDevices(missing.map((r) => r.name))} to accept,{' '}
            <SecondsLeft transfer={transfer} /> left
          </>
        }
      />
      <div className="actions">
        {ready > 0 && (
          <button className="btn btn-primary grow" onClick={() => client.startNow(transfer.id)}>
            Send now to {nameDevices(accepted(transfer).map((r) => r.name))}
          </button>
        )}
        <button className="btn grow" onClick={() => client.cancel(transfer.id)}>
          Cancel
        </button>
      </div>
    </>
  );
}

function Running(props: {
  client: SessionClient;
  transfer: Transfer;
  me: string;
  speed?: number;
  stalled: ReadonlySet<string>;
}) {
  const { client, transfer, me, speed } = props;
  const stalled = transfer.files.filter((f) => props.stalled.has(f.id));
  const sending = transfer.sender.id === me;
  const total = totalBytes(transfer);
  const bytes = arrivedBytes(transfer, me);
  const uploading = transfer.status === 'sending';
  const people = accepted(transfer);
  const left = speed ? (total - bytes) / speed : Infinity;

  return (
    <>
      <Head
        tone={sending ? '' : 'warm'}
        icon={sending ? <ArrowUp size={22} /> : <ArrowDown size={22} />}
        title={<What files={transfer.files} />}
        note={
          sending
            ? `Sending to ${nameDevices(people.map((r) => r.name))}`
            : `Receiving from ${transfer.sender.name}`
        }
      >
        {(uploading || !sending) && (
          <button className="btn btn-small" onClick={() => client.cancel(transfer.id)}>
            {sending ? 'Cancel' : 'Stop'}
          </button>
        )}
      </Head>
      <Bar
        value={total > 0 ? bytes / total : 0}
        warm={!sending}
        label={sending ? 'Sent' : 'Received'}
      />
      <div className="meta num">
        <span>
          {formatSize(bytes)} of {formatSize(total)}
        </span>
        <span>
          {speed ? `${formatSize(speed)}/s` : ''}
          {left < 86_400 && bytes < total ? `, ${formatDuration(left)} left` : ''}
        </span>
      </div>
      {stalled.length > 0 && (
        <div className="notice" style={{ marginTop: 16 }}>
          <div className="stack" style={{ gap: 8 }}>
            {stalled.length === 1
              ? `The download of ${stalled[0].name} is not moving. Your browser may be asking whether to allow it.`
              : 'Some downloads are not moving. Your browser may be asking whether to allow them.'}
            {stalled.slice(0, 3).map((file) => (
              <button
                key={file.id}
                className="btn btn-small"
                onClick={() => client.downloadAgain(file.id)}
              >
                <Download size={17} aria-hidden />
                <span className="clip">Download {file.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {sending && people.length > 1 && (
        <ul className="people">
          {people.map((r) => {
            const share = total > 0 ? receivedBytes(transfer, r.id) / total : 0;
            return (
              <li key={r.id} className="person">
                <DeviceIcon kind={r.kind} size={20} />
                <span className="clip">{r.name}</span>
                <span className="muted num">
                  {share >= 1 ? 'Received' : `${Math.floor(share * 100)}%`}
                </span>
                <Bar value={share} label={`${r.name} received`} />
              </li>
            );
          })}
        </ul>
      )}
      <FileList transfer={transfer} me={me} />
    </>
  );
}

export function ActiveTransfers({ client, state }: { client: SessionClient; state: Snapshot }) {
  const me = state.me!.id;
  return state.transfers
    .filter((t) => isActive(t, me))
    .map((transfer) => (
      <section key={transfer.id} className="panel glass transfer enter">
        {transfer.status === 'offered' && transfer.sender.id === me ? (
          <Waiting client={client} transfer={transfer} />
        ) : transfer.status === 'offered' ? (
          <Head
            tone="warm"
            icon={<ArrowDown size={22} />}
            title={<What files={transfer.files} />}
            note={`Starts as soon as the other devices have answered ${transfer.sender.name}`}
          />
        ) : (
          <Running
            client={client}
            transfer={transfer}
            me={me}
            speed={state.speeds[transfer.id]}
            stalled={state.stalled}
          />
        )}
      </section>
    ));
}

function outcome(transfer: Transfer, me: string): { bad: boolean; note: string } {
  const sent = transfer.sender.id === me;
  const people = nameDevices(accepted(transfer).map((r) => r.name));
  const when = formatTime(transfer.createdAt);
  if (transfer.receivers.some((r) => r.id === me && r.answer === 'stopped')) {
    return { bad: true, note: `You stopped this, ${when}` };
  }
  if (transfer.status === 'done') {
    const missing = transfer.files.filter((f) =>
      followed(transfer, me).some((id) => isMissing(f, id)),
    );
    if (missing.length > 0) {
      const what = countFiles(missing.length);
      return { bad: true, note: `${what} did not arrive ${sent ? 'everywhere' : 'here'}, ${when}` };
    }
    const size = formatSize(totalBytes(transfer));
    return {
      bad: false,
      note: `${sent ? `To ${people}` : `From ${transfer.sender.name}`}, ${size}, ${when}`,
    };
  }
  const why = {
    declined: 'Nobody accepted',
    cancelled: sent ? 'You cancelled this' : `${transfer.sender.name} cancelled this`,
    failed: transfer.reason ?? 'The transfer failed',
  }[transfer.status as 'declined' | 'cancelled' | 'failed'];
  return { bad: true, note: `${why}, ${when}` };
}

export function EarlierTransfers({ state }: { state: Snapshot }) {
  const me = state.me!.id;
  const earlier = state.transfers.filter(
    (t) =>
      t.status !== 'offered' &&
      !isActive(t, me) &&
      (t.sender.id === me ||
        t.receivers.some((r) => r.id === me && ['accepted', 'stopped'].includes(r.answer))),
  );
  if (earlier.length === 0) return null;
  return (
    <section className="panel glass enter">
      <h2>Earlier</h2>
      <ul className="earlier">
        {earlier.map((transfer) => {
          const { bad, note } = outcome(transfer, me);
          const sent = transfer.sender.id === me;
          return (
            <li key={transfer.id}>
              <Head
                tone={bad ? 'bad' : sent ? '' : 'warm'}
                icon={
                  bad ? (
                    <CircleAlert size={22} />
                  ) : sent ? (
                    <ArrowUp size={22} />
                  ) : (
                    <ArrowDown size={22} />
                  )
                }
                title={<What files={transfer.files} />}
                note={note}
              >
                {!bad && <Check size={20} aria-label="Complete" className="muted" />}
              </Head>
              <FileList transfer={transfer} me={me} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
