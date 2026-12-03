# Translates game descriptions with Argos Translate (open source, runs offline once its model is downloaded).
#
#   python3 tools/argos.py <lang> <todo.json> <done.json> <minutes>
#
# todo: [[plat, id, hash, English text], ...] (jobs/translate.js todo); done: [[plat, id, hash, translation], ...],
# written as it goes, so what was done before the time ran out is kept. Line by line, so the line breaks, list marks
# and headings stay where they are.
import json, os, re, sys, time, unicodedata

# the sentence splitter that needs nothing downloaded (the default one fetches its model from Hugging Face)
os.environ.setdefault("ARGOS_CHUNK_TYPE", "MINISBD")
import argostranslate.package as package
import argostranslate.translate as translate

# Argos's code for the site's language: the site's Portuguese is Brazil's
CODE = {"pt": "pb"}

def model(lang):
    code = CODE.get(lang, lang)
    if not any(p.from_code == "en" and p.to_code == code for p in package.get_installed_packages()):
        package.update_package_index()
        pkg = next(p for p in package.get_available_packages() if p.from_code == "en" and p.to_code == code)
        package.install_from_path(pkg.download())
    return translate.get_translation_from_codes("en", code)

# what stays as it is at each end of a line: list marks, emoji, ™ (the model drops emoji)
def ends(s):
    word = lambda c: unicodedata.category(c)[0] in "LN" or c in "\"'“‘«(¿¡["
    a, b = 0, len(s)
    while a < b and not word(s[a]):
        a += 1
    while b > a and (unicodedata.category(s[b - 1])[0] in "SZ" or s[b - 1].isspace()):
        b -= 1
    return s[:a], s[a:b], s[b:]

def line(tr, s):
    pre, body, post = ends(s)
    # nothing to translate: no words, or a web address
    if not re.search(r"[A-Za-z]{2}", body) or re.fullmatch(r"(https?://|www\.)\S+", body):
        return s
    # a heading in capitals ("EXPLORE"): the model leaves those in English, so it gets it in lower case and the
    # translation goes back to capitals
    caps = body == body.upper() and len(body) <= 60
    out = tr.translate(body.capitalize() if caps else body).strip()
    # an answer that repeats itself (it happens on odd input): the English line is better
    if not out or len(out) > len(body) * 3 + 20:
        return s
    return pre + (out.upper() if caps else out) + post

def main():
    lang, todo_file, done_file, minutes = sys.argv[1], sys.argv[2], sys.argv[3], float(sys.argv[4])
    with open(todo_file) as f:
        todo = json.load(f)
    done = []
    if not todo:
        print(f"{lang}: nothing to translate")
    else:
        tr = model(lang)
        end, start, chars = time.time() + minutes * 60, time.time(), 0
        for i, (plat, id_, h, en) in enumerate(todo):
            if time.time() > end:
                print(f"{lang}: time's up, {len(todo) - i} left for the next run")
                break
            text = "\n".join(line(tr, s) for s in en.split("\n"))
            if text.strip() and text.strip() != en.strip():
                done.append([plat, id_, h, text])
            chars += len(en)
            if i % 100 == 99:
                with open(done_file, "w") as f:
                    json.dump(done, f, ensure_ascii=False)
        secs = max(1, time.time() - start)
        print(f"{lang}: {len(done)} of {len(todo)} translated, {chars / secs:.0f} characters a second")
    with open(done_file, "w") as f:
        json.dump(done, f, ensure_ascii=False)

main()
