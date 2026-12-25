# Does the checking work?

**In short.** We made real games on three days, and read every question next to the sentence of the notes that should prove it.

| | December 22 | December 23 | First two days | December 24, after changing the engine |
|---|---|---|---|---|
| Sets of notes | 8 | 7 | 15 | 11 (4 of them new) |
| Questions played | 33 | 34 | 67 | 42 |
| Contradict their notes | 0 | 0 | 0 | 0 |
| Not proven by their notes | 5 | 4 | 9 (13%) | 4 (10%), and 1 in doubt |
| With a reason that adds little | 15, and 3 in doubt | 14, and 2 in doubt | 29 (43%), and 5 in doubt | 4 (10%), and 4 in doubt |

**An AI, Claude, did the readings of this table. It also wrote part of this project, and it knew which version it was reading.** The numbers are small, so a difference such as 13% and 10% says nothing.

**A person has read 31 of the last 42 too**, the ones in English and Spanish. It was Ángel, the author of the project, and not a teacher:

| December 24, the same 31 questions | Yes | No | Not sure |
|---|---|---|---|
| Does the sentence of the notes prove the answer? | 26 | 1 | 4 |
| Does the reason say why, and not only repeat the answer? | 29 | 2 | 0 |

## December 24: a stricter judge

**What we changed**
- The 67 questions of the first two days already had our verdict, so we used them to test the judge. It says what each reason teaches. Refusing also the ones that it calls a "detail" stops 19 of the 29 weak reasons, and loses 3 of the 38 good ones. We also tried a longer instruction with more examples. It was worse, and we did not use it.
- The judge now reads the answers to questions too, and not only the sentences. In that same test it stopped 4 of the 8 questions that were not proven, and none of the 18 good ones.
- The writer often put the reason inside the answer: "It gets hotter because it has more resistance". Then there was nothing left to explain. Now the code cuts that part before anything is checked.
- Weak reasons only fill a game up to 3 questions. Before, they filled it up to 5.

**The price:** 6 of the 11 games have 3 questions, and one has 4. If the student asked for more, the game writes them while they play, and that uses more of the free quota.

**What we found in the 42 questions**
- **Not proven:** `en-tides` 5, `es-redes` 2 and 3, `es-revolucion` 3. Three of them are "what if" questions, out of 8 of that kind. For example, a ruler who spends a lot on a war "will be almost bankrupt": the notes only say it about France. In doubt: `en-tides` 4.
- **With a reason that adds little:** `en-sleep` 2, `es-edad-media` 2, `es-redes` 2, `pt-descobrimentos` 2. In doubt: `en-rome` 3, `pt-descobrimentos` 1 and 4, `fr-eau` 3. In three of those four, the reason has something that its sentence does not say.
- **A new problem:** `it-inflazione` 2 asks who wins with a fixed debt, and the answer is "who has a fixed debt". Now the code drops the questions that say their own answer. In all the questions saved in this folder it drops that one and no other. This was added after the measurement.
- We saw the first results of `en-sleep`, `en-tides` and `es-electricidad` before the last changes, and their games were made again with the final rules. `es-edad-media` is the only set that was completely new.

The games are in `runs-december-24/`.

**What the person found.** They saw the 31 questions in a random order, without the verdicts of the AI next to them.
- **Does the sentence prove the answer?** No: `es-redes` 2. Not sure: `es-redes` 3, `es-revolucion` 3, `en-tides` 4, `en-vaccines` 4. The AI had marked 5 of the 31, and the person marked 4 of those 5. The other one is `en-tides` 5, and only the person marked `en-vaccines` 4.
- **All 4 "not sure" are "what if" questions**, out of the 6 of that kind. This is still the weakest part of the game: they ask for a new case, and the notes only prove the general idea. We have not changed them.
- **Does the reason say why?** No: `es-edad-media` 2 and 3. The AI had marked the first one, and it had missed the second one. The person accepted `en-sleep` 2 and `es-redes` 2, and also `en-rome` 3, where the AI had a doubt.
- **What we changed after it:** the reason of `es-edad-media` 3 gave the cause and then said the answer again ("..., so they could ask for better wages"). Now the code cuts that second part. The games of this folder are from before this change.

**Planted mistakes, again.** With the stricter judge, 0 of 33 mistakes got through in 6 sets of notes, and 30 of 32 good items were kept. The details are in `planted-december-24.json`.

## December 22: the first measurement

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
- They are about the version of that day. After reading them we changed the engine: the writer is told which sentences give a cause, the code chooses those first, and a "what if" question about any other sentence is played only when a game would have fewer than 3 questions. That version is the one of December 23, further down.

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

## December 23: more tests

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
