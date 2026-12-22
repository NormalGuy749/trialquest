# TrialQuest

**Don't just know the answer. Know why.**

TrialQuest turns study notes into a short game. Every question has two steps: you answer it, and then you say why. The points come from getting both right, and at the end you see the exact sentence of your notes that decides it.

Built by one student for [ForgeHacks December 2026](https://forgehacks-december-2026.devpost.com/), in the **AI + Education** category.

**Play it now: [trialquest.onrender.com](https://trialquest.onrender.com)**. No account needed. It runs on a free server that sleeps when nobody visits, so the first load can take about a minute.

![A question: a grey chameleon asks in which part of a sentence the mistake is](screenshots/round.png)

## The problem

Rereading notes feels like studying, but it rarely shows you what you got wrong. A normal quiz helps more, and still lets you guess. TrialQuest asks high-school and vocational students for the part that a lucky guess cannot give: the reason.

## How a game works

1. Choose one of three ready-made topics, paste your notes, or upload a PDF, Word or PowerPoint file. *Try an example* shows the whole flow if you have none at hand. Choose how many questions you want, from 3 to 20; a long game from your notes needs at least one sentence per question.
2. **Answer.** There are five kinds of question: true or false, the right answer, the false sentence among three, the part of a sentence that is a mistake, and "what if" with a new situation.
3. **Say why.** You pick one of three reasons. If you missed the answer, you see the right one and still have to work out why.
4. **In the last question, write the reason in your own words.** The AI tells you what you got and what was missing.
5. **See the proof:** the original sentence from the notes.
6. At the end, a list separates what you answered from what you could explain, with the sentences to read again. You can download it.

Getting both right is worth 3 points, only one of them is worth 1, and neither is worth none. You can write the reason of any question in your own words, and the results point at the kind of mistake you repeat.

![After saying why, the chameleon turns green, the right reason is marked and the original sentence from the notes appears](screenshots/proof.png)

![The reason written by the student, with what they got and what was missing](screenshots/written.png)

**You can play without an account.** With a free one, your cards, notes and points follow you to every device, and you get 20 points, a scarf for the chameleon, card backs to win and 5 games a day from your own notes instead of 2.

**Your progress stays with you.** The menu keeps your notes, points, streak and how well you can explain each topic. The streak forgives one missed day a week. Questions whose reason you missed wait in **Review misses** until you get the reason right, without using the AI again. Playing your own notes again repeats their saved questions, also without the AI, and *New questions* writes fresh ones. A game left half way can be continued within the hour. If you give your exam date and how long you want to play, Home suggests what to play today.

**Focus mode** shows one thing at a time with as little around it as possible, and can read it aloud in browsers that support it. You can turn it on in **Appearance**, which also changes the theme, the text size, the font, the animations and the sounds.

![Focus mode: a single sentence with its buttons](screenshots/focus.png)

## How it uses AI

A language model can write a convincing question. It can also get the answer wrong, which is the worst thing a study tool could do. So one model writes, another one checks, and the code has the last word.

```mermaid
flowchart TD
    A[Notes, PDF, Word or PowerPoint] --> B[Code splits them into numbered sentences]
    B --> C["Writer: gpt-oss-120b<br>true and false sentences and questions,<br>each with its reason and tied to one sentence of the notes"]
    C --> D[Code drops anything badly formed]
    D --> E["Checker: gpt-oss-20b<br>1. judges every sentence against the notes<br>2. answers every question and every why"]
    E --> F[Code drops everything they disagree on]
    F --> G[Code picks one question of each kind if it can, and shuffles the options]
    G --> H[Game]
    H --> I["Last question: gpt-oss-20b compares<br>the reason you write with the checked one"]
```

- **The proof is always real.** The models never write the quote. They only give a sentence number, and the code looks that sentence up in your notes.
- **The checker has to reach the same answers.** It compares each sentence with its evidence, and must say whether both could be true at once before it gives a verdict. It also answers every question, and every why, without being told which option is meant to be right. Anything that does not match is dropped.
- **The sentences and the questions are checked apart.** A question such as "why is this false?" gives the answer away. With both in one request, the small model accepted as false 22 of 30 sentences that could be true. Apart, 6 of 30.
- **The small model never approves its own work.** In our tests it accepted its own mistakes. If `gpt-oss-120b` cannot write a usable game, `gpt-oss-20b` writes and `gpt-oss-120b` checks. If `gpt-oss-20b` is unavailable or rejects too much, `gpt-oss-120b` checks its own draft, without being told which options are right.
- **No checked game, no game.** If fewer than 3 questions survive, TrialQuest says so and suggests a ready-made topic.
- **The AI reads your reason, not your grammar.** It compares the meaning of what you write with a reason that was already checked. If it is not available, you pick the reason instead and the game goes on. Every other answer is checked by the server, without AI.

Each false sentence belongs to one of seven types of mistakes: wrong fact, mixed-up terms, coincidence taken for cause, reversed order, overgeneralization, missing condition and false comparison. You see which one it was once you have said why.

## Run it yourself

You need Python 3.12. A free [Groq](https://console.groq.com/) API key is only needed to play with your own notes and to have the reasons you write read. The ready-made topics and the tests work without one.

```bash
git clone https://github.com/NormalGuy749/trialquest.git
cd trialquest
python -m venv .venv
```

Activate the environment with `source .venv/bin/activate` on macOS or Linux, or `.venv\Scripts\Activate.ps1` in Windows PowerShell. Then:

```bash
pip install -r requirements.txt
cp .env.example .env
uvicorn app:app --app-dir src
```

Put your key in `.env` before starting the server, and open http://127.0.0.1:8000. This way there are no accounts, and everybody plays as a guest.

### Everything in Docker, with accounts

With [Docker Desktop](https://www.docker.com/products/docker-desktop/) open and Node.js installed, this starts the website, the game and a local [Supabase](https://supabase.com/) with its database:

```powershell
.\dev.ps1        # .\dev.ps1 stop turns it off
```

| Address | What it is |
|---|---|
| http://localhost:8080 | The website that presents the game |
| http://localhost:8000 | The game |
| http://localhost:56324 | The emails it sends. None of them leaves the computer |
| http://localhost:56323 | The database |

To run the tests, which never call the AI. The ones for the database need the local Supabase, and are skipped without it:

```bash
pytest
node --test tests/store.test.mjs  # needs Node.js 22 or later
```

### Where things are

| File | What it does |
|---|---|
| `src/text_loader.py` | Reads text, PDF, Word or PowerPoint files, finds their language (six) and splits them into sentences |
| `src/prompts.py` | Instructions for the writer, the checker and the model that reads your reasons |
| `src/ai_engine.py` | Writes, checks and assembles a game, and reads the reasons |
| `src/schemas.py` | What the models may write, what counts as playable and what the browser may see |
| `src/app.py` | Server: games, answers and daily limits |
| `src/static/` | Interface in plain HTML, CSS and JavaScript. `store.js` keeps the progress in the browser, and `account.js` in the account |
| `landing/` | The website that presents the game. It is a separate site and shares no code with it |
| `supabase/` | The table of the accounts, its access rules and the emails |
| `src/samples/` | The three ready-made topics |

Built with FastAPI, Pydantic, Groq, pysbd, pypdf and Supabase, and hosted on Render.

## Privacy and security

- Your notes are sent to [Groq](https://console.groq.com/docs/your-data) to write and check the game, and so are the reasons you write. Leave out anything personal. The ready-made topics send nothing else to the AI.
- Without an account, your notes and their questions, points, streak, cards, the questions you missed and the game you left half way are saved only in your browser (`localStorage`). You can delete them from *My decks* and *Progress*.
- With an account, Supabase also stores them, with your email. Passwords go straight from your browser to Supabase, which only keeps a hash: our server never sees them. You can delete the account and everything in it from *Account*. Signing out also clears the browser. Accounts are for people aged 14 or older.
- The database itself keeps each account apart, with row level security, and `tests/test_accounts.py` tries to break it. Our server only holds the public key, so it cannot read anybody's progress.
- Games stay in the server's memory for up to an hour. They end sooner if the server restarts, more than 500 are open, or you start more than 20. The server's logs do not include your notes or your reasons.
- To apply the daily limit, the server keeps your IP address in memory. It forgets it the first time someone uses the AI on a later day, or when it restarts.
- The answers never reach the browser before you choose, and you cannot change an answer once it is sent.

## Limits

- Notes can be in English, Spanish, French, Italian, Portuguese or German (the interface is in English), with at least 8 full sentences and up to 5,000 characters, or 20,000 with an account; each part of a long game reads a window of 40 sentences. Files (PDF, Word, PowerPoint) can have up to 2 MB and 10 pages, are read in a separate process with time, memory and unpacked-size limits, and scanned pages or photos do not work.
- To stay within the free AI quota, TrialQuest accepts 25 attempts a day to create a game from people's own notes, and up to 2 games per visitor, or 5 with an account. After 3 failed attempts a visitor is sent to the ready-made topics. A visitor can also have 4 more parts of long games written a day (7 with an account), and send 10 PDFs, which are each read within 20 seconds. It also reads up to 45 written reasons a day, 10 per visitor. These counters live in memory, so they start again when the free server restarts. Creating a game took between 5 and 7 seconds in our tests. If too many people create games in the same minute, the server waits up to 20 seconds and tries again. The ready-made topics have no limit.
- **Checking reduces mistakes but does not remove them.** In one test, the notes gave a fingerprint as an example of a second login step, and the game treated it as if it could not be one. Outside Focus mode, every question has a *Report a problem* link.

## What was built before the event

Building officially started on December 20, 2026, at 18:00 CET. Planning and design were done on December 18 and 19, and a first working version on December 19: the AI engine, the server, the interface, the ready-made topics, the tests, the deployment and this README. The commit history shows the real dates. Also before the start, on December 20, I made a new design, the new game with the why as its center, and the first version of the card table.

Added during the event: the rest of the card game and its tutorial, the separate website, optional accounts, large screens, long games written in parts, 20 questions per ready-made topic, the plan for today, new security limits and the fixes that came out of testing.

AI coding assistants helped write the code, the ready-made topics and this README.

## Accounts: what else they unlock

- **Share a deck.** At the end of a game from your notes, *Share a link* saves its questions, with the sentences that prove them, in Supabase and gives a `#deck/…` link. Anybody can play it, with no account and no AI, for 30 days; you can stop sharing from your account page. At most 20 decks per account (enforced by the database, tested in `tests/test_accounts.py`).
- **Ask about your notes.** After a game, a short chat answers only with what your notes say: the model must name the numbered sentences that prove each answer, the code looks them up and shows them, and without a valid sentence the answer is "Your notes don't say". 10 questions a day per account.
- **Explain my mistake.** After a wrong answer, never before it, the AI says in two sentences what the notes say instead.
- A privacy page in the app explains what is stored, where and for how long.

## License

[MIT](LICENSE).
