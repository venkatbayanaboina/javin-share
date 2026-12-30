import {
  File,
  FileArchive,
  FileAudio,
  FileImage,
  FileText,
  FileVideo,
  Laptop,
  Smartphone,
  Tablet,
} from 'lucide-react';
import type { DeviceKind } from '../../../backend/src/protocol.ts';

export function DeviceIcon({ kind, size = 28 }: { kind: DeviceKind; size?: number }) {
  const Icon = { phone: Smartphone, tablet: Tablet, computer: Laptop }[kind];
  return <Icon size={size} strokeWidth={1.7} aria-hidden />;
}

const BY_EXTENSION: [RegExp, typeof File][] = [
  [/\.(zip|rar|7z|gz|tar|dmg|iso)$/i, FileArchive],
  [/\.(pdf|docx?|txt|md|rtf|odt|pages|xlsx?|csv|pptx?|key)$/i, FileText],
  [/\.(jpe?g|png|gif|webp|heic|svg|bmp|tiff?)$/i, FileImage],
  [/\.(mp4|mov|mkv|avi|webm|m4v)$/i, FileVideo],
  [/\.(mp3|wav|flac|m4a|ogg|aac)$/i, FileAudio],
];

export function FileIcon({ name, warm }: { name: string; warm?: boolean }) {
  const Icon = BY_EXTENSION.find(([pattern]) => pattern.test(name))?.[1] ?? File;
  return (
    <span className={warm ? 'file-icon warm' : 'file-icon'}>
      <Icon size={20} strokeWidth={1.8} aria-hidden />
    </span>
  );
}
