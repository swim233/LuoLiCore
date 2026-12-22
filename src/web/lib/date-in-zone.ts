/** ms 这一刻在这个时区是哪一天，YYYY-MM-DD；时区名认不出时是 null */
export function dateInZone(timeZone: string, ms: number): string | null {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(ms);
  } catch {
    return null;
  }
}
