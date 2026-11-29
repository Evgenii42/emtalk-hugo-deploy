export const START_BUFFER_SECONDS = 3;

// ReadyState is an estimate. Inspect only the contiguous range containing time.
export function bufferedSeconds(media, position = media.currentTime || 0) {
  const ranges = media.buffered;
  if (!ranges || !Number.isFinite(position)) return 0;
  for (let i = 0; i < ranges.length; i++) {
    if (ranges.start(i) <= position + .04 && ranges.end(i) >= position)
      return Math.max(0, ranges.end(i) - position);
  }
  return 0;
}

export function hasPlaybackBuffer(media, position, duration, seconds = START_BUFFER_SECONDS) {
  if (media.readyState < 2 || media.error) return false;
  const needed = Math.min(seconds, Math.max(0, duration - position));
  return bufferedSeconds(media, position) + .05 >= needed;
}
