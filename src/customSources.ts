// The owner's custom sources (names only), fetched once and refreshed after
// the admin page saves. Search tabs use the key "c:<id>".
import { useSyncExternalStore } from 'react';
import { API } from './config';

export interface CustomSourceInfo { id: string; name: string }

let current: CustomSourceInfo[] = [];
const listeners = new Set<() => void>();

export function customKey(id: string): `c:${string}` {
  return `c:${id}`;
}

export function customIdFromKey(key: string): string | null {
  return key.startsWith('c:') ? key.slice(2) : null;
}

export function customSources(): CustomSourceInfo[] {
  return current;
}

export function customSourceName(key: string): string {
  const id = customIdFromKey(key);
  return current.find((source) => source.id === id)?.name || id || key;
}

export async function refreshCustomSources(): Promise<void> {
  try {
    const res = await fetch(`${API.CUSTOM}?action=list`, { cache: 'no-store' });
    const data = await res.json();
    if (data.code === 1 && Array.isArray(data.data)) {
      current = data.data.filter((s: any) => typeof s?.id === 'string' && typeof s?.name === 'string');
      listeners.forEach((listener) => listener());
    }
  } catch {}
}

export function useCustomSources(): CustomSourceInfo[] {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    () => current,
  );
}
