import { describe, expect, it } from "vitest";
import { aria2ErrorText, parseAria2Progress } from "@/lib/server/downloads";

describe("aria2-Fortschritt", () => {
  it("liest die letzte Zeile der Zusammenfassung", () => {
    const out = ` *** Download Progress Summary ***\n[#7e98c4 19MiB/242MiB(8%) CN:16 DL:29MiB ETA:7s]\nFILE: x\n[#7e98c4 1.2GiB/14GiB(8%) CN:16 DL:180MiB ETA:1m]\n`;
    const p = parseAria2Progress(out)!;
    expect(p.received).toBeCloseTo(1.2 * 1024 ** 3);
    expect(p.total).toBeCloseTo(14 * 1024 ** 3);
    expect(p.speed).toBeCloseTo(180 * 1024 ** 2);
  });
  it("Anfang ohne Gesamtgröße und ohne DL", () => {
    expect(parseAria2Progress("[#abc 0B/0B CN:1]")).toEqual({ received: 0, total: null, speed: 0 });
    expect(parseAria2Progress("nichts")).toBeNull();
  });
});

describe("aria2-Fehlertext", () => {
  it("nimmt den Fehlercode statt „see the log file“", () => {
    const out = `12/03 19:28:03 [ERROR] CUID#7 - Download aborted. URI=https://x
Exception: [AbstractCommand.cc:351] errorCode=24 URI=https://x
  -> [HttpSkipResponseCommand.cc:215] errorCode=24 Authorization failed.
If there are any errors, then see the log file. See '-l' option in help/man page for details.`;
    expect(aria2ErrorText(24, out)).toMatch(/^Zugriff verweigert.*Authorization failed\.$/);
    expect(aria2ErrorText(22, "nichts")).toMatch(/z\. B\. zu viele Anfragen/);
  });
});
