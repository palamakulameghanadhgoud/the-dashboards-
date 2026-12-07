import type { Api } from 'grammy';
import type { AudioFetcher } from '../../modules/intake/types.js';

const MAX_BYTES = 20 * 1024 * 1024;

const MIME: Record<string, string> = {
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  wav: 'audio/wav',
  webm: 'audio/webm',
  flac: 'audio/flac',
};

export function createTelegramAudioFetcher(api: Api, token: string): AudioFetcher {
  return {
    async download(fileId) {
      const file = await api.getFile(fileId);
      if (!file.file_path) throw new Error('telegram file has no path');
      if (file.file_size && file.file_size > MAX_BYTES) throw new Error('telegram file too large');
      const res = await fetch(`https://api.telegram.org/file/bot${token}/${file.file_path}`);
      if (!res.ok) throw new Error(`telegram file download failed with HTTP ${res.status}`);
      const data = Buffer.from(await res.arrayBuffer());
      if (data.length > MAX_BYTES) throw new Error('telegram file too large');
      const rawExt = file.file_path.split('.').pop()?.toLowerCase() ?? 'ogg';
      const ext = rawExt === 'oga' || !(rawExt in MIME) ? 'ogg' : rawExt;
      return { data, filename: `voice.${ext}`, mimeType: MIME[ext] ?? 'audio/ogg' };
    },
  };
}
