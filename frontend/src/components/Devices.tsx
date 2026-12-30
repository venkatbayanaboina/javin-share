import { Check, X } from 'lucide-react';
import type { Device, Transfer } from '../../../backend/src/protocol.ts';
import { receivedBytes, totalBytes } from '../lib/session-client.ts';
import { DeviceIcon } from './icons.tsx';

function Ring({ value }: { value: number }) {
  return (
    <svg className="progress-ring" viewBox="0 0 80 80" aria-hidden>
      <circle className="track" cx="40" cy="40" r="38" />
      <circle
        className="value"
        cx="40"
        cy="40"
        r="38"
        pathLength={100}
        style={{ strokeDashoffset: 100 - value * 100 }}
      />
    </svg>
  );
}

/** Everyone else in the session. While this device sends, each one shows how far it is. */
export function Devices(props: { devices: Device[]; sending: Transfer | undefined }) {
  const { sending } = props;
  return (
    <ul className="devices" aria-label="Connected devices">
      {props.devices.map((device) => {
        const answer = sending?.receivers.find((r) => r.id === device.id)?.answer;
        const share =
          sending && answer === 'accepted' && sending.status !== 'offered'
            ? receivedBytes(sending, device.id) / Math.max(1, totalBytes(sending))
            : null;
        const note = !device.online
          ? 'Reconnecting'
          : answer === 'pending'
            ? 'Asked'
            : answer === 'declined'
              ? 'Declined'
              : share !== null
                ? share >= 1
                  ? 'Received'
                  : `${Math.floor(share * 100)}%`
                : answer === 'accepted'
                  ? 'Accepted'
                  : device.role === 'host'
                    ? 'Host'
                    : 'Connected';
        return (
          <li key={device.id} className={device.online ? 'device enter' : 'device offline'}>
            <span className="device-disc">
              {share !== null && <Ring value={share} />}
              <DeviceIcon kind={device.kind} />
              {(share === null ? answer === 'accepted' : share >= 1) && (
                <span className="device-badge">
                  <Check size={15} strokeWidth={3} aria-hidden />
                </span>
              )}
              {answer === 'declined' && (
                <span className="device-badge no">
                  <X size={15} strokeWidth={3} aria-hidden />
                </span>
              )}
            </span>
            <span className="device-name">
              <span className="clip" style={{ display: 'block' }} title={device.name}>
                {device.name}
              </span>
              <span className="device-note num">{note}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
