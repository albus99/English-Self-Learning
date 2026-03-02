require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const axios = require('axios');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const DASHSCOPE_API_KEY = process.env.DASHSCOPE_API_KEY || '';
const DASHSCOPE_MODEL =
  process.env.DASHSCOPE_MODEL || 'qwen-plus'; // 可按需调整为你在百炼控制台开通的模型
const DASHSCOPE_ENDPOINT =
  process.env.DASHSCOPE_ENDPOINT ||
  'https://dashscope.aliyuncs.com/api/v1/services/aigc/text-generation/generation';

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// In-memory user store for MVP. Replace with real DB later.
const users = [];

// In-memory user profile store (e.g., vocab level).
const userProfiles = {};

function generateToken(user) {
  return jwt.sign({ id: user.id, email: user.email }, JWT_SECRET, {
    expiresIn: '7d',
  });
}

function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    return res.status(401).json({ error: 'Missing Authorization header' });
  }
  const token = authHeader.replace('Bearer ', '');
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    req.user = payload;
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// --- Auth routes ---

app.post('/api/auth/register', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  const existing = users.find((u) => u.email === email);
  if (existing) {
    return res.status(409).json({ error: 'Email already registered' });
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const user = {
    id: String(users.length + 1),
    email,
    passwordHash,
  };
  users.push(user);
  userProfiles[user.id] = {
    vocabLevel: null,
    trackedWords: {},
  };

  const token = generateToken(user);
  return res.json({ token, user: { id: user.id, email: user.email } });
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'Email and password are required' });
  }

  const user = users.find((u) => u.email === email);
  if (!user) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const ok = await bcrypt.compare(password, user.passwordHash);
  if (!ok) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }

  const token = generateToken(user);
  return res.json({ token, user: { id: user.id, email: user.email } });
});

// --- Vocabulary assessment ---

// Simple fixed assessment questions for MVP.
const assessmentQuestions = [
  {
    id: 1,
    type: 'choice',
    question: 'What is the meaning of "rarely"?',
    options: ['often', 'sometimes', 'almost never', 'always'],
    answerIndex: 2,
  },
  {
    id: 2,
    type: 'choice',
    question: 'Choose the best word to complete: "She was very ___ about the exam results."',
    options: ['curious', 'curiously', 'curiosity', 'curing'],
    answerIndex: 0,
  },
  {
    id: 3,
    type: 'choice',
    question: 'What is the opposite of "difficult"?',
    options: ['hard', 'easy', 'heavy', 'strong'],
    answerIndex: 1,
  },
];

app.get('/api/assessment/start', authMiddleware, (req, res) => {
  res.json({ questions: assessmentQuestions });
});

app.post('/api/assessment/submit', authMiddleware, (req, res) => {
  const { answers } = req.body;
  if (!answers || !Array.isArray(answers)) {
    return res.status(400).json({ error: 'answers must be an array' });
  }

  let score = 0;
  assessmentQuestions.forEach((q, index) => {
    if (answers[index] === q.answerIndex) {
      score += 1;
    }
  });

  // Very rough level mapping for MVP.
  let vocabLevel = 'beginner';
  if (score === 2) vocabLevel = 'elementary';
  if (score === 3) vocabLevel = 'intermediate';

  const userId = req.user.id;
  if (!userProfiles[userId]) {
    userProfiles[userId] = { vocabLevel, trackedWords: {} };
  } else {
    userProfiles[userId].vocabLevel = vocabLevel;
  }

  res.json({ score, vocabLevel });
});

// --- AI helper functions (DashScope 百炼) ---

async function callDashScope(messages, options = {}) {
  if (!DASHSCOPE_API_KEY) {
    throw new Error(
      'DASHSCOPE_API_KEY is not set. Please configure it in your .env file.'
    );
  }

  const body = {
    model: DASHSCOPE_MODEL,
    input: {
      messages,
    },
    parameters: {
      result_format: 'message',
      ...options,
    },
  };

  const res = await axios.post(DASHSCOPE_ENDPOINT, body, {
    headers: {
      Authorization: `Bearer ${DASHSCOPE_API_KEY}`,
      'Content-Type': 'application/json',
      'X-DashScope-SSE': 'disable',
    },
    timeout: 30000,
  });

  if (!res.data || !res.data.output || !res.data.output.choices) {
    throw new Error('Unexpected DashScope response');
  }

  const content =
    res.data.output.choices[0]?.message?.content?.[0]?.text ||
    res.data.output.choices[0]?.message?.content ||
    '';
  return String(content || '').trim();
}

async function rewriteTextWithLevel(baseText, vocabLevel, trackedWordsSummary) {
  // trackedWordsSummary: 简要说明哪些词需要多出现，用中文也可以
  const systemPrompt =
    'You are an English learning assistant. You rewrite English texts to match the learner vocabulary level, slightly above their level.';

  const userPrompt = [
    `Learner vocabulary level: ${vocabLevel}.`,
    'Rewrite the following text as a coherent English passage suitable for this learner,',
    'so that the difficulty is just a little higher than their current level.',
    'Use natural sentences, keep the meaning similar, and keep total length roughly comparable.',
    trackedWordsSummary
      ? `Please naturally include and repeat these target words/phrases if possible: ${trackedWordsSummary}.`
      : '',
    '',
    'Text to adapt:',
    baseText,
  ]
    .filter(Boolean)
    .join('\n');

  return callDashScope([
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ]);
}

async function translateText(text, direction = 'auto') {
  // direction: 'en-zh', 'zh-en', 'auto' (简单 auto 判定：看是否包含中文字符)
  let actualDirection = direction;
  if (direction === 'auto') {
    const hasChinese = /[\u4e00-\u9fa5]/.test(text);
    actualDirection = hasChinese ? 'zh-en' : 'en-zh';
  }

  const systemPrompt =
    'You are a bilingual translator (English and Chinese). You only output the translated text without any explanation.';

  const userPrompt =
    actualDirection === 'zh-en'
      ? `Translate the following Chinese text into natural English:\n\n${text}`
      : `Translate the following English text into natural Chinese:\n\n${text}`;

  return callDashScope([
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ]);
}

// Qwen3-TTS-Flash 语音合成集成
// 文档：https://help.aliyun.com/zh/model-studio/qwen-tts-api
// text: 要合成的文本
// options: { type: 'full' | 'paragraph' | 'selection' }
async function synthesizeSpeech(text, options = {}) {
  if (!DASHSCOPE_API_KEY) {
    // 没有配置 Key 时，退回占位音频，避免前端崩溃
    return '/sample-audio.mp3';
  }

  const ttsEndpoint =
    process.env.DASHSCOPE_TTS_ENDPOINT ||
    'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation';

  const ttsModel = process.env.DASHSCOPE_TTS_MODEL || 'qwen3-tts-flash';

  // 根据类型简单调整 voice / language
  // 你可以后续改成前端可选 voice，这里先写死一个英文女声 Cherry
  const voice = process.env.DASHSCOPE_TTS_VOICE || 'Cherry';
  const languageType = 'English';

  const body = {
    model: ttsModel,
    input: {
      text,
      voice,
      language_type: languageType,
    },
  };

  try {
    const res = await axios.post(ttsEndpoint, body, {
      headers: {
        Authorization: `Bearer ${DASHSCOPE_API_KEY}`,
        'Content-Type': 'application/json',
      },
      timeout: 60000,
    });

    const audioUrl = res?.data?.output?.audio?.url;
    if (!audioUrl) {
      console.error('DashScope TTS response missing audio.url:', res.data);
      // 返回占位音频，避免前端报错
      return '/sample-audio.mp3';
    }
    return audioUrl;
  } catch (err) {
    console.error('Error calling DashScope TTS:', err.response?.data || err);
    // 失败时也返回占位音频
    return '/sample-audio.mp3';
  }
}

// --- Adaptive content generation ---

function getBaseTextFromSource(sourceType, payload) {
  if (sourceType === 'custom-text') {
    return payload.text || '';
  }
  if (sourceType === 'topic') {
    const topic = payload.topic || 'daily life';
    return `This is a short passage about ${topic}. It describes simple situations in everyday life.`;
  }
  // For news/classic etc., in MVP we accept pasted text.
  return payload.text || '';
}

// 把正在学习的词做成一个简短的字符串，给到模型，让它自然多用这些词。
function summarizeTrackedWords(trackedWords) {
  const entries = Object.entries(trackedWords || {}).filter(
    ([, info]) => info.status === 'learning'
  );
  if (!entries.length) return '';
  return entries
    .map(([w]) => w)
    .slice(0, 20)
    .join(', ');
}

app.post('/api/content/generate', authMiddleware, async (req, res) => {
  const { sourceType, payload } = req.body;
  if (!sourceType || !payload) {
    return res.status(400).json({ error: 'sourceType and payload are required' });
  }

  const userId = req.user.id;
  const profile = userProfiles[userId] || { vocabLevel: 'beginner', trackedWords: {} };
  const baseText = getBaseTextFromSource(sourceType, payload);
  const vocabLevel = profile.vocabLevel || 'beginner';

  try {
    let adapted;
    if (!DASHSCOPE_API_KEY) {
      // 没配置百炼时的降级逻辑：仍然返回原文 + 简单难度说明
      adapted = `${baseText}\n\n(Note: DashScope API key not configured. This is the original text.)`;
    } else {
      const trackedSummary = summarizeTrackedWords(profile.trackedWords);
      adapted = await rewriteTextWithLevel(baseText, vocabLevel, trackedSummary);
    }

    res.json({
      text: adapted,
      vocabLevel,
      audioUrl: null, // 语音改为单独 /api/tts 生成
    });
  } catch (err) {
    console.error('Error generating adaptive content:', err);
    return res.status(500).json({ error: 'Failed to generate adaptive content' });
  }
});

// --- Translation & word/phrase marking ---

app.post('/api/translate', authMiddleware, async (req, res) => {
  const { text, direction } = req.body || {};
  if (!text) {
    return res.status(400).json({ error: 'text is required' });
  }

  try {
    if (!DASHSCOPE_API_KEY) {
      return res.json({
        original: text,
        translation:
          'DashScope translation is not configured yet. Please set DASHSCOPE_API_KEY in .env.',
      });
    }

    const translation = await translateText(text, direction || 'auto');
    res.json({
      original: text,
      translation,
    });
  } catch (err) {
    console.error('Error translating text:', err);
    return res.status(500).json({ error: 'Failed to translate text' });
  }
});

// --- Text-to-Speech (TTS) ---

app.post('/api/tts', authMiddleware, async (req, res) => {
  const { text, type } = req.body || {};
  if (!text || !text.trim()) {
    return res.status(400).json({ error: 'text is required' });
  }

  const ttsType = type || 'full'; // full | paragraph | selection

  try {
    const audioUrl = await synthesizeSpeech(text, { type: ttsType });
    return res.json({ audioUrl });
  } catch (err) {
    console.error('Error generating TTS audio:', err);
    return res.status(500).json({ error: 'Failed to generate speech audio' });
  }
});

app.post('/api/mark', authMiddleware, (req, res) => {
  const { word, status } = req.body;
  if (!word) {
    return res.status(400).json({ error: 'word is required' });
  }

  const validStatus = ['learning', 'mastered'];
  const finalStatus = validStatus.includes(status) ? status : 'learning';

  const userId = req.user.id;
  if (!userProfiles[userId]) {
    userProfiles[userId] = { vocabLevel: 'beginner', trackedWords: {} };
  }
  userProfiles[userId].trackedWords[word.toLowerCase()] = {
    status: finalStatus,
    updatedAt: new Date().toISOString(),
  };

  res.json({ word, status: finalStatus });
});

app.get('/api/profile', authMiddleware, (req, res) => {
  const userId = req.user.id;
  const profile = userProfiles[userId] || { vocabLevel: null, trackedWords: {} };
  res.json(profile);
});

// Fallback to index.html for simple front-end.
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});

