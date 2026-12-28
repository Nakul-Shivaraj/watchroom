// "125.4" seconds -> "2:05"
export function formatDuration(seconds: string | number | null | undefined): string {
  const s = Math.round(Number(seconds) || 0);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
