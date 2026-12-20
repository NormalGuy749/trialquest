# TrialQuest

**Don't just know the answer. Know why.**

TrialQuest turns study notes into a short game. Every question has two steps: you answer it, and then you say why. The reason is worth double, and at the end you see the exact sentence of your notes that decides it.

Built by one student for [ForgeHacks December 2026](https://forgehacks-december-2026.devpost.com/), in the **AI + Education** category.

**Play it now: [trialquest.onrender.com](https://trialquest.onrender.com)**. No account needed. It runs on a free server that sleeps when nobody visits, so the first load can take about a minute.

![A question: a grey chameleon asks in which part of a sentence the mistake is](screenshots/round.png)

## The problem

Rereading notes feels like studying, but it rarely shows you what you got wrong. A normal quiz helps more, and still lets you guess. TrialQuest asks high-school and vocational students for the part that a lucky guess cannot give: the reason.

## How a game works

1. Choose one of three ready-made topics, paste your notes, or upload a PDF. Play a short game (3 questions) or a long one (up to 5).
2. **Answer.** There are five kinds of question: true or false, the right answer, the false sentence among three, the part of a sentence that is a mistake, and "what if" with a new situation.
3. **Say why.** You pick one of three reasons. If you missed the answer, you see the right one and still have to work out why.
4. **In the last question, write the reason in your own words.** The AI tells you what you got and what was missing.
5. **See the proof:** the original sentence from the notes.
6. At the end, a list separates what you answered from what you could explain, with the sentences to read again. You can download it.

An answer is worth 1 point and a reason is worth 2.

![After saying why, the chameleon turns green, the right reason is marked and the original sentence from the notes appears](screenshots/proof.png)

![The reason written by the student, with what they got and what was missing](screenshots/written.png)

**Your progress stays with you.** The menu keeps your notes, points, streak and how well you can explain each topic. The streak forgives one missed day a week. Questions whose reason you missed wait in **Review misses** until you get the reason right, without using the AI again.

**Focus mode** shows one thing at a time with as little around it as possible, and can read it aloud in browsers that support it. You can turn it on in **Appearance**, which also changes the theme, the text size, the font, the animations and the sounds.

![Focus mode: a single sentence with its buttons](screenshots/focus.png)

## How it uses AI

A language model can write a convincing question. It can also get the answer wrong, which is the worst thing a study tool could do. So one model writes, another one checks, and the code has the last word.

```mermaid
flowchart TD
    A[Notes or PDF] --> B[Code splits them into numbered sentences]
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

Put your key in `.env` before starting the server, and open http://127.0.0.1:8000.

To run the tests, which never call the AI:

```bash
pytest
node --test tests/store.test.mjs  # needs Node.js 22 or later
```

### Where things are

| File | What it does |
|---|---|
| `src/text_loader.py` | Reads text or a PDF and splits it into sentences |
| `src/prompts.py` | Instructions for the writer, the checker and the model that reads your reasons |
| `src/ai_engine.py` | Writes, checks and assembles a game, and reads the reasons |
| `src/schemas.py` | What the models may write, what counts as playable and what the browser may see |
| `src/app.py` | Server: games, answers and daily limits |
| `src/static/` | Interface in plain HTML, CSS and JavaScript. `store.js` keeps the progress in the browser |
| `src/samples/` | The three ready-made topics |

Built with FastAPI, Pydantic, Groq, pysbd and pypdf, and hosted on Render.

## Privacy and security

- Your notes are sent to [Groq](https://console.groq.com/docs/your-data) to write and check the game, and so are the reasons you write. Leave out anything personal. The ready-made topics send nothing else to the AI.
- Your notes, points, streak and the questions you missed are saved only in your browser (`localStorage`). You can delete them from *My notes* and *Progress*.
- There is no database. Games stay in the server's memory for up to an hour. They end sooner if the server restarts or more than 100 are open. The server's logs do not include your notes or your reasons.
- To apply the daily limit, the server keeps your IP address in memory. It forgets it the first time someone uses the AI on a later day, or when it restarts.
- The answers never reach the browser before you choose, and you cannot change an answer once it is sent.

## Limits

- Notes must be in English, with at least 8 full sentences and up to 5,000 characters. PDFs can have up to 2 MB and 10 pages, and scanned pages do not work.
- To stay within the free AI quota, TrialQuest accepts 25 attempts a day to create a game from people's own notes, and up to 5 games per visitor. It also reads up to 45 written reasons a day, 10 per visitor. Creating a game took between 5 and 7 seconds in our tests. If too many people create games in the same minute, the server waits up to 20 seconds and tries again. The ready-made topics have no limit.
- **Checking reduces mistakes but does not remove them.** In one test, the notes gave a fingerprint as an example of a second login step, and the game treated it as if it could not be one. Outside Focus mode, every question has a *Report a problem* link.

## What was built before the event

Building officially started on December 20, 2026, at 18:00 CET. Planning and design were done on December 18 and 19, and a first working version on December 19: the AI engine, the server, the interface, the ready-made topics, the tests, the deployment and this README. The commit history shows the real dates. A new design and the new game, with the why as its center, were made on December 20.

AI coding assistants helped write the code, the ready-made topics and this README.
