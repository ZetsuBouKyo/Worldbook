/** Local time as YYYYMMDD-HHMMSS, safe in file names. */
export function getTimestamp(date: Date): string {
  const parts = [
    date.getFullYear(), date.getMonth() + 1, date.getDate(),
    date.getHours(), date.getMinutes(), date.getSeconds(),
  ].map((part) => String(part).padStart(2, '0'));
  return parts.slice(0, 3).join('') + '-' + parts.slice(3).join('');
}
