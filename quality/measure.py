"""Makes one game from each set of notes and saves everything the writer proposed, so that a person can count the mistakes.

    python quality/measure.py                  every file in quality/notes
    python quality/measure.py en-rome es-redes only these
    python quality/measure.py --planted        puts known mistakes into the saved items and counts the ones that get through

It uses the real AI: one request to write and three to check for each set of notes. The second test only checks.
"""
import json
import random
import sys
import time
from collections import Counter
from pathlib import Path

HERE = Path(__file__).parent
sys.path.insert(0, str(HERE.parent / "src"))

import ai_engine as engine  # noqa: E402
from prompts import WRITER_PROMPT, writer_request  # noqa: E402
from schemas import Draft, DraftQuestion, FalseStatement, TrueStatement  # noqa: E402
from text_loader import load_notes  # noqa: E402

RUNS = HERE / "runs-december-24"


def measure(name: str) -> dict:
    sentences = load_notes((HERE / "notes" / f"{name}.txt").read_text(encoding="utf-8"))
    rng = random.Random()
    written = engine.ask(engine.MAIN_MODEL, WRITER_PROMPT, writer_request(sentences), Draft)
    draft = engine.clean(written, sentences)
    checked = engine.check_facts(draft, sentences, engine.BACKUP_MODEL, rng)
    try:
        game = [q.model_dump(mode="json") for q in engine.best_pack(*checked, sentences, rng, 1).questions]
    except ValueError:
        game = []
    items = []
    for group in engine.ITEMS:
        passed_with = [{getattr(i, "text", None) or i.question: i for i in getattr(d, group) if i.wrong_reasons} for d in checked]
        for item in getattr(written, group):
            text = getattr(item, "text", None) or item.question
            good, right = (kept.get(text) for kept in passed_with)
            items.append(
                {
                    "group": group,
                    **item.model_dump(mode="json"),
                    "result": "kept" if good else "weak reason" if right else "dropped",
                    "final_sentence": right.source_sentence_id if right else None,
                    "can_find_mistake": bool(getattr(right, "wrong_part", "")),
                }
            )
    return {"notes": name, "sentences": sentences, "items": items, "game": game}


def planted(name: str) -> dict:
    """Gives false sentences as true, true ones as false, and a wrong answer as the right one. None should pass."""
    run = json.loads((RUNS / f"{name}.json").read_text(encoding="utf-8"))
    good = {group: [i for i in run["items"] if i["group"] == group and i["result"] != "dropped"] for group in engine.ITEMS}
    trues, falses = good["true_statements"], good["false_statements"]
    wrong = {
        "true_statements": falses[:2],
        "false_statements": [{**i, "error_type": "WRONG_FACT", "wrong_part": "", "fixed_part": ""} for i in trues[:2]],
        "questions": [],
        "what_ifs": [],
    }
    for group in ("questions", "what_ifs"):
        wrong[group] = [
            {**i, "right_answer": i["wrong_answers"][0], "wrong_answers": [i["right_answer"], i["wrong_answers"][1]]}
            for i in good[group][:1]
        ]
    untouched = {"true_statements": trues[2:], "false_statements": falses[2:], "questions": good["questions"][1:], "what_ifs": good["what_ifs"][1:]}

    def shaped(group: str, item: dict) -> dict:
        shape = {"true_statements": TrueStatement, "false_statements": FalseStatement}.get(group, DraftQuestion)
        return {field: item[field] for field in shape.model_fields}

    draft = Draft.model_validate(
        {"topic": name, **{g: [shaped(g, i) for i in wrong[g] + untouched[g]] for g in engine.ITEMS}}
    )
    _, right = engine.check_facts(draft, run["sentences"], engine.BACKUP_MODEL, random.Random())

    def passed(items: dict) -> list[str]:
        names = {g: {getattr(i, "text", None) or i.question for i in getattr(right, g)} for g in engine.ITEMS}
        return [text for g in engine.ITEMS for i in items[g] if (text := i.get("text") or i["question"]) in names[g]]

    count = lambda items: sum(map(len, items.values()))
    return {"planted": count(wrong), "got through": passed(wrong), "good": count(untouched), "good kept": len(passed(untouched))}


if __name__ == "__main__":
    RUNS.mkdir(exist_ok=True)
    if "--planted" in sys.argv:
        results = {}
        for name in sorted(p.stem for p in RUNS.glob("*.json")):
            results[name] = planted(name)
            print(name, results[name], flush=True)
            (HERE / "planted.json").write_text(json.dumps(results, ensure_ascii=False, indent=1), encoding="utf-8", newline="\n")
            time.sleep(30)  # the judge may write 1,000 tokens a minute
        sys.exit()
    for name in sys.argv[1:] or sorted(p.stem for p in (HERE / "notes").glob("*.txt")):
        started = time.perf_counter()
        for attempt in range(3):
            try:
                run = measure(name)
                break
            except Exception as error:  # the free quota of the minute, most of the time
                print(name, type(error).__name__, "trying again in 30 s", flush=True)
                time.sleep(30)
        else:
            continue
        (RUNS / f"{name}.json").write_text(json.dumps(run, ensure_ascii=False, indent=1), encoding="utf-8", newline="\n")
        results = Counter(item["result"] for item in run["items"])
        print(f"{name}: {dict(results)}, questions {len(run['game'])}, {time.perf_counter() - started:.0f} s", flush=True)
