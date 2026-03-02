# Adaptive English Learning MVP

This is a minimal full-stack MVP for an adaptive English learning tool with:

- User **registration & login** (JWT-based)
- A simple **vocabulary assessment**
- **Adaptive reading content generation** based on the user's vocab level
- **Word marking** and a stub **translation** endpoint
- A very simple **web UI** (no build step)

> Note: The AI rewriting, real translation, and real TTS audio are not implemented yet in this MVP. They are designed as clear extension points.

## 1. Tech stack

- Node.js + Express
- In-memory data storage (users, profiles) for MVP
- Static HTML/JS frontend served from `public/`

## 2. Getting started

1. Install dependencies:

```bash
npm install
```

2. Create a `.env` file based on `.env.example`:

```bash
cp .env.example .env
```

3. Start the server:

```bash
npm start
```

4. Open the app:

- Visit `http://localhost:3000` in your browser.

## 3. Main features (MVP)

### 3.1 Auth (login / register)

- Endpoints:
  - `POST /api/auth/register` — body: `{ email, password }`
  - `POST /api/auth/login` — body: `{ email, password }`
- Returns a JWT token which the frontend stores in memory and sends in the `Authorization: Bearer <token>` header.

### 3.2 Vocabulary assessment

- `GET /api/assessment/start`
  - Returns a small set of multiple-choice questions.
- `POST /api/assessment/submit`
  - Body: `{ answers: number[] }` where each entry is the selected option index.
  - Returns:
    - `score`
    - `vocabLevel` — one of `beginner | elementary | intermediate` (very rough mapping).

The user's vocab level is stored in memory in `userProfiles`.

### 3.3 Adaptive content generation

- Endpoint: `POST /api/content/generate`
- Body:

```json
{
  "sourceType": "topic" | "custom-text",
  "payload": {
    "topic": "travel",
    "text": "any source text here"
  }
}
```

- Logic:
  - Builds a base text from topic or custom text.
  - Adapts it using a simple `adaptTextToLevel` function (currently just adds a difficulty note).
  - Applies tracked words so that "learning" words appear more frequently.
  - Returns:
    - `text`
    - `vocabLevel`
    - `audioUrl` (points to `public/sample-audio.mp3` as a placeholder).

> Where to plug in real AI:
> - Replace `adaptTextToLevel` with a call to your LLM API.
> - Optionally add a translation step for Chinese source text.

### 3.4 Translation & marking

- `POST /api/translate`
  - Body: `{ text }`
  - Currently returns a placeholder translation string. Replace with your real translation service (LLM or external API).

- `POST /api/mark`
  - Body: `{ word, status }` where `status` is `learning | mastered` (optional; defaults to `learning`).
  - Stores the word in the user's `trackedWords` map.
  - The content generator increases the frequency of "learning" words.

### 3.5 User profile

- `GET /api/profile`
  - Returns `{ vocabLevel, trackedWords }` for the current user.

## 4. Frontend (public/index.html)

- Single HTML file with inline JS.
- Flow:
  1. User registers or logs in (tabs at the top of the first card).
  2. After login, the assessment & content cards appear.
  3. User can:
     - Start the vocab assessment, answer questions, submit, and see their level.
     - Choose a topic (or paste text) to generate adaptive content.
  4. Generated text is rendered word-by-word:
     - Clicking a word:
       - Marks it as "learning" for the user (`/api/mark`).
       - Requests a translation (`/api/translate`) and shows it below.
  5. If `audioUrl` is present, the audio player is shown (currently plays a placeholder file).

## 5. Next steps / extensions

- Replace in-memory storage with a real database (e.g., PostgreSQL, SQLite, MongoDB).
- Implement real:
  - AI-based rewriting for adaptive difficulty.
  - Translation (EN↔ZH).
  - TTS audio generation with different voices/accents.
- Add the text-adventure game mode using an LLM DM.
- Add per-user progress tracking, statistics, and spaced repetition for marked words.

