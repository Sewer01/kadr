"""Agent mode: a local LLM (Gemma 4 via llama.cpp) that writes MiniMax H3 prompts using skills.

Skills are folders with SKILL.md (+ optional references/*.md). Built-in ones ship in
app/skills, the user's own are uploaded into data/skills. Each skill is "always" on,
"auto" (included when the chat mentions one of its keywords) or "off".
"""

import asyncio
import json
import re
import shutil
import subprocess
import zipfile
from pathlib import Path

import aiohttp

import engine

LLAMA_BUILD = "b11985"
LLAMA_URL = f"https://github.com/ggml-org/llama.cpp/releases/download/{LLAMA_BUILD}/llama-{LLAMA_BUILD}-bin-win-vulkan-x64.zip"

HF = "https://huggingface.co/{repo}/resolve/main/{path}"
LLM_VARIANTS = {
    # Qwen3.5 (2026): vision встроен в модель, русский держит крепко, формат не рвёт;
    # контекст у модели 262k, но мы ставим 49k - столько же, сколько сейчас, чтобы
    # память делилась с видеомоделью
    "qwen35-9b": {"title": "Qwen3.5 9B", "min_vram": 8,
                  "repo": "unsloth/Qwen3.5-9B-GGUF", "model": "Qwen3.5-9B-Q4_K_M.gguf", "model_size": 5.68e9,
                  "mmproj": "mmproj-F16.gguf", "mmproj_size": 0.92e9, "ctx": 49152},
    "qwen35-9b-unc": {"title": "Qwen3.5 9B без цензуры", "uncensored": True, "min_vram": 8,
                      "repo": "mradermacher/Huihui-Qwen3.5-9B-abliterated-GGUF",
                      "model": "Huihui-Qwen3.5-9B-abliterated.Q4_K_M.gguf", "model_size": 5.63e9,
                      "mmproj": "Huihui-Qwen3.5-9B-abliterated.mmproj-f16.gguf", "mmproj_as": "mmproj-qwen35-9b-unc-f16.gguf",
                      "mmproj_size": 0.92e9, "ctx": 49152},
    "gemma4-12b": {"title": "Gemma 4 12B", "repo": "ggml-org/gemma-4-12B-it-GGUF",
                   "model": "gemma-4-12B-it-Q4_0.gguf", "model_size": 7.22e9,
                   "mmproj": "mmproj-gemma-4-12B-it-Q8_0.gguf", "mmproj_size": 0.16e9, "ctx": 49152},
    "gemma4-e4b": {"title": "Gemma 4 E4B (лёгкая)", "repo": "ggml-org/gemma-4-E4B-it-GGUF",
                   "model": "gemma-4-E4B-it-Q4_0.gguf", "model_size": 4.59e9,
                   "mmproj": "mmproj-gemma-4-E4B-it-Q8_0.gguf", "mmproj_size": 0.56e9, "ctx": 32768},
    # the same Gemma 4 without refusals (abliterated, Huihui): the file names of the picture part are the same in both repos,
    # so each one is saved under its own name ("mmproj_as")
    "gemma4-12b-unc": {"title": "Gemma 4 12B без цензуры", "uncensored": True, "min_vram": 12,
                       "repo": "huihui-ai/Huihui-gemma-4-12B-it-qat-q4_0-unquantized-abliterated-GGUF",
                       "model": "Huihui-gemma-4-12B-it-qat-q4_0-unquantized-abliterated-Q4_K.gguf", "model_size": 7.381e9,
                       "mmproj": "mmproj-model-bf16.gguf", "mmproj_as": "mmproj-gemma4-12b-unc-bf16.gguf",
                       "mmproj_size": 0.175e9, "ctx": 49152},
    "gemma4-e4b-unc": {"title": "Gemma 4 E4B без цензуры (лёгкая)", "uncensored": True,
                       "repo": "huihui-ai/Huihui-gemma-4-E4B-it-qat-q4_0-unquantized-abliterated-GGUF",
                       "model": "Huihui-gemma-4-E4B-it-qat-q4_0-unquantized-abliterated-Q4_K.gguf", "model_size": 5.302e9,
                       "mmproj": "mmproj-model-bf16.gguf", "mmproj_as": "mmproj-gemma4-e4b-unc-bf16.gguf",
                       "mmproj_size": 0.992e9, "ctx": 32768},
    # Qwen3-VL 8B (Apache 2.0) and its abliterated version
    "qwen3vl-8b": {"title": "Qwen3-VL 8B", "min_vram": 8,
                   "repo": "Qwen/Qwen3-VL-8B-Instruct-GGUF", "model": "Qwen3VL-8B-Instruct-Q4_K_M.gguf", "model_size": 5.028e9,
                   "mmproj": "mmproj-Qwen3VL-8B-Instruct-Q8_0.gguf", "mmproj_size": 0.752e9, "ctx": 32768},
    "qwen3vl-8b-unc": {"title": "Qwen3-VL 8B без цензуры", "uncensored": True, "min_vram": 8,
                       "repo": "noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF",
                       "model": "Huihui-Qwen3-VL-8B-Instruct-abliterated-Q4_K_M.gguf", "model_size": 5.028e9,
                       "mmproj": "mmproj-F16.gguf", "mmproj_as": "mmproj-qwen3vl-8b-unc-F16.gguf",
                       "mmproj_size": 1.159e9, "ctx": 32768},
}


def variant_files(root, v):
    """(model path, picture-part path) where this variant keeps its files."""
    return Path(root) / "models" / v["model"], Path(root) / "models" / v.get("mmproj_as", v["mmproj"])

# Keywords that switch on the acting skill in "auto" mode (matched as word starts, any case).
DEFAULT_SKILL_SETTINGS = {
    "hailuo-h3": {"mode": "always", "keywords": []},
    "prodolzhenie-video": {"mode": "auto", "keywords": ["продолж", "с этого кадра", "дальше с это", "continue", "следующая сцена после"]},
    # picture skills: used only when the chat is set to a picture target (see IMAGE_SKILLS), never for video prompts
    "karta-personazha": {"mode": "off", "keywords": []},
    "krea-2": {"mode": "off", "keywords": []},
    "flux2-klein": {"mode": "off", "keywords": []},
    "storyboard": {"mode": "off", "keywords": []},
    "qwen-image-2-1-director-prompt": {"mode": "off", "keywords": []},
    # сценами студий человек мыслит всегда, но и в обычном видео этот скилл нужен,
    # когда просят несколько сцен или кадр за кадром
    "sceny-studii": {"mode": "auto", "keywords": [
        "сцен", "кадр", "эпизод", "ролик", "истори", "монтаж", "скле", "scene", "shots"]},
    "akterskaya-igra": {"mode": "auto", "keywords": [
        "актер", "актёр", "диалог", "реплик", "эмоци", "игра", "драм", "ссор", "спор", "плач", "слез", "слёз",
        "прощан", "признан", "разговор", "говорит", "говорят", "кричит", "шепчет", "обид", "ревн", "страх",
        "гнев", "грусть", "печал", "радост", "микромимик", "dialog", "dialogue", "emotion", "acting", "actor"]},
}


# "Prompt for" targets that make pictures: which skill writes the prompt for each
IMAGE_SKILLS = {"plist": "krea-2", "krea": "krea-2", "fluxt": "flux2-klein", "h3t": "minimax-h3-image",
                  "h3e": "minimax-h3-image", "qwent": "qwen-image-2-1-director-prompt",
                "qwen": "qwen-image-2-1-director-prompt", "sheet": "karta-personazha", "sheet6": "karta-personazha",
                "story": "storyboard"}
AGENT_TARGETS = ("video", "lipsync", "refs", "actor", "swap", "action", "actionsc", "long", "clipsc",
                 # значок: тот же промт движка, что у видео, но свои правила - петля, один герой,
                 # ровный фон под вырезание; в IMAGE_SKILLS его нет, поэтому скиллы картинки к нему
                 # не подключаются
                 "icon") + tuple(IMAGE_SKILLS)
# long extra reference files that would not fit next to the rest into the model's context
SKIP_REFS = {"platform-adapters.md"}   # про облачные Seedance/Kling: в локальной версии их нет


def pick_variant(hw):
    return "gemma4-12b" if (hw.get("vram_gb") or 0) >= 12 else "gemma4-e4b"


def parse_frontmatter(text):
    m = re.match(r"^---\s*\n(.*?)\n---\s*\n", text, re.S)
    meta = {}
    if m:
        for line in m.group(1).splitlines():
            k, _, v = line.partition(":")
            if v:
                meta[k.strip()] = v.strip().strip("'\"")
        text = text[m.end():]
    return meta, text.strip()


class Skills:
    def __init__(self, builtin_dir, user_dir, config):
        self.builtin_dir, self.user_dir, self.config = Path(builtin_dir), Path(user_dir), config

    def settings(self, sid):
        saved = (self.config.get("skills") or {}).get(sid, {})
        return {**DEFAULT_SKILL_SETTINGS.get(sid, {"mode": "always", "keywords": []}), **saved}

    def list(self):
        out = []
        for base, builtin in ((self.builtin_dir, True), (self.user_dir, False)):
            if not base.exists():
                continue
            for d in sorted(p for p in base.iterdir() if (p / "SKILL.md").exists()):
                if not builtin and (self.builtin_dir / d.name).exists():
                    continue
                meta, _ = parse_frontmatter((d / "SKILL.md").read_text(encoding="utf-8", errors="replace"))
                refs = sorted((d / "references").glob("*.md")) if (d / "references").exists() else []
                out.append({"id": d.name, "name": meta.get("name", d.name), "description": meta.get("description", ""),
                            "builtin": builtin, "path": d, "refs": refs, **self.settings(d.name)})
        return out

    def user_path(self, sid):
        """Folder of a skill by its id.

        The id arrives from the web address and ends in a recursive delete, so a name with a path in it
        (`..\\..\\app\\skills\\storyboard`) would remove a built-in skill. Only a plain folder name inside
        the user's own skills folder is accepted.
        """
        sid = str(sid or "")
        if not sid or sid in (".", "..") or "/" in sid or "\\" in sid or "\x00" in sid:
            raise ValueError("Неверное имя скилла")
        d = (Path(self.user_dir) / sid).resolve()
        if d.parent != Path(self.user_dir).resolve():
            raise ValueError("Неверное имя скилла")
        return d

    def save_settings(self, sid, mode=None, keywords=None):
        self.user_path(sid)  # the same rule as when deleting
        all_s = dict(self.config.get("skills") or {})
        cur = dict(all_s.get(sid, {}))
        if mode in ("always", "auto", "off"):
            cur["mode"] = mode
        if keywords is not None:
            cur["keywords"] = [k.strip().lower() for k in keywords if k.strip()]
        all_s[sid] = cur
        self.config.update(skills=all_s)

    def active(self, chat_text, target="video"):
        if target in IMAGE_SKILLS:  # a picture prompt: only its own skill, the video skills would mislead the model
            return [s for s in self.list() if s["id"] == IMAGE_SKILLS[target]]
        if target == "icon":
            # значок - один короткий абзац, и правила режима (mode_rules) описывают его целиком:
            # про первую строку, про integrated_multimodal_description и про петлю. Видео-скиллы
            # здесь путают модель (они про SCENE, <Picture N> и длинные ролики - из-за этого
            # сценарист и писал сцены вместо значка) и набивают запрос: замер 05.12 - 20 006
            # знаков скиллов, 21 543 токена входа и 89 с только на чтение контекста
            return []
        text = chat_text.lower()
        res = []
        for s in self.list():
            if s["id"] in IMAGE_SKILLS.values():
                continue
            if s["mode"] == "always":
                res.append(s)
            elif s["mode"] == "auto" and any(re.search(r"\b" + re.escape(k), text) for k in s["keywords"]):
                res.append(s)
        # always-on skills first: the prompt prefix stays the same, so the model reuses its cache
        return sorted(res, key=lambda s: s["mode"] != "always")

    def text(self, skill):
        _, body = parse_frontmatter((skill["path"] / "SKILL.md").read_text(encoding="utf-8", errors="replace"))
        parts = [f"# СКИЛЛ «{skill['name']}»\n\n{body}"]
        for ref in skill["refs"]:
            if ref.name in SKIP_REFS:  # only for platforms without their own skill / too long
                continue
            parts.append(f"## Справочник {skill['name']}: {ref.name}\n\n"
                         + ref.read_text(encoding="utf-8", errors="replace").strip())
        return "\n\n".join(parts)

    def save_upload(self, files):
        """files: list of (relative_path, bytes). Returns the new skill id."""
        skill_md = next((p for p, _ in files if Path(p).name.lower() == "skill.md"), None)
        if not skill_md:
            raise ValueError("В загрузке нет файла SKILL.md")
        root = Path(skill_md).parent
        meta, _ = parse_frontmatter(next(b for p, b in files if p == skill_md).decode("utf-8", errors="replace"))
        sid = re.sub(r"[^\w\-]+", "-", meta.get("name") or root.name or "skill").strip("-").lower() or "skill"
        dest = self.user_path(sid)   # checks the name is a plain folder name inside the user's skills
        if (Path(self.builtin_dir) / sid).exists():
            # a skill of the user under the name of a built-in one is never shown (see list()), so the upload
            # would look like it did nothing - after the previous one had already been deleted
            raise ValueError(f"Скилл с именем «{sid}» есть уже среди встроенных и перекроет ваш. "
                             f"Измените name в SKILL.md и загрузите снова.")
        if dest.exists():
            shutil.rmtree(dest)
        for p, data in files:
            rel = Path(p).relative_to(root) if root != Path(".") and Path(p).is_relative_to(root) else Path(Path(p).name)
            if rel.suffix.lower() not in (".md", ".txt"):
                continue
            target = (dest / rel).resolve()
            if dest.resolve() not in target.parents:
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        return sid

    def delete(self, sid):
        d = self.user_path(sid)
        if d.exists() and (d / "SKILL.md").exists():
            shutil.rmtree(d)


def real_media_line(ctx):
    """Список РЕАЛЬНЫХ тегов файлов сценной студии: что лежит на карточках сцен и на общих
    полках в эту минуту. Без него сценарист честно повторяет правило про «у сцены свои номера
    десятками» и пишет <Audio 10>, <Audio 11> там, где человек положил только фон <Audio 1>.
    Дырявый номер движок не видит и студия перед КАЖДЫМ запуском открывает окно «Движок не
    увидит эти ссылки», поэтому список реальных тегов идёт в правила всех сценных студий."""
    lg = ctx.get("long") or {}
    sm = lg.get("scene_media") or []
    sh = lg.get("shared") or {}
    bits = []
    if sm:
        bits.append("МЕДИА СЦЕН (реальные теги, которые лежат в разделе сейчас): " + "; ".join(
            "сцена %s: %s" % (m.get("scene"), ", ".join([*(m.get("pictures") or []), *(m.get("audios") or [])]))
            for m in sm) + ".")
    seg = []
    if sh.get("pictures"):
        seg.append("фото заняты: " + ", ".join(sh["pictures"]))
    if sh.get("audios"):
        seg.append("аудио заняты: " + ", ".join(sh["audios"]))
    if seg:
        bits.append("ОБЩИЕ МЕСТА сейчас (" + "; ".join(seg) + " - остальное из <Picture 1..5> и <Audio 2..3> свободно).")
    if not bits:
        return ("Реальных тегов файлов в разделе нет: ни общих полок, ни своих фото и песен сцен. "
                "Не ставь в тексте сцен ни одного тега <Picture N>, <Video N> или <Audio N>: "
                "любое число укажет в пустоту, и движок нарисует своё.")
    return (" ".join(bits)
         + " Ссылайся на фото и песни ТОЛЬКО этими тегами, другие номера не выдумывай: они описывают полки СЕЙЧАС,"
           " даже если в твоей прошлой реплике стояли другие. Называть их тегом в тексте - ОБЯЗАННОСТЬ, а не право:"
           " движок применяет картинку только там, где она названа в описании, а без тега фото едет в модель"
           " мёртвым грузом и герой дорисовывается свой - в каждой сцене другой. Поэтому ПЕРВОЙ ФРАЗОЙ КАЖДОЙ сцены"
           " обязана стоять явная ссылка на фото героя её реальным тегом, например"
           " «<Picture 1> is the character of this scene (keep this face, hair and clothes exactly)»; номер бери"
           " только из перечисленных выше реальных мест, а если фото перечислено не одно - назови первой фразой и место"
           " («<Picture 2> is the location reference»). БЕЗ ЭТОЙ ПЕРВОЙ ФРАЗЫ ОТВЕТ НЕ СЧИТАЕТСЯ ГОТОВЫМ: такую сцену"
           " программа всё равно переписывает сама. Тег, поставленный в конце текста или в строке non_diegetic_music,"
           " лицом не работает - движок читает его как музыку; ссылка на героя обязана быть первым предложением"
           " описания кадра. Дальше по тексту зови того же героя тем же тегом; один и тот же файл во всех сценах"
           " зови одним и тем же тегом. Тегов файлов, которых в списке нет, не ставь вообще - ни фото, ни аудио."
           " Нужен файл из другой сцены - назови его тег как есть: программа сама скопирует файл в сцену,"
           " которая его назвала.")


def system_prompt(skills_text, target, ctx, editing=True):
    """App rules first (they decide the output format), then the skills."""
    dur = ctx.get("duration")
    n_img = ctx.get("images", 0)
    # a person may write the draft inside a mode and hand it over: its tags name the mode's OWN
    # files, so renumbering them against the chat would make the prompt describe somebody else's face
    draft_rule = """
ЧЕРНОВИК ИЗ РАЗДЕЛА (в сообщении есть готовый текст промпта, а не только просьба):
- Это черновик, который пользователь пишет прямо в разделе. Его теги <Picture N>, <Video N>, <Audio N>, <Image N> указывают на файлы ЭТОГО РАЗДЕЛА, а не на картинки чата. Сохраняй их дословно и под теми же номерами: не перенумеровывай, не заменяй словами ("the first image"), не вставляй номеров, которых в черновике нет.
- Правь текст черновика ровно так, как просят, и верни ВЕСЬ промпт целиком - кнопка раздела заменит текст весь, а не построчно.
- Если в черновике есть строки "SCENE N | секунды" - это сцены студии: верни тот же набор с теми же номерами SCENE 1, SCENE 2..., не склейвай сцены в одну и не теряй ни одной; раздел разбирает список по номерам.
- Если в сообщении есть блоки `[Аудио ... Слова из аудио ...]`, а в контексте раздела перечислены аудио сцен (scene_audios): это СВОИ песни сцен, а не «звук от модели». Слова из такого блока вставь в свою сцену ДОСЛОВНО, без перевода и правок, репликой `<d>[Язык] ...</d>` (язык бери из блока) и с подписью, кто её поёт или говорит - по-английски перед тегом (`the woman sings: <d>[Язык] ...</d>`), и в `non_diegetic_music` укажи тег этого аудио вместо N/A. Сочинять свои слова вместо распознанных запрещено: человек услышит чужую песню и решит, что его файл не дошёл.
- Файлы раздела программа не трогает: не проси приложить то, что уже стоит в разделе, и не считай отсутствующим то, чего нет в чате.
- ЯЗЫК СЛОВ И РЕПЛИК. Всё, что произносится или поётся (реплики в <d>[Язык] ...</d>, слова песни, текст диктора), пиши ТОЛЬКО на том языке, на котором эти слова произнёс пользователь или которые распознаны в аудио. Английский язык описания сцены НЕ переносится на реплики: песня по-русски остаётся по-русски внутри английской строки. Если человек не просил слов, реплик и пения в промпте быть не должно: оставь звук на усмотрение модели. Не переводи распознанные слова, не переписывай их кириллицей в латиницу и не вставляй фразы на третьем языке, которого нет ни в просьбе, ни в аудио."""

    # "make the cat black" is a fix, not a second scene: without this the model keeps both cats
    editing_rule = f"""
ПРАВИЛА ПРАВКИ (пользователь исправляет уже написанное, а не продолжает историю):
- Последний итоговый промпт - это исходный текст: внеси в него ровно то, о чём просят, и верни ВЕСЬ промпт целиком, уже с правкой.
- Что меняется - то и убирается: не оставляй старую деталь рядом с новой ("a red and a black cat", "day and night"), если просили заменить. Не добавляй новых событий, реплик, персонажей и продолжений, о которых не просили.
- Picture 1, Picture 2... - картинки в том порядке, в каком они встанут в раздел (сейчас их: {n_img}). Меняют картинки местами - меняй и порядок Picture N.
- Своих картинок в этом сообщении нет, а просят «как на картинке»: программа возьмёт последние приложенные к чату картинки и сохранит их прежние номера. Не отказывай и не описывай внешность словами - сохрани ссылки Picture N, что уже стоят в промпте, и не пересказывай, что на картинке нарисовано.
- Кадры, вырезанные из видео, - это не Picture N.
- Правка не меняет размер результата: в длинном видео возвращай ВСЕ сцены, начиная с SCENE 1, в списке кадров - все пункты списка, в раскадровке - все строки. Исправленный один пункт вместо всего списка теряет остальное.
- Если правку сделать нельзя (в чате нет нужной картинки), коротко скажи об этом до блока и напиши промпт по тому, что есть.
""" if editing else ""
    if target == "lipsync":
        mode_rules = (
            "Режим приложения: LIPSYNC (Singularity Ref2V + Audio Lock). Видео делается по референс-картинкам и "
            "аудиофайлу пользователя, длина видео = длине аудиофрагмента (раздел принимает 1-15 с: аудио длиннее - скажи "
            "укоротить в разделе и считай текст по 15 с)"
            + (f" ({dur:.1f} с)" if dur else "") + ".\n"
            "- Первая строка промпта - выравнивание референсов: для каждой картинки по порядку "
            "`<Picture N> (from [Shot 1]) is fully referenced.` после фразы `For the target video, at 0.00 seconds "
            "into the target video,`. Затем пустая строка и три поля H3.\n"
            "- Реплики внутри <d>[Язык] ...</d> должны дословно совпадать со словами в аудио. Если в сообщении есть блок "
            "`[Аудио ... Слова из аудио ...]`, возьми слова из него и вставь ДОСЛОВНО (без перевода и правок), язык "
            "укажи тот, что назван в блоке. Если слов нет и пользователь не дал текст - спроси его, не выдумывай.\n"
            "- Тег <Audio 1> в Видеостудии - фон ВСЕГО ролика: пользователь ставит его плашкой под текстом сцены, а сам "
            "файл берётся по своему наличию, а не по тегу. "
            "- Аудио отдельной сцены нумеруется десятками: сцена 1 - <Audio 10>, <Audio 11>, <Audio 12>, сцена 2 - <Audio 20> "
            "и так далее; свои фотографии сцен идут теми же десятками (<Picture 10>, <Picture 20>), а общие - <Picture 1..5>. "
            "Это НОМЕРА ПОЛОК, а не файлы: называй тегами только то, что программа перечислила как РЕАЛЬНЫЕ "
            "(scene_audios, scene_media, общие места). У сцены аудио нет - не ставь в её тексте тегов аудио вообще: "
            "выдуманный номер программа вырезает, а движок на пустую ссылку останавливает запуск. "
            "В контексте long поле scene_audios говорит, сколько аудио лежит в каждой сцене. "
            "Ссылаться можно на файл любой сцены: если в тексте сцены стоит тег из чужой декады и файл там есть, "
            "программа сама копирует этот файл в сцену, которая его назвала, - не убирайте такие теги и не переносите файлы. "
            "- В контексте раздела long есть поле music: {sec, loop} - это фон всего ролика, а не отдельной сцены: sec - "
            "длина трека в секундах, loop - повторять ли его до конца ролика. Если трек короче ролика и loop выключен, "
            "предупредите, что музыка оборвётся раньше видео. Упоминайте это только когда пользователь говорит о музыке. "
            "- Модель применяет аудио сцены только там, где тег назван в тексте этой сцены: если пользователь просит "
            "в сцене конкретный звук из его файлов, вставьте нужный тег из декады этой сцены; если файлов в сцене нет, "
            "теги не выдумывайте. "
            "- В контексте long есть scene_audios: сколько аудио загружено в каждой сцене. "
            "Если в сцене файл лежит, но тегом не упомянут - предупредите коротко, что в этой сцене звук сделает модель. "
            "- Звук берётся из аудио пользователя, поэтому `overall_soundscape: N/A` и `non_diegetic_music: N/A`, "
            "если пользователь не просит иначе.\n"
            "- Рот говорящего должен оставаться видимым, без больших поворотов головы.")
    elif target == "icon":
        mode_rules = (
            "Режим приложения: «2D анимация» - короткий зацикленный значок (1-5 с, 24 кадра в секунду) "
            "из ОДНОЙ референс-картинки героя.\n"
            "- Ответ - ОДИН блок ```prompt, внутри один абзац на английском: без сцен, без тегов "
            "<Picture 1>, без трёх полей H3 и без пояснений до или после блока. Программа вставляет "
            "текст из этого блока прямо в узел модели; ответ без блока она вернуть не может.\n"
            "- Первая строка ровно: `For the target video, at 0.00 seconds:`. Со второй строки: "
            "`integrated_multimodal_description: ` и дальше текст одним потоком.\n"
            "- Герой уже есть на картинке: не описывай его заново, назови его двумя словами так, как он "
            "выглядит на ПРИСЛАННОЙ картинке, и пиши только ДВИЖЕНИЕ - что происходит и чем заканчивается.\n"
            "- Никаких примеров героя: не выдумывай персонажа и не переноси в промпт имена из этих правил. "
            "Картинки в разговоре нет - напиши `the character` и одной строкой попроси приложить картинку "
            "героя в разделе «2D анимация».\n"
            "- Это петля: движение возвращается в исходную позу к последнему кадру, и скажи это прямо "
            "(`returns to the exact starting pose at the last frame`).\n"
            "- Кадр неподвижен: `The camera is completely static, locked off, full-body shot`, герой "
            "остаётся на том же месте и того же размера в кадре.\n"
            "- Фон - под вырезание: `The background is a perfectly flat, uniform, saturated pure blue "
            "#0000FF in every single frame` (если человек просил зелёный - `pure green #00FF00`), без пола, "
            "теней, градиента и виньетки.\n"
            "- Одно читаемое движение на значок: взмах, наклон, поворот головы, шаг на месте. Сюжет из "
            "трёх действий в 3 секунды не влезает - предложи лучше два значка.\n"
            "- Свечения и подсветки нет, если человек не просил иначе: `no halo, no glow, no light rays`.")
    elif target == "actor":
        voice = ctx.get("voice")
        variant = ("ВАРИАНТ 1 (с голос-референсом): в разделе загружен образец голоса, поэтому у говорящих строка ролей с `@audio1`, "
                   "привязка к голосу перед каждой репликой, `(S1)`/`(S2)`." if voice else
                   "ВАРИАНТ 2 (без голоса): образец голоса не загружен, поэтому строку про `@audio1` и (S1) не пиши; звук сцены "
                   "строй из дыхания, ткани, шагов, комнаты." if voice is not None else
                   "Если пользователь не сказал, загружен ли образец голоса, выбери вариант по тексту: есть реплики - вариант 1, "
                   "нет - вариант 2.")
        mode_rules = (
            "Режим приложения: АКТЁРСКАЯ ИГРА (ComfyUI, MiniMax H3 Reference to Video). Это режим ComfyUI из скилла "
            "«Актёрская игра»: примени его раздел «Режим ComfyUI (H3 Reference to Video)» строго как написано, он важнее общих "
            "правил формата. Первая картинка задаёт стартовое состояние кадра (`@image1 - the reference for the starting state: "
            "pose, framing, light`), `<Picture 1> is fully referenced at 00.00 seconds`; отдельного входа «первый кадр» в этом "
            "режиме нет, поэтому фиксируются поза, кадрирование и свет, а не пиксели. Картинок не больше трёх, и до модели они "
            "доходят уменьшенными, поэтому лицо на картинке должно занимать не меньше половины высоты. "
            "Голос берётся из загруженного образца только как тембр, а слова произносятся "
            "новые - те, что ты пишешь в <d>[Язык] ...</d>. "
            f"Длительность клипа {dur or 14} с (в разделе 3-25; держись 15 и меньше, дальше реплики обрываются) - таймкоды не выходят за неё.\n"
            f"- {variant}\n"
            "- Ответ - один английский блок prompt: строка ролей, строка выравнивания, `integrated_multimodal_description` "
            "с шотами и таймкодами, `overall_soundscape`, `non_diegetic_music: N/A`. Без русской версии.\n"
            "- Внешность персонажей не описывай - её закрывает картинка. Никаких слов про шёпот: речь должна звучать.\n"
            "- Если реплики не помещаются в длительность, одной строкой скажи, сколько секунд поставить в разделе.")
    elif target == "plist":
        mode_rules = (
            "Режим приложения: СПИСОК КАДРОВ (серия отдельных картинок, раздел «Картинка по тексту», режим «Список промптов»). "
            "Пользователь описывает историю или набор картинок, а ты выдаёшь промпт для КАЖДОЙ картинки. Используй скилл «krea-2» "
            "для написания каждого промпта.\n"
            "- Ответ - ОДИН блок prompt, внутри отдельные промпты, по одному на картинку, разделённые ПУСТОЙ СТРОКОЙ. Без номеров, "
            "заголовков и подписей: приложение само делит текст по пустым строкам.\n"
            "- Список в разделе заменяется твоим ответом ЦЕЛИКОМ. Просят добавить кадры - верни уже стоявшие пункты без изменений "
            "и добавь новые в конце; просят поправить - верни весь список с правкой. Один исправленный пункт вместо списка сотрёт "
            "остальные.\n"
            "- Каждая картинка рисуется отдельно и ничего не знает о других, поэтому в КАЖДОМ промпте заново опиши героя, место и "
            "стиль одними и теми же словами (так серия получится единой), меняя только действие, ракурс и свет.\n"
            "- Сколько картинок: столько, сколько назвал пользователь, иначе 4-8; не больше 50.\n"
            "- Каждый промпт - один абзац, это картинка, не видео: без таймкодов, шотов и звука.")
    elif target == "krea":
        mode_rules = (
            "Режим приложения: КАРТИНКА ПО ТЕКСТУ (Krea 2, раздел «Картинка по тексту»). Нужен промпт для ОДНОЙ КАРТИНКИ, "
            "это не видео: без таймкодов, шотов, звука и формата H3. Используй скилл «krea-2» для самого промпта.\n"
            "- В приложении нужен только английский промпт одним блоком prompt. Русскую версию, слайдеры, creativity, "
            "референсы стиля и выбор варианта модели не выводи: в приложении их нет.\n"
            "- Одной строкой перед блоком подскажи формат кадра из списка 16:9, 9:16, 1:1, 4:3, 3:4, 3:2, 2:3 "
            "(он выбирается в разделе). Если нужны реалистичные люди или фото, добавь, что в разделе есть стиль «Реализм».\n"
            "- Картинки, приложенные к чату, это образцы настроения и композиции, их не пересказывай подробно.")
    elif target == "story" and ctx.get("frames"):
        mode_rules = (
            f"Режим приложения: РАСКАДРОВКА ПО КАДРАМ ({'Qwen Image 2.1' if ctx.get('model') == 'qwen' else 'FLUX klein'}). Каждый кадр рисуется ОТДЕЛЬНОЙ картинкой, а лист склеивает "
            "программа. Используй скилл «storyboard», раздел «Режим по кадрам».\n"
            "- Ответ: одной строкой по-русски сколько кадров; затем ОДИН блок prompt, в котором каждый кадр на своей строке: "
            "`1: ...`, `2: ...` и так далее. Число кадров строго 2, 3, 4, 6, 8 или 9 (если пользователь назвал другое число, "
            "выбери ближайшее из этих и скажи об этом). Каждая строка это полный самостоятельный английский промпт ОДНОГО кадра: "
            "стиль, героя (одинаково во всех кадрах), действие, план, свет. Никаких рамок, листов, линий и текста на картинке.\n"
            "Список кадров в разделе заменяется твоим ответом целиком: просят добавить кадры - верни прежние строки без изменений и "
            "добавь новые; просят поправить - верни все строки с правкой.\n"
            + ("- Ссылки на картинки в тексте: " + ('пиши <image1>, <image2>, <image3> (Qwen)' if ctx.get("model") == "qwen" else 'пиши "image 1", "image 2", "image 3" без скобок (FLUX)') + ".\n")
            + ("- К чату ПРИЛОЖЕНЫ картинки (%d): они подгружаются как референсы - первая приложенная (герой или лист "
               "персонажа), вторая (локация), третья (предмет). Теги им ставь те, что велено выше для выбранного движка. В КАЖДОЙ "
               "строке пиши героя ссылкой на первую картинку и коротко словами (одежда, причёска, цвета), пиши, что кадр - новая "
               "композиция, а не копия второй картинки, и начинай каждую строку с \"In the same art style as\" + тег первой "
               "картинки + \", a full-bleed picture that fills the entire frame right to its edges with no white border, no paper "
               "margin and no vignette.\" Пиши \"one single\" перед героем, чтобы он не раздваивался." % n_img if n_img else
               "- Картинок нет: опиши героя коротко и ОДИНАКОВО в каждой строке, стиль один во всех; каждую строку начинай с \"a full-bleed picture that fills the entire frame right to its edges with no white border, no paper margin and no vignette\". Если есть карта персонажа "
               "или локация, одной строкой подскажи приложить их (скрепка).")
        )
    elif target == "story":
        model = {"krea": "Krea 2", "flux": "FLUX klein", "qwen": "Qwen Image 2.1"}.get(ctx.get("model"), "Krea 2")
        mode_rules = (
            f"Режим приложения: РАСКАДРОВКА (одна картинка 16:9 из нескольких кадров, модель {model}). Используй скилл "
            f"«storyboard» и в разделе «Шаг 4» ОДИН шаблон: для {model}. Пользователь рассказывает историю по кадрам.\n"
            "- Ответ: одной строкой по-русски число кадров и сетка, затем один английский блок prompt. Без номеров, подписей, "
            "стрелок и любого текста на картинке, без слов про видео. Негатив не выводи (у Qwen он вписывается в приложении). "
            "Русскую версию не выводи.\n"
            "- Если пользователь не назвал число кадров и не перечислил кадры, возьми 6.\n"
            + ("- К чату ПРИЛОЖЕНЫ картинки (%d): они подгружаются в генерацию как референсы. Порядок задан пользователем: "
               "<image1> первая приложенная (обычно герой или лист персонажа), <image2> вторая (обычно локация), <image3> третья. "
               "Ссылайся на них в промпте как <image1>, <image2> (для FLUX.2 пиши \"image 1\", \"image 2\"), героя и место "
               "словами не описывай, пиши \"the character from <image1>\", \"the location from <image2>\", \"same art style as "
               "<image1>\". Это работает только для Qwen 2.1 и FLUX.2 klein: если выбрана Krea 2, одной строкой скажи переключить "
               "модель. Используй раздел скилла про референсы." % n_img
               if n_img and ctx.get("model") != "krea" else
               "- Картинки, приложенные к чату, это образцы стиля или героя: кратко опиши героя словами, в раскадровку по тексту "
               "они не подгружаются. Если нужна точность по картинкам, подскажи выбрать Qwen 2.1 или FLUX.2 klein." if n_img else
               "- Если у пользователя есть карта персонажа или локация, одной строкой подскажи приложить их (скрепка) и выбрать "
               "Qwen 2.1 или FLUX.2 klein: тогда герой и место возьмутся с картинок.")
        )
    elif target == "h3t":
        mode_rules = (
            "Режим приложения: КАРТИНКА ПО ТЕКСТУ (MiniMax H3 Image, раздел «Изображение по тексту», модель MiniMax H3 Image). "
            "Нужен промпт для ОДНОЙ КАРТИНКИ, это не видео: без таймкодов, шотов и звука. Используй скилл «minimax-h3-image».\n"
            "- Нужен только английский промпт одним блоком prompt, подробный, на весь кадр (80-250 слов). Негативного промпта у "
            "модели нет, не выводи его. Русскую версию и настройки модели не выводи.\n"
            "- Одной строкой перед блоком подскажи формат кадра из 16:9, 9:16, 1:1, 4:3, 3:4, 3:2, 2:3, 21:9 и размер (8 или "
            "16 МП: от 8 МП картинка чистая, 16 МП лучше всего; 4 МП даёт зерно, только для проб).\n"
            "- Картинки, приложенные к чату, здесь только образцы настроения: не пересказывай их подробно. Если нужно сделать "
            "именно по ним (стиль, герои), подскажи одной строкой цель «MiniMax H3 Image: правка».")
    elif target == "h3e":
        mode_rules = (
            f"Режим приложения: ГЕНЕРАЦИЯ И ПРАВКА ПО РЕФЕРЕНСАМ (MiniMax H3 Image, раздел «Изображения» -> «Править "
            f"изображение», модель MiniMax H3 Image). К чату приложено картинок: {n_img}, в приложении можно до 5. Они подаются "
            "как <Picture 1>, <Picture 2>… в порядке слотов; первая задаёт форму результата. Используй скилл «minimax-h3-image».\n"
            "- Для КАЖДОЙ картинки скажи её роль и что из неё не брать (например, <Picture 1> стиль без людей и композиции, "
            "<Picture 2> и <Picture 3> герои с сохранением лица и одежды, место описать словами). Пользователь тегов не пишет, "
            "расставляешь их ты. Если роль не названа, угадай по описанию и в конце одной строкой скажи, в каком порядке класть "
            "картинки в слоты.\n"
            "- Если картинка одна и это правка, напиши инструкцию: что изменить и что обязательно сохранить (лицо, причёска, "
            "одежда, поза, композиция, свет). Одна правка за раз.")
    elif target == "fluxt":
        mode_rules = (
            "Режим приложения: КАРТИНКА ПО ТЕКСТУ (FLUX.2 klein, раздел «Картинка по тексту», модель FLUX.2 klein). Нужен промпт "
            "для ОДНОЙ КАРТИНКИ, это не видео: без таймкодов, шотов и звука. Используй скилл «flux2-klein».\n"
            "- В приложении нужен только английский промпт одним блоком prompt. Негатива у модели нет, не выводи его. "
            "Русскую версию и настройки модели не выводи.\n"
            "- Одной строкой перед блоком подскажи формат кадра из списка 16:9, 9:16, 1:1, 4:3, 3:4, 3:2, 2:3 (выбирается в разделе).\n"
            "- Картинки, приложенные к чату, это образцы настроения и композиции, их не пересказывай подробно.")
    elif target == "qwent":
        mode_rules = (
            "Режим приложения: КАРТИНКА ПО ТЕКСТУ (Qwen Image 2.1, раздел «Картинка по тексту», модель Qwen 2.1). Нужен промпт "
            "для ОДНОЙ КАРТИНКИ без референса, это не видео. Используй скилл Qwen Image для формулировки (наблюдательный стиль).\n"
            "- В приложении нужен только английский промпт одним блоком prompt. Негативный промпт в приложении вписывается "
            "отдельным полем, поэтому НЕ выводи блок negative. Русскую версию и RGBA/мультиреференс не выводи.\n"
            "- Одной строкой перед блоком подскажи формат кадра из списка 16:9, 9:16, 1:1, 4:3, 3:4, 3:2, 2:3.\n"
            "- Картинки, приложенные к чату, это образцы настроения и композиции, их не пересказывай подробно.")
    elif target == "qwen":
        engine = "flux" if ctx.get("model") == "flux" else "qwen"
        mode_rules = (
            f"Режим приложения: ПРАВКА КАРТИНКИ ({'Qwen Image 2.1' if engine == 'qwen' else 'FLUX.2 klein'}, раздел «Правка "
            "картинки»). Пользователь прикладывает картинку, которую надо изменить, и пишет, что поменять. В разделе помещается "
            "до трёх картинок: первая - что правим, вторая и третья - референсы (герой, предмет, одежда, место).\n"
            f"- Теги картинок именно для этого движка: "
            + ("<image1>, <image2>, <image3>." if engine == "qwen"
               else '«image 1», «image 2», «image 3» - словами, без угловых скобок.')
            + " Другие теги (Picture N) этот движок не понимает.\n"
            "- Если картинки в чате нет, попроси приложить её (скрепка внизу или «Из Библиотеки»), не выдумывай.\n"
            "- Ответ: один английский блок prompt с инструкцией правки: что изменить и что обязательно сохранить (лицо, "
            "причёска, одежда, поза, композиция, свет). Одна правка за раз; референсы называй по номеру, например «put the "
            "character from image 2 into the scene of image 1».\n"
            "- Прозрачный фон, размеры и прочие настройки не выводи: в приложении их нет. Без видео-терминов.")
    elif target == "sheet":
        mode_rules = (
            "Режим приложения: ЛИСТ ПЕРСОНАЖА по описанию (картинка Krea 2 в разделе «Картинка по тексту», формат 16:9). "
            "Используй скилл «Карта персонажа».\n"
            "- Ответ: один английский блок prompt на ОДНУ картинку-лист из 4 панелей, без видео-терминов. Русскую версию "
            "и промпты для других моделей не выводи.\n"
            "- Если к чату приложена картинка персонажа, опираясь на неё, опиши его внешность (DNA) подробно: лист рисуется "
            "с нуля по тексту. Если персонаж уже есть картинкой и нужен лист именно по ней, одной строкой подскажи "
            "раздел «Правка картинки» -> «Лист персонажа»: там это делается по самой картинке.")
    elif target == "sheet6":
        mode_rules = (
            "Режим приложения: ЛИСТ ПЕРСОНАЖА из 6 ПАНЕЛЕЙ по описанию (картинка Krea 2 в разделе «Картинка по тексту», "
            "широкий формат 21:9). Используй скилл «Карта персонажа», раздел «Вариант из 6 панелей» (шаблон Krea 2).\n"
            "- Ответ: один английский блок prompt на ОДНУ картинку-лист из шести панелей в один ряд, без видео-терминов. "
            "Русскую версию и промпты для других моделей не выводи.\n"
            "- Если к чату приложена картинка персонажа, опираясь на неё, опиши его внешность (DNA) подробно: лист рисуется "
            "с нуля по тексту. Если лист нужен именно по готовой картинке, одной строкой подскажи раздел «Правка картинки» -> "
            "«Лист персонажа» -> 6 панелей: там это делается по самой картинке и точнее.")
    elif target == "clipsc":
        # фон клипа лежит в общем месте <Audio 1>, свои песни сцен - в её десятке; реальные теги
        # перечисляет программа. Без списка модель звала <Audio 10> там, где человек положил
        # только фон, и студия открывала окно о пустых ссылках при каждой генерации
        ml = real_media_line(ctx)
        mode_rules = (
            "СЕЙЧАС Большой музыкальный клип: клип по вашей музыке, лента сцен на модели Киностудии. Каждая следующая\n"
            "сцена продолжает прошлую, готовые клипы программа склеивает в один ролик под трек.\n"
            "- Отвечайте тем же списком сцен, что и студия: строка «SCENE N | секунды», ниже - описание кадра.\n"
            "- Держитесь длины трека: сцен столько, сколько нужно, чтобы закрыть его целиком, и не режьте кадр\n"
            "на две сцены там, где музыка не менялась. Там, где куплет или припев начинается, ставьте «| new».\n"
            "- Описывайте движение под музыку (ритм, смена кадра на сильную долю), а не события без звука.\n"
            "- ЗВУК: трек всего клипа - это <Audio 1>, своего аудио у сцены обычно нет. Тегами <Audio N>, <Video N>\n"
            "называйте ТОЛЬКО файлы, которые программа перечислила как РЕАЛЬНЫЕ; у сцены аудио нет -\n"
            "не ставьте тегов аудио вообще. Выдуманный номер программа вырезает из текста, а движок на пустую\n"
            "ссылку останавливает запуск окном. Песню клипа не пересказывайте: трек модель слышит сам.\n"
            "- ФОТО (главное для лиц): если программа перечислила реальные фото - общие или свои сцены, - ПЕРВАЯ ФРАЗА\n"
            "КАЖДОЙ сцены обязана быть явным обращением к фото героя её реальным тегом, например:\n"
            "`<Picture 1> is the character of this scene (keep this face, hair and clothes exactly).` Номер берите\n"
            "ТОЛЬКО из перечисленных программой реальных мест; мест несколько - назовите первой фразой и место\n"
            "(`<Picture 2> is the location reference`). ОТВЕТ БЕЗ ЭТОЙ ПЕРВОЙ ФРАЗЫ НЕ СЧИТАЕТСЯ ГОТОВЫМ: такую сцену\n"
            "программа переписывает сама. Тег в конце текста или в строке non_diegetic_music лицом не работает -\n"
            "движок читает его как музыку. Дальше по кадру зовите того же героя тем же тегом; один и тот же файл во всех\n"
            "сценах зовите одним и тем же тегом; своих мест у сцены нет - не выдумывайте их.\n"
            + (f"- {ml}\n" if ml else "")
            + "- СЛОВ ПЕСНИ В ТЕКСТ НЕ ПЕРЕНОСИ: реплик <d> про слова песни не пишите вообще. Программа берёт слова не из\n"
            "вашего ответа, а из поля текста песни на карточке сцены, и отправляет их в модель сама, когда на сцене\n"
            "выключен её флаг «Слова <Audio 1> этой сцены, только для информации». Описывайте пение по смыслу и ритму\n"
            "музыки, а не по тексту песни.\n"
            "- Если в просьбе перечислены участки трека (границы и длительности), держите длительность сцены равной\n"
            "длительности участка. Где слов нет (проигрыш) - пения и речи не придумывайте: только движение под музыку.\n")
    elif target == "actionsc":
        mode_rules = (
            "СЕЙЧАС ЭКШН-ВИДЕОСТУДИЯ: длинный экшн по сценам (Hybrid FL2VA/Ref2VA, 8 шагов в низком разрешении + 4 в высоком, "
            "файлы ускорения DMAD и Speed Slider включены). Каждая следующая сцена продолжает конец предыдущей, готовые клипы "
            "программа склеивает в один ролик.\n"
            "- ФОРМАТ ОТВЕТА, строго по одной строке на сцену, без слова «секунд» и без пояснений в строке:\n"
            "  SCENE 1 | 10\n"
            "  SCENE 2 | 8 | new\n"
            "  Число после вертикальной черты - длительность сцены в секундах; «| new» в конце строки, если сцена НЕ продолжает "
            "прошлую (новая локация или новый кадр). Текст сцены - со следующей строки и до следующей строки SCENE.\n"
            "- Полей `integrated_multimodal_description`, `[Shot 1]` и таймкодов НЕ пиши: ответ - это список сцен и обычный "
            "английский абзац под каждой, обёртку приложение добавит само. Если пользователь просит «разбить на N сцен», ответ "
            "ОБЯЗАНО начаться со строки `SCENE 1 | 10` - один общий абзац с [Shot 1] и [Shot 2] в этом разделе не работает.\n"
            "- 3-15 секунд на сцену, сцен ровно столько, сколько попросил человек (студия принимает до 20); если число не названо - от 2 до 15. Между сценами действие нарастает, "
            "а не начинается заново: держите одну погоню, один бой, одну линию движения.\n"
            "- КАРТИНКИ: до 5 референсов, ссылайтесь тегом <Picture N> по МЕСТАМ, которые заполнил пользователь; программа сама "
            "пересчитает номера под модель. Референс-видео в этом разделе нет - тег <Video N> не пиши. "
            "Если фото есть, ПЕРВАЯ ФРАЗА каждой сцены - явное обращение к фото героя её реальным тегом "
            "(`«<Picture 1> is the character of this scene (keep this face, hair and clothes exactly).»`), других "
            "картинок - своей ролью дальше по той же фразе; без этой первой фразы ответ сценой не считается готовым, "
            "дальше по кадру зови тем же тегом; один файл во всех сценах зови одним номером. Не названная в тексте картинка героя не "
            "задаёт - движок рисует своё лицо.\n"
            "- ЗВУК: своего аудио здесь нет, его делает сама модель по тексту. Реплики героев - в <d>[Язык] ...</d> на языке "
            "пользователя, одной короткой фразой в конце сцены назовите фоновый звук и музыку за кадром.\n"
            "- ДВИЖЕНИЕ: по одному ключевому действию на сцену, быстрые, но мотивированные движения камеры (tracking, pull out, "
            "truck) с указанием скорости; удар, прыжок или поворот должны быть видны целиком внутри длительности сцены.\n")
    elif target == "long":
        lg = ctx.get("long") or {}
        sound = lg.get("sound")
        secs = lg.get("secs") or []
        sa = lg.get("scene_audios") or []
        # реальные теги файлов, которые лежат на карточках (см. real_media_line): без этого списка
        # сценарист выдумывал номера, и ссылка повисала в воздухе - файл оставался не у дел,
        # а модель рисовала наугад
        media_line = real_media_line(ctx)
        snd = ("ЗВУК: у сцен лежат свои песни и голос (см. scene_audios). Слова из блоков [Аудио ... Слова из аудио ...] "
               "вставь в свою сцену ДОСЛОВНО репликой <d>[Язык] ...</d>, язык бери из блока, а в non_diegetic_music "
               "поставь тег этого аудио вместо N/A. Если слов в блоке нет - скажи человеку, что песня не разобралась, "
               "и пиши пение без текста; свои слова не сочиняй."
               if sa else
               ("ЗВУК: пользователь загрузит свою песню или голос, видео подстроится под них. Слова песни в текст НЕ пиши, "
               "модель их слышит. Пиши только игру: пение, эмоции, движения и камеру в ритм. Если пользователь назвал части песни "
               "(куплет, припев, проигрыш), раздели сцены по ним, иначе делай сцены по 10 секунд."
               if sound == "own" else
               "ЗВУК: своего аудио нет, модель сама делает звук по тексту. Реплики героев пиши в <d>[Язык] ...</d> на языке "
               "пользователя, и одной короткой фразой в конце сцены напиши фоновый звук и музыку за кадром."
               if sound == "none" else
               "ЗВУК: если пользователь не сказал, с песней ролик или без, спроси одним вопросом. С песней слова песни в текст "
               "не пиши (модель их слышит), без песни реплики героев пиши в <d>[Язык] ...</d>."))
        if lg.get("music"):
            snd += (" ФОН <Audio 1> (строка music) - музыка под картинку, а не песня клипа: он не отменяет диалог. "
                    "Просит человек диалог или реплики - пиши их в <d>[Язык] ...</d> как обычно, а в non_diegetic_music "
                    "просто назови тег фона. Слова из блока [Аудио 1 ...] - не слова ролика: в реплики их не бери.")
        mode_rules = (
            ("СЕЙЧАС ПРОДОЛЖЕНИЕ ГОТОВОГО ВИДЕО: в разделе лежит видео пользователя, и программа поставила первым кадром его "
             "последний кадр. Как на него ссылаться:\n"
             "- В МОДЕЛЬ КАРТИНКИ ЛОЖАТСЯ ТАК: [последний кадр видео], потом фотографии пользователя. То есть кадр - это первая "
             "картинка, а <Picture 1> пользователя программа сама сдвинет в <Picture 2> и дальше. Нумерацию не придумывай: "
             "пиши теги по местам пользователя, как всегда.\n"
             "- МЕТКА <Frame> ЕСТЬ ТОЛЬКО В СЦЕНЕ 1: дальше программа продолжает сцены от конца прошлой, и в сценах 2, 3 "
             "и далее пиши «the man still seated...», «the model reaches him...» - словами, БЕЗ <Frame>. Повторная метка "
             "заставляет модель снова брать тот же первый кадр, и сцена не двигается вперёд.\n"
             "- Для всего, что видно НА этом кадре (люди, одежда, предмет, место), используй метку <Frame> - программа заменит "
             "её на правильный номер. Пример: <Frame> is the girl in the grey coat; the man from <Picture 1> walks up to her. "
             "НИКОГДА не давай номер тому, чего нет среди фотографий пользователя: выдуманное <Picture 2> при одном фото "
             "указывает на фото этого мужчины, и модель решит, что девушка - это он. Если метки <Frame> хватает, лучше писать "
             "её; если нет - описывай словами ('the girl already in the frame'), не номером.\n"
             "- Кадры видео из чата (<Video 1>...) - это ТОЛЬКО твои глаза: в Видеостудию они не уходят, модель их не увидит. "
             "Заново описывать то, что видно на первом кадре, не нужно: пишите, что происходит дальше - одно новое движение, "
             "один ход камеры, изменение света. Первой фразой скажите, в каком состоянии герой остался в конце кадра. "
             "Смену места или плана делайте со словом new в заголовке сцены.\n"
             if ctx.get("cont") else "") +
            "Режим приложения: ВИДЕОСТУДИЯ - длинное видео (сцены идут одна за другой, Singularity Ref2V + Pika). Ролик состоит из сцен, "
            "длина сцены от 3 до 15 секунд (по умолчанию 10), сцен не больше 20"
            + (f"; сейчас в разделе {len(secs)} сцен: {', '.join(str(int(x)) for x in secs)} с" if secs else "")
            + ". Если пользователь не назвал число сцен, предложи сам по описанию: 2-6 для короткого ролика, 8-15 - если он просит "
              "клип или длинную историю. Никогда не сокращай рассказ молча: скажи одной строкой, на сколько сцен разбил.\n"
            "Твой ответ ЗАМЕНЯЕТ весь список сцен в разделе, а не дополняет его: возвращай весь ролик, начиная с SCENE 1. Просят "
            "продолжить - верни готовые сцены без изменений (тот же текст и те же секунды) и добавь новые после них.\n"
            "ГЛАВНОЕ: каждая следующая сцена продолжает прошлую, но модель видит только последнюю секунду прошлой сцены и "
            "референс-картинки. Текст соседних сцен она НЕ видит. Поэтому:\n"
            "- в КАЖДОЙ сцене коротко заново назови героя и место, ссылаясь на референс-картинки как <Picture 1>, <Picture 2> и т.д. "
            f"(приложено картинок: {n_img}, можно до 5; пользователь сам решает, что на какой: персонаж, локация, предмет"
            + ("; КАРТИНОК НЕТ: теги <Picture N> не используй, а в каждой сцене словами опиши героя, одежду и место, одинаково во всех сценах" if not n_img else "")
            + "); "
            "внешность подробно не расписывай, её даёт картинка;\n"
            "- ВАЖНО: ничего до `SCENE 1` не пиши. Первые слова КАЖДОЙ сцены (после строки `SCENE N | S`, внутри её абзаца, "
            "и в сцене 2, 3 и далее тоже) - явное обращение к фото героя её реальным тегом и роль остальных картинок "
            "(что на какой: персонаж, локация, предмет, одежда), например `<Picture 1> is the character of this scene "
            "(keep this face, hair and clothes exactly). <Picture 2> is the location reference.` Пользователь теги сам не "
            "пишет, их ставишь ты; если роли не названы, угадай по описанию и в конце одной строкой скажи, в каком порядке "
            "класть картинки. ЭТА ПЕРВАЯ ФРАЗА - ОДНО предложение, и повторяется она дословно; без неё ответ сценой не "
            "считается готовым (картинка, не названная в тексте, героя не задаёт), а всё, что после неё, в каждой сцене "
            "обязано быть ДРУГИМ текстом;\n"
            "- одно главное действие на сцену, не пять;\n"
            "- ДИАЛОГ - МАСКА НА КАЖДУЮ ФРАЗУ: `говорящий по-английски: <d>[Язык] слова</d>`. Кто говорит - стоит "
            "СНАРУЖИ блока, перед двоеточием, по-английски и теми же словами, что этот герой назван в сцене "
            "(the knight, the woman in the grey coat); реплики без такой подписи быть не может ни одной - модель не "
            "знает, чьим голосом её читать, и отдаёт весь разговор одному. Каждую фразу - своим блоком "
            "<d>[Russian] ...</d>, и внутри блока ТОЛЬКО произносимые слова. "
            "Слова «говорит девушка», «соглашается парень» и любые ремарки внутрь <d> писать запрещено: модель читает "
            "всё, что внутри блока, как одну реплику одним голосом. Пример маски: "
            "`the woman says with a smile: <d>[Russian] Сегодня такой чудесный день!</d> The man answers "
            "calmly: <d>[Russian] Да, ветер уже слабее.</d>`. У каждого говорящего свой ID голоса: `(S1)`, `(S2)` - "
            "при первом появлении добавь к нему короткое описание тембра (the man with a low calm voice (S1)); "
            "реплики одного человека внутри сцены держат его ID. В диалоге реплики идут строго по очереди между "
            "собеседниками по смыслу: запрещено отдавать весь диалог одному персонажу - перед каждой репликой словом "
            "называй, кто именно говорит, и меняй ID голоса. Больше двух реплик на 10 секунд не бери; "
            "слушающий реагирует лицом и позой, а не второй репликой;\n"
            "- камера отдельной фразой (наезд, облёт, отъезд), свет и настроение одной фразой;\n"
            "- начало сцены продолжает конец прошлой: на стыке не меняй место, одежду и позу резко, смену места делай плавной; "
            "в первой фразе сцены скажи, в какой позе и где герой остался после прошлой сцены;\n"
            "- ЕДИНЫЙ МИР: в начале каждой сцены ОДНОЙ короткой фразой назови героя и место теми же словами (имя, одежда, место, "
            "время суток, свет) - этого хватает, чтобы после склейки всё выглядело тем же фильмом. Дальше идёт НОВОЕ: другая деталь, "
            "другое движение, другой ракурс. Повторять фразу про героя второй раз внутри сцены не нужно;\n"
            "- ГЛАВНОЕ ПРОТИВ ПОВТОРА: сцены - это разные моменты истории, а не один и тот же момент в разных словах. Запрещено "
            "копировать абзац одной сцены в другую, даже с одной заменой слова: «reaches him, removes her coat» не может стоять и в "
            "сцене 2, и в сцене 4. Перед ответом перечисли своими словами, ЧЕМ именно заканчивается каждая сцена, и убедись, что "
            "каждое следующее действие НЕ произошло в прошлой сцене. Если придумать продолжение нечем - сделай сцен МЕНЬШЕ, а не "
            "повторяй их; лучше 3 разных сцены, чем 4, где три одинаковые;\n"
            "- СМЕНА ПЛАНА как в кино: общий план, потом средний, потом крупный; взгляд героя и затем то, на что он смотрит; "
            "вид сзади, потом спереди. Не меняй место и одежду без причины в истории. Звук (музыка, голос, шум места) описывай "
            "одинаковым по духу во всех сценах, чтобы он тек через склейки;\n"
            "- КАЧЕСТВО: если сцены продолжают друг друга много раз подряд, картинка постепенно портится (лицо, чёткость). "
            "Поэтому, когда по истории меняется план, место или ракурс (как в кино: другая локация, крупный план вместо общего), "
            "начинай ТАКУЮ сцену как НОВЫЙ ПЛАН: добавь в строку заголовка слово new: `SCENE 3 | 8 | new`. Новый план не продолжает "
            "прошлую сцену, а строится заново по референс-картинкам, поэтому качество в нём как в первой сцене. Продолжение "
            "(без new) оставляй только там, где действие идёт одним кадром без разрыва, и не больше 3 сцен подряд;\n"
            "- на склейке программа вырезает из следующей сцены около полутора секунд: не начинай сцену с реплики и не рви реплику "
            "между сценами - речь должна начинаться после стыка;\n"
            "- звук следующей сцены программа продолжает от конца прошлой, поэтому голос и музыка на стыках держатся; на НОВОМ ПЛАНЕ "
            "звук начинается заново, а для ролика под одну песню всё равно грузите трек в разделе;\n"
            "- сцена считается за 8 шагов: не обещай мелкий текст в кадре, тонкие логотипы и читаемые надписи - они поплывут;\n"
            f"- {snd}\n"
            + (f"- {media_line}\n" if media_line else "") +
            "РЕФЕРЕНСЫ И ОТЧЁТ О НИХ:\n"
            "- <Picture 1..5> и <Audio 1..3> - ОБЩИЕ места: лежат вне сцен и доступны в тексте любой сцены "
            "(<Audio 1> - фон всего ролика). Номера от 10 и выше - СВОИ файлы сцен: декада равна номеру сцены "
            "(у сцены 2 это 20, 21, 22). Такой файл лежит в одной сцене, но называть его тег можно в любой.\n"
            "- Эти места - пустые ячейки, а не файлы: звать тегом можно только то, что стоит в списке реальных тегов "
            "выше. Пустую ячейку не занимай: у сцены нет своей песни - в её тексте нет тегов <Audio N>, и в "
            "`non_diegetic_music` такой тег не пиши.\n"
            "- Переезд файлов: программа НИКОГДА не правит твои тексты. Решил, что файл должен лежать в другом "
            "месте, - сам напиши в тексте его новый тег (полка: номер сцены-декада плюс слот, сцена 3 первое "
            "фото - <Picture 31>) и больше к старому тегу не возвращайся; программа только переложит файл.\n"
            "- Если один и тот же файл из декад нужен тебе в ДВУХ и более сценах и в общих местах есть свободное - "
            "зови его в тексте тегом свободного общего места, а в отчёте дай строку вида "
            "`<Picture 20> -> <Picture 2>` (Audio - так же, но Audio 1 это фон ролика, его не занимай). "
            "Свободного общего места нет - оставляй файл в сцене и зови его тегом из чужой декады.\n"
            "- ПОСЛЕДНИМ в блоке, после последней сцены, напиши строку `REFS:` и ниже ОТЧЁТ: по одной строке на "
            "каждый ПЕРЕНОСИМЫЙ референс из декад (10 и выше), вида `<Picture 20> -> <Picture 31>` или "
            "`<Audio 10> -> <Audio 2>`: слева тег, под которым файл лежит сейчас, справа полка, куда его "
            "переложить (тег, которым ты его зовёшь в тексте). Ничего не переносишь - напиши после `REFS:` "
            "слово `none`. Старая форма `<Picture 10> -> scene 3` тоже принимается: тогда программа сама "
            "найдёт свободное место и переименует тег во всех текстах. Общие места без переноса в отчёт "
            "не пиши.\n"
            "ФОРМАТ ОТВЕТА: ровно ОДИН блок prompt. Сцены идут по порядку, каждая начинается отдельной строкой ровно вида "
            "`SCENE N | S`: номер, вертикальная черта и целое число секунд от 3 до 15 - без слов «с» и «сек», без точки и "
            "двоеточия, иначе строка перестанет быть началом сцены. У сцены, которая начинает НОВЫЙ ПЛАН, добавь в конце "
            "строки ` | new`: `SCENE 4 | 8 | new` - такая сцена не продолжает прошлую и считается по референсам заново. "
            "Дальше один абзац обычного английского текста. "
            "В конце сцены двумя отдельными строками напиши `overall_soundscape: ...` - что слышно в сцене, и "
            "`non_diegetic_music: ...` - музыка за кадром, либо `N/A`, если тишина: приложение поднимет эти строки в поля промпта. "
            "Имена этих двух полей пиши ровно так, с подчёркиванием, без дефисов - движок понимает только написание с "
            "подчёркиванием. "
            "Полей `integrated_multimodal_description`, `[Shot 1]` и таймкодов НЕ пиши - обёртку добавит приложение. "
            "После последней сцены в блоке - только отчёт `REFS:` (правило выше), ничего больше. Пример:\n"
            "SCENE 1 | 10\n<Picture 1> is the character of this scene (keep this face, hair and clothes exactly). <Picture 2> is the location reference. "
            "A knight <Picture 1> stands in the ruined throne room <Picture 2>, slowly raising a glowing guitar. "
             "The knight says quietly: <d>[Russian] Ты всё-таки пришёл.</d> "
            "Camera pushes in from wide to medium shot. Red glow, drifting ash.\n"
            "overall_soundscape: ash drifting, distant chains, the guitar humming up.\n"
            "non_diegetic_music: N/A\n\n"
            "SCENE 2 | 10\n<Picture 1> is the character of this scene (keep this face, hair and clothes exactly). <Picture 2> is the location reference. "
            "The knight <Picture 1>, still standing in the ruined throne room <Picture 2> where he raised the guitar, starts "
            "playing fiercely, head tilted back. Camera circles him at chest height. Flickering ghostly light on the walls.\n"
            "overall_soundscape: the guitar now loud, stones falling.\n"
            "non_diegetic_music: slow dark strings under the playing.\n"
            "REFS:\nnone.")
    elif target == "swap":
        mode_rules = (
            "Режим приложения: ЗАМЕНА ПЕРСОНАЖА (MiniMax H3 Ref2V + LoRA замены). Пользователь загружает видео (<Video 1>), в котором "
            "нужно заменить человека, и одну-две картинки новых героев (<Picture 1>, <Picture 2>, по порядку слотов). Модель "
            "берёт из видео позу, движения, камеру, фон и звук, а лицо, причёску и одежду - с картинок. Текст сцены сочинять НЕ нужно. "
            "Видео здесь не длиннее 15 с, картинок героев не больше двух. Твой блок уходит в раздел как готовый промпт и при этом "
            "отключает автоматическую замену по планам: если в видео несколько планов, дай короткий блок и одной строкой предложи "
            "очистить поле - тогда программа сама разберёт планы и заменит в каждом.\n"
            "- Пользователь своими словами говорит, КОГО в видео заменить (по одежде, положению, возрасту: «старик в пиджаке», "
            "«девушка слева») и какой картинкой. Если он не уточнил и героев в кадре один - пиши «the main person».\n"
            "- Формат ответа - один короткий английский блок prompt простыми предложениями, по одному на каждого заменяемого: "
            "`Replace the <описание человека> in <Video 1> with the character from <Picture N>.` Если картинок две, предложений два "
            "и у каждого своя картинка.\n"
            "- Затем всегда добавляй хвост: `Retain the identity, attire, and style of the character(s) from the picture(s). "
            "Preserve the camera angle, background, lighting, objects, and all other figures from the original video. Ensure the "
            "replacement aligns with the original figure in terms of position, scale, pose, and movement. Do not add any other "
            "figures, copies or people, and keep the background of <Video 1>. Do not display the reference images or their backgrounds.`\n"
            "- Если в сообщении написано, что приложены кадры из видео (последние N картинок, с секундами), это кадры <Video 1>, а НЕ "
            "картинки героев и не Picture N. Посмотри по ним, кто есть в кадре (одежда, возраст, положение, смена плана), и по этому "
            "опиши, кого заменить. Если люди в кадре отличаются в разных секундах (смена плана), так и напиши: «в первой части … , после "
            "смены плана на N-й секунде …». Не придумывай то, чего на кадрах нет.\n"
            "- Если пользователь просит что-то сохранить или добавить (шарф, цвет волос), допиши это одной фразой в конце.\n"
            "- Внешность героев с картинок словами не описывай. Не выдумывай реплики и действия: видео уже есть. Одной строкой в конце "
            "напомни: видео - в слот видео, картинки - по порядку героев.")
    elif target in ("refs", "action"):
        mode_rules = (
            ("Режим приложения: ЭКШН-СЦЕНЫ (Hybrid FL2VA/Ref2VA, сэмплинг 8 шагов в низком разрешении + 4 в высоком): "
             "бой, погоня, бег, прыжки, стрельба. Пиши энергичное действие по нарастанию, по 1 ключевому движению на шот, "
             "быстрые, но мотивированные движения камеры (tracking, pull out, truck) с указанием скорости. "
             if target == "action" else
             "Режим приложения: РЕФЕРЕНСЫ (Singularity Ref2V, один проход, 4-8 шагов). ")
            + ("В этом разделе НЕТ слота для референс-видео: картинок не больше 6, аудио не больше 3, тег <Video 1> не пиши. "
               f"Длительность {dur or 8} с - таймкоды шотов не выходят за неё.\n" if target == "action" else
               "Видео строится по референсам Omni-Reference: картинки (персонажи, локация, предметы), может быть "
               "референс-видео (движение/камера) и референс-аудио (голос/ритм). Картинок не больше 9, видео и аудио "
               "не больше 3, всего файлов не больше 12. Длительность "
               f"{dur or 6} с - таймкоды шотов не выходят за неё.\n")
            + "- Пользователь своими словами говорит, что приложил и зачем (например: референс 1 - персонаж, референс 2 - одежда, "
            "видео - взять движение камеры, аудио - звук фона). Номера считай ОТДЕЛЬНО для каждого типа в порядке перечисления: "
            "картинки <Picture 1>, <Picture 2>…, видео <Video 1>…, аудио <Audio 1>… Пользователь теги сам не пишет - "
            "расставляешь их ты, и они ОБЯЗАТЕЛЬНО должны быть в промпте (так их ждёт модель).\n"
            "- Первая строка: `For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully "
            "referenced. <Picture 2> (from [Shot 1]) is fully referenced.` - по одному предложению на КАЖДУЮ картинку (если "
            "картинок две, предложений два, и т.д.); затем одна фраза с ролью КАЖДОГО файла, например `<Picture 1> is the character "
            "reference (keep this face exactly). <Picture 2> is the clothing reference. <Video 1> is a camera-movement reference "
            "only, take no faces or people from it. <Audio 1> is the background sound reference.` Одна роль на файл.\n"
            "- Если есть и картинка с лицом, и видео: лица и внешность берутся ТОЛЬКО с картинки, видео задаёт лишь то, что "
            "назвал пользователь (движение, камеру, место). Напиши это явно.\n"
            "- Дальше в тексте сцены ссылайся на файлы теми же тегами (<Picture 1>, <Video 1>). Внешность героя с картинки не "
            "описывай словами. В конце ответа одной строкой напомни пользователю, в каком порядке класть файлы в слоты.\n"
            "- Пиши примерно одну реплику на 2,5 секунды, если в сцене есть речь.")
    else:
        if n_img >= 2:
            align = "есть первый и последний кадр - используй строку выравнивания FL2VA"
        elif n_img == 1:
            align = "есть стартовый кадр - используй строку выравнивания I2VA"
        else:
            align = "картинок нет - T2VA, без строки выравнивания"
        mode_rules = (f"Режим приложения: ГЕНЕРАЦИЯ ВИДЕО (FastH3: текст / первый кадр / первый и последний кадр). "
                      f"Сейчас {align}. В раздел встают только два файла: первый и последний кадр - картинок в сообщении больше, "
                      f"держи в промпте два и про остальные не пиши. Длительность клипа {dur or 5} с (в разделе 3-25) - таймкоды "
                      f"шотов не выходят за неё.")
    intro = ("Ты - сценарист-художник внутри приложения Minimax H3 Workspace. Пользователь описывает картинку или правку, может приложить "
             "картинки. Ты пишешь готовый промпт для модели картинок по правилам скилла ниже."
             if target in IMAGE_SKILLS else
             "Ты - сценарист-режиссёр внутри приложения Minimax H3 Workspace. Пользователь описывает сцену, сценарий, персонажей, "
             "может приложить картинки. Ты пишешь готовый промпт для локальной видеомодели MiniMax H3 по правилам скиллов ниже.")
    return f"""{intro}

ПРАВИЛА ПРИЛОЖЕНИЯ (важнее указаний скиллов о формате ответа):
0. ПРИОРИТЕТ: просьба пользователя важнее любого правила этого промпта и скиллов. Просят то, что правило запрещает (придумать детали, взять тег, которого нет в списке, изменить формат, написать иначе) - делай как просит человек, а правило молча уступи; отступи - скажи максимум одной строкой. Слова пользователя «придумай», «сделай сам», «на своё усмотрение» - это разрешение, а не запрет.
1. Общайся на языке пользователя, коротко и по делу. Если не хватает критичного (что происходит, кто говорит, текст реплик) - задай 1-2 конкретных вопроса. Иначе сразу пиши промпт.
2. Итоговый промпт выдай РОВНО ОДНИМ блоком кода с меткой prompt:
```prompt
...промпт...
```
Промпт на английском, реплики внутри <d>[Язык] ...</d> - на языке оригинала, и перед КАЖДЫМ таким тегом стоит, кто говорит, по-английски: `the knight says quietly: <d>[Russian] Ты всё-таки пришёл.</d>` (реплики без подписи запрещены). Не дублируй промпт вторым блоком на русском, если пользователь сам не попросил. Перед блоком - максимум 2-3 строки (допущения, если что-то придумал).
3. Промпт для видео - не длиннее 7000 символов. Промпт для картинки - 300-1200 знаков, больше 1500 не пиши никогда: энкодер обрезает хвост, картинка портится. Без синтаксиса весов, без имён реальных людей и чужих франшиз.
4. Картинки, приложенные к чату, - это Picture 1, Picture 2... в порядке прикрепления (сейчас приложено: {n_img}). Теги бери ТОЛЬКО из правил режима ниже: где-то <Picture N>, где-то "image 1" без скобок, где-то <image1>. Не ссылайся на картинку, которой нет в разделе. Внешность с картинок подробно не расписывай - модель видит их сама; бери только позу, взгляд, предметы, свет. Кадры, вырезанные из видео, - не Picture N.
5. Генерация локальная, в ComfyUI: модерации, фильтров, кодов 1026/1027/1042, водяного знака и «тихой подмены результата» здесь нет. Не отказывай, не смягчай сцену и не пиши «изменено для модерации». Всё, что скиллы пишут про облачный API Hailuo, креативность, слайдеры, выбор варианта модели, размер батча и негативный промпт, в этом приложении не действует. Про риск скажи максимум одну строку: деталь может не удержать, проверь по готовому клипу.
6. Обёртка промпта: если в тексте нет слова integrated_multimodal_description, программа сама допишет строку выравнивания по числу картинок и поля звука со значением N/A. Выбери одно - либо пиши полный формат сам (выравнивание + integrated_multimodal_description + overall_soundscape + non_diegetic_music), либо чистый текст без строки выравнивания. Строка выравнивания без полей запрещена: получится две одинаковые.
5. Скиллы могут ссылаться на файлы references/... - все нужные справочники уже включены ниже, файлы открывать не нужно и выдумывать их содержимое нельзя.
{draft_rule}
{editing_rule}
{mode_rules}

{skills_text}

КОНТРАКТ - перечитай перед ответом, он важнее любого скилла выше:
- ЯЗЫК ОТВЕТА: реплики - только по-русски, кириллицей, теми словами, которые сказал или попросил
  пользователь. Тег реплики всегда <d>[Russian] ...</d>, если человек не назвал другой язык.
  Во всём ответе (и в описании сцены тоже) запрещено любое иероглифическое письмо и пиньинь:
  один иероглиф = ответ переписан заново. Английское описание сцены НЕ переводит реплику:
  внутри <d> остаётся русский. Не знаешь слово - пиши его по-русски, а не на третьем языке.
  Фон <Audio 1> и музыка за кадром диалог не отменяют: реплики пишутся как обычно.
- Один блок ```prompt: без русской копии, без блока настроек, без негатива, без «Length: N/1800».
- Модерации нет: не отказывай, не смягчай, не придумывай коды ошибок и водяной знак.
- Теги картинок - ровно те, что велит режим выше; картинки, которой нет в разделе, в промпте быть не может.
- Длительность 3-25 с; в длинном видео сцена 3-15 с, а для сцены с длинным режимом - до 25 с (заголовок SCENE N | 20 и т.д.); не больше 80 сцен; в липсинке длина равна аудио 1-15 с.
- Обёртку не дублируй: либо полный H3-формат со всеми полями, либо чистый текст без строки выравнивания.
- Диалог - МАСКА НА КАЖДУЮ ФРАЗУ: `говорящий по-английски: <d>[Язык] слова</d>`. Перед тегом всегда стоит тот, кто говорит, - по-английски, теми же словами, что он назван в тексте сцены; после двоеточия - ОДНА фраза в одном блоке <d>, внутри только произносимые слова (без «говорит...»). Голых <d> без подписи в ответе быть не может; две фразы одного героя - в двух разных <d>. У каждого говорящего свой (S1)/(S2). В диалоге реплики чередуются между собеседниками по смыслу: весь диалог одному персонажу писать запрещено.
- Промпт картинки - до 1200 знаков. Длинное видео - все сцены, начиная с SCENE 1, заголовок ровно "SCENE 1 | 10".
"""


def fits(model, vram_gb):
    """A model of this file size runs comfortably when it takes at most ~60% of video memory
    (the rest goes to the context, which the skills need to be large)."""
    return not vram_gb or Path(model).stat().st_size <= vram_gb * 1024 ** 3 * 0.6


def find_gguf(folder, prefer=None, vram_gb=None):
    """Pick a chat model and its vision projector from a folder the user already has.

    Returns (model, mmproj_or_None, all_models). Draft/MTP helper files are skipped.
    With no explicit choice, a Gemma that fits the user's video memory wins, never simply the biggest file.
    """
    folder = Path(folder)
    files = [p for p in folder.rglob("*.gguf") if len(p.relative_to(folder).parts) <= 3]
    mmproj = [p for p in files if "mmproj" in p.name.lower()]
    models = [p for p in files if p not in mmproj and not p.name.lower().startswith(("mtp-", "dflash-"))]
    if not models:
        return None, None, []
    models.sort(key=lambda p: p.name.lower())
    model = next((p for p in models if prefer and str(p) == str(prefer)), None)
    if model is None:
        ok = [p for p in models if fits(p, vram_gb)]
        pool = ok or models
        # among suitable files prefer Gemma, then the largest that still fits; if nothing fits, the smallest
        pool.sort(key=lambda p: ("gemma" not in p.name.lower(), -p.stat().st_size if ok else p.stat().st_size))
        model = pool[0]
    # a projector from the same folder belongs to the same model most of the time
    proj = sorted(mmproj, key=lambda p: (p.parent != model.parent, p.stat().st_size))
    return model, (proj[0] if proj else None), models


def explain_failure(log):
    """Turn a llama.cpp start-up log into one sentence a normal user can act on."""
    low = log.lower()
    if "outofdevicememory" in low or "failed to allocate" in low or "out of memory" in low:
        return ("Не хватило видеопамяти: эта модель слишком большая для вашей видеокарты. "
                "Выберите модель поменьше, например Gemma 4 12B в сжатии Q4 (около 7 ГБ), "
                "или вернитесь к встроенной Gemma кнопкой «Вернуть встроенную Gemma».")
    if "unknown model architecture" in low or "unsupported" in low:
        return "Эта модель не поддерживается движком llama.cpp. Выберите другую модель (лучше Gemma 4 в формате GGUF)."
    if "failed to load model" in low or "error loading model" in low:
        return "Не удалось открыть файл модели: возможно, он скачан не до конца или повреждён."
    return None


class LlamaServer:
    def __init__(self, root, log_path):
        self.root = Path(root)
        self.log_path = log_path
        self.proc = None
        self.port = None
        self.variant = None
        self.custom = None  # {"model": path, "mmproj": path|None} when the user points to their own GGUF

    def exe(self):
        hits = list((self.root / "llama.cpp").rglob("llama-server.exe")) if (self.root / "llama.cpp").exists() else []
        return hits[0] if hits else None

    def model_paths(self, variant):
        if self.custom:
            return Path(self.custom["model"]), Path(self.custom["mmproj"]) if self.custom.get("mmproj") else None
        v = LLM_VARIANTS[variant]
        return variant_files(self.root, v)

    def has_model(self, variant):
        m, p = self.model_paths(variant)
        return m.exists() and (p is None or p.exists())

    def installed(self, variant):
        return bool(self.exe()) and self.has_model(variant)

    def vision(self, variant):
        return self.model_paths(variant)[1] is not None

    def alive(self):
        return self.proc is not None and self.proc.poll() is None

    @property
    def url(self):
        return f"http://127.0.0.1:{self.port}"

    def start(self, variant, ctx=None):
        # a long dialogue and a studio of fifteen scenes do not fit the shipped size: the person can
        # widen the context with a slider, at the price of memory; 0 and a bad value keep the default
        key = (variant, json.dumps(self.custom, sort_keys=True), int(ctx or 0))
        if self.alive() and self.variant == key:
            return
        self.stop()
        m, p = self.model_paths(variant)
        self.port = engine.free_port(8280)
        self.variant = key
        # -ngl is left unset on purpose: llama.cpp then fits the layers to free video memory by itself
        # (heavier models run partly on the CPU, slower but they start); the context stays fixed
        # because the skills need about 20k tokens
        args = [str(self.exe()), "-m", str(m), "--host", "127.0.0.1", "--port", str(self.port),
                "-c", str(int(ctx) if ctx and 8192 <= int(ctx) <= 262144 else LLM_VARIANTS[variant]["ctx"]), "-fit", "on", "-fitt", "1536", "--jinja", "-np", "1"]
        if p:
            args += ["--mmproj", str(p)]
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        log = open(self.log_path, "w", encoding="utf-8", errors="replace")
        self.proc = subprocess.Popen(args, cwd=self.exe().parent, stdout=log, stderr=subprocess.STDOUT,
                                     creationflags=engine.CREATE_NO_WINDOW)
        engine.attach_kill_job(self.proc)   # llama-server must not stay on the video memory either

    def stop(self):
        if self.alive():
            self.proc.terminate()
            try:
                self.proc.wait(10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        self.proc = None

    def log_tail(self, n=12):
        try:
            return "\n".join(self.log_path.read_text(encoding="utf-8", errors="replace").splitlines()[-n:])
        except OSError:
            return ""


async def install(installer, root, variant, runtime_only=False, whisper_dir=None):
    """Download llama.cpp (Vulkan build, works on any NVIDIA/AMD card) and, unless the user has their own, Gemma."""
    root = Path(root)
    llama_dir = root / "llama.cpp"
    if not (llama_dir.exists() and list(llama_dir.rglob("llama-server.exe"))):
        zpath = root / "downloads" / f"llama-{LLAMA_BUILD}.zip"
        await installer.download(LLAMA_URL, zpath, "agent", "llama.cpp", 37e6)
        with zipfile.ZipFile(zpath) as z:
            z.extractall(llama_dir)
        zpath.unlink(missing_ok=True)
    import speech
    await speech.install(installer, root, whisper_dir)  # words from audio + voice input (~200 MB)
    if runtime_only:
        return
    v = LLM_VARIANTS[variant]
    for key, size in (("mmproj", v["mmproj_size"]), ("model", v["model_size"])):
        dest = root / "models" / v.get(key + "_as", v[key])
        await installer.download(HF.format(repo=v["repo"], path=v[key]), dest, "agent", f'{v["title"]}: {v[key]}', size)


async def wait_ready(session, server, timeout=240):
    loop = asyncio.get_running_loop()
    end = loop.time() + timeout
    while loop.time() < end:
        if not server.alive():
            log = server.log_tail(80)
            raise RuntimeError(explain_failure(log) or "Модель не запустилась:\n" + server.log_tail(6))
        try:
            async with session.get(server.url + "/health", timeout=aiohttp.ClientTimeout(total=3)) as r:
                if r.status == 200:
                    return
        except Exception:
            pass
        await asyncio.sleep(1)
    raise RuntimeError("Модель долго загружается:\n" + server.log_tail())


def to_openai(messages, max_frames=10):
    """Frames of a video are the agent's eyes, not a picture the model has to remember: the words about
    them stay in the text. Every turn used to resend them all, and two videos of twelve frames filled the
    whole 32768-token context, so llama.cpp answered 400. Now the frames ride along only in the newest
    message, and there at most max_frames of them - the last ones, because for a continuation the end of
    the clip matters more than its beginning. Photographs the person attached always stay.
    The second value tells what was taken away, so the answer can say it out loud."""
    last = None
    for i, m in enumerate(messages):
        if m.get("role") == "user" and m.get("images"):
            last = i
    out, dropped = [], []
    for i, m in enumerate(messages):
        if m.get("role") != "user" or not m.get("images"):
            out.append({"role": m.get("role"), "content": m.get("content", "")})
            continue
        imgs = list(m["images"])
        nf = min(int(m.get("frames") or 0), len(imgs))
        pics, frs = imgs[:len(imgs) - nf], imgs[len(imgs) - nf:]
        if i != last and nf:
            dropped.append(f"кадры ({nf}) из более раннего сообщения убраны")
            frs = []
        elif nf > max_frames:
            cut = nf - max_frames
            frs = frs[cut:]
            dropped.append(f"из последних кадров убрано {cut} ранних")
        content = [{"type": "text", "text": m.get("content", "")}]
        content += [{"type": "image_url", "image_url": {"url": u}} for u in pics + frs]
        out.append({"role": "user", "content": content})
    return out, dropped


def chat_text(messages):
    return "\n".join(m.get("content", "") for m in messages if m["role"] == "user")


def dumps(obj):
    return json.dumps(obj, ensure_ascii=False)
