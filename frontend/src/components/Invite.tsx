import { Check, ChevronDown, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Invite } from '../../../backend/src/protocol.ts';
import { getInvite } from '../lib/api.ts';

/**
 * The current PIN. The server replaces it every few minutes and when a device is removed, so it is
 * fetched again in time and when the number of devices changes.
 */
function useInvite(devices = 0): Invite | null {
  const [invite, setInvite] = useState<Invite | null>(null);
  useEffect(() => {
    let timer: number;
    let stopped = false;
    async function load() {
      let again = 3000;
      try {
        const next = await getInvite();
        if (stopped) return;
        setInvite(next);
        again = next.expiresInMs + 500;
      } catch {
        // Offline for a moment. The page says so elsewhere.
      }
      if (!stopped) timer = window.setTimeout(load, again);
    }
    void load();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [devices]);
  return invite;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }
  return (
    <button
      className="btn btn-plain btn-icon"
      onClick={() => void copy()}
      aria-label={copied ? 'Copied' : label}
      title={label}
    >
      {copied ? <Check size={18} /> : <Copy size={18} />}
    </button>
  );
}

function QrCode({ invite }: { invite: Invite | null }) {
  return (
    <div className="qr">
      {invite ? (
        <img src={invite.qrDataUrl} alt="QR code that opens the join page" />
      ) : (
        <div style={{ aspectRatio: 1 }} />
      )}
    </div>
  );
}

function Pin({ invite }: { invite: Invite | null }) {
  const pin = invite?.pin ?? '';
  return (
    <div className="pin">
      <div>
        <span className="muted small">PIN</span>
        <br />
        <strong aria-label={pin.split('').join(' ')}>
          {pin.slice(0, 3) || '···'}
          <span>{pin.slice(3) || '···'}</span>
        </strong>
      </div>
      <CopyButton text={pin} label="Copy PIN" />
    </div>
  );
}

function Address({ invite }: { invite: Invite | null }) {
  if (!invite) return null;
  return (
    <div className="row spread">
      <div>
        <span className="muted small">Or type this address in a browser</span>
        <p className="address">{invite.url}</p>
      </div>
      <CopyButton text={invite.url} label="Copy address" />
    </div>
  );
}

function WarningHelp() {
  return (
    <details>
      <summary>
        The other device shows a security warning <ChevronDown size={16} />
      </summary>
      <p className="muted small">
        That is expected the first time. Files stay on your own Wi-Fi, so this computer makes its
        own certificate, which other devices don't know yet. Choose <b>Advanced</b> or{' '}
        <b>Show details</b>, then continue to the address.
      </p>
    </details>
  );
}

export function InvitePanel({ devices }: { devices: number }) {
  const invite = useInvite(devices);
  return (
    <aside className="side panel glass stack enter">
      <h2>Add a device</h2>
      <QrCode invite={invite} />
      <p className="muted small" style={{ textAlign: 'center' }}>
        Scan with the camera of a phone on the same Wi-Fi
      </p>
      <Pin invite={invite} />
      <Address invite={invite} />
      <WarningHelp />
    </aside>
  );
}

/** What the host sees until the first device has joined. */
export function InviteWelcome() {
  const invite = useInvite();
  return (
    <section className="welcome panel glass enter">
      <div className="welcome-grid">
        <div className="stack">
          <h1>Connect your first device</h1>
          <ol className="steps">
            <li>Connect the phone or computer to the same Wi-Fi as this one.</li>
            <li>
              <span>
                Scan the code with its camera, or open{' '}
                <b className="address">{invite?.url ?? 'the address'}</b> in a browser.
              </span>
            </li>
            <li>Tap Join. If it asks for the PIN, enter the one shown here.</li>
          </ol>
          <WarningHelp />
        </div>
        <div className="stack">
          <QrCode invite={invite} />
          <Pin invite={invite} />
        </div>
      </div>
    </section>
  );
}
