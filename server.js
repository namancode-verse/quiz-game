const express = require('express');
const path    = require('path');
const app     = express();

app.use(express.json({ limit: '4mb' }));
app.use(express.static(__dirname));   // serves index.html

// ─── API Keys ─────────────────────────────────────────────
// Fill in your keys here. Leave blank to disable that provider.
const KEYS = {
  groq : process.env.GROQ_KEY || '',
};
// ──────────────────────────────────────────────────────────

/* Which providers are ready? (sent to the frontend) */
app.get('/api/providers', (_req, res) => {
  const result = {};
  Object.keys(KEYS).forEach(k => result[k] = !!KEYS[k]);
  res.json(result);
});

/* Main generate endpoint */
app.post('/api/generate', async (req, res) => {
  const { provider, text } = req.body || {};

  if (!provider || !text)
    return res.status(400).json({ error: 'Missing provider or text.' });

  const key = KEYS[provider];
  if (!key)
    return res.status(400).json({ error: `No API key configured for "${provider}". Edit KEYS in server.js.` });

  const prompt = buildPrompt(text);

  try {
    let result;
    if (provider === 'openai')  result = await callOpenAI(key, prompt);
    if (provider === 'gemini')  result = await callGemini(key, prompt);
    if (provider === 'claude')  result = await callClaude(key, prompt);
    if (provider === 'groq')    result = await callGroq(key, prompt);
    res.json(result);
  } catch (err) {
    console.error(`[${provider}] error:`, err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── Prompt ───────────────────────────────────────────────
function buildPrompt(text) {
  const truncated = text.length > 12000 ? text.substring(0, 12000) + '...' : text;
  return `You are a quiz generator. Based on the following text, generate exactly 10 multiple choice questions.

Rules:
- Each question must have exactly 4 answer options
- Only one option is correct (0-indexed in the "correct" field)
- Add a short topic label (2–4 words) per question
- Questions should span different parts of the content
- Return ONLY valid JSON — no explanation, no markdown

Return this exact JSON format:
{
  "questions": [
    {
      "question": "...",
      "options": ["...", "...", "...", "..."],
      "correct": 0,
      "topic": "..."
    }
  ]
}

Text:
${truncated}`;
}

// ─── OpenAI ───────────────────────────────────────────────
async function callOpenAI(key, prompt) {
  const r = await fetch('https://api.openai.com/v1/chat/completions', {
    method : 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body   : JSON.stringify({
      model          : 'gpt-4o-mini',
      messages       : [{ role: 'user', content: prompt }],
      temperature    : 0.7,
      response_format: { type: 'json_object' },
    }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error?.message || `OpenAI ${r.status}`);
  return JSON.parse(data.choices[0].message.content);
}

// ─── Groq (free, Llama 3) ─────────────────────────────────
async function callGroq(key, prompt) {
  const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method : 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body   : JSON.stringify({
      model          : 'llama-3.3-70b-versatile',
      messages       : [{ role: 'user', content: prompt }],
      temperature    : 0.7,
      response_format: { type: 'json_object' },
    }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error?.message || `Groq ${r.status}`);
  return JSON.parse(data.choices[0].message.content);
}

// ─── Gemini ───────────────────────────────────────────────
async function callGemini(key, prompt) {
  // Try multiple API versions and model names
  const attempts = [
    { ver: 'v1beta', model: 'gemini-2.0-flash' },
    { ver: 'v1beta', model: 'gemini-2.0-flash-lite' },
    { ver: 'v1beta', model: 'gemini-2.5-flash-preview-04-17' },
    { ver: 'v1beta', model: 'gemini-1.5-flash' },
    { ver: 'v1beta', model: 'gemini-1.5-flash-8b' },
    { ver: 'v1beta', model: 'gemini-1.5-pro' },
    { ver: 'v1',     model: 'gemini-2.0-flash' },
    { ver: 'v1',     model: 'gemini-1.5-flash' },
  ];
  let lastError = '';

  for (const { ver, model } of attempts) {
    const url = `https://generativelanguage.googleapis.com/${ver}/models/${model}:generateContent?key=${key}`;
    const r = await fetch(url, {
      method : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body   : JSON.stringify({
        contents        : [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.7 },
      }),
    });
    const data = await r.json();
    if (!r.ok) {
      lastError = data.error?.message || `Gemini ${r.status}`;
      console.log(`  [gemini] ${ver}/${model} failed: ${lastError}`);
      continue;
    }
    const raw = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const clean = raw.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();
    console.log(`  [gemini] ✅ used ${ver}/${model}`);
    return JSON.parse(clean);
  }

  throw new Error(
    `Gemini API key not working. Please get a fresh key from aistudio.google.com/app/apikey ` +
    `(make sure to use AI Studio, not Google Cloud Console). Last error: ${lastError}`
  );
}

// ─── Claude (Anthropic) ───────────────────────────────────
async function callClaude(key, prompt) {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method : 'POST',
    headers: {
      'Content-Type'    : 'application/json',
      'x-api-key'       : key,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model     : 'claude-haiku-4-5-20251001',
      max_tokens: 4096,
      messages  : [{ role: 'user', content: prompt }],
    }),
  });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error?.message || `Claude ${r.status}`);
  const raw = data.content[0].text;
  // Strip any markdown code fences just in case
  const clean = raw.replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();
  return JSON.parse(clean);
}

// ─── Start ────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n✅  PDF Quiz server running at http://localhost:${PORT}`);
  console.log(`   Open that URL in your browser to use the app.\n`);
  console.log('   Configured providers:');
  Object.entries(KEYS).forEach(([p, k]) =>
    console.log(`   ${k ? '✅' : '❌'} ${p}`)
  );
  console.log();
});
