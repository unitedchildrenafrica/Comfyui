// Galerie nach Tagen: Datum eines Zeitstempels in der Zeitzone des Nutzers (Client + Server).

const formatters = new Map<string, Intl.DateTimeFormat>();

/** gültige IANA-Zeitzone oder UTC */
export function safeTimeZone(tz: string | null | undefined): string {
  if (!tz) return "UTC";
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

/** „YYYY-MM-DD“ des Zeitstempels (ms) in der Zeitzone; leer bei unbekannter Zeit */
export function dayKey(ts: number, tz: string): string {
  if (!ts || !Number.isFinite(ts)) return "";
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    formatters.set(tz, f);
  }
  return f.format(new Date(ts));
}

const WEEKDAYS = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];

/** „Heute“, „Gestern“, sonst „Mo 7.12.“ (mit Jahr, wenn nicht das aktuelle) */
export function dayLabel(day: string, today: string): string {
  if (day === today) return "Heute";
  const [y, m, d] = day.split("-").map(Number);
  const [ty, tm, td] = today.split("-").map(Number);
  const date = Date.UTC(y, m - 1, d);
  if (Date.UTC(ty, tm - 1, td) - date === 86_400_000) return "Gestern";
  const wd = WEEKDAYS[new Date(date).getUTCDay()];
  return `${wd} ${d}.${m}.${y !== ty ? String(y) : ""}`;
}
