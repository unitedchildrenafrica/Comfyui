import { promises as fs } from "node:fs";
import path from "node:path";
import { normalizeMegaMessages } from "../mega";
import { config } from "./config";

// Die Texte, die zusammen mit dem Mega-Link an den Kunden gehen (im Check-Tab änderbar).

const file = () => config.dataPath("mega-messages.json");

export async function getMegaMessages(): Promise<string[]> {
  try {
    return normalizeMegaMessages(JSON.parse(await fs.readFile(file(), "utf8")));
  } catch {
    return normalizeMegaMessages(null);
  }
}

export async function saveMegaMessages(raw: unknown[]): Promise<string[]> {
  const messages = normalizeMegaMessages(raw);
  const target = file();
  await fs.mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(messages, null, 1));
  await fs.rename(tmp, target);
  return messages;
}
