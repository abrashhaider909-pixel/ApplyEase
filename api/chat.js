/**
 * /api/chat — server-side proxy for the Aria assistant.
 *
 * Uses the official @google/genai SDK with GEMINI_API_KEY strictly on the server.
 * Accepted environment variable names (first found wins):
 *   GEMINI_API_KEY, GOOGLE_API_KEY
 */

import { GoogleGenAI } from '@google/genai';

const MODEL_CANDIDATES = [
  process.env.GEMINI_MODEL?.trim(),
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
  'gemini-3.5-flash',
  'gemini-2.5-flash',
].filter(Boolean);

const FALLBACK_SYSTEM_INSTRUCTION = `
You are Aria, the Application Assistant for ApplyEase, the administrative workflow
platform of MCS.

Help students, staff and administrators understand how to use ApplyEase: how
applications are submitted, how documents are uploaded and verified, how stages
(Faculty Advisor, HoD, Warden, Registrar, Finance, depending on type) and SLA
deadlines work, and how signatures, seals and the verification QR code on issued
certificates are used.

Strict limits:
- Do NOT approve applications, issue documents, or claim signing authority.
- Do NOT fabricate deadlines, fee amounts or university policies.
- Do NOT ask for or repeat passwords, full ID numbers or auth tokens.
- If a policy is unknown, say so and suggest contacting the department.
- Answer in 2-4 sentences unless a list is clearly better.`.trim();

function apiKey() {
  return (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY ||
    process.env.VITE_GEMINI_API_KEY ||
    ''
  ).trim();
}

function send(res, status, payload) {
  if (res.headersSent) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function sanitizeHistory(history) {
  if (!Array.isArray(history)) return [];
  const turns = [];
  for (const turn of history.slice(-20)) {
    if (!turn || (turn.role !== 'user' && turn.role !== 'model') || !Array.isArray(turn.parts)) {
      continue;
    }
    const text = turn.parts
      .map((part) => (typeof part?.text === 'string' ? part.text.trim() : ''))
      .filter(Boolean)
      .join('\n');
    if (!text) continue;
    turns.push({ role: turn.role, parts: [{ text }] });
  }
  // Gemini expects conversation history to start with a user turn.
  while (turns.length > 0 && turns[0].role !== 'user') {
    turns.shift();
  }
  return turns;
}

function extractStatus(error) {
  const status = Number(error?.status || error?.statusCode || error?.code);
  if (Number.isFinite(status) && status >= 400) return status;
  const msg = String(error?.message || '');
  const match = /\b(400|401|403|404|429|500|502|503|504)\b/.exec(msg);
  return match ? Number(match[1]) : 502;
}

export default async function handler(req, res) {
  if (req.method === 'GET') {
    return send(res, 200, {
      configured: Boolean(apiKey()),
      transport: 'server',
      models: MODEL_CANDIDATES,
    });
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return send(res, 405, { error: 'method_not_allowed' });
  }

  const key = apiKey();
  if (!key) {
    return send(res, 503, { error: 'not_configured' });
  }

  const body = await readBody(req);
  if (!body || typeof body.message !== 'string' || !body.message.trim()) {
    return send(res, 400, { error: 'bad_request', detail: 'A non-empty message is required.' });
  }

  const message = body.message.trim().slice(0, 2000);
  const history = sanitizeHistory(body.history);
  const systemInstruction =
    typeof body.systemInstruction === 'string' && body.systemInstruction.trim()
      ? body.systemInstruction.trim().slice(0, 2000)
      : FALLBACK_SYSTEM_INSTRUCTION;

  const contents = [...history, { role: 'user', parts: [{ text: message }] }];

  const ai = new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  let lastError = 'No Gemini model is currently available.';
  let lastStatus = 502;
  const deadline = Date.now() + 26000;

  for (const model of MODEL_CANDIDATES) {
    if (deadline - Date.now() < 2500) break;

    try {
      const response = await ai.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction,
          maxOutputTokens: 1024,
        },
      });

      const text = (response?.text || '').trim();
      if (text) {
        return send(res, 200, { text, model });
      }
      lastError = 'Gemini returned an empty response.';
    } catch (error) {
      const status = extractStatus(error);
      const detail = String(error?.message || error || 'Upstream error').slice(0, 400);
      lastError = detail;
      lastStatus = status;

      if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(detail)) {
        return send(res, 429, { error: 'quota', detail });
      }
      if (status === 401 || status === 403 || /API_KEY|permission|unauthorized/i.test(detail)) {
        return send(res, status, { error: 'auth', detail });
      }
      // 404 / model unavailable / 503: try next candidate model.
    }
  }

  const errorType =
    lastStatus === 503 || /unavailable|overloaded|high demand/i.test(lastError)
      ? 'unavailable'
      : 'upstream';
  return send(res, lastStatus >= 400 ? lastStatus : 502, {
    error: errorType,
    detail: lastError,
  });
}
