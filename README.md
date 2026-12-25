# TrialQuest

**Don't just know the answer. Know why.**

TrialQuest turns study notes into a short game. Every question has two steps: you answer it, and then you say why. The points come from getting both right, and at the end you see the exact sentence of your notes that decides it.

Built by one student for [ForgeHacks December 2026](https://forgehacks-december-2026.devpost.com/), in the **AI + Education** category.

**Watch the video (2:30): [youtu.be/kivc-WkUPik](https://youtu.be/kivc-WkUPik)**

**Play it now: [trialquest.onrender.com](https://trialquest.onrender.com)**. No account needed. It runs on a free server that sleeps when nobody visits, so the first load can take about a minute. The website that presents the game is at [trialquest-home.onrender.com](https://trialquest-home.onrender.com).

![The student has answered right, and the chameleon now asks for the reason, in the student's own words](screenshots/round.png)

## The problem

Rereading notes feels like studying, but it rarely shows you what you got wrong. A normal quiz helps more, and still lets you guess. TrialQuest asks high-school and vocational students for the part that a lucky guess cannot give: the reason.

## How a game works

1. Paste your notes, upload a PDF, Word or PowerPoint file, or choose one of three ready-made topics. *Try an example* opens a game made from sample notes in one click. Choose how many questions you want, from 3 to 20.
2. **Answer.** There are five kinds of question: true or false, the right answer, the false sentence among three, the part of a sentence that is a mistake, and "what if" with a new situation.
3. **Say why, in your own words.** Every question asks for the reason. In most of them you pick it from three, and in about one in three you write it and the AI tells you what you got and what was missing. You can also choose to write all of them, or none. When the free AI cannot read more reasons that day, you pick them all. If you missed the answer, you see the right one and still have to work out why. *I don't know* is an honest answer too.
4. **See the proof:** the original sentence, marked inside your notes.
5. At the end, a list separates what you answered from what you could explain, points at the kind of mistake you repeat, and gives you the sentences to read again. You can download it.

Getting both right is worth 3 points, the right answer with a reason that is almost right is worth 2, only one of them is worth 1, and neither is worth none. You keep the card only if you knew why.

![The reason written by the student, with what they got and what was missing](screenshots/written.png)

![After a missed reason, the card stays red and the original sentence from the notes appears](screenshots/proof.png)

**It speaks six languages.** The interface and the notes can be in English, Spanish, French, Italian, Portuguese or German. The interface follows the language of your device, and you can change it in *Settings*. You can also answer in one language about notes in another.

**No account needed.** Your browser keeps your notes, points, streak and how well you can explain each topic. The streak forgives one missed day a week. Questions whose reason you missed wait in **Review misses** until you get the reason right on two different days. Each time you play your own notes, the AI writes new questions about the sentences that have not come out yet, and you can also repeat the ones you played. **Save this question** keeps the ones you like together in *My decks*. A game left half way can be continued for an hour after your last move, even with a reason half written. If you give your exam date and how long you want to play, Home suggests what to play today.

**Focus mode** shows one thing at a time with as little around it as possible, and can read it aloud in browsers that support it. You can turn it on in **Settings**, which also changes the theme, the text size, the font, the animations, the sounds and the music.

**Music** is off until you turn it on with the button next to your score. It was written with AI help and recorded in FL Studio with the instruments that come with it. **Settings** has one volume for the music and the sounds, and can turn off the small taps that the buttons make.

![Focus mode: a single sentence with its buttons](screenshots/focus.png)

## How it uses AI

A language model can write a convincing question. It can also get the answer wrong, which is the worst thing a study tool could do. So one model writes, another one checks, and the code has the last word.

```mermaid
flowchart TD
    A[Notes, PDF, Word or PowerPoint] --> B[Code splits them into numbered sentences]
    B --> C["Writer: gpt-oss-120b<br>true and false sentences and questions,<br>each with its reason and tied to one sentence of the notes"]
    C --> D[Code drops anything badly formed, vague or repeated]
    D --> E["Judge: qwen3.8-27b<br>Is each sentence true or false?<br>And with its mistake corrected, is it true?<br>Does each reason teach something?"]
    D --> F["Checker: gpt-oss-20b<br>Answers every question. Does the notes' sentence prove it?"]
    E --> G[Code drops everything they disagree on]
    F --> G
    G --> H[Code picks one question of each kind if it can, and shuffles the options]
    H --> I[Game]
    I --> J["Reader: qwen3.8-27b compares<br>the reason you write with the checked one"]
```

- **The proof is always real.** The models never write the quote. They only give a sentence number, and the code looks that sentence up in your notes.
- **The checkers have to reach the same answers.** The judge is not told which sentences are meant to be false, and the checker is not told which option is right. The judge also has to find the right answer proven by its sentence. Anything that does not match is dropped.
- **A reason has to teach something.** "The heart pumps blood because it moves blood" is true and useless. The judge says whether each reason gives a cause, a purpose, a condition or only a detail, or if it repeats the answer. Details and repetitions are only used to reach 3 questions when the notes do not give enough good ones.
- **One mistake per false sentence.** The writer also gives the corrected words. If the sentence is still not true with them, it had a second mistake, and the game never asks you to find "the" wrong part.
- **Normally no model approves its own work.** The exception: if the small checker is not available or rejects too much, `gpt-oss-120b` checks its own draft, without being told the answers. If one of them is not available, another one takes its place.
- **No checked game, no game.** If fewer than 3 questions survive, TrialQuest says so and suggests a ready-made topic.
- **The AI reads your reason, not your grammar.** It compares the meaning of what you write with a reason that was already checked. When the free AI cannot read more that day, you pick the reason from three and the game goes on. Every other answer is checked by the server, without AI.

### Does the checking work?

I measured it instead of trusting it, and the first result was not good enough. So I made the judge stricter and measured again:

| Questions read one by one | December 22 and 23 | December 24, stricter judge |
|---|---|---|
| Played, in how many games | 67 in 15 | 42 in 11 |
| Contradict their notes | 0 | 0 |
| Go further than their notes prove | 9 (13%) | 4 (10%), and 1 in doubt |
| Have a reason that adds little | 29 (43%), and 5 in doubt | 4 (10%), and 4 in doubt |

An AI did these readings, and the samples are small. I also read 31 of the last 42 myself: the notes clearly proved 26 answers, I was not sure about 4 and one was not proven. 2 of the 31 reasons only repeated the answer. All 4 doubts were "what if" questions, which are still the weakest part. In at least 2 of the first 67, the answer is false, or probably false, in the real world. The price of the stricter judge is that games start with fewer questions: 6 of the 11 had only 3, and the game writes the rest while you play.

I also planted 79 mistakes on purpose, such as a false sentence given as true. The checkers stopped all of them, and kept 74 of the 76 good items next to them. The notes, every item, the script and the details are in [`quality/`](quality/results.md). Another script, [`quality/grade.py`](quality/grade.py), tests whether the AI grades written reasons fairly: it accepted none of 11 wrong reasons, and 7 of 9 right ones.

Each false sentence belongs to one of seven types of mistakes: wrong fact, mixed-up terms, coincidence taken for cause, reversed order, overgeneralization, missing condition and false comparison. You see which one it was once you have said why, and *Explain my mistake* says what your notes say instead.

## Run it yourself

You need Python 3.12. A free [Groq](https://console.groq.com/) API key is only needed to play with your own notes and to have the reasons you write read. The ready-made topics and the tests work without one.

```bash
git clone https://github.com/NormalGuy749/trialquest.git
cd trialquest
python -m venv .venv
```

Activate the environment with `source .venv/bin/activate` on macOS or Linux, or `.venv\Scripts\Activate.ps1` in Windows PowerShell. If PowerShell blocks the script, run `Set-ExecutionPolicy -Scope Process Bypass` first. On macOS and many Linux systems the command is `python3` instead of `python`. Then:

```bash
pip install -r requirements.txt  # requirements-dev.txt to run the tests too
cp .env.example .env
```

Open `.env` and put your Groq key after `GROQ_API_KEY=`, in place of `your_groq_key_here`. Without a key, the ready-made topics still work, but your own notes are off and the reasons you write are not read by the AI.

```bash
uvicorn app:app --app-dir src
```

Then open http://127.0.0.1:8000.

### Everything in Docker, with the accounts that are switched off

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
| `src/static/` | Interface in plain HTML, CSS and JavaScript. `store.js` keeps the progress in the browser, `i18n.js` and `languages.json` translate the page, and `account.js` is only used with accounts |
| `landing/` | The website that presents the game. It is a separate site and shares no code with it |
| `supabase/` | The table of the accounts, its access rules and the emails |
| `src/samples/` | The ready-made topics, the example and the tutorial |
| `quality/` | The notes, the script and the results of the quality test |

Built with FastAPI, Pydantic, Groq, pysbd, pypdf and Supabase, and hosted on Render.

## Privacy and security

- Your notes are sent to [Groq](https://console.groq.com/docs/your-data) to write and check the game, and so are the reasons you write. Leave out anything personal. The ready-made topics only send the reasons.
- Your notes and their questions, points, streak, cards, the questions you missed and the game you left half way are saved only in your browser (`localStorage`). You can delete them from *My decks* and *Progress*, and download, load or delete everything from *Privacy*. There are no ads, no analytics and no requests to other sites: even the fonts are served from here.
- Games stay in the server's memory until an hour after your last move. They end sooner if the server restarts, more than 500 are open, or you start more than 20. The server's logs do not include your notes or your reasons.
- To apply the daily limit, the server keeps your IP address in memory. It forgets it the first time someone uses the AI on a later day, or when it restarts.
- The answers never reach the browser before you choose, and you cannot change an answer once it is sent.

## Limits

- Notes need at least 8 full sentences and can have up to 50,000 characters. The AI reads them in windows of 40 sentences spread over all the notes, so a long text is not judged only by its beginning. Plain text files (`.txt`, `.md`) work too. PDF files can have up to 2 MB and 10 pages; Word and PowerPoint files up to 8 MB, and PowerPoint files up to 30 slides. They are read in a separate process with time, memory and unpacked-size limits, and scanned pages or photos do not work.
- To stay within the free AI quota: each visitor can make up to 5 games a day from their own notes. All visitors together can have 35 parts written a day from own notes (a part is up to 5 questions). The AI reads up to 95 written reasons a day among everybody, and 40 per visitor; after that, you pick the reason from three. A game expires one hour after your last move. The counters live in memory, so they start again when the server restarts. Writing the first part took between 5 and 7 seconds in our tests. If too many people create games in the same minute, the server waits up to 20 seconds and tries again.
- **Checking reduces mistakes but does not remove them.** Every question of a new game has a *Report a problem* link.
- The ready-made topics were written in English and translated with AI into the other five languages. No native speaker has reviewed them yet.

## What was built before the event

Building officially started on December 20, 2026, at 18:00 CET. Planning and design were done on December 18 and 19, and a first working version on December 19: the AI engine, the server, the interface, the ready-made topics, the tests, the deployment and this README. The commit history shows the real dates. Also before the start, on December 20, I made a new design, the new game with the why as its center, and the first version of the card table.

Added during the event: the rest of the card game and its tutorial, the separate website, large screens, long games written in parts, 20 questions per ready-made topic, the plan for today, the six languages, Word and PowerPoint files, long notes, a written reason in every question, the judge and the check of the reasons, the quality test, new security limits and the fixes that came out of testing.

## How the AI tools worked together

One student and several AI tools built this, with fixed roles:

| Who | What |
|---|---|
| Ángel | Decides what the game is, chooses between proposals, tests it and has the last word |
| Claude Code | Directs the work: writes and tests the code, and checks what the others return |
| Antigravity | Second reviewer, in read-only mode |
| Groq (`qwen3.8-27b`) through a small script | Quick second opinions |

Before trusting a reviewer, I tested it: with two mistakes planted in the ready-made topics, Antigravity found both and Groq one, and later three warnings from Groq about the card game were all false alarms. So no tool's review counts until it is checked against the code. It is the same idea as the game: the one that writes does not approve its own work.

## Not switched on: accounts

The code also has optional accounts with [Supabase](https://supabase.com/): progress on every device, decks shared with a link and a chat that answers only with sentences of your notes. They were only tested with a local database, and they are switched off in the public game, because it does not need them.

## License

[MIT](LICENSE).
