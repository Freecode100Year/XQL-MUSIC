// Clips, samples and previews are not songs: anything known to run for less
// than a minute is left out of search results and skipped by the player.
export const MIN_TRACK_SECONDS = 60;

// Seconds from a number, a numeric string or "m:ss" / "h:mm:ss"; undefined
// when the source does not say, so an unknown length is never taken as short.
export function toSeconds(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  const text = String(value).trim();
  if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(text)) return undefined;
  const seconds = text.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  return seconds > 0 ? seconds : undefined;
}

export function isTooShort(value: unknown): boolean {
  const seconds = toSeconds(value);
  return seconds !== undefined && seconds < MIN_TRACK_SECONDS;
}
