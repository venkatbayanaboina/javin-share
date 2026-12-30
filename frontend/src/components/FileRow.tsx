import type { ReactNode } from 'react';
import { formatSize } from '../lib/format.ts';
import { FileIcon } from './icons.tsx';

export function FileName({ name }: { name: string }) {
  const cut = name.length > 12 ? name.length - 9 : name.length;
  return (
    <span className="file-name" title={name}>
      <span>{name.slice(0, cut)}</span>
      <span>{name.slice(cut)}</span>
    </span>
  );
}

export function FileRow(props: {
  name: string;
  size: number;
  note?: string;
  warm?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className="file">
      <FileIcon name={props.name} warm={props.warm} />
      <div style={{ minWidth: 0 }}>
        <FileName name={props.name} />
        <span className="muted small num">{props.note ?? formatSize(props.size)}</span>
      </div>
      {props.children}
    </li>
  );
}
