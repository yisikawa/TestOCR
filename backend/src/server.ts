import { createReadStream, statSync } from "node:fs";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyStatic from "@fastify/static";
import swagger from "@fastify/swagger";
import { Type } from "@sinclair/typebox";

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
const BookSchema = Type.Object({ title: Type.String(), totalPages: Type.Number() });
const ErrorSchema = Type.Object({ error: Type.String() });

export interface BuildServerOptions {
  audioDir: string;
  title: string;
  totalPages: number;
  resolvePageImage: (pageNo: number, part: number) => string | null;
  preparePage: (pageNo: number) => Promise<PlayerPage>;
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
  // Routes are added in after() so the swagger onRoute hook is installed first and the
  // generated OpenAPI document actually contains them (buildServer stays synchronous).
  app.after(() => {
    app.get("/health", async () => ({ status: "ok" }));
    app.get("/api/openapi.json", async () => app.swagger());
    app.get("/api/book", { schema: { response: { 200: BookSchema } } }, async () => ({ title: options.title, totalPages: options.totalPages }));
    app.post("/api/pages/:page/prepare", {
      schema: { response: { 200: PageSchema, 400: ErrorSchema, 404: ErrorSchema } },
    }, async (request, reply) => {
      const { page } = request.params as { page: string };
      if (!/^\d+$/.test(page)) return reply.code(400).send({ error: "invalid page" });
      const pageNo = Number(page);
      if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > options.totalPages) return reply.code(404).send({ error: "page not found" });
      return options.preparePage(pageNo);
    });
    app.get("/api/pages/:page/image/:part", async (request, reply) => {
      const { page, part } = request.params as { page: string; part: string };
      if (!/^\d+$/.test(page) || !/^[01]$/.test(part)) return reply.code(404).send({ error: "image not found" });
      const pageNo = Number(page);
      if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > options.totalPages) {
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
      const path = join(options.audioDir, `chapter_${page}.mp3`);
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
