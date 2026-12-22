"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CopyButton } from "@/components/notes/bits";
import { ErrorBox, ProgressBar } from "@/components/ui";
import { api, loadLocal, saveLocal } from "@/lib/client";
import { MEGA_MESSAGES_DEFAULT, MEGA_MESSAGE_MAX, type MegaFolder, type MegaUpload, cleanMegaName, megaActive, megaMessage } from "@/lib/mega";

const TARGET_KEY = "pf.mega.target";
const MESSAGE_KEY = "pf.mega.message";
const mb = (b: number) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);
const files = (n: number) => `${n} ${n === 1 ? "Datei" : "Dateien"}`;

interface Listing {
  path: MegaFolder[];
  folders: MegaFolder[];
}

const fetchListing = (id: string, fresh = false) => api<Listing>(`/api/mega?${new URLSearchParams({ folders: "1", id, ...(fresh ? { fresh: "1" } : {}) })}`);

/**
 * Ein Set aus dem Check-Tab zu Mega hochladen: beim ersten Mal anmelden, dann den Zielordner
 * durchklicken und „Hier hochladen“. Der Upload selbst läuft auf dem Server weiter.
 */
export function MegaDialog({ set, customer, count, bytes, wm, onClose, onStarted }: { set: string; customer?: string; count: number; bytes: number; wm: boolean; onClose: () => void; onStarted: (u: MegaUpload) => void }) {
  const [account, setAccount] = useState<{ connected: boolean; email: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Anmeldung
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  // Zielordner
  const [listing, setListing] = useState<Listing | null>(null);
  const [name, setName] = useState(set);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");

  const [syncing, setSyncing] = useState(false);
  /** Ordner, der gerade angezeigt wird */
  const hereId = useRef("");

  /** Ordner anzeigen – kommt aus dem Stand, den der Server schon im Speicher hat, und ist deshalb sofort da */
  const open = useCallback(async (id: string) => {
    setError(null);
    setBusy(true);
    try {
      setListing(await fetchListing(id));
      hereId.current = id;
      saveLocal(TARGET_KEY, { id });
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  /**
   * Im Hintergrund mit Mega abgleichen (dort inzwischen angelegte Ordner). Das dauert bei einem vollen
   * Konto, deshalb bleibt die Liste dabei bedienbar und wird erst danach aufgefrischt.
   */
  const sync = useCallback(async () => {
    setSyncing(true);
    try {
      const id = hereId.current;
      const fresh = await fetchListing(id, true);
      if (hereId.current === id) setListing(fresh);
      else {
        // inzwischen weitergeklickt: diesen Ordner aus dem frischen Stand zeigen
        const now = hereId.current;
        const l = await fetchListing(now);
        if (hereId.current === now) setListing(l);
      }
    } catch {
      const a = await api<{ connected: boolean; email: string | null }>("/api/mega").catch(() => null);
      if (a && !a.connected) {
        // Sitzung abgelaufen → zurück zur Anmeldung
        setListing(null);
        setAccount(a);
      } else if (a) {
        // den angezeigten Ordner gibt es bei Mega nicht mehr → zurück nach oben
        const still = await fetchListing(hereId.current).catch(() => null);
        if (still) setListing(still);
        else await open("");
      }
    } finally {
      setSyncing(false);
    }
  }, [open]);

  /** Zuletzt benutzter Zielordner – gibt es ihn nicht mehr, die oberste Ebene */
  const openLast = useCallback(async () => {
    const last = loadLocal<{ id: string }>(TARGET_KEY, { id: "" }).id;
    if (!(last && (await open(last))) && !(await open(""))) {
      // Sitzung abgelaufen → zurück zur Anmeldung
      const a = await api<{ connected: boolean; email: string | null }>("/api/mega").catch(() => null);
      if (a) setAccount(a);
      return;
    }
    void sync();
  }, [open, sync]);

  useEffect(() => {
    api<{ connected: boolean; email: string | null }>("/api/mega")
      .then((a) => {
        setAccount(a);
        if (a.connected) openLast();
      })
      .catch((err) => setError((err as Error).message));
  }, [openLast]);

  const login = async () => {
    setBusy(true);
    setError(null);
    try {
      const a = await api<{ connected: boolean; email: string | null }>("/api/mega", { method: "POST", json: { action: "login", email, password, code } });
      setPassword("");
      setCode("");
      setAccount(a);
      setBusy(false);
      await openLast();
    } catch (err) {
      // Bei einem sehr vollen Konto kann die Anmeldung länger dauern, als die Verbindung wartet –
      // dann ist sie auf dem Server vielleicht trotzdem durchgegangen
      const a = await api<{ connected: boolean; email: string | null }>("/api/mega").catch(() => null);
      setBusy(false);
      if (a?.connected) {
        setPassword("");
        setCode("");
        setAccount(a);
        await openLast();
      } else setError((err as Error).message);
    }
  };

  const logout = async () => {
    if (!window.confirm("Mega trennen?\n\nBei Mega bleibt alles, wie es ist. Für den nächsten Upload meldest du dich neu an.")) return;
    setBusy(true);
    await api("/api/mega", { method: "POST", json: { action: "logout" } }).catch(() => {});
    setListing(null);
    setAccount({ connected: false, email: null });
    setBusy(false);
  };

  const here = listing ? listing.path[listing.path.length - 1] : null;
  const pathText = listing ? listing.path.map((p) => p.name).join(" / ") : "";
  const cleanName = cleanMegaName(name);
  const exists = !!cleanName && !!listing?.folders.some((f) => f.name === cleanName);

  const addFolder = async () => {
    if (!here || !cleanMegaName(newName)) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ folder: MegaFolder }>("/api/mega", { method: "POST", json: { action: "mkdir", parentId: here.id, name: newName } });
      setAdding(false);
      setNewName("");
      setBusy(false);
      await open(r.folder.id);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const start = async () => {
    if (!here || !cleanName) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ upload: MegaUpload }>("/api/mega", { method: "POST", json: { action: "upload", set, name: cleanName, targetId: here.id, targetPath: pathText, wm } });
      onStarted(r.upload);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/70 md:items-center" role="dialog" aria-modal="true" aria-label="Zu Mega hochladen" onClick={onClose}>
      <div className="card flex max-h-[90dvh] w-full max-w-md flex-col gap-3 rounded-b-none p-4 md:rounded-b-2xl" style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }} onClick={(e) => e.stopPropagation()}>
        <div>
          <h2 className="font-semibold">☁ Zu Mega hochladen</h2>
          <p className="truncate text-xs text-muted">
            Set „{set}“{customer ? ` · 👤 ${customer}` : ""} · {files(count)}
            {bytes ? ` · ${mb(bytes)}` : ""}
            {wm ? " · 💧 mit Wasserzeichen" : ""}
          </p>
        </div>
        {error && <ErrorBox>{error}</ErrorBox>}
        {!account && !error && <p className="text-sm text-muted">Lade …</p>}

        {account && !account.connected && (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              login();
            }}
          >
            <p className="text-sm text-soft">
              Einmal mit deinem Mega-Konto anmelden. Die Anmeldung läuft über MEGAcmd, das offizielle Programm von Mega. Gespeichert wird nur die Sitzung auf deinem Server, nicht das Passwort.
            </p>
            <label className="block text-sm">
              <span className="mb-1 block text-muted">E-Mail bei Mega</span>
              <input className="input" type="email" autoComplete="username" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block text-muted">Passwort</span>
              <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block text-muted">Zwei-Faktor-Code (falls bei Mega eingeschaltet – empfohlen)</span>
              <input className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6 Ziffern" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
            </label>
            <button type="submit" className="btn btn-primary w-full" disabled={busy || !email.trim() || !password}>
              {busy ? "Melde an …" : "Bei Mega anmelden"}
            </button>
          </form>
        )}

        {account?.connected && (
          <>
            <label className="block text-sm">
              <span className="mb-1 block text-muted">Ordnername bei Mega</span>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
            </label>

            <div className="flex min-h-0 flex-1 flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm text-muted">Wohin?</p>
                {listing && (
                  <button type="button" className="min-h-9 px-1 text-xs text-muted underline disabled:no-underline" disabled={syncing} onClick={sync}>
                    {syncing ? "gleiche mit Mega ab …" : "↻ Aktualisieren"}
                  </button>
                )}
              </div>
              {listing && (
                <nav className="flex flex-wrap items-center gap-1 text-sm" aria-label="Pfad bei Mega">
                  {listing.path.map((p, i) => (
                    <span key={p.id || "root"} className="flex items-center gap-1">
                      {i > 0 && (
                        <span className="text-muted" aria-hidden>
                          ›
                        </span>
                      )}
                      <button
                        type="button"
                        className={`min-h-9 rounded-lg px-2 ${i === listing.path.length - 1 ? "bg-accent/20 font-medium text-text" : "text-accent underline"}`}
                        disabled={busy || i === listing.path.length - 1}
                        onClick={() => open(p.id)}
                      >
                        {i === 0 ? "☁ Cloud" : p.name}
                      </button>
                    </span>
                  ))}
                </nav>
              )}
              <ul className="min-h-24 flex-1 space-y-1 overflow-y-auto rounded-xl border border-line bg-bg p-1">
                {!listing && !error && <li className="p-3 text-sm text-muted">Lade Ordner … (nur beim ersten Mal nach einem Server-Neustart dauert das etwas)</li>}
                {listing && !listing.folders.length && <li className="p-3 text-sm text-muted">Keine Unterordner hier.</li>}
                {listing?.folders.map((f) => (
                  <li key={f.id}>
                    <button type="button" className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-sm active:bg-line" disabled={busy} onClick={() => open(f.id)}>
                      <span aria-hidden>📁</span>
                      <span className="min-w-0 flex-1 truncate">{f.name}</span>
                      <span className="text-muted" aria-hidden>
                        ›
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {adding ? (
                <form
                  className="flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    addFolder();
                  }}
                >
                  <input className="input flex-1" autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Name des neuen Ordners" aria-label="Name des neuen Ordners" maxLength={120} />
                  <button type="submit" className="btn btn-ghost shrink-0" disabled={busy || !cleanMegaName(newName)}>
                    Anlegen
                  </button>
                </form>
              ) : (
                <button type="button" className="btn btn-ghost w-full" disabled={busy || !listing} onClick={() => setAdding(true)}>
                  + Neuer Ordner hier
                </button>
              )}
            </div>

            {exists && <p className="text-xs text-amber-200">Den Ordner „{cleanName}“ gibt es hier schon. Es wird nur ergänzt, was dort noch fehlt.</p>}
            <button type="button" className="btn btn-primary min-h-12 w-full" disabled={busy || !listing || !cleanName} onClick={start}>
              {here ? `Hier hochladen (${here.id ? here.name : "Cloud"})` : "Hier hochladen"}
            </button>
            <p className="text-xs text-muted">Der Upload läuft auf dem Server weiter, auch wenn du die Seite schließt. Den Link bekommst du, sobald alles oben ist.</p>
          </>
        )}

        <div className="flex items-center gap-3">
          <button type="button" className="btn btn-ghost flex-1" onClick={onClose}>
            Abbrechen
          </button>
          {account?.connected && (
            <button type="button" className="min-h-11 px-2 text-xs text-muted underline" disabled={busy} onClick={logout}>
              {account.email} trennen
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

const STATUS: Record<MegaUpload["status"], string> = { queued: "wartet", running: "lädt hoch", done: "fertig", error: "Fehler", cancelled: "abgebrochen" };

/**
 * Link zusammen mit einer Nachricht für den Kunden kopieren: einen der drei Texte wählen, dann kopieren –
 * in der Zwischenablage landet „Text, Leerzeile, Link“. Die Texte lassen sich ändern (gelten für alle Geräte).
 */
function MegaShare({ link, messages, choice, onChoice, onSave }: { link: string; messages: string[]; choice: number; onChoice: (i: number) => void; onSave: (i: number, text: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    if (draft === null) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(choice, draft);
      setDraft(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost min-h-11 w-full text-sm" aria-expanded={false} onClick={() => setOpen(true)}>
        💬 Mit Nachricht kopieren
      </button>
    );
  }
  return (
    <div className="space-y-2 rounded-xl border border-line p-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted">Nachricht wählen</p>
        <button type="button" className="min-h-9 px-1 text-xs text-muted underline" aria-expanded onClick={() => setOpen(false)}>
          einklappen
        </button>
      </div>
      {draft === null ? (
        <>
          <div className="space-y-1.5" role="radiogroup" aria-label="Nachricht wählen">
            {messages.map((text, i) => (
              <button
                key={i}
                type="button"
                role="radio"
                aria-checked={i === choice}
                className={`flex min-h-11 w-full items-start gap-2 rounded-lg border p-2 text-left text-sm ${i === choice ? "border-accent bg-accent/15 text-text" : "border-line text-soft"}`}
                onClick={() => onChoice(i)}
              >
                <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-xs ${i === choice ? "border-accent bg-accent text-white" : "border-line text-muted"}`} aria-hidden>
                  {i === choice ? "✓" : i + 1}
                </span>
                <span className="min-w-0 flex-1 whitespace-pre-line break-words">{text}</span>
              </button>
            ))}
          </div>
          <p className="text-xs text-muted">Kopiert wird: der Text, eine Leerzeile, dann der Link.</p>
          <div className="flex gap-2">
            <CopyButton text={megaMessage(messages[choice] ?? "", link)} label="📋 Nachricht + Link kopieren" className="min-h-11 flex-1 !bg-accent !text-white" />
            <button type="button" className="btn btn-ghost px-3 text-sm" onClick={() => setDraft(messages[choice] ?? "")}>
              ✎ Text ändern
            </button>
          </div>
        </>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <textarea className="input min-h-32 text-sm" value={draft} maxLength={MEGA_MESSAGE_MAX} onChange={(e) => setDraft(e.target.value)} aria-label={`Text ${choice + 1}`} autoFocus />
          <p className="text-xs text-muted">Der Link kommt automatisch mit einer Leerzeile darunter. Leer speichern holt den Vorschlag zurück.</p>
          {error && <p className="text-xs text-red-300">{error}</p>}
          <div className="flex gap-2">
            <button type="submit" className="btn btn-primary min-h-11 flex-1" disabled={saving}>
              {saving ? "Speichere …" : "Speichern"}
            </button>
            <button type="button" className="btn btn-ghost min-h-11 px-3" disabled={saving} onClick={() => setDraft(null)}>
              Abbrechen
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Laufende und letzte Mega-Uploads mit Fortschritt und Freigabe-Link */
export function MegaUploads({ uploads, onChange }: { uploads: MegaUpload[]; onChange: () => void }) {
  const [showAll, setShowAll] = useState(false);
  const [messages, setMessages] = useState<string[]>([...MEGA_MESSAGES_DEFAULT]);
  const [choice, setChoice] = useState(0);
  const hasLink = uploads.some((u) => u.link);
  useEffect(() => {
    if (!hasLink) return;
    const saved = loadLocal<{ i: number }>(MESSAGE_KEY, { i: 0 }).i;
    setChoice(Number.isInteger(saved) && saved >= 0 && saved < MEGA_MESSAGES_DEFAULT.length ? saved : 0);
    api<{ messages: string[] }>("/api/mega?messages=1")
      .then((r) => setMessages(r.messages))
      .catch(() => {});
  }, [hasLink]);
  const choose = (i: number) => {
    setChoice(i);
    saveLocal(MESSAGE_KEY, { i });
  };
  const saveMessage = async (i: number, text: string) => {
    const r = await api<{ messages: string[] }>("/api/mega", { method: "POST", json: { action: "messages", messages: messages.map((m, j) => (j === i ? text : m)) } });
    setMessages(r.messages);
  };
  if (!uploads.length) return null;
  const act = async (action: "cancel" | "forget", id: string) => {
    await api("/api/mega", { method: "POST", json: { action, id } }).catch(() => {});
    onChange();
  };
  const shown = showAll ? uploads : uploads.slice(0, 3);
  return (
    <section className="card space-y-3 p-3" aria-label="Mega-Uploads">
      <h2 className="text-sm font-semibold">☁ Mega-Uploads</h2>
      <ul className="space-y-3">
        {shown.map((u) => {
          const active = megaActive(u);
          const handled = u.done + u.skipped;
          return (
            <li key={u.id} className="space-y-2 rounded-xl border border-line bg-bg p-3">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{u.name}</p>
                  {u.customer && <p className="truncate text-sm font-medium text-accent">👤 {u.customer}</p>}
                  <p className="truncate text-xs text-muted">
                    {u.targetPath || "Cloud"}
                    {u.wm ? " · 💧" : ""} · {new Date(u.createdAt).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                  </p>
                </div>
                <span className={`shrink-0 rounded-full border px-2 py-0.5 text-xs ${u.status === "done" ? "border-emerald-500/40 text-emerald-300" : u.status === "error" ? "border-red-500/50 text-red-300" : u.status === "cancelled" ? "border-line text-muted" : "border-accent/50 text-accent"}`}>
                  {STATUS[u.status]}
                </span>
              </div>
              {active && (
                <>
                  <ProgressBar value={u.bytesDone} max={u.bytes || 1} />
                  <p className="text-xs text-soft">
                    {u.status === "queued" ? "wartet auf den laufenden Upload · " : ""}
                    {handled} / {u.total} hochgeladen{u.bytes ? ` · ${Math.min(100, Math.round((u.bytesDone / u.bytes) * 100))} %` : ""}
                  </p>
                </>
              )}
              {!active && (
                <p className="text-xs text-soft">
                  {files(u.done)} hochgeladen
                  {u.skipped ? ` · ${u.skipped} lagen schon dort` : ""}
                  {u.status !== "done" && handled < u.total ? ` · ${u.total - handled - u.failed.length} fehlen noch` : ""}
                </p>
              )}
              {u.error && <p className="text-xs text-red-300">{u.error}</p>}
              {u.failed.length > 0 && (
                <details className="text-xs text-amber-200">
                  <summary className="min-h-9 cursor-pointer py-2">{files(u.failed.length)} nicht hochgeladen</summary>
                  <ul className="space-y-0.5 text-muted">
                    {u.failed.slice(0, 20).map((f) => (
                      <li key={f} className="break-all">
                        {f}
                      </li>
                    ))}
                    {u.failed.length > 20 && <li>… und {u.failed.length - 20} weitere</li>}
                  </ul>
                </details>
              )}
              {u.link && (
                <div className="space-y-2">
                  <input className="input text-sm" readOnly value={u.link} aria-label={`Freigabe-Link für ${u.name}`} onFocus={(e) => e.currentTarget.select()} />
                  <div className="flex gap-2">
                    <CopyButton text={u.link} label="📋 Link kopieren" className="min-h-11 flex-1 !bg-accent !text-white" />
                    <a className="btn btn-ghost px-3 text-sm" href={u.link} target="_blank" rel="noreferrer">
                      Öffnen
                    </a>
                  </div>
                  <MegaShare link={u.link} messages={messages} choice={choice} onChoice={choose} onSave={saveMessage} />
                  {u.chatUrl ? (
                    <a className="btn btn-ghost min-h-11 w-full text-center text-sm" href={u.chatUrl} target="_blank" rel="noreferrer">
                      💬 Zum Patreon-Chat{u.customer ? ` von ${u.customer}` : ""}
                    </a>
                  ) : u.chatMissing ? (
                    <p className="text-xs text-amber-200">
                      „{u.customer}“ steht so nicht (eindeutig) bei deinen Patreon-Mitgliedern. Im Set auf „✎ Kunde ändern“ und Name oder E-Mail genau wie bei Patreon eintragen – dann erscheint hier „Zum Chat“.
                    </p>
                  ) : null}
                </div>
              )}
              <div className="flex justify-end">
                {active ? (
                  <button type="button" className="min-h-11 px-2 text-xs text-red-300 underline" onClick={() => act("cancel", u.id)}>
                    Abbrechen
                  </button>
                ) : (
                  <button type="button" className="min-h-11 px-2 text-xs text-muted underline" onClick={() => act("forget", u.id)}>
                    Aus der Liste nehmen
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {uploads.length > 3 && (
        <button type="button" className="min-h-11 w-full text-sm text-accent underline" onClick={() => setShowAll((v) => !v)}>
          {showAll ? "Weniger zeigen" : `Alle ${uploads.length} zeigen`}
        </button>
      )}
    </section>
  );
}
