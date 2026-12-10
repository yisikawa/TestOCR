import { createReadStream, statSync } from "node:fs";
import { join } from "node:path";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import swagger from "@fastify/swagger";
import { Type } from "@sinclair/typebox";

export interface PlayerSentence { text: string; startMs: number; endMs: number }
export interface PlayerChapter { idx: number; title: string; audioUrl: string; durationMs: number; sentences: PlayerSentence[] }

const ChapterSchema = Type.Object({
  idx: Type.Number(), title: Type.String(), audioUrl: Type.String(), durationMs: Type.Number(),
  sentences: Type.Array(Type.Object({ text: Type.String(), startMs: Type.Number(), endMs: Type.Number() })),
});

export function buildServer(options: { audioDir: string; chapters: PlayerChapter[] }) {
  const app = Fastify({ logger: false });
  void app.register(swagger, { openapi: { info: { title: "M0 Player", version: "0.0.1" } } });
  void app.register(fastifyStatic, { root: join(import.meta.dirname, "player"), prefix: "/" });
  // Routes are added in after() so the swagger onRoute hook is installed first and the
  // generated OpenAPI document actually contains them (buildServer stays synchronous).
  app.after(() => {
    app.get("/health", async () => ({ status: "ok" }));
    app.get("/api/openapi.json", async () => app.swagger());
    app.get("/api/chapters", { schema: { response: { 200: Type.Array(ChapterSchema) } } }, async () => options.chapters);
    app.get("/audio/:idx.mp3", async (request, reply) => {
      const { idx } = request.params as { idx: string };
      if (!/^\d+$/.test(idx)) return reply.code(404).send({ error: "audio not found" });
      const path = join(options.audioDir, `chapter_${idx}.mp3`);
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
