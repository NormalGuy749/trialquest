# TrialQuest

**We slip one false sentence in with your notes. Find it, explain it and see the proof.**

TrialQuest turns study notes into a short game. Each round shows three sentences: two say what your notes say, in other words, and one is false. You pick the false one, say why it is false, and then see the exact sentence from your notes that proves it.

Built by one student for [ForgeHacks December 2026](https://forgehacks-december-2026.devpost.com/), in the **AI + Education** category.

**Play it now: [trialquest.onrender.com](https://trialquest.onrender.com)**. No account needed. It runs on a free server that sleeps when nobody visits, so the first load can take about a minute.

![A round: three sentences about DNS and TCP, and the question "Which one is false?"](screenshots/round.png)

## The problem

Rereading notes feels like studying, but it rarely shows you what you got wrong. A sentence that is almost right is easy to accept: two terms swapped, a missing condition, an order reversed. TrialQuest makes high-school and vocational students look for exactly those mistakes, in their own notes.

## How a game works

1. Choose one of three ready-made topics, paste your notes, or upload a PDF.
2. **Find the false sentence** among three.
3. If you find it, **say why it is false.** There are three reasons to choose from.
4. **See the proof:** the original sentence from the notes.
5. If you missed the sentence or the reason, you get **one quick question** on the same idea.
6. After three rounds, a list shows which types of mistakes you caught and which ones to review. You can download it.

![After answering, the false sentence moves out of line and the original sentence from the notes appears](screenshots/proof.png)

**Focus mode** shows one sentence at a time with as little around it as possible, and can read it aloud in browsers that support it. **Appearance** changes the theme, the highlighter color, the text size, the font and the animations.

![Focus mode: a single sentence with its buttons](screenshots/focus.png)

## How it uses AI

A language model can write a convincing false sentence. It can also call a true sentence false, which is the worst thing a study tool could do. So one model writes, another one checks, and the code has the last word.

```mermaid
flowchart TD
    A[Notes or PDF] --> B[Code splits them into numbered sentences]
    B --> C["Writer: gpt-oss-120b<br>8 true and 6 false sentences,<br>each tied to one sentence of the notes"]
    C --> D[Code drops anything badly formed]
    D --> E["Checker: gpt-oss-20b<br>judges every sentence against the notes<br>and answers every question"]
    E --> F[Code drops everything they disagree on]
    F --> G[Code picks 3 false sentences, adds true ones and shuffles]
    G --> H[Game]
```

- **The proof is always real.** The models never write the quote. They only give a sentence number, and the code looks that sentence up in your notes.
- **The checker has to reach the same answers.** It compares each sentence with its evidence, and must say whether both could be true at once before it gives a verdict. It also answers every question without being told which option is meant to be right. Anything that does not match is dropped.
- **The small model never approves its own work.** In our tests it accepted its own mistakes. If `gpt-oss-120b` cannot write a usable game, `gpt-oss-20b` writes and `gpt-oss-120b` checks. If `gpt-oss-20b` is unavailable or rejects too much, `gpt-oss-120b` checks its own draft, without being told which options are right.
- **No checked game, no game.** If not enough sentences survive, TrialQuest says so and suggests a ready-made topic.
- **The AI is not used while you play.** The server checks the answers, so they are immediate.

Each false sentence belongs to one of seven types of mistakes: wrong fact, mixed-up terms, coincidence taken for cause, reversed order, overgeneralization, missing condition and false comparison. That is how the results can tell you what type of mistake you tend to miss, not just how many.

## Run it yourself

You need Python 3.12. A free [Groq](https://console.groq.com/) API key is only needed to play with your own notes: the ready-made topics and the tests work without one.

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
```

### Where things are

| File | What it does |
|---|---|
| `src/text_loader.py` | Reads text or a PDF and splits it into sentences |
| `src/prompts.py` | Instructions for the writer and the checker |
| `src/ai_engine.py` | Writes, checks and assembles a game |
| `src/schemas.py` | What the models may write, what counts as playable and what the browser may see |
| `src/app.py` | Server: games, answers and daily limits |
| `src/static/` | Interface in plain HTML, CSS and JavaScript |
| `src/samples/` | The three ready-made topics |

Built with FastAPI, Pydantic, Groq, pysbd and pypdf, and hosted on Render.

## Privacy and security

- Your notes are sent to [Groq](https://console.groq.com/docs/your-data) to write and check the game, so leave out anything personal. The ready-made topics send nothing to the AI.
- There is no database. Games stay in the server's memory for up to an hour. They end sooner if the server restarts or more than 100 are open. The server's logs do not include your notes.
- To apply the daily limit, the server keeps your IP address in memory. It forgets it the first time someone uses their own notes on a later day, or when it restarts.
- The answers never reach the browser before you choose, and you cannot change an answer once it is sent.

## Limits

- Notes must be in English, with at least 8 full sentences and up to 5,000 characters. PDFs can have up to 2 MB and 10 pages, and scanned pages do not work.
- To stay within the free AI quota, TrialQuest accepts 25 attempts a day to create a game from people's own notes, and up to 5 games per visitor. Creating one took between 6 and 9 seconds in our tests. The ready-made topics have no limit.
- **Checking reduces mistakes but does not remove them.** In one test, the notes gave a fingerprint as an example of a second login step, and the game treated it as if it could not be one. Outside Focus mode, every round has a *Report a problem* link.

## What was built before the event

Building officially started on December 20, 2026, at 18:00 CET. Planning and design were done on December 18 and 19, and a first working version on December 19: the AI engine, the server, the interface, the ready-made topics, the tests, the deployment and this README. The commit history shows the real dates.

AI coding assistants helped write the code, the ready-made topics and this README.
