import { z } from "zod";

// Schemas are generated from app.py's OpenAPI spec (pydantic response models
// are the source of truth): `pnpm gen:api` regenerates lib/api.gen.ts.
import { schemas } from "@/lib/api.gen";

export const SessionSchema = schemas.SessionOut;
export const ProviderSchema = schemas.ProviderOut;
export const WorkdirSchema = schemas.WorkdirOut;
export const OutboxItemSchema = schemas.OutboxItem;
export const QuotaSchema = schemas.QuotaOut;
export const DevinStatusSchema = schemas.DevinStatusOut;

export type Session = z.infer<typeof SessionSchema>;
export type Provider = z.infer<typeof ProviderSchema>;
export type Workdir = z.infer<typeof WorkdirSchema>;
export type OutboxItem = z.infer<typeof OutboxItemSchema>;
export type Quota = z.infer<typeof QuotaSchema>;
export type DevinStatus = z.infer<typeof DevinStatusSchema>;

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
  createSession: (title: string, text: string) =>
    apiFetch("/api/sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, text }),
    }),
  deleteSession: (id: string) => apiFetch(`/api/sessions/${id}`, { method: "DELETE" }),
  outbox: () => apiJson(z.array(OutboxItemSchema), "/api/outbox"),
  sendOutbox: (id: string, cwd: string | null) =>
    apiFetch(`/api/outbox/${id}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd }),
    }),
  quota: () => apiJson(QuotaSchema, "/api/quota"),
  providers: () => apiJson(z.array(ProviderSchema), "/api/llm/providers"),
  workdirs: () => apiJson(z.array(WorkdirSchema), "/api/devin/workdirs"),
  devinStatus: () => apiJson(z.array(DevinStatusSchema), "/api/devin/status"),
  devinSession: (cwd: string | null) =>
    apiFetch("/api/devin/session", {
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
  scribeToken: () => apiFetch("/api/scribe-token"),
  agent: () => apiFetch("/api/agent"),
  transcripts: (title: string, text: string, path?: string | null) =>
    apiFetch("/api/transcripts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title, text, path }),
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
