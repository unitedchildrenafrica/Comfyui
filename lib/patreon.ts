// Patreon-Mitglieder (Inner Circle): Typen und reine Logik für „hat gezahlt – anschreiben“.

export interface PatreonTier {
  id: string;
  title: string;
  amountCents: number;
}

export interface PatreonMember {
  id: string;
  name: string;
  email: string;
  /** active_patron | declined_patron | former_patron | null (nie gezahlt) */
  status: string | null;
  /** ISO-Datum der letzten Abbuchung */
  lastCharge: string | null;
  /** Paid, Declined, Pending, Refunded, … */
  lastChargeStatus: string | null;
  nextCharge: string | null;
  since: string | null;
  cents: number;
  /** Abrechnungsintervall in Monaten (1 = monatlich, 12 = jährlich) */
  cadence: number | null;
  tierIds: string[];
  /** Patreon-Profil */
  url: string | null;
  /** Discord-User-ID, falls bei Patreon verbunden (alter Stand: fehlt) */
  discordId?: string | null;
  /** Patreon-User-Nummer (alter Stand: fehlt) – aus ihr ergibt sich die Adresse des Chats */
  userId?: string | null;
}

export type MemberState = "contact" | "declined" | "done" | "waiting" | "former";

export interface MemberView extends PatreonMember {
  state: MemberState;
  /** Abbuchung, für die schon „angeschrieben“ abgehakt wurde */
  ackedCharge: string | null;
}

export const isPaid = (s: string | null) => (s ?? "").toLowerCase() === "paid";

/**
 * - contact:  aktive Zahlung, für diese Abbuchung noch nicht angeschrieben
 * - done:     für die letzte Abbuchung schon angeschrieben → Pause bis zur nächsten
 * - declined: Zahlung abgelehnt (nichts schicken)
 * - waiting:  aktiv, aber noch keine erfolgreiche Abbuchung (z. B. ausstehend)
 * - former:   kein Mitglied mehr
 */
export function memberState(m: PatreonMember, ackedCharge: string | null | undefined): MemberState {
  if (m.status === "former_patron" || !m.status) return "former";
  if (m.status === "declined_patron" || (m.lastChargeStatus ?? "").toLowerCase() === "declined") return "declined";
  if (!m.lastCharge || !isPaid(m.lastChargeStatus)) return "waiting";
  return ackedCharge === m.lastCharge ? "done" : "contact";
}

export function viewMembers(members: PatreonMember[], acks: Record<string, string>, trackedTiers: string[] | null): MemberView[] {
  const tracked = trackedTiers ? new Set(trackedTiers) : null;
  const order: Record<MemberState, number> = { contact: 0, declined: 1, waiting: 2, done: 3, former: 4 };
  return members
    .filter((m) => !tracked || m.tierIds.some((t) => tracked.has(t)))
    .map((m) => ({ ...m, ackedCharge: acks[m.id] ?? null, state: memberState(m, acks[m.id]) }))
    .sort((a, b) => order[a.state] - order[b.state] || (b.lastCharge ?? "").localeCompare(a.lastCharge ?? "") || a.name.localeCompare(b.name, "de"));
}

// --- „Zum Chat“: vom Kundennamen zum Patreon-Chat ------------------------------------------

/** User-Nummer des Mitglieds; beim alten Stand ohne userId steckt sie ggf. in der Profil-Adresse (…/user?u=123) */
export function patreonUserId(m: PatreonMember): string | null {
  const id = m.userId ?? /[?&]u=(\d+)/.exec(m.url ?? "")?.[1] ?? "";
  return /^\d+$/.test(id) ? id : null;
}

const plain = (s: string | null | undefined) => (s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
/** „https://www.patreon.com/maxi“ → „maxi“ (das Kürzel hinter patreon.com, falls das Mitglied eines hat) */
const vanityOf = (url: string | null) => plain(/^https?:\/\/(?:www\.)?patreon\.com\/([^/?#]+)\/?$/i.exec(url ?? "")?.[1]).replace(/^user$/, "");

/**
 * Mitglied zu dem, was als Kunde eingetragen wurde: E-Mail, Name oder Patreon-Kürzel, jeweils ganz
 * (Groß/Klein und Leerzeichen egal). Gibt es mehrere mit demselben Namen, zählt der eine, der gerade
 * zahlt – ist auch das nicht eindeutig, lieber kein Treffer als der falsche Chat.
 */
export function findPatreonMember(members: PatreonMember[], customer: string): PatreonMember | null {
  const q = plain(customer).replace(/^@/, "");
  if (!q) return null;
  const known = members.filter((m) => patreonUserId(m));
  for (const key of [(m: PatreonMember) => plain(m.email), (m: PatreonMember) => plain(m.name), (m: PatreonMember) => vanityOf(m.url)]) {
    const hits = [...new Map(known.filter((m) => key(m) === q).map((m) => [patreonUserId(m), m])).values()];
    if (hits.length === 1) return hits[0];
    if (hits.length > 1) {
      const active = hits.filter((m) => m.status === "active_patron");
      return active.length === 1 ? active[0] : null;
    }
  }
  return null;
}

/** Adresse des Chats mit diesem Mitglied: patreon.com/messages/<Kampagne>-<User-Nummer> */
export function patreonChatUrl(campaignId: string, m: PatreonMember): string | null {
  const userId = patreonUserId(m);
  return userId && /^\d+$/.test(campaignId) ? `https://www.patreon.com/messages/${campaignId}-${userId}?mode=campaign&tab=direct-messages` : null;
}

/** Standard-Auswahl: Stufen mit „Inner Circle“ im Namen, sonst alle */
export function defaultTiers(tiers: PatreonTier[]): string[] | null {
  const ic = tiers.filter((t) => /inner\s*circle/i.test(t.title)).map((t) => t.id);
  return ic.length ? ic : null;
}

/** „2026-11-01T12:00:00.000+00:00“ → „01.11.2026“ */
export function deDate(iso: string | null): string {
  if (!iso) return "–";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
}

/**
 * Patreon neu abfragen? Kein Stand, älter als eine Stunde, oder ein Stand von vor dem Discord-Update
 * (Feld discordId fehlt überall) – sonst gäbe es bis zu einer Stunde lang keine Discord-Namen.
 */
export function needsPatreonSync(snap: { syncedAt: number; members: { discordId?: unknown }[] } | null, now: number): boolean {
  if (!snap || now - snap.syncedAt > 60 * 60_000) return true;
  return snap.members.length > 0 && snap.members.every((m) => !("discordId" in m));
}

/**
 * Discord-IDs, zu denen Namen geholt werden: nur Mitglieder der gewählten Stufen (null = alle), die noch
 * dabei sind (nicht ehemalig) – nicht alle tausend Patreon-Mitglieder. Reihenfolge bleibt, ohne Doppelte.
 */
export function discordIdsToFetch(members: { status: string | null; tierIds: string[]; discordId?: string | null }[], tracked: string[] | null): string[] {
  const t = tracked ? new Set(tracked) : null;
  const ids = members
    .filter((m) => m.discordId && m.status && m.status !== "former_patron" && (!t || m.tierIds.some((x) => t.has(x))))
    .map((m) => m.discordId as string);
  return [...new Set(ids)];
}
