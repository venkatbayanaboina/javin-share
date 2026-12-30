import { useState } from 'react';
import type { Transfer } from '../../../backend/src/protocol.ts';
import { countFiles, formatSize } from '../lib/format.ts';
import { totalBytes } from '../lib/session-client.ts';
import type { SessionClient } from '../lib/session-client.ts';
import { Dialog } from './Dialog.tsx';
import { FileRow } from './FileRow.tsx';

/** Someone wants to send files to this device. */
export function Offer({ client, transfer }: { client: SessionClient; transfer: Transfer }) {
  const [trust, setTrust] = useState(false);
  const { files, sender } = transfer;

  function accept() {
    if (trust) client.trust(sender.id);
    client.answer(transfer.id, true);
  }

  return (
    <Dialog
      title={`${sender.name} wants to send you ${files.length === 1 ? 'a file' : countFiles(files.length)}`}
    >
      <ul className="files">
        {files.map((file) => (
          <FileRow key={file.id} name={file.name} size={file.size} warm />
        ))}
      </ul>
      {files.length > 1 && (
        <p className="muted small num" style={{ marginTop: 8 }}>
          {formatSize(totalBytes(transfer))} in total
        </p>
      )}
      <label className="check" style={{ marginTop: 8 }}>
        <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} />
        Always accept from {sender.name} in this session
      </label>
      <div className="dialog-actions" style={{ marginTop: 12 }}>
        <button className="btn" onClick={() => client.answer(transfer.id, false)}>
          Decline
        </button>
        <button className="btn btn-primary" onClick={accept}>
          Accept
        </button>
      </div>
    </Dialog>
  );
}
