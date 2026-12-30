import { useState } from 'react';
import type { Device } from '../../../backend/src/protocol.ts';
import type { SessionClient } from '../lib/session-client.ts';
import { Dialog } from './Dialog.tsx';
import { DeviceIcon } from './icons.tsx';

export function Settings(props: {
  client: SessionClient;
  me: Device;
  others: Device[];
  onClose: () => void;
}) {
  const { client, me, others, onClose } = props;
  const [name, setName] = useState(me.name);
  const [ending, setEnding] = useState(false);
  const host = me.role === 'host';

  if (ending) {
    return (
      <Dialog title="End the session for everyone?" onClose={() => setEnding(false)}>
        <p className="muted">
          All devices are disconnected, transfers that are still running stop, and JAVIN FileShare
          closes on this computer.
        </p>
        <div className="dialog-actions">
          <button className="btn" autoFocus onClick={() => setEnding(false)}>
            Keep it open
          </button>
          <button className="btn btn-danger" onClick={() => client.endSession()}>
            End session
          </button>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog title="Session" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) client.rename(name.trim());
          onClose();
        }}
      >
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
        {host && others.length > 0 && (
          <div className="field">
            <span>Devices</span>
            <ul>
              {others.map((device) => (
                <li key={device.id} className="row" style={{ minHeight: 48 }}>
                  <DeviceIcon kind={device.kind} size={22} />
                  <span className="clip" style={{ marginRight: 'auto' }}>
                    {device.name}
                  </span>
                  <button
                    type="button"
                    className="btn btn-plain btn-small"
                    onClick={() => client.removeDevice(device.id)}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="dialog-actions" style={{ marginTop: 8 }}>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => (host ? setEnding(true) : client.leave())}
          >
            {host ? 'End session' : 'Leave session'}
          </button>
          <button className="btn btn-primary">Save name</button>
        </div>
      </form>
    </Dialog>
  );
}
