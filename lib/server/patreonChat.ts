import { findPatreonMember, patreonChatUrl } from "../patreon";
import { type Snapshot, getSnapshot, patreonConfigured, startPatreonLoop, syncPatreon } from "./patreon";

// „Zum Chat“: vom Kundennamen am Set zum Patreon-Chat des Kunden. Grundlage ist die Mitgliederliste,
// die der Circle-Tab ohnehin von Patreon holt (DATA_DIR/patreon-members.json).

export interface ChatInfo {
  chatUrl: string | null;
  /** Kunde eingetragen, aber unter den Mitgliedern nicht (eindeutig) gefunden */
  chatMissing: boolean;
}

interface State {
  snap: Snapshot | null;
  readAt: number;
  triedSyncAt: number;
}
const g = globalThis as unknown as { __patreonChat?: State };
const st = (g.__patreonChat ??= { snap: null, readAt: 0, triedSyncAt: 0 });

const READ_AGAIN_MS = 15_000;
const SYNC_AFTER_MS = 60 * 60_000;
const SYNC_RETRY_MS = 10 * 60_000;

/** Gemerkten Stand verwerfen (nach einer neuen Abfrage; Tests) */
export function forgetPatreonChats() {
  st.readAt = 0;
}

/** Liefert eine Funktion Kundenname → Chat. Ohne Patreon-Daten gibt es weder Chat noch „nicht gefunden“. */
export async function patreonChats(): Promise<(customer: string) => ChatInfo> {
  if (Date.now() - st.readAt > READ_AGAIN_MS) {
    st.snap = await getSnapshot();
    st.readAt = Date.now();
  }
  const snap = st.snap;
  if (patreonConfigured()) {
    startPatreonLoop();
    // Liste veraltet, oder noch vom Stand ohne User-Nummern: im Hintergrund neu holen
    const stale = !snap || Date.now() - snap.syncedAt > SYNC_AFTER_MS || snap.members.some((m) => m.userId === undefined);
    if (stale && Date.now() - st.triedSyncAt > SYNC_RETRY_MS) {
      st.triedSyncAt = Date.now();
      syncPatreon()
        .then(forgetPatreonChats)
        .catch(() => {});
    }
  }
  return (customer) => {
    if (!snap || !customer.trim()) return { chatUrl: null, chatMissing: false };
    const member = findPatreonMember(snap.members, customer);
    const chatUrl = member ? patreonChatUrl(snap.campaignId, member) : null;
    return { chatUrl, chatMissing: !chatUrl };
  };
}
