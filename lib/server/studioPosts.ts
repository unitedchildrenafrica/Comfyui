import { randomUUID } from "node:crypto";
import { PassThrough, Readable } from "node:stream";
import archiver from "archiver";
import { postText } from "../studio";
import { type Post, byDate, cleanPost, postFolderName } from "../studioPosts";
import { type StatRow, mergeStats, readStats } from "../studioStats";
import { StudioError, figureOf, locateOutput, locked, read, studioFile, write } from "./studio";

export const getPosts = async (): Promise<Post[]> => (await read("posts", [])).sort(byDate);

export function savePost(input: Partial<Post>): Promise<Post> {
  return locked(async () => {
    const post = cleanPost(input);
    studioFile(post.file);
    await figureOf(post.figureId);
    const posts = await read("posts", []);
    if (post.id && !posts.some((p) => p.id === post.id)) throw new StudioError("Post nicht gefunden");
    const saved = post.id ? post : { ...post, id: randomUUID().replace(/-/g, "").slice(0, 12), createdAt: Date.now() };
    await write("posts", [...posts.filter((p) => p.id !== saved.id), saved]);
    return saved;
  });
}

export const removePost = (id: string): Promise<void> => locked(async () => write("posts", (await read("posts", [])).filter((p) => p.id !== id)));

/** ZIP mit einem Ordner je Post: Video und caption.txt */
export async function exportPosts(req: Request, ids: string[]): Promise<Response> {
  const posts = (await getPosts()).filter((p) => ids.includes(p.id));
  if (!posts.length) throw new StudioError("Keine Posts gewählt");
  const files = await Promise.all(posts.map(async (p) => ({ post: p, abs: await locateOutput(p.file) })));
  const missing = files.filter((f) => !f.abs);
  if (missing.length) throw new StudioError(`Noch nicht auf dem Server: ${missing.map((f) => f.post.file.filename).join(", ")}`);

  const zip = archiver("zip", { store: true });
  const out = new PassThrough();
  zip.on("error", (err) => out.destroy(err));
  zip.pipe(out);
  const used = new Set<string>();
  for (const { post, abs } of files) {
    const base = postFolderName(post);
    let dir = base;
    for (let n = 2; used.has(dir); n++) dir = `${base}_${n}`;
    used.add(dir);
    zip.file(abs!, { name: `${dir}/${post.file.filename}` });
    zip.append(postText(post), { name: `${dir}/caption.txt` });
  }
  zip.finalize();
  req.signal.addEventListener("abort", () => zip.abort());
  return new Response(Readable.toWeb(out) as ReadableStream, {
    headers: { "content-type": "application/zip", "content-disposition": 'attachment; filename="posts.zip"', "cache-control": "no-store" },
  });
}

// --- Auswertung ---------------------------------------------------------------------------

export const getStats = () => read("stats", []);

export async function importStats(figureId: string, csv: string) {
  await figureOf(figureId);
  let parsed: ReturnType<typeof readStats>;
  try {
    parsed = readStats(csv, figureId);
  } catch (err) {
    throw new StudioError((err as Error).message);
  }
  const stats = await locked(async () => {
    const all = mergeStats(await read("stats", []), parsed.rows);
    await write("stats", all);
    return all;
  });
  return { stats, imported: parsed.rows.length, skipped: parsed.skipped, viewsColumn: parsed.viewsColumn };
}

export const clearStats = (figureId: string): Promise<StatRow[]> =>
  locked(async () => {
    const rest = (await read("stats", [])).filter((r) => r.figureId !== figureId);
    await write("stats", rest);
    return rest;
  });
