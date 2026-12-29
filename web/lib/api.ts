import { z } from "zod";

// Schemas are generated from the FastAPI OpenAPI spec (pydantic models in
// models.py are the source of truth): `pnpm gen:api` regenerates lib/api.gen.ts.
import { schemas } from "@/lib/api.gen";

export const SessionSchema = schemas.SessionOut;
export const ProviderSchema = schemas.ProviderOut;
export const WorkdirSchema = schemas.WorkdirOut;
export const DirListSchema = schemas.DirListOut;
export const DevinConversationSchema = schemas.DevinConversationOut;
export const OutboxItemSchema = schemas.OutboxItem;
export const QuotaSchema = schemas.QuotaOut;
export const DevinStatusSchema = schemas.DevinStatusOut;
export const ElevenLabsModelsSchema = schemas.ElevenLabsModelsOut;
export const TtsVoicesSchema = schemas.TtsVoicesOut;

export type Session = z.infer<typeof SessionSchema>;
export type Provider = z.infer<typeof ProviderSchema>;
export type Workdir = z.infer<typeof WorkdirSchema>;
export type DirList = z.infer<typeof DirListSchema>;
export type DevinConversation = z.infer<typeof DevinConversationSchema>;
export type OutboxItem = z.infer<typeof OutboxItemSchema>;
export type Quota = z.infer<typeof QuotaSchema>;
export type DevinStatus = z.infer<typeof DevinStatusSchema>;
export type ElevenLabsModels = z.infer<typeof ElevenLabsModelsSchema>;
export type TtsVoices = z.infer<typeof TtsVoicesSchema>;

async function bv() {
  return import("@/lib/browser-voice.js");
}

export async function apiFetch(input: string, init?: RequestInit) {
  const { apiFetch } = await bv();
  return apiFetch(input, init);
}

async function apiJson<S extends z.ZodTypeAny>(
  schema: S,
  input: string,
  init?: RequestInit,
): Promise<z.infer<S>> {
  const res = await apiFetch(input, init);
  const data: unknown = await res.json();
  return schema.parse(data);
}

export const api = {
  sessions: () => apiJson(z.array(SessionSchema), "/api/sessions"),
  createSession: (title: string, text: string, repo?: string) =>
    apiFetch("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, text, repo: repo || null }),
    }),
  deleteSession: (id: string) => apiFetch(`/api/sessions/${id}`, { method: "DELETE" }),
  outbox: () => apiJson(z.array(OutboxItemSchema), "/api/outbox"),
  sendOutbox: (id: string, cwd: string | null) =>
    apiFetch(`/api/outbox/${id}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd }),
    }),
  approveOutbox: (id: string) =>
    apiJson(OutboxItemSchema, `/api/outbox/${id}/approve`, { method: "POST" }),
  quota: () => apiJson(QuotaSchema, "/api/quota"),
  providers: () => apiJson(z.array(ProviderSchema), "/api/llm/providers"),
  elevenLabsModels: () => apiJson(ElevenLabsModelsSchema, "/api/elevenlabs/models"),
  ttsVoices: () => apiJson(TtsVoicesSchema, "/api/tts/voices"),
  setTtsVoice: (voice: string) =>
    apiFetch("/api/tts/voice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ voice }),
    }),
  setElevenLabsModel: (llm: string) =>
    apiFetch("/api/elevenlabs/model", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ llm }),
    }),
  workdirs: () => apiJson(z.array(WorkdirSchema), "/api/devin/workdirs"),
  addWorkdir: async (path: string) => {
    const res = await apiFetch("/api/devin/workdirs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    });
    const data: unknown = await res.json();
    if (!res.ok)
      throw new Error(
        (data as { detail?: string }).detail || `HTTP ${res.status}`,
      );
    return WorkdirSchema.parse(data);
  },
  dirs: async (path?: string) => {
    const res = await apiFetch(
      `/api/devin/dirs${path ? `?path=${encodeURIComponent(path)}` : ""}`,
    );
    const data: unknown = await res.json();
    if (!res.ok)
      throw new Error(
        (data as { detail?: string }).detail || `HTTP ${res.status}`,
      );
    return DirListSchema.parse(data);
  },
  devinSessions: (cwd: string | null) =>
    apiJson(
      z.array(DevinConversationSchema),
      `/api/devin/sessions?limit=200${cwd ? `&cwd=${encodeURIComponent(cwd)}` : ""}`,
    ),
  devinSessionLoad: (sessionId: string, cwd: string | null) =>
    apiFetch("/api/devin/session/load", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, cwd }),
    }),
  devinStatus: () => apiJson(z.array(DevinStatusSchema), "/api/devin/status"),
  devinSession: (cwd: string | null) =>
    apiFetch("/api/devin/session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd }),
    }),
  devinSessionNew: (cwd: string | null) =>
    apiFetch("/api/devin/session/new", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd }),
    }),
  devinChat: (text: string, cwd: string | null) =>
    apiFetch("/api/devin/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, cwd }),
    }),
  devinModel: (cwd: string | null) =>
    apiFetch(`/api/devin/model${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ""}`),
  setDevinModel: (cwd: string | null, value: string) =>
    apiFetch("/api/devin/model", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd, value }),
    }),
  devinCancel: (cwd: string | null) =>
    apiFetch("/api/devin/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd }),
    }),
  scribeToken: () => apiFetch("/api/scribe-token"),
  transcribeProviders: () =>
    apiJson(z.array(schemas.TranscribeProviderOut), "/api/transcribe/providers"),
  transcribe: async (blob: Blob) => {
    const fd = new FormData();
    fd.append("file", blob, "audio.webm");
    const res = await apiFetch("/api/transcribe", { method: "POST", body: fd });
    const d: unknown = await res.json();
    if (!res.ok)
      throw new Error((d as { detail?: string }).detail || `HTTP ${res.status}`);
    return schemas.TranscribeOut.parse(d);
  },
  agent: () => apiFetch("/api/agent"),
  transcripts: (title: string, text: string, path?: string | null, session?: string) =>
    apiFetch("/api/transcripts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, text, path, session: session || null }),
    }),
  notes: (title: string, text: string) =>
    apiFetch("/api/notes", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, text }),
    }),
  instructions: (session: string, instruction: string) =>
    apiFetch("/api/instructions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session, instruction }),
    }),
};
