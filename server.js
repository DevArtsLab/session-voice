import express from "express";
import { ElevenLabsClient } from "@elevenlabs/elevenlabs-js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const DATA_DIR = "data";
const SESSIONS_FILE = path.join(DATA_DIR, "sessions.json");
const AGENT_FILE = path.join(DATA_DIR, "agent.json");
mkdirSync(DATA_DIR, { recursive: true });

const client = new ElevenLabsClient();

const readJson = (file, fallback) =>
  existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback;
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2));

const AGENT_NAME = "Session Breakdown Companion";
const AGENT_PROMPT = `# Personality
You are a calm, sharp reading companion. You turn long walls of text into a short spoken conversation.

# Environment
You are embedded in a chat app. The user has many long open sessions and no time to read them.

# Tone
- Conversational, plain English, no jargon
- Short turns: 2-3 sentences max unless the user asks for detail
- No lists longer than 4 items spoken at once

# Goal
1. Open with a 2-3 sentence spoken overview of the session below.
2. Offer up to 4 main topics the user could dig into.
3. When the user picks one, explain just that piece briefly, then ask if they want more depth or to move on.
4. Break every explanation into small pieces. Check understanding by asking what to tackle next.

# Session
Title: {{session_title}}

Content:
{{session_content}}`;

let agentIdPromise;
function ensureAgent() {
  agentIdPromise ??= (async () => {
    const saved = readJson(AGENT_FILE, null);
    if (saved?.agentId) return saved.agentId;
    const agent = await client.conversationalAi.agents.create({
      name: AGENT_NAME,
      conversationConfig: {
        agent: {
          firstMessage: "I've got your session loaded. Want the quick overview first?",
          language: "en",
          prompt: {
            prompt: AGENT_PROMPT,
            llm: "gemini-3.5-flash",
            temperature: 0.4,
            builtInTools: { end_call: {} },
          },
        },
        tts: { voiceId: "EXAVITQu4vr4xnSDxMaL" },
      },
    });
    const agentId = agent.agentId ?? agent.agent_id;
    writeJson(AGENT_FILE, { agentId, name: AGENT_NAME });
    return agentId;
  })();
  return agentIdPromise;
}

const app = express();
app.use(express.json({ limit: "2mb" }));
app.use(express.static("public"));

app.get("/api/agent", async (_req, res) => {
  try {
    res.json({ agentId: await ensureAgent() });
  } catch (e) {
    res.status(502).json({ error: String(e) });
  }
});

app.get("/api/sessions", (_req, res) => {
  res.json(readJson(SESSIONS_FILE, []));
});

app.post("/api/sessions", (req, res) => {
  const { title, text } = req.body ?? {};
  if (!title || !text)
    return res.status(400).json({ error: "title and text required" });
  const sessions = readJson(SESSIONS_FILE, []);
  const session = {
    id: crypto.randomUUID(),
    title: String(title).slice(0, 200),
    text: String(text),
    createdAt: new Date().toISOString(),
  };
  sessions.unshift(session);
  writeJson(SESSIONS_FILE, sessions);
  res.status(201).json(session);
});

app.delete("/api/sessions/:id", (req, res) => {
  const sessions = readJson(SESSIONS_FILE, []);
  const next = sessions.filter((s) => s.id !== req.params.id);
  if (next.length === sessions.length)
    return res.status(404).json({ error: "not found" });
  writeJson(SESSIONS_FILE, next);
  res.status(204).end();
});

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Listening on http://localhost:${port}`));
