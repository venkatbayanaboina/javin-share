import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Welcome } from '../../backend/src/protocol.ts';
import { Join } from './components/Join.tsx';
import { Message } from './components/Message.tsx';
import { Session } from './components/Session.tsx';
import { Header } from './components/Header.tsx';
import { getWelcome, openSession } from './lib/api.ts';
import { SessionClient } from './lib/session-client.ts';

export function App() {
  const client = useMemo(() => new SessionClient(), []);
  const { phase } = useSyncExternalStore(client.subscribe, client.getSnapshot);
  const [welcome, setWelcome] = useState<Welcome | null>(null);
  const [joined, setJoined] = useState(false);
  const [error, setError] = useState('');
  const lastRefusal = useRef(0);

  const enter = useCallback(() => {
    setJoined(true);
    client.connect();
  }, [client]);

  const load = useCallback(async () => {
    setError('');
    try {
      const answer = await getWelcome();
      if (answer.hostComputer) await openSession();
      setWelcome(answer);
      if (answer.hostComputer || answer.member) enter();
    } catch (err) {
      setError((err as Error).message);
    }
  }, [enter]);

  useEffect(() => void load(), [load]);

  // The server was restarted, or this device was removed. The host computer can simply enter
  // again; twice in a row means that the browser does not keep the cookie.
  useEffect(() => {
    if (phase !== 'refused') return;
    setJoined(false);
    const again = Date.now() - lastRefusal.current < 5000;
    lastRefusal.current = Date.now();
    if (again) setError('This browser does not keep cookies, which JAVIN FileShare needs.');
    else void load();
  }, [phase, load]);

  let page;
  if (error) {
    page = (
      <Message title="Can't reach the host computer" text={error}>
        <button className="btn btn-primary btn-wide" onClick={() => void load()}>
          Try again
        </button>
      </Message>
    );
  } else if (phase === 'ended') {
    page = (
      <Message
        title="The session has ended"
        text="Files you received are in this device's downloads. To share again, start JAVIN FileShare on the host computer."
      />
    );
  } else if (phase === 'left') {
    page = (
      <Message
        title="You left the session"
        text="Files you received are in this device's downloads."
      >
        <button className="btn btn-primary btn-wide" onClick={enter}>
          Join again
        </button>
      </Message>
    );
  } else if (phase === 'removed') {
    page = (
      <Message
        title="You were removed from the session"
        text="The host computer disconnected this device. Ask for a new PIN if that was a mistake."
      />
    );
  } else if (!welcome) {
    page = null;
  } else if (!joined) {
    page = <Join hostName={welcome.hostName} onJoined={enter} />;
  } else {
    return <Session client={client} hostName={welcome.hostName} />;
  }

  return (
    <div className="shell">
      <div className="backdrop" />
      <Header />
      <main className="center">{page}</main>
    </div>
  );
}
