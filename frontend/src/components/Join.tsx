import { useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { joinWithPin } from '../lib/api.ts';
import { savedName, saveName } from '../lib/device.ts';

/** The QR code carries the PIN behind the #, which browsers never send over the network. */
function pinFromLink(): string {
  const pin = /^#pin=(\d{6})$/.exec(location.hash)?.[1] ?? '';
  if (pin) history.replaceState(null, '', location.pathname);
  return pin;
}

export function Join(props: { hostName: string; onJoined: () => void }) {
  const [pin, setPin] = useState(pinFromLink);
  const [name, setName] = useState(savedName);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pinInput = useRef<HTMLInputElement>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pin.length !== 6) {
      setError('Enter all 6 digits of the PIN.');
      pinInput.current!.focus();
      return;
    }
    setBusy(true);
    setError('');
    try {
      saveName(name.trim() || savedName());
      await joinWithPin(pin);
      props.onJoined();
    } catch (err) {
      setError((err as Error).message);
      setPin('');
      pinInput.current!.focus();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="panel glass stack enter" onSubmit={submit} noValidate>
      <div>
        <h1>Join {props.hostName}</h1>
        <p className="muted">Then you can send and receive files on this Wi-Fi.</p>
      </div>
      <label className="field">
        <span>PIN shown on the host computer</span>
        <input
          ref={pinInput}
          className="input input-pin"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          placeholder="000000"
          value={pin}
          autoFocus={!pin}
          aria-invalid={Boolean(error)}
          aria-describedby="join-error"
          onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
        />
      </label>
      <div id="join-error" role="alert" className="alert">
        {error && <p className="notice error">{error}</p>}
      </div>
      <label className="field">
        <span>Name of this device</span>
        <input
          className="input"
          maxLength={40}
          autoComplete="off"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <button className="btn btn-primary btn-wide" disabled={busy}>
        {busy ? 'Joining…' : 'Join'}
      </button>
    </form>
  );
}
