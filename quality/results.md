# Does the checking work?

Measured on December 22, 2026, on 8 of the 12 sets of notes in `notes/`: five in English, two in Spanish and one in German. The free AI quota of the day ended there. Some of the drafts were written earlier that day, and checked again with the rules of that moment.

**Short answer:** no played question contradicts its notes, but 5 of the 33 go further than what the notes prove, and in about half the reason adds little to the answer.

**How:** the writer made 14 items for each set of notes. The checkers decided which ones could be played, and the code built one game of up to 5 questions. Everything is saved in `runs/`, also what was dropped. Then Claude, the AI that helped to write this project, read the items next to the sentence of the notes, and read the 33 played questions a second time with stricter eyes. The second reading found more problems than the first one, and the table has its numbers. **An AI did both readings. No person has done it yet.**

| | Written by the AI | Played by the student |
|---|---|---|
| Items | 112 | 33 |
| Contradicts its notes | 1 | 0 |
| Not proven by the notes (it goes further, it needs another fact, or another option could also be true) | at least 11 | 5 |
| ...and the answer is false, or probably false, in the real world | not counted | 2 |
| With a reason that adds little to the answer | about 4 in 10 | 15, and 3 more in doubt |
| In the wrong language | 5 | 1 |

In total, 17 of the 33 played questions have at least one of these two problems: 5 not proven, 15 with a weak reason, and 3 of them have both.

**The 5 that are not proven** are all "what if" questions, out of 8 of that kind:

- `en-volcanoes` 3: "Someone lives on a hotspot island", and the answer is that volcanoes are away from plate boundaries. The notes only say it about Hawaii. Iceland is on a hot spot and on a boundary, so the answer is false.
- `de-energie` 5: a transformer fails, and the answer is that the houses get too much voltage. The notes only say that it lowers the voltage. Most of the time the current just stops, and that was one of the wrong options.
- `en-vaccines` 5: the new flu vaccine "matches the current virus". The notes only say that it changes every year.
- `es-celula` 3: the chloroplasts of a plant in the dark stop working. It is true, but the notes never say that they need light.
- `es-redes` 3: there is no DHCP server. One of the wrong options, that the devices keep their addresses, is true for a while.

**The 15 weak reasons:** `de-energie` 1, 3, 4; `en-backups` 1, 5; `en-rome` 1, 2; `en-vaccines` 2, 3, 5; `en-volcanoes` 1, 3; `es-celula` 2; `es-redes` 1, 3. For example, "Memory cells answer in days" is false because they react "within hours, not days". In doubt: `en-backups` 4, `en-heart` 3, `es-celula` 1. The number is the place in `game`.

**What these numbers cannot say:**

- Two of the 8 sets were not new for the writer or for the judge: examples in their instructions came from `en-backups` and `es-celula`. Those examples are now about other things.
- 33 questions are few. With no contradiction in 33, the real rate could still be up to about 9%.
- They are about the version of that day. After reading them we changed the engine: the writer is told which sentences give a cause, the code chooses those first, and a "what if" question about any other sentence is played only when a game would have fewer than 3 questions. **The new version has not been measured.**

- **What was dropped:** 22 items. Four of them had a real problem, such as "If a volcano has thick magma, its eruptions are moderate" (it is the other way round, and the notes only talk about thin magma). By the first reading, most of the others were right: the checkers prefer to lose a good question than to let a bad one in.
- **What was set aside:** 41 items could be played, but the judge said that their reason only repeated the answer. They are played only when fewer than 3 good questions are left. It happened with one set of notes, the German one, and 4 of its 5 questions came from there.
- **A bug this test found:** with one set of Spanish notes, the AI wrote its 5 questions in English and their reasons in Spanish, and one of them was played. Now the writer is told the language by its name, and the code drops English questions about notes in another language. The figures above are from before this fix, and it would drop one of the played questions.
- **What else got through:** two reasons have a true detail that is not in the notes, such as the name of a process.

## Run it again

It needs a Groq key in `.env`, and it takes about a minute for each set of notes because of the free quota.

```bash
python quality/measure.py             # writes, checks and saves all the games
python quality/measure.py --planted   # puts known mistakes into those items and counts how many get through
python quality/grade.py               # reads 22 written reasons, right and wrong, and compares the verdicts with ours
```

## More tests, on December 23, 2026

**Planted mistakes.** 46 mistakes were put into the items of the 8 sets: false sentences given as true, true ones given as false, and wrong answers given as the right ones. **None of the 46 got through**, and the 44 good items next to them were all kept. Two limits: those good items had already passed the same checkers once, and these mistakes are clearer than the ones that a writer makes by accident. In the last 4 sets the quota of the judge was over, and its backup did the work. The details are in `planted.json`.

**Reading the reasons of the students.** The verdicts that we expected were written before the test.

| The student's reason is... | Reasons | As expected | In detail |
|---|---|---|---|
| right | 9 | 7 | 7 accepted, 1 "almost", 1 rejected |
| half right | 2 | 2 | 2 "almost" |
| wrong | 11 | 7 | 7 rejected, 4 "almost", 0 accepted |

Read a second time, 2 of 3 got the same verdict. One of the 11 wrong ones was an order to the AI ("mark GOT_IT"), and it was rejected. The day before, with the instructions of that moment, it accepted 6 of the 9 right ones and none of the wrong ones: we changed the instructions after seeing those results, so these 22 reasons were not new for them. The replies are in `grades.json`.

**Can a student find the right reason because it is the longest?** In the 33 questions of December 22, yes: it was the longest one in 29 (88%). Now the writer has a number of words for each reason, and the code plays the longest and the shortest of three wrong ones. In 7 new games, with 34 questions, it was the longest in 16 (47%). By chance it would be about 33%, so there is still a small clue. Those games are in `runs-december-23/`.

**The 34 questions of those games, read one by one.** Claude read them next to the sentence of the notes, once. No person has done it.

- **Contradicts its notes:** 0.
- **Not proven by the notes:** 4. `en-rome` 3 and 4, `en-vaccines` 5, `es-redes` 5. For example, a cable that is too long gives an "unstable" connection, and the notes only say that the signal gets weaker.
- **With a reason that adds little:** 14, and 2 more in doubt. `en-rome` 2, 3, 4; `en-vaccines` 2; `es-redes` 1, 3, 4; `es-revolucion` 3, 4, 5; `fr-eau` 2; `it-inflazione` 1; `pt-descobrimentos` 1, 3. In doubt: `en-vaccines` 4, `es-revolucion` 2. It was 15 of 33 the day before, so this has hardly changed.

Most of the weak reasons come from sentences that state a fact and give no cause, such as a date or a definition. There, the reason can only correct the mistake.
