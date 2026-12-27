export interface Song {
  id: string;
  name: string;
  artist: string;
  album?: string;
  pic?: string;
  duration?: number;
  audioUrl?: string;
  sourceLabel?: string;
  source: SongSource;
  sourceType: SourceType;

}

export type SourceType = 'standard' | 'audius' | 'ccmixter' | 'archive' | 'openverse' | 'wikimedia' | 'openaudio' | 'loc' | 'custom';
export type StandardPlatform = 'wy';
export type AudiusSource = 'au';
export type CcMixterSource = 'cc';
export type ArchiveSource = 'ia';
export type OpenverseSource = 'ov' | 'jm' | 'fs';
export type WikimediaSource = 'wm';
export type OpenAudioSource = 'oa';
export type LocSource = 'loc';
export type CustomSourceKey = `c:${string}`;
export type SongSource = StandardPlatform | AudiusSource | CcMixterSource | ArchiveSource | OpenverseSource | WikimediaSource | OpenAudioSource | LocSource | CustomSourceKey;

export interface SongDetail {
  url: string;
  pic?: string;
  lrc?: string;
  name?: string;
  artist?: string;
  album?: string;
}

export interface SearchResult {
  songs: Song[];
  keyword: string;
  platform: string;
  page: number;
}

export type PlayMode = 'sequential' | 'repeat-one' | 'shuffle';

export type Page = 'home' | 'search' | 'favorites' | 'sources';

export interface ToastMessage {
  id: string;
  text: string;
  type: 'success' | 'error' | 'info';
}

export interface LyricLine {
  time: number;
  text: string;
}

export interface CacheEntry<T> {
  data: T;
  timestamp: number;
  ttl: number;
}
