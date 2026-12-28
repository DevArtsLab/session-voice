import { makeApi, Zodios, type ZodiosOptions } from "@zodios/core";
import { z } from "zod";

const NoteIn = z.object({ title: z.string(), text: z.string() }).passthrough();
const PathOut = z.object({ path: z.string() }).passthrough();
const ValidationError = z
  .object({
    loc: z.array(z.union([z.string(), z.number()])),
    msg: z.string(),
    type: z.string(),
    input: z.unknown().optional(),
    ctx: z.object({}).partial().passthrough().optional(),
  })
  .passthrough();
const HTTPValidationError = z
  .object({ detail: z.array(ValidationError) })
  .partial()
  .passthrough();
const TranscriptIn = z
  .object({
    title: z.string(),
    text: z.string(),
    path: z.union([z.string(), z.null()]).optional(),
    session: z.union([z.string(), z.null()]).optional(),
  })
  .passthrough();
const SessionOut = z
  .object({
    id: z.string(),
    title: z.string(),
    text: z.string(),
    createdAt: z.string(),
    repo: z.union([z.string(), z.null()]).optional(),
  })
  .passthrough();
const SessionIn = z
  .object({
    title: z.string(),
    text: z.string(),
    repo: z.union([z.string(), z.null()]).optional(),
  })
  .passthrough();
const TokenOut = z
  .object({
    token: z.string(),
    model_id: z.union([z.string(), z.null()]).optional(),
  })
  .passthrough();
const QuotaOut = z
  .object({
    tier: z.union([z.string(), z.null()]).optional(),
    used: z.union([z.number(), z.null()]).optional(),
    limit: z.union([z.number(), z.null()]).optional(),
    remaining: z.number().int(),
    resetsAt: z.union([z.number(), z.null()]).optional(),
  })
  .passthrough();
const AgentOut = z.object({ agentId: z.string() }).passthrough();
const ElevenLabsModelsOut = z
  .object({ models: z.array(z.string()), current: z.string() })
  .passthrough();
const ElevenLabsModelIn = z.object({ llm: z.string() }).passthrough();
const ElevenLabsModelOut = z
  .object({ current: z.string(), applied: z.boolean() })
  .passthrough();
const DevinStartIn = z
  .object({ cwd: z.union([z.string(), z.null()]) })
  .partial()
  .passthrough();
const DevinSessionOut = z
  .object({
    sessionId: z.string(),
    cwd: z.string(),
    model: z.union([z.string(), z.null()]).optional(),
    resumed: z.boolean(),
  })
  .passthrough();
const cwd = z.union([z.string(), z.null()]).optional();
const DevinModelOptionOut = z
  .object({ value: z.string(), name: z.string() })
  .passthrough();
const DevinModelOut = z
  .object({
    current: z.union([z.string(), z.null()]),
    name: z.union([z.string(), z.null()]),
    options: z.array(DevinModelOptionOut).default([]),
  })
  .partial()
  .passthrough();
const DevinModelSetIn = z
  .object({
    cwd: z.union([z.string(), z.null()]).optional(),
    value: z.string(),
  })
  .passthrough();
const DirEntryOut = z
  .object({ path: z.string(), name: z.string(), repo: z.boolean() })
  .passthrough();
const DirListOut = z
  .object({
    path: z.string(),
    parent: z.union([z.string(), z.null()]),
    dirs: z.array(DirEntryOut),
  })
  .passthrough();
const WorkdirOut = z
  .object({
    path: z.string(),
    name: z.string(),
    repo: z.boolean(),
    current: z.boolean(),
    voiceCode: z.boolean(),
    sessionId: z.union([z.string(), z.null()]).optional(),
  })
  .passthrough();
const WorkdirAddIn = z.object({ path: z.string() }).passthrough();
const DevinConversationOut = z
  .object({
    sessionId: z.string(),
    title: z.union([z.string(), z.null()]).optional(),
    model: z.union([z.string(), z.null()]).optional(),
    cwd: z.string(),
    updatedAt: z.string(),
  })
  .passthrough();
const DevinLoadIn = z
  .object({
    sessionId: z.string(),
    cwd: z.union([z.string(), z.null()]).optional(),
  })
  .passthrough();
const DevinStatusOut = z
  .object({
    cwd: z.string(),
    sessionId: z.string(),
    model: z.union([z.string(), z.null()]).optional(),
    alive: z.boolean(),
    resumed: z.boolean(),
  })
  .passthrough();
const DevinChatIn = z
  .object({ text: z.string(), cwd: z.union([z.string(), z.null()]).optional() })
  .passthrough();
const DevinChatOut = z
  .object({
    reply: z.string(),
    model: z.union([z.string(), z.null()]).optional(),
    timing: z
      .union([z.object({}).partial().passthrough(), z.null()])
      .optional(),
  })
  .passthrough();
const DevinCancelIn = z
  .object({ cwd: z.union([z.string(), z.null()]) })
  .partial()
  .passthrough();
const StatusOut = z.object({ status: z.string() }).passthrough();
const InstructionIn = z
  .object({
    instruction: z.string(),
    session: z.union([z.string(), z.null()]).optional(),
  })
  .passthrough();
const OutboxItem = z
  .object({
    id: z.string(),
    session: z.union([z.string(), z.null()]).optional(),
    instruction: z.string(),
    status: z.string(),
    createdAt: z.string(),
    sentTo: z.union([z.string(), z.null()]).optional(),
    sentAt: z.union([z.string(), z.null()]).optional(),
    reply: z.union([z.string(), z.null()]).optional(),
    error: z.union([z.string(), z.null()]).optional(),
  })
  .passthrough();
const OutboxSendIn = z
  .object({ cwd: z.union([z.string(), z.null()]) })
  .partial()
  .passthrough();
const OutboxSendOut = z
  .object({ status: z.string(), sentTo: z.string(), reply: z.string() })
  .passthrough();
const ProviderOut = z
  .object({
    provider: z.string(),
    model: z.string(),
    label: z.string(),
    available: z.boolean(),
  })
  .passthrough();
const ChatIn = z
  .object({
    system: z.string(),
    messages: z.array(z.object({}).partial().passthrough()),
    provider: z.union([z.string(), z.null()]).optional(),
    model: z.union([z.string(), z.null()]).optional(),
    tools: z.union([z.boolean(), z.null()]).optional(),
    cwd: z.union([z.string(), z.null()]).optional(),
  })
  .passthrough();
const LlmChatOut = z
  .object({
    reply: z.string(),
    model: z.string(),
    actions: z.array(z.string()).optional().default([]),
  })
  .passthrough();
const TranscribeProviderOut = z
  .object({
    provider: z.string(),
    label: z.string(),
    available: z.boolean(),
    note: z.union([z.string(), z.null()]).optional(),
  })
  .passthrough();
const Body_transcribe_api_transcribe_post = z
  .object({ file: z.instanceof(File) })
  .passthrough();
const TranscribeSegmentOut = z
  .object({ start: z.number(), end: z.number(), text: z.string() })
  .passthrough();
const TranscribeOut = z
  .object({
    text: z.string(),
    language: z.union([z.string(), z.null()]).optional(),
    duration: z.union([z.number(), z.null()]).optional(),
    segments: z.array(TranscribeSegmentOut),
  })
  .passthrough();
const TelegramWebhookIn = z
  .object({ url: z.union([z.string(), z.null()]) })
  .partial()
  .passthrough();
const telegram_set_webhook_api_telegram_set_webhook_post_Body = z.union([
  TelegramWebhookIn,
  z.null(),
]);
const TtsIn = z.object({ text: z.string().min(1).max(4000) }).passthrough();
const TtsVoiceOptionOut = z
  .object({ id: z.string(), label: z.string() })
  .passthrough();
const TtsVoicesOut = z
  .object({ voices: z.array(TtsVoiceOptionOut), current: z.string() })
  .passthrough();
const TtsVoiceIn = z.object({ voice: z.string() }).passthrough();
const TtsVoiceOut = z.object({ current: z.string() }).passthrough();

export const schemas = {
  NoteIn,
  PathOut,
  ValidationError,
  HTTPValidationError,
  TranscriptIn,
  SessionOut,
  SessionIn,
  TokenOut,
  QuotaOut,
  AgentOut,
  ElevenLabsModelsOut,
  ElevenLabsModelIn,
  ElevenLabsModelOut,
  DevinStartIn,
  DevinSessionOut,
  cwd,
  DevinModelOptionOut,
  DevinModelOut,
  DevinModelSetIn,
  DirEntryOut,
  DirListOut,
  WorkdirOut,
  WorkdirAddIn,
  DevinConversationOut,
  DevinLoadIn,
  DevinStatusOut,
  DevinChatIn,
  DevinChatOut,
  DevinCancelIn,
  StatusOut,
  InstructionIn,
  OutboxItem,
  OutboxSendIn,
  OutboxSendOut,
  ProviderOut,
  ChatIn,
  LlmChatOut,
  TranscribeProviderOut,
  Body_transcribe_api_transcribe_post,
  TranscribeSegmentOut,
  TranscribeOut,
  TelegramWebhookIn,
  telegram_set_webhook_api_telegram_set_webhook_post_Body,
  TtsIn,
  TtsVoiceOptionOut,
  TtsVoicesOut,
  TtsVoiceIn,
  TtsVoiceOut,
};

const endpoints = makeApi([
  {
    method: "get",
    path: "/api/agent",
    alias: "get_agent_api_agent_get",
    requestFormat: "json",
    response: z.object({ agentId: z.string() }).passthrough(),
  },
  {
    method: "post",
    path: "/api/devin/cancel",
    alias: "devin_cancel_api_devin_cancel_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: DevinCancelIn,
      },
    ],
    response: z.object({ status: z.string() }).passthrough(),
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "post",
    path: "/api/devin/chat",
    alias: "devin_chat_api_devin_chat_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: DevinChatIn,
      },
    ],
    response: z
      .object({
        reply: z.string(),
        model: z.union([z.string(), z.null()]).optional(),
        timing: z
          .union([z.object({}).partial().passthrough(), z.null()])
          .optional(),
      })
      .passthrough(),
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "get",
    path: "/api/devin/dirs",
    alias: "devin_dirs_api_devin_dirs_get",
    requestFormat: "json",
    parameters: [
      {
        name: "path",
        type: "Query",
        schema: cwd,
      },
    ],
    response: DirListOut,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "get",
    path: "/api/devin/model",
    alias: "devin_model_api_devin_model_get",
    requestFormat: "json",
    parameters: [
      {
        name: "cwd",
        type: "Query",
        schema: cwd,
      },
    ],
    response: DevinModelOut,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "post",
    path: "/api/devin/model",
    alias: "devin_model_set_api_devin_model_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: DevinModelSetIn,
      },
    ],
    response: DevinModelOut,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "post",
    path: "/api/devin/session",
    alias: "devin_session_api_devin_session_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: DevinStartIn,
      },
    ],
    response: DevinSessionOut,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "post",
    path: "/api/devin/session/load",
    alias: "devin_session_load_api_devin_session_load_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: DevinLoadIn,
      },
    ],
    response: DevinSessionOut,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "post",
    path: "/api/devin/session/new",
    alias: "devin_session_new_api_devin_session_new_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: DevinStartIn,
      },
    ],
    response: DevinSessionOut,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "get",
    path: "/api/devin/sessions",
    alias: "devin_sessions_api_devin_sessions_get",
    requestFormat: "json",
    parameters: [
      {
        name: "cwd",
        type: "Query",
        schema: cwd,
      },
      {
        name: "limit",
        type: "Query",
        schema: z.number().int().optional().default(50),
      },
    ],
    response: z.array(DevinConversationOut),
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "get",
    path: "/api/devin/status",
    alias: "devin_status_api_devin_status_get",
    requestFormat: "json",
    response: z.array(DevinStatusOut),
  },
  {
    method: "get",
    path: "/api/devin/workdirs",
    alias: "devin_workdirs_api_devin_workdirs_get",
    requestFormat: "json",
    response: z.array(WorkdirOut),
  },
  {
    method: "post",
    path: "/api/devin/workdirs",
    alias: "devin_workdir_add_api_devin_workdirs_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: z.object({ path: z.string() }).passthrough(),
      },
    ],
    response: WorkdirOut,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "post",
    path: "/api/elevenlabs/model",
    alias: "set_elevenlabs_model_api_elevenlabs_model_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: z.object({ llm: z.string() }).passthrough(),
      },
    ],
    response: ElevenLabsModelOut,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "get",
    path: "/api/elevenlabs/models",
    alias: "elevenlabs_models_api_elevenlabs_models_get",
    requestFormat: "json",
    response: ElevenLabsModelsOut,
  },
  {
    method: "post",
    path: "/api/instructions",
    alias: "send_instruction_api_instructions_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: InstructionIn,
      },
    ],
    response: z
      .object({
        id: z.string(),
        session: z.union([z.string(), z.null()]).optional(),
        instruction: z.string(),
        status: z.string(),
        createdAt: z.string(),
        sentTo: z.union([z.string(), z.null()]).optional(),
        sentAt: z.union([z.string(), z.null()]).optional(),
        reply: z.union([z.string(), z.null()]).optional(),
        error: z.union([z.string(), z.null()]).optional(),
      })
      .passthrough(),
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "post",
    path: "/api/llm/chat",
    alias: "llm_chat_api_llm_chat_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: ChatIn,
      },
    ],
    response: LlmChatOut,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "get",
    path: "/api/llm/providers",
    alias: "llm_providers_api_llm_providers_get",
    requestFormat: "json",
    response: z.array(ProviderOut),
  },
  {
    method: "post",
    path: "/api/notes",
    alias: "save_note_api_notes_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: NoteIn,
      },
    ],
    response: z.object({ path: z.string() }).passthrough(),
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "get",
    path: "/api/outbox",
    alias: "list_outbox_api_outbox_get",
    requestFormat: "json",
    response: z.array(OutboxItem),
  },
  {
    method: "post",
    path: "/api/outbox/:item_id/approve",
    alias: "outbox_approve_api_outbox__item_id__approve_post",
    requestFormat: "json",
    parameters: [
      {
        name: "item_id",
        type: "Path",
        schema: z.string(),
      },
    ],
    response: z
      .object({
        id: z.string(),
        session: z.union([z.string(), z.null()]).optional(),
        instruction: z.string(),
        status: z.string(),
        createdAt: z.string(),
        sentTo: z.union([z.string(), z.null()]).optional(),
        sentAt: z.union([z.string(), z.null()]).optional(),
        reply: z.union([z.string(), z.null()]).optional(),
        error: z.union([z.string(), z.null()]).optional(),
      })
      .passthrough(),
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "post",
    path: "/api/outbox/:item_id/send",
    alias: "outbox_send_api_outbox__item_id__send_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: OutboxSendIn,
      },
      {
        name: "item_id",
        type: "Path",
        schema: z.string(),
      },
    ],
    response: OutboxSendOut,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "get",
    path: "/api/prompts",
    alias: "get_prompts_api_prompts_get",
    requestFormat: "json",
    response: z.unknown(),
  },
  {
    method: "get",
    path: "/api/quota",
    alias: "quota_api_quota_get",
    requestFormat: "json",
    response: QuotaOut,
  },
  {
    method: "get",
    path: "/api/scribe-token",
    alias: "scribe_token_api_scribe_token_get",
    requestFormat: "json",
    response: TokenOut,
  },
  {
    method: "get",
    path: "/api/sessions",
    alias: "list_sessions_api_sessions_get",
    requestFormat: "json",
    response: z.array(SessionOut),
  },
  {
    method: "post",
    path: "/api/sessions",
    alias: "create_session_api_sessions_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: SessionIn,
      },
    ],
    response: z
      .object({
        id: z.string(),
        title: z.string(),
        text: z.string(),
        createdAt: z.string(),
        repo: z.union([z.string(), z.null()]).optional(),
      })
      .passthrough(),
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "delete",
    path: "/api/sessions/:session_id",
    alias: "delete_session_api_sessions__session_id__delete",
    requestFormat: "json",
    parameters: [
      {
        name: "session_id",
        type: "Path",
        schema: z.string(),
      },
    ],
    response: z.void(),
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "post",
    path: "/api/telegram/set-webhook",
    alias: "telegram_set_webhook_api_telegram_set_webhook_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: telegram_set_webhook_api_telegram_set_webhook_post_Body,
      },
    ],
    response: z.object({ status: z.string() }).passthrough(),
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "post",
    path: "/api/telegram/webhook",
    alias: "telegram_webhook_api_telegram_webhook_post",
    requestFormat: "json",
    response: z.object({ status: z.string() }).passthrough(),
  },
  {
    method: "post",
    path: "/api/transcribe",
    alias: "transcribe_api_transcribe_post",
    requestFormat: "form-data",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: z.object({ file: z.instanceof(File) }).passthrough(),
      },
    ],
    response: TranscribeOut,
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "get",
    path: "/api/transcribe/providers",
    alias: "transcribe_providers_api_transcribe_providers_get",
    requestFormat: "json",
    response: z.array(TranscribeProviderOut),
  },
  {
    method: "post",
    path: "/api/transcripts",
    alias: "save_transcript_api_transcripts_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: TranscriptIn,
      },
    ],
    response: z.object({ path: z.string() }).passthrough(),
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "post",
    path: "/api/tts",
    alias: "tts_api_tts_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: z.object({ text: z.string().min(1).max(4000) }).passthrough(),
      },
    ],
    response: z.unknown(),
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "get",
    path: "/api/tts/providers",
    alias: "tts_providers_api_tts_providers_get",
    requestFormat: "json",
    response: z.unknown(),
  },
  {
    method: "get",
    path: "/api/tts/status",
    alias: "tts_status_api_tts_status_get",
    requestFormat: "json",
    response: z.object({ status: z.string() }).passthrough(),
  },
  {
    method: "post",
    path: "/api/tts/voice",
    alias: "set_tts_voice_api_tts_voice_post",
    requestFormat: "json",
    parameters: [
      {
        name: "body",
        type: "Body",
        schema: z.object({ voice: z.string() }).passthrough(),
      },
    ],
    response: z.object({ current: z.string() }).passthrough(),
    errors: [
      {
        status: 422,
        description: `Validation Error`,
        schema: HTTPValidationError,
      },
    ],
  },
  {
    method: "get",
    path: "/api/tts/voices",
    alias: "tts_voices_api_tts_voices_get",
    requestFormat: "json",
    response: TtsVoicesOut,
  },
]);

export const api = new Zodios(endpoints);

export function createApiClient(baseUrl: string, options?: ZodiosOptions) {
  return new Zodios(baseUrl, endpoints, options);
}
