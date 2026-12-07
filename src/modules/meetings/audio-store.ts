import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { MeetingAudioStore } from './types.js';

const PREFIX = 'file:';

export function createFileAudioStore(baseDir: string): MeetingAudioStore {
  const root = path.resolve(baseDir);
  return {
    async save(meetingId, data, ext) {
      const safeExt = ext.replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'ogg';
      const rel = `meetings/${meetingId}/${Date.now()}-${randomBytes(4).toString('hex')}.${safeExt}`;
      const abs = path.join(root, rel);
      await mkdir(path.dirname(abs), { recursive: true });
      await writeFile(abs, data);
      return `${PREFIX}${rel}`;
    },
    async read(ref) {
      if (!ref.startsWith(PREFIX)) throw new Error('not a stored file');
      const abs = path.resolve(root, ref.slice(PREFIX.length));
      if (!abs.startsWith(root + path.sep)) throw new Error('invalid media path');
      return readFile(abs);
    },
  };
}
