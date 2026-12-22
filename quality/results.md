# Does the checking work?

Measured on December 22, 2026, with the same code and models as the game, on 8 of the 12 sets of notes in `notes/`: five in English, two in Spanish and one in German. The free AI quota of the day ended there. Some of the drafts were written earlier that day, and checked again with the final rules.

**How:** the writer made 14 items for each set of notes. The checkers decided which ones could be played, and the code built one game of up to 5 questions. Everything is saved in `runs/`, also what was dropped. Then Claude, the AI that helped to write this project, read the 112 items one by one next to the sentence of the notes. No independent person has done it yet, so read the numbers with that in mind.

| | Written by the AI | Played by the student |
|---|---|---|
| Items | 112 | 33 |
| With a wrong answer | 1 | 0 |
| Not proven by the notes (it could also be true, it needs another fact, or it has two mistakes) | 8 | 2 |
| With a reason that only repeats the answer | about 4 in 10 | 8 |
| In the wrong language | 5 | 1 |

- **What was dropped:** 22 items. Four of them had a real problem, such as "If a volcano has thick magma, its eruptions are moderate" (it is the other way round, and the notes only talk about thin magma). Most of the others were right: the checkers prefer to lose a good question than to let a bad one in.
- **What was set aside:** 41 items could be played, but the judge said that their reason only repeated the answer. They are played only when fewer than 3 good questions are left. It happened with one set of notes, the German one, and 4 of its 5 questions came from there.
- **A bug this test found:** with one set of Spanish notes, the AI wrote its 5 questions in English and their reasons in Spanish, and one of them was played. Now the writer is told the language by its name, and the code drops English questions about notes in another language. The figures above are from before this fix.
- **What got through:** one question asks what happens without a DHCP server, and one of its wrong options, that the devices keep their addresses, is true for a while. Another one asks what happens to the chloroplasts of a plant in the dark, and the notes never say that they need light. Two reasons have a true detail that is not in the notes, such as the name of a process. And the judge missed three reasons that only correct the mistake.

## Run it again

It needs a Groq key in `.env`, and it takes about a minute for each set of notes because of the free quota.

```bash
python quality/measure.py             # writes, checks and saves all the games
python quality/measure.py --planted   # puts known mistakes into those items and counts how many get through
```

The second test has not been run yet.
