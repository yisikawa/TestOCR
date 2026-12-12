import { createReadStream, statSync } from "node:fs";
import { join } from "node:path";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import fastifyStatic from "@fastify/static";
import swagger from "@fastify/swagger";
import { Type } from "@sinclair/typebox";
import { normalizeDrivePath } from "./drive.js";

export interface PlayerSentence { text: string; startMs: number; endMs: number; part?: number }
export interface PlayerImage { part: number; url: string }
export interface PlayerPage {
  pageNo: number;
  audioUrl: string;
  durationMs: number;
  sentences: PlayerSentence[];
  images: PlayerImage[];
}

const SentenceSchema = Type.Object({
  text: Type.String(), startMs: Type.Number(), endMs: Type.Number(), part: Type.Optional(Type.Number()),
});
const ImageSchema = Type.Object({ part: Type.Number(), url: Type.String() });
const PageSchema = Type.Object({
  pageNo: Type.Number(), audioUrl: Type.String(), durationMs: Type.Number(),
  sentences: Type.Array(SentenceSchema), images: Type.Array(ImageSchema),
});
const BookSchema = Type.Object({
  slug: Type.String(), path: Type.Optional(Type.String()), title: Type.String(), totalPages: Type.Number(),
});
const ErrorSchema = Type.Object({ error: Type.String() });

export interface BookSummary { slug: string; path?: string; title: string; totalPages: number }
export interface DriveSearchFile { path: string; name: string; size: number; modifiedAt: string; slug: string }
export interface DriveFolderEntry { name: string; path: string }
export interface DriveFolderListing { path: string; parent: string | null; folders: DriveFolderEntry[] }

export interface BuildServerOptions {
  getBook: () => BookSummary;
  getAudioDir: () => string;
  resolvePageImage: (pageNo: number, part: number) => string | null;
  preparePage: (pageNo: number, prefetch?: boolean) => Promise<PlayerPage>;
  searchDrive?: (query: string, folder?: string) => Promise<DriveSearchFile[]>;
  listDriveFolders?: (path: string, refresh?: boolean) => Promise<DriveFolderListing>;
  selectBook?: (path: string) => Promise<BookSummary | null>;
  frontendRoot?: string;
  https?: { key: string; cert: string };
}

export function defaultFrontendRoot(): string {
  return join(import.meta.dirname, "..", "..", "frontend", "dist");
}

export function buildServer(options: BuildServerOptions) {
  // Fastify's typings model HTTP and HTTPS as separate instance types, so a
  // conditional construction yields an uncallable union. The runtime route API
  // is identical; pin the common FastifyInstance type here.
  const app: FastifyInstance = options.https
    ? (Fastify({ logger: false, https: options.https }) as unknown as FastifyInstance)
    : Fastify({ logger: false });
  void app.register(swagger, { openapi: { info: { title: "M0 Player", version: "0.0.1" } } });
  void app.register(fastifyStatic, { root: options.frontendRoot ?? defaultFrontendRoot(), prefix: "/" });
  const fail = (reply: FastifyReply, error: unknown, fallback: string) =>
    reply.code(500).send({ error: error instanceof Error ? error.message : fallback });
  // Routes are added in after() so the swagger onRoute hook is installed first and the
  // generated OpenAPI document actually contains them (buildServer stays synchronous).
  app.after(() => {
    app.get("/health", async () => ({ status: "ok" }));
    app.get("/api/openapi.json", async () => app.swagger());
    app.get("/api/book", { schema: { response: { 200: BookSchema } } }, async () => options.getBook());
    app.get("/api/drive/folders", async (request, reply) => {
      if (!options.listDriveFolders) return reply.code(404).send({ error: "not found" });
      const { path, refresh } = request.query as { path?: unknown; refresh?: unknown };
      const folderPath = typeof path === "string" ? path : "";
      const refreshFolders = typeof refresh === "string" && (refresh === "1" || refresh === "true");
      try {
        normalizeDrivePath(folderPath);
      } catch {
        return reply.code(400).send({ error: "invalid folder" });
      }
      try {
        return await options.listDriveFolders(folderPath, refreshFolders);
      } catch (error) {
        return fail(reply, error, "folders failed");
      }
    });
    app.get("/api/drive/search", async (request, reply) => {
      if (!options.searchDrive) return reply.code(404).send({ error: "not found" });
      const { q, folder } = request.query as { q?: unknown; folder?: unknown };
      const query = typeof q === "string" ? q : "";
      let folderPath: string | undefined;
      if (typeof folder === "string") {
        try {
          normalizeDrivePath(folder);
        } catch {
          return reply.code(400).send({ error: "invalid folder" });
        }
        folderPath = folder;
      }
      try {
        return { files: await options.searchDrive(query, folderPath) };
      } catch (error) {
        return fail(reply, error, "search failed");
      }
    });
    app.post("/api/books/select", async (request, reply) => {
      if (!options.selectBook) return reply.code(404).send({ error: "not found" });
      const { path } = (request.body ?? {}) as { path?: string };
      if (!path) return reply.code(400).send({ error: "path is required" });
      try {
        const book = await options.selectBook(path);
        if (!book) return reply.code(404).send({ error: "file not found" });
        return book;
      } catch (error) {
        return fail(reply, error, "select failed");
      }
    });
    app.post("/api/pages/:page/prepare", {
      schema: { response: { 200: PageSchema, 400: ErrorSchema, 404: ErrorSchema, 409: ErrorSchema } },
    }, async (request, reply) => {
      const { page } = request.params as { page: string };
      if (!/^\d+$/.test(page)) return reply.code(400).send({ error: "invalid page" });
      const pageNo = Number(page);
      const { totalPages } = options.getBook();
      if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > totalPages) return reply.code(404).send({ error: "page not found" });
      const body = (request.body ?? {}) as { prefetch?: unknown };
      try {
        return await options.preparePage(pageNo, body.prefetch === true);
      } catch (error) {
        if (error instanceof Error && (error.name === "SupersededError" || error.name === "AbortError")) {
          return reply.code(409).send({ error: "superseded" });
        }
        return fail(reply, error, "prepare failed");
      }
    });
    app.get("/api/pages/:page/image/:part", async (request, reply) => {
      const { page, part } = request.params as { page: string; part: string };
      if (!/^\d+$/.test(page) || !/^[01]$/.test(part)) return reply.code(404).send({ error: "image not found" });
      const pageNo = Number(page);
      const { totalPages } = options.getBook();
      if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > totalPages) {
        return reply.code(404).send({ error: "image not found" });
      }
      const path = options.resolvePageImage(pageNo, Number(part));
      if (!path) return reply.code(404).send({ error: "image not found" });
      try {
        statSync(path);
      } catch {
        return reply.code(404).send({ error: "image not found" });
      }
      return reply
        .headers({ "Cache-Control": "private, max-age=3600", "Content-Type": "image/jpeg" })
        .send(createReadStream(path));
    });
    app.get("/audio/:page.mp3", async (request, reply) => {
      const { page } = request.params as { page: string };
      if (!/^\d+$/.test(page)) return reply.code(404).send({ error: "audio not found" });
      const path = join(options.getAudioDir(), `chapter_${page}.mp3`);
      let size: number;
      try { size = statSync(path).size; } catch { return reply.code(404).send({ error: "audio not found" }); }
      const headers = { "Accept-Ranges": "bytes", "Cache-Control": "private, max-age=31536000, immutable", "Content-Type": "audio/mpeg" };
      const range = request.headers.range;
      if (!range) return reply.headers(headers).send(createReadStream(path));
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) return reply.code(416).headers({ ...headers, "Content-Range": `bytes */${size}` }).send();
      let start: number;
      let end: number;
      if (!match[1]) {
        // Suffix range: the final N bytes (RFC 9110).
        const suffixLength = Number(match[2]);
        if (suffixLength === 0) return reply.code(416).headers({ ...headers, "Content-Range": `bytes */${size}` }).send();
        start = Math.max(0, size - suffixLength);
        end = size - 1;
      } else {
        start = Number(match[1]);
        end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      }
      if (start >= size || start > end) return reply.code(416).headers({ ...headers, "Content-Range": `bytes */${size}` }).send();
      return reply.code(206).headers({ ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": String(end - start + 1) }).send(createReadStream(path, { start, end }));
    });
  });
  return app;
}
