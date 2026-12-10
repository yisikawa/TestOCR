import { createReadStream, statSync } from "node:fs";
import { join } from "node:path";
import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import swagger from "@fastify/swagger";
import { Type } from "@sinclair/typebox";

export interface PlayerSentence { text: string; startMs: number; endMs: number }
export interface PlayerPage { pageNo: number; audioUrl: string; durationMs: number; sentences: PlayerSentence[] }

const SentenceSchema = Type.Object({ text: Type.String(), startMs: Type.Number(), endMs: Type.Number() });
const PageSchema = Type.Object({
  pageNo: Type.Number(), audioUrl: Type.String(), durationMs: Type.Number(), sentences: Type.Array(SentenceSchema),
});
const BookSchema = Type.Object({ title: Type.String(), totalPages: Type.Number() });
const ErrorSchema = Type.Object({ error: Type.String() });
const SettingsSchema = Type.Object({ ollamaModel: Type.String() });
const ModelsSchema = Type.Object({ models: Type.Array(Type.String()) });

export interface ServerSettings {
  getOllamaModel(): string;
  setOllamaModel(model: string): Promise<void> | void;
  listOllamaModels(): Promise<string[]>;
}

export interface BuildServerOptions {
  audioDir: string;
  title: string;
  totalPages: number;
  preparePage: (pageNo: number) => Promise<PlayerPage>;
  settings: ServerSettings;
}

export function buildServer(options: BuildServerOptions) {
  const app = Fastify({ logger: false });
  void app.register(swagger, { openapi: { info: { title: "M0 Player", version: "0.0.1" } } });
  void app.register(fastifyStatic, { root: join(import.meta.dirname, "player"), prefix: "/" });
  // Routes are added in after() so the swagger onRoute hook is installed first and the
  // generated OpenAPI document actually contains them (buildServer stays synchronous).
  app.after(() => {
    app.get("/health", async () => ({ status: "ok" }));
    app.get("/api/openapi.json", async () => app.swagger());
    app.get("/api/book", { schema: { response: { 200: BookSchema } } }, async () => ({ title: options.title, totalPages: options.totalPages }));
    app.get("/api/settings", { schema: { response: { 200: SettingsSchema } } }, async () => ({ ollamaModel: options.settings.getOllamaModel() }));
    app.post("/api/settings", {
      schema: {
        body: Type.Object({ ollamaModel: Type.String({ minLength: 1, maxLength: 200 }) }),
        response: { 200: SettingsSchema, 400: ErrorSchema },
      },
    }, async (request, reply) => {
      const { ollamaModel } = request.body as { ollamaModel: string };
      const model = ollamaModel.trim();
      if (!model) return reply.code(400).send({ error: "invalid ollamaModel" });
      await options.settings.setOllamaModel(model);
      return { ollamaModel: options.settings.getOllamaModel() };
    });
    app.get("/api/models", { schema: { response: { 200: ModelsSchema, 502: ErrorSchema } } }, async (_request, reply) => {
      try {
        return { models: await options.settings.listOllamaModels() };
      } catch (error) {
        return reply.code(502).send({ error: error instanceof Error ? error.message : "failed to list Ollama models" });
      }
    });
    app.post("/api/pages/:page/prepare", {
      schema: { response: { 200: PageSchema, 400: ErrorSchema, 404: ErrorSchema } },
    }, async (request, reply) => {
      const { page } = request.params as { page: string };
      if (!/^\d+$/.test(page)) return reply.code(400).send({ error: "invalid page" });
      const pageNo = Number(page);
      if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > options.totalPages) return reply.code(404).send({ error: "page not found" });
      return options.preparePage(pageNo);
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
