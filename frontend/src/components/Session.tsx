import { Settings2, WifiOff, X } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import type { SessionClient } from '../lib/session-client.ts';
import { keepAwake } from '../lib/wake-lock.ts';
import { Devices } from './Devices.tsx';
import { Header } from './Header.tsx';
import { InvitePanel, InviteWelcome } from './Invite.tsx';
import { Offer } from './Offer.tsx';
import { Send } from './Send.tsx';
import { Settings } from './Settings.tsx';
import { ActiveTransfers, EarlierTransfers, isActive } from './Transfers.tsx';

export function Session({ client, hostName }: { client: SessionClient; hostName: string }) {
  const state = useSyncExternalStore(client.subscribe, client.getSnapshot);
  const [settings, setSettings] = useState(false);
  const [problem, setProblem] = useState('');
  const [metSomeone, setMetSomeone] = useState(false);
  useEffect(() => client.onProblem(setProblem), [client]);

  const { me, devices, transfers, phase } = state;
  const busy = me !== null && transfers.some((t) => isActive(t, me.id));
  useEffect(() => (busy ? keepAwake() : undefined), [busy]);

  // Keep the page, and the files chosen on it, when the only other device drops out for a moment.
  if (devices.length > 1 && !metSomeone) setMetSomeone(true);
  if (!me) {
    return (
      <div className="shell">
        <div className="backdrop" />
        <Header />
      </div>
    );
  }

  const others = devices.filter((d) => d.id !== me.id);
  const host = me.role === 'host';
  const empty = others.length === 0 && transfers.length === 0 && !metSomeone;
  // The oldest first, so that a new offer never takes the place of the one being read.
  const offer = transfers.findLast(
    (t) =>
      (t.status === 'offered' || t.status === 'sending') &&
      t.receivers.some((r) => r.id === me.id && r.answer === 'pending') &&
      !state.trusted.has(t.sender.id),
  );
  const sending = transfers.find((t) => t.sender.id === me.id && isActive(t, me.id));

  return (
    <div className="shell">
      <div className="backdrop" />
      <Header>
        {phase === 'reconnecting' && (
          <span className="state" role="status">
            <WifiOff size={17} aria-hidden />
            Reconnecting
          </span>
        )}
        <button
          className="btn btn-me"
          onClick={() => setSettings(true)}
          aria-label={`Session and name of this device, ${me.name}`}
        >
          <Settings2 size={19} aria-hidden />
          <span className="clip">{me.name}</span>
        </button>
      </Header>

      {empty && host ? (
        <main className="center">
          <InviteWelcome />
        </main>
      ) : (
        <div className={host ? 'layout with-side' : 'layout'}>
          <main className="main">
            <section className="panel glass enter">
              {others.length > 0 ? (
                <Devices devices={others} sending={sending} />
              ) : (
                <p className="notice" style={{ marginBottom: 16 }}>
                  {host
                    ? 'No other device is connected right now.'
                    : `Waiting for ${hostName} to come back.`}
                </p>
              )}
              <Send client={client} others={others} />
            </section>
            <ActiveTransfers client={client} state={state} />
            <EarlierTransfers state={state} />
          </main>
          {host && <InvitePanel devices={devices.length} />}
        </div>
      )}

      {offer && <Offer key={offer.id} client={client} transfer={offer} />}
      {settings && (
        <Settings client={client} me={me} others={others} onClose={() => setSettings(false)} />
      )}
      <div role="alert">
        {problem && (
          <div className="toast glass enter">
            {problem}
            <button
              className="btn btn-plain btn-icon"
              aria-label="Dismiss"
              onClick={() => setProblem('')}
            >
              <X size={18} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
