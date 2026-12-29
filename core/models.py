from pydantic import BaseModel, ConfigDict


class SessionIn(BaseModel):
    title: str
    text: str
    repo: str | None = None


class NoteIn(BaseModel):
    title: str
    text: str


class InstructionIn(BaseModel):
    instruction: str
    session: str | None = None


# Response models: the OpenAPI contract the web client generates from
# (web/lib/api.gen.ts via `pnpm gen:api` in web/).
class SessionOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    title: str
    text: str
    createdAt: str
    repo: str | None = None


class OutboxItem(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    session: str | None = None
    instruction: str
    status: str
    createdAt: str
    sentTo: str | None = None
    sentAt: str | None = None
    reply: str | None = None
    error: str | None = None


class PathOut(BaseModel):
    path: str


class OutboxSendIn(BaseModel):
    cwd: str | None = None


class OutboxSendOut(BaseModel):
    status: str
    sentTo: str
    reply: str


class TokenOut(BaseModel):
    token: str
    model_id: str | None = None


class DevinStartIn(BaseModel):
    cwd: str | None = None


class DevinLoadIn(BaseModel):
    sessionId: str
    cwd: str | None = None


class DevinChatIn(BaseModel):
    text: str
    cwd: str | None = None


class DevinCancelIn(BaseModel):
    cwd: str | None = None


class DevinSessionOut(BaseModel):
    sessionId: str
    cwd: str
    model: str | None = None
    resumed: bool


class WorkdirOut(BaseModel):
    path: str
    name: str
    repo: bool
    current: bool
    voiceCode: bool
    sessionId: str | None = None


class WorkdirAddIn(BaseModel):
    path: str


class DirEntryOut(BaseModel):
    path: str
    name: str
    repo: bool


class DirListOut(BaseModel):
    path: str
    parent: str | None
    dirs: list[DirEntryOut]


class DevinStatusOut(BaseModel):
    cwd: str
    sessionId: str
    model: str | None = None
    alive: bool
    resumed: bool


class DevinModelOptionOut(BaseModel):
    value: str
    name: str


class DevinModelOut(BaseModel):
    current: str | None = None
    name: str | None = None
    options: list[DevinModelOptionOut] = []


class DevinModelSetIn(BaseModel):
    cwd: str | None = None
    value: str


class DevinConversationOut(BaseModel):
    sessionId: str
    title: str | None = None
    model: str | None = None
    cwd: str
    updatedAt: str


class DevinChatOut(BaseModel):
    model_config = ConfigDict(extra="allow")
    reply: str
    model: str | None = None
    timing: dict | None = None


class ProviderOut(BaseModel):
    provider: str
    model: str
    label: str
    available: bool


class ChatIn(BaseModel):
    system: str
    messages: list[dict]
    provider: str | None = None
    model: str | None = None
    tools: bool | None = None
    cwd: str | None = None


class LlmChatOut(BaseModel):
    reply: str
    model: str
    actions: list[str] = []


class QuotaOut(BaseModel):
    tier: str | None = None
    used: int | None = None
    limit: int | None = None
    remaining: int
    resetsAt: int | None = None


class AgentOut(BaseModel):
    agentId: str


class ElevenLabsModelsOut(BaseModel):
    models: list[str]
    current: str


class ElevenLabsModelIn(BaseModel):
    llm: str


class ElevenLabsModelOut(BaseModel):
    current: str
    applied: bool


class TtsVoiceOptionOut(BaseModel):
    id: str
    label: str


class TtsVoicesOut(BaseModel):
    voices: list[TtsVoiceOptionOut]
    current: str


class TtsVoiceIn(BaseModel):
    voice: str


class TtsVoiceOut(BaseModel):
    current: str


class StatusOut(BaseModel):
    status: str


class TranscribeSegmentOut(BaseModel):
    start: float
    end: float
    text: str


class TranscribeOut(BaseModel):
    text: str
    language: str | None = None
    duration: float | None = None
    segments: list[TranscribeSegmentOut]


class TranscribeProviderOut(BaseModel):
    provider: str
    label: str
    available: bool
    note: str | None = None


class TelegramWebhookIn(BaseModel):
    url: str | None = None


class TranscriptIn(BaseModel):
    title: str
    text: str
    path: str | None = None
    session: str | None = None
