"""Разделы «3D» и «2D анимация»: картинка -> 3D-модель (Trellis 2) и анимированные значки.

Графы - готовые API-графы из app/graphs3d (автор Yuliya1310, minimax-h3-workspace). Здесь только
то, что нужно программе: честный ответ «чего для этого не установлено» и запуск 3D-графа с
подставленной картинкой. Своего расчёта модели тут нет - тот же путь, что и в «Своих workflow».
"""

from aiohttp import web, FormData
from applog import applog as _applog   # вызываемая функция, а не модуль: модуль не вызывается
import asyncio
import catalog
import customwf
import hashlib
import json
import os
import random
import re
import shutil
import subprocess
import tempfile
import time
import traceback
import updates
import zipfile
from pathlib import Path
from paths import DATA_DIR, ROOT

KINDS = {
    # 3D: узел сохранения из пакета catalog.TD_PACK, четыре файла моделей на catalog.TD_GB ГБ
    "td": {"title": "3D-модель из картинки", "graph": catalog.TD_GRAPH, "classes": catalog.TD_CLASSES,
           "models": catalog.TD_MODELS, "packs": (catalog.TD_PACK,), "own": (), "make": True, "sub": "3D",
           "note": ""},
    # значки: граф большой (131 нода) и просит четыре узла, которых нет в ядре: два - свои
    # файлы программы, два - закреплённые пакеты. Ставятся кнопкой «Установить узлы».
    # Расчёт включён: файлы режима проверяются так же, как в 3D, а модель движения стоит
    # строкой в «Настройках» → «Модели» в группе игр, рядом с файлами 3D.
    "icon": {"title": "Анимированные значки", "graph": catalog.ICON_GRAPH, "classes": catalog.ICON_CLASSES,
             "models": catalog.ICON_MODELS, "packs": catalog.ICON_PACKS, "own": catalog.ICON_OWN, "make": True, "sub": "3D",
             "note": "Узлы этого раздела программа ставит сама кнопкой «Установить узлы»: два узла - "
                     "свои файлы, два - пакетами, закреплёнными версией и контрольной суммой. Модель "
                     "движения (21 ГБ) скачивается в «Настройках» → «Модели», в группе «Модели и "
                     "анимация для игр», той же кнопкой, что и файлы 3D."},
}

# свои файлы узлов значков (лежат в app/icon_nodes, едут в сборке как данные)
OWN_NODE_FILES = ("loop_cleanup.py", "telegram_sticker_webm.py")

# Настройки раздела, которые человек видит на странице. Каждый пункт - это узел и поле из
# файла графа: страница строит поля из этого же списка и показывает то, что в графе сейчас,
# поэтому подпись, узел и значение не могут разъехаться. Числа зажимаются в границы, выбор вне
# списка не пишется вовсе: страница старше программы не должна ломать запуск.
FIELDS = {
    "td": (
        {"k": "pic", "t": "sel", "label": "Размер картинки", "w": (("332:312", "width"), ("332:312", "height")),
         "opts": ((512, "512 - быстрее"), (768, "768"), (1024, "1024 - подробнее")),
         "hint": "больше - дольше и больше видеопамяти"},
        {"k": "form", "t": "sel", "label": "Подробность формы", "w": (("332:330", "value"),),
         "opts": ((1024, "1024 - обычно"), (1152, "1152"), (1280, "1280"), (1408, "1408"),
                  (1536, "1536 - предел ядра")),
         "hint": "ядро округляет до 128 и больше 1536 не берёт"},
        {"k": "mesh", "t": "sel", "label": "Плотность сетки", "w": (("332:241", "resolution"),),
         "opts": ((256, "256 - грубо, около 100 тыс. граней"), (384, "384"),
                  (512, "512 - подробно, около 1 млн граней"), (768, "768 - очень долго")),
         "hint": "плотнее - тяжелее файл и дольше"},
        {"k": "faces", "t": "int", "label": "Граней в итоговой модели", "w": (("332:186", "target_face_count"),),
         "min": 0, "max": 2_000_000, "step": 10_000, "hint": "0 - не ограничивать"},
        {"k": "crease", "t": "int", "label": "Сглаживание рёбер, градусов", "w": (("332:238", "crease_angle"),),
         "min": 0, "max": 180, "step": 5, "hint": "30 - держать острые рёбра, 180 - всё мягко"},
        {"k": "bg", "t": "bool", "label": "Убирать фон автоматически", "w": (("332:248", "switch"),),
         "hint": "выключите, чтобы взять прозрачность самой картинки"},
        {"k": "quality", "t": "preset", "label": "Качество расчёта", "opts": (
            ("fast", "Быстрее: 15 / 10 / 3 шага", (("332:3", "steps", 15), ("332:18", "steps", 10), ("332:23", "steps", 3))),
            ("normal", "Обычно: 30 / 20 / 5 шагов", (("332:3", "steps", 30), ("332:18", "steps", 20), ("332:23", "steps", 5))),
            ("slow", "Чище: 45 / 30 / 8 шагов", (("332:3", "steps", 45), ("332:18", "steps", 30), ("332:23", "steps", 8))))},
        {"k": "batch", "t": "int", "label": "Вариантов за пуск", "w": (("332:87", "batch_size"),),
         "min": 1, "max": 4, "step": 1, "hint": "каждый вариант считается заново"},
        {"k": "rand", "t": "rand", "label": "Новый вариант каждый раз", "w": (("329", "value"),),
         "hint": "тогда номер варианта не используется"},
        {"k": "seed", "t": "int", "label": "Номер варианта", "w": (("329", "value"),),
         "min": 0, "max": 9_000_000_000_000_000, "step": 1},
    ),
    "icon": (
        {"k": "dur", "t": "sel", "label": "Длительность", "w": (("105:111", "value"),),
         "opts": ((1, "1 секунда"), (2, "2 секунды"), (3, "3 секунды - обычно"), (5, "5 секунд - долго")),
         "hint": "кадры ядро считает само: 24 в секунду, округляет под петлю"},
        {"k": "sizeorig", "t": "bool", "label": "Размер как у картинки", "w": (("164", "value"),),
         "hint": "выключите, чтобы задать размер ниже"},
        {"k": "size", "t": "sel", "label": "Размер видео", "w": (("115", "megapixels"),),
         "opts": ((0.25, "384 x 384 - быстрее"), (0.4, "632 x 632"), (0.6, "768 x 768 - как в образце")),
         "hint": "квадрат; больше 768 этот граф не тянет"},
        {"k": "speed", "t": "bool", "label": "Ускорять расчёт (6 шагов)", "w": (("105:126", "value"),),
         "hint": "нужен файл ускорения; нет его - программа сама считает 20 шагов"},
        {"k": "bg", "t": "preset", "label": "Вырезание фона", "opts": (
            ("anyone", "Лучше качеством: MatAnyone2", (("231", "value", True),)),
            ("rmbg", "Хорошо: нейросеть RMBG", (("231", "value", False), ("178", "value", False))),
            ("green", "Быстро: по зелёному фону", (("231", "value", False), ("178", "value", True))))},
        {"k": "edge", "t": "int", "label": "Край: съесть или вернуть",
         "w": (("236", "expand"), ("132", "mask_offset"), ("226", "mask_offset")),
         "min": -15, "max": 15, "step": 1,
         "hint": "минус - съесть край, плюс - вернуть; на зелёном фоне не действует"},
        {"k": "despill", "t": "bool", "label": "Убрать цвет по краю", "w": (("240", "despill"),)},
        {"k": "edgecolor", "t": "sel", "label": "Какой цвет убирать с края", "w": (("240", "key_color"),),
         "opts": (("green", "зелёный"), ("blue", "синий")), "hint": "цвет фона, на котором снято движение"},
        {"k": "seam", "t": "bool", "label": "Подрезать шов цикла", "w": (("240", "find_loop"),),
         "hint": "работает на роликах длиннее 41 кадра; для одной секунды лучше выключить"},
        {"k": "side", "t": "sel", "label": "Сторона значка", "w": (("242", "side"), ("245", "side")),
         "opts": ((256, "256 - лёгкий файл"), (512, "512 - предел Telegram")),
         "hint": "Telegram всё равно сожмёт значок до 256 КБ"},
        {"k": "folder", "t": "text", "label": "Папка для значков", "w": (("138", "value"),),
         "hint": "папка в выводе ComfyUI; в неё лягут webm, webp и кадры"},
        {"k": "subject", "t": "subject", "label": "Кто в кадре и что делает", "w": (("105:104", "prompt"),),
         "split": "The background is",
         "hint": "лучше по-английски; хвост про ровный фон и петлю программа оставит свой"},
        {"k": "rand", "t": "rand", "label": "Новый вариант каждый раз", "w": (("105:15", "noise_seed"),)},
        {"k": "seed", "t": "int", "label": "Номер варианта", "w": (("105:15", "noise_seed"),),
         "min": 0, "max": 9_000_000_000_000_000, "step": 1},
    ),
}


def _mk_write(graph, nid, fld, val, label, fixes):
    """Одно поле одного узла. Если поле связано с другим узлом (список-ссылка), трогать
    нельзя: граф перестанет считаться, а человек получит пустой ответ вместо модели."""
    node = graph.get(nid)
    if not node or "inputs" not in node:
        fixes.append("настройку «" + label + "» этот граф не поддерживает")
        return
    old = node["inputs"].get(fld)
    if isinstance(old, list):
        fixes.append("настройка «" + label + "» в этом графе считается сама, не тронули")
        return
    if fld not in node["inputs"]:
        # поля нет: дописать его нельзя - ядро не знает такого входа, и запуск упадёт на проверке
        fixes.append("настройку «" + label + "» этот граф не поддерживает")
        return
    if old == val:
        return
    node["inputs"][fld] = val
    fixes.append(label + ": " + str(old) + " -> " + str(val))


def _mk_set_fields(key, graph, got, fixes):
    """Настройки человека в графе. Ключей, которых нет в списке, не бывает: страница отдаёт
    то же, что объявлено здесь, а всё постороннее просто игнорируется."""
    for d in FIELDS.get(key, ()):
        k = d["k"]
        if k not in (got or {}):
            continue
        raw = got[k]
        if d["t"] != "preset":
            continue
        hit = next((o for o in d["opts"] if o[0] == str(raw)), None)
        if hit:
            for nid, fld, val in hit[2]:
                _mk_write(graph, nid, fld, val, d["label"] + " - " + hit[1], fixes)
    for d in FIELDS.get(key, ()):
        k = d["k"]
        if k not in (got or {}) or d["t"] in ("rand", "preset"):
            continue
        raw = got[k]
        if d["t"] == "subject":
            # человек пишет, КТО в кадре и ЧТО делает, а вторую половину текста графа (ровный
            # фон и «движение возвращается в исходную позу», на держится вырезание и петля)
            # программа сохраняет: без неё значок теряет прозрачный фон и рвётся на цикле
            txt = str(raw).strip()
            if not txt:
                continue
            nid, fld = d["w"][0]
            cur = str(((graph.get(nid) or {}).get("inputs") or {}).get(fld) or "")
            mark = cur.find(d.get("split") or "")
            tail = ("\n" + cur[mark:]) if mark > 0 else ""
            _mk_write(graph, nid, fld, txt + tail, d["label"], fixes)
            continue
        if d["t"] == "text":
            # короткая строка (имя папки): путь сюда человек руками не пишет, но и перенос
            # чужой папки на другой диск нам не нужен - только имя подпапкой
            val = re.sub(r"[^\w\-.]+", "-", str(raw).strip())[:48].strip("-")
            if not val:
                continue
            for nid, fld in d["w"]:
                _mk_write(graph, nid, fld, val, d["label"], fixes)
            continue
        if d["t"] == "bool":
            val = str(raw).lower() in ("1", "true", "yes", "on", "да")
        elif d["t"] == "int":
            try:
                val = int(float(raw))
            except (TypeError, ValueError):
                continue
            val = max(d.get("min", 0), min(d.get("max", 10 ** 12), val))
        else:
            hit = next((o for o in d["opts"] if str(o[0]) == str(raw)), None)
            if hit is None:
                continue
            val = hit[0]
        for nid, fld in d["w"]:
            _mk_write(graph, nid, fld, val, d["label"], fixes)
    # галка «новый вариант каждый раз» - в последний проход: поле «номер варианта» приходит с
    # страницы всегда заполненным, и без этого порядка число из него молча перебивало случайный
    for d in FIELDS.get(key, ()):
        if d["t"] != "rand" or d["k"] not in (got or {}):
            continue
        if str(got[d["k"]]).lower() in ("1", "true", "yes", "on", "да"):
            for nid, fld in d["w"]:
                _mk_write(graph, nid, fld, random.randint(1, 9_000_000_000_000_000), d["label"], fixes)


def _mk_fields_ui(key, graph):
    """Те же описания для страницы: с текущим значением из графа, чтобы человек видел, что
    программа собирается отправить, а не общими словами."""
    out = []
    for d in FIELDS.get(key, ()):
        nid, fld = (d["w"][0] if d.get("w") else (None, None))
        cur = ((graph.get(nid) or {}).get("inputs") or {}).get(fld) if nid else None
        if isinstance(cur, list):
            cur = None
        if d["t"] == "rand":
            cur = None
        elif d["t"] == "subject":
            head = str(cur or "")
            mark = head.find(d.get("split") or "")
            cur = head[:mark].strip() if mark > 0 else head[:400]
        elif d["t"] == "preset":
            cur = next((o[0] for o in d["opts"]
                        if all(((graph.get(n) or {}).get("inputs") or {}).get(f) == v for n, f, v in o[2])), None)
        elif d["t"] == "int":
            try:
                cur = int(cur)
            except (TypeError, ValueError):
                cur = None
        elif d["t"] == "sel" and cur is not None:
            hit = next((o for o in d["opts"] if str(o[0]) == str(cur)), None)
            cur = hit[0] if hit else None
        opts = [] if d["t"] in ("rand", "bool", "subject", "text") else \
            [{"v": o[0], "label": o[1]} for o in d.get("opts") or ()]
        out.append({"k": d["k"], "t": d["t"], "label": d["label"], "hint": d.get("hint", ""),
                    "value": cur, "min": d.get("min"), "max": d.get("max"), "step": d.get("step"),
                    "opts": opts})
    return out


def _pack_weights_missing(root, p):
    """Файлы пакета, которые лежат не в папке нод, а в папке моделей ядра («@models/...»).
    Если их нет, пакет всё равно нужно ставить: иначе узел пойдёт за своим файлом сам и
    зависнет на пустой загрузке с Hugging Face - именно так встали «анимированные значки»."""
    if not root or not (p.get("weights") or ()):
        return False
    for w in p["weights"]:
        sub = w.get("sub") or ""
        into = (Path(root) / "ComfyUI" / "models" / sub[len("@models/"):]) if sub.startswith("@models/") \
            else (Path(root) / "ComfyUI" / "custom_nodes" / p["name"] / sub)
        f = into / w["file"]
        try:
            if not f.is_file() or (w.get("size") and f.stat().st_size != w["size"]):
                return True
        except OSError:
            return True
    return False


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _unzip_pack(archive, dest):
    """Распаковывает архив нод в custom_nodes/<имя>: и когда внутри одна папка (GitHub),
    и когда файлы лежат сразу (архивы comfy.org). Папка нод обязана иметь __init__.py.
    То, что стояло до нас, не выбрасываем: папка уезжает рядом в downloads с меткой времени."""
    tmp = Path(tempfile.gettempdir()) / ("kadr-node-" + next(tempfile._get_candidate_names()))
    with zipfile.ZipFile(archive) as z:
        z.extractall(tmp)
    top = tmp
    if not (tmp / "__init__.py").is_file():
        subs = [d for d in tmp.iterdir() if d.is_dir() and (d / "__init__.py").is_file()]
        if not subs:
            shutil.rmtree(tmp, ignore_errors=True)
            raise RuntimeError("в архиве нет папки нод (нет __init__.py)")
        top = subs[0]
    if dest.exists():
        keep = dest.parent.parent / "downloads" / (dest.name + ".old-" + time.strftime("%Y%m%d-%H%M%S"))
        keep.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(str(dest), str(keep))
    shutil.copytree(top, dest)
    shutil.rmtree(tmp, ignore_errors=True)


def _py_near(root):
    """Python того ComfyUI, которому принадлежит custom_nodes: чтобы библиотеки ставить туда,
    а не в python программы."""
    for cand in (Path(root) / "python_embeded" / "python.exe", Path(root) / "ComfyUI" / "python_embeded" / "python.exe"):
        if cand.is_file():
            return cand
    return None


def _libs_missing(py, names):
    """Каких библиотек Python нет у этого ComfyUI (проверяем его собственным python-ом)."""
    code = ("import importlib.util as u, json, sys; "
            "print(json.dumps([n for n in json.loads(sys.argv[1]) if not u.find_spec(n)]))")
    try:
        r = subprocess.run([str(py), "-c", code, json.dumps(list(names))], capture_output=True, text=True, timeout=180)
        return json.loads((r.stdout or "[]").strip() or "[]")
    except Exception:
        return []


def _libs_install(py, names):
    """Ставит недостающие библиотеки, не трогая torch: уже установленные версии передаются
    pip закреплёнными ограничениями, иначе pip притащит другой torch и рабочая сборка
    перестанет считать."""
    keep = subprocess.run([str(py), "-m", "pip", "list", "--format", "freeze"], capture_output=True, text=True, timeout=300)
    pins = [ln for ln in (keep.stdout or "").splitlines()
            if re.match(r"^(torch|torchvision|numpy|pillow|Pillow)([=<>@]|$)", ln)]
    cons = Path(tempfile.gettempdir()) / "kadr-pip-constraints.txt"
    cons.write_text("\n".join(pins), encoding="utf-8")
    r = subprocess.run([str(py), "-m", "pip", "install", "--disable-pip-version-check", "-c", str(cons), *names],
                       capture_output=True, text=True, timeout=1200)
    if r.returncode:
        raise RuntimeError("не удалось поставить " + ", ".join(names) + ": " + ((r.stderr or r.stdout or "")[-260:]))

FORMATS = ("glb", "obj", "fbx")
MAX_PIC = 20 * 1024 * 1024


def _mk_sibling(root, fname):
    """Файл ускорения той же серии, который у человека есть: берём тот, чьё имя совпадает с
    запрошенным дольше всего («minimax_h3_fl2v_turbo_4step_v...»), а не первую LoRA подряд.
    Совпадением короче 16 букв пользуемся только если оно явно про ту же модель."""
    if not root:
        return ""
    d = Path(root) / "ComfyUI" / "models" / "loras"
    if not d.is_dir():
        return ""
    low, best, best_len = fname.lower(), "", 0
    try:
        cands = list(d.rglob("*.safetensors"))
    except OSError:
        return ""
    for p in cands:
        nm = p.name.lower()
        i = 0
        while i < min(len(low), len(nm)) and low[i] == nm[i]:
            i += 1
        if i > best_len:
            best, best_len = str(p.relative_to(d)), i
    return best if best_len >= 16 else ""


def _mk_video_dirs(root):
    """Папки, ролики из которых ядро показывает в списке: input и output."""
    if not root:
        return []
    base = Path(root) / "ComfyUI"
    return [p for p in (base / "input", base / "output") if p.is_dir()]


def _mk_video_has(root, name):
    """Есть ли ролик с таким именем там, где его видит ядро."""
    base = name.replace("/", "\\").rsplit("\\", 1)[-1]
    if not base:
        return False
    for d in _mk_video_dirs(root):
        try:
            if next((p for p in d.rglob(base) if p.is_file()), None):
                return True
        except OSError:
            continue
    return False


def _mk_video_any(root):
    """Самый маленький ролик человека: годится заглушкой для ветки, которая не считается.
    Имя отдаём так, как его показывает ядро - с подпапкой и через «/»."""
    best, dirs = None, _mk_video_dirs(root)
    for d in dirs:
        for ext in ("*.mp4", "*.webm", "*.mov"):
            try:
                for p in d.rglob(ext):
                    try:
                        size = p.stat().st_size
                    except OSError:
                        continue
                    if size > 4096 and (best is None or size < best[1]):
                        best = (p, size)
            except OSError:
                continue
    if not best:
        return ""
    p = best[0]
    for d in dirs:
        if str(p).lower().startswith(str(d).lower()):
            return str(p.relative_to(d)).replace("\\", "/")
    return p.name


def _one(graph, cls):
    """id первой ноды такого класса: в этих графах таких нод по одной."""
    return next((nid for nid, n in graph.items() if n["class_type"] == cls), None)


def _mk_rel(root, fname):
    """Путь к файлу так, как его показывает ComfyUI: от папки категории («MinimaxH3\\файл»).
    Ищем по всему дереву моделей: программа кладёт свои файлы в подпапку MinimaxH3, человек -
    куда хочет, а ComfyUI видит файлы рекурсивно. Пустая строка - файла нет."""
    if not root or not fname:
        return ""
    try:
        cats = sorted(p for p in Path(root).iterdir() if p.is_dir())
    except OSError:
        return ""
    for cat in cats:
        try:
            hit = next((p for p in cat.rglob(fname) if p.is_file()), None)
        except OSError:
            continue
        if hit:
            rel = hit.relative_to(cat)
            return str(rel) if str(rel.parent) == "." else str(rel)
    return ""


class MakerMixin:
    """Методы области «maker»: готовность режима и запуск 3D-графа."""

    def _maker_graph(self, kind):
        p = ROOT / kind["graph"]
        if not p.is_file():
            return None
        return json.loads(p.read_text(encoding="utf-8"))

    def _maker_models_root(self):
        root = self.comfy_root()
        if not root:
            return None
        for cand in (Path(root) / "ComfyUI" / "models", Path(root) / "models"):
            if cand.is_dir():
                return cand
        return None

    async def _maker_nodes(self, kind):
        """Есть ли нужные узлы в движке: True/False, None - движок не ответил."""
        out = []
        for cls in kind["classes"]:
            try:
                status, got = await self.comfy_json("GET", f"/object_info/{cls}", timeout=15)
                have = status == 200 and isinstance(got, dict) and cls in got
            except Exception:
                have = None
            out.append({"cls": cls, "have": have})
        return out

    def _maker_models(self, kind):
        """Файлы режима на диске. Ищем по имени файла во всей папке категории: программа
        складывает свои модели в подпапку MinimaxH3, человек - куда хочет, а ComfyUI видит
        файлы рекурсивно. Ссылку берём без подпапки: на Hugging Face эти файлы лежат прямо
        в папке категории (проверено HEAD-запросами, размеры совпали с каталогом)."""
        root = self._maker_models_root()
        out = []
        for m in kind["models"]:
            folder = (root / m["folder"]) if root else None
            hit = next((p for p in folder.rglob(m["file"]) if p.is_file()), None) if folder and folder.is_dir() else None
            out.append({"file": m["file"], "folder": m["folder"], "size": m["size"],
                        "url": catalog.HF.format(repo=m["repo"], path=m["folder"]) + "/" + m["file"],
                        "have": hit is not None, "path": str(hit) if hit else "",
                        "rel": _mk_rel(root, m["file"])})
        return out

    async def h_maker_state(self, req):
        """GET ?kind=td|icon: что установлено, чего не хватает и сколько это весит."""
        key = (req.query.get("kind") or "td").strip().lower()
        kind = KINDS.get(key)
        if not kind:
            return web.json_response({"error": "Не знаю такой режим"}, status=400)
        if self._maker_graph(kind) is None:
            return web.json_response({"error": "Файл графа не найден: " + kind["graph"]}, status=404)
        nodes = await self._maker_nodes(kind)
        models = self._maker_models(kind)
        # человек должен видеть, ОТКУДА берётся каждый недостающий узел: свой файл программы
        # или конкретный пакет со ссылкой, а не просто «нет»
        src = {}
        for p in kind.get("packs") or ():
            for c in p.get("classes") or ():     # у пакета 3D списка узлов нет - был бы KeyError
                src[c] = {"title": p["title"], "url": "https://github.com/" + p["repo"]}
        own = set(kind.get("own") or ())
        nodes = [dict(n, src=src.get(n["cls"]), own=n["cls"] in own) for n in nodes]
        # подсказка не должна переживать то, для чего была написана: узлы поставлены, а текст
        # всё ещё зовёт их ставить - поэтому про готовность говорим по факту текущего ответа
        ready = bool(nodes) and all(n["have"] for n in nodes) and all(m["have"] for m in models)
        note = kind["note"] if (kind["make"] or not ready) else (
            "Узлы этого раздела на месте. Расчёт пока выключен: его включим после первой проверки "
            "на живом кадре на вашей видеокарте - кнопка, которая обещает модель и падает "
            "на середине графа, честнее не делает.")
        return web.json_response({
            "kind": key, "title": kind["title"], "note": note, "nodes": nodes, "models": models,
            "fields": _mk_fields_ui(key, self._maker_graph(kind)),
            "gb": round(sum(m["size"] for m in kind["models"]) / 1e9, 1),
            "own": sorted(own),
            "packs": [{"name": p["name"], "title": p.get("title") or p["name"], "url": "https://github.com/" + p["repo"],
                       "classes": list(p.get("classes") or ()), "gb": round(sum(w["size"] for w in p.get("weights") or ()) / 1e9, 2)}
                      for p in kind.get("packs") or ()],
            "can_make": kind["make"], "nodes_ready": bool(nodes) and all(n["have"] for n in nodes),
            "models_ready": all(m["have"] for m in models),
            "unknown": any(n["have"] is None for n in nodes)})

    async def _mk_emit(self, text, pct=None, err=False):
        await self.broadcast({"type": "mkn", "state": "error" if err else ("done" if pct == 100 else "run"),
                              "label": text, "pct": pct})

    async def h_maker_nodes(self, req):
        """POST: ставит узлы режима - свои файлы программы и недостающие пакеты, затем
        перезапускает ComfyUI, потому что узлы читаются только при старте."""
        kind = KINDS.get((req.query.get("kind") or "icon").strip().lower())
        key = (req.query.get("kind") or "icon").strip().lower()
        if not kind or not (kind.get("own") or kind.get("packs")):
            return web.json_response({"error": "В этом режиме ставить узлы не нужно"}, status=400)
        root = self.comfy_root()
        if not root:
            return web.json_response({"error": "Папка ComfyUI не найдена: укажите её в настройках"}, status=409)
        if self.jobs:
            return web.json_response({"error": "Идёт генерация: дождитесь её конца"}, status=409)
        if getattr(self, "mk_task", None) and not self.mk_task.done():
            return web.json_response({"error": "Установка узлов уже идёт"}, status=409)
        have = {n["cls"]: n["have"] for n in await self._maker_nodes(kind)}
        steps = []
        if kind.get("own") and any(have.get(c) is not True for c in kind["own"]):
            steps.append(("own", None))
        for p in kind.get("packs") or ():
            need = p.get("classes") or ()
            # пакет без списка узлов (3D) ставим, если не хватает хоть чего-то из режима;
            # пакет с файлами в папке моделей (вырезание) - ещё и когда этих файлов нет
            if (any(have.get(c) is not True for c in need) if need else any(v is not True for v in have.values())) \
                    or _pack_weights_missing(root, p):
                steps.append(("pack", p))
        if not steps:
            return web.json_response({"error": "Все узлы уже на месте"}, status=400)
        self.mk_task = asyncio.create_task(self._mk_install(key, root, steps))
        return web.json_response({"ok": True,
                                  "steps": ["свои узлы" if w == "own" else p["title"] for w, p in steps]})

    async def _mk_install(self, key, root, steps):
        nodes_dir = Path(root) / "ComfyUI" / "custom_nodes"
        nodes_dir.mkdir(parents=True, exist_ok=True)
        total = len(steps)
        try:
            for i, (what, p) in enumerate(steps):
                lo, hi = int(i / total * 90), int((i + 1) / total * 90)
                if what == "own":
                    await self._mk_emit("свои узлы программы", lo)
                    await asyncio.to_thread(self._mk_copy_own, nodes_dir)
                else:
                    await self._mk_pack(root, nodes_dir, p, lo, hi)
            await self._mk_emit("перезапуск ComfyUI - узлы читаются при старте", 94)
            if self.process:
                await asyncio.to_thread(self.process.stop)
                self.process = None
            await asyncio.to_thread(self.wake_comfy)
            await self._mk_emit("узлы установлены", 100)
            _applog.applog("узлы режима " + key + " установлены: " + ", ".join(
                "свои файлы" if w == "own" else p.get("title") or p["name"] for w, p in steps))
        except Exception as ex:
            _applog.applog("установка узлов режима " + key + " не вышла: " + str(ex)[:200])
            await self._mk_emit(str(ex)[:240] or ex.__class__.__name__, None, err=True)

    def _mk_copy_own(self, nodes_dir):
        src = ROOT / "icon_nodes"
        for fn in OWN_NODE_FILES:
            f = src / fn
            if not f.is_file():
                raise RuntimeError("В программе нет файла узла " + fn)
            shutil.copyfile(f, nodes_dir / fn)

    async def _mk_pack(self, root, nodes_dir, p, lo, hi):
        title = p.get("title") or p["name"]
        dest = nodes_dir / p["name"]
        await self._mk_emit(title, lo)
        if not (dest / "__init__.py").is_file():
            # у части пакетов есть закреплённый архив с контрольной суммой (comfy.org), у
            # остальных - коммит GitHub: берём архив этого коммита, а не «последнюю версию»
            url, want = (p["zip"], p["sha"]) if p.get("zip") else (
                f"https://github.com/{p['repo']}/archive/{p['commit']}.zip", "")
            arch = Path(root) / "downloads" / (p["name"] + ".zip")
            arch.parent.mkdir(exist_ok=True)
            await self._mk_emit(title + " · скачивание закреплённой версии", lo + 4)
            await updates.download(self.session, url, arch)
            digest = await asyncio.to_thread(_sha256, arch)
            if want and digest != want:
                arch.unlink(missing_ok=True)
                raise RuntimeError(title + ": скачанный архив не совпал с закреплённой версией")
            await asyncio.to_thread(_unzip_pack, arch, dest)
            arch.unlink(missing_ok=True)
        for w in p.get("weights") or ():
            sub = w.get("sub") or ""
            # "@models/..." - файл принадлежит не папке нод, а папке моделей ядра: узел ищет
            # его там, и если файла нет, идёт за ним на Hugging Face сам. Своей загрузкой он
            # зависает на пустом месте (так и случилось с RMBG-2.0), поэтому качаем мы.
            into = ((Path(root) / "ComfyUI" / "models" / sub[len("@models/"):]) if sub.startswith("@models/")
                    else (dest / sub))
            into.mkdir(parents=True, exist_ok=True)
            f = into / w["file"]
            if f.is_file() and f.stat().st_size == w["size"]:
                continue
            await self._mk_emit(title + " · файл " + w["file"] + " (" + str(round(w["size"] / 1e6)) + " МБ)", lo + 30)
            await updates.download(self.session, w["url"], f)
        py = _py_near(root)
        if py:
            missing = await asyncio.to_thread(_libs_missing, py, p.get("libs") or ())
            if missing:
                await self._mk_emit(title + " · библиотеки Python: " + ", ".join(missing), lo + 60)
                await asyncio.to_thread(_libs_install, py, missing)

    def _mk_fit_graph(self, kind, graph):
        """Подгоняет граф под то, что реально лежит в папке моделей, и возвращает список
        исправлений для человека.

        Графы пришли с чужой машины и просят файлы из своей подпапки («3D\\файл»), а программа
        и человек кладут их в «MinimaxH3\\файл». ComfyUI сверяет имя строка в строку и отвергает
        ВЕСЬ запрос, поэтому кнопка «Сделать модель» молчала: готовность-то программа считала
        по всему дереву и честно говорила «файлы на месте». Теперь путь в графе подставляется из
        найденного файла. Так же и с LoRA ускорения: если её файла нет, граф просит считать без
        неё - для этого в нём уже стоит переключатель."""
        root = self._maker_models_root()
        croot = self.comfy_root()      # корень ComfyUI: в нём папки loras, input и output
        fixes = []
        names = {m["file"].lower() for m in kind["models"]}
        for node in graph.values():
            inp = node.get("inputs") or {}
            for key, val in list(inp.items()):
                if not isinstance(val, str) or "\\" not in val:
                    continue
                base = val.rsplit("\\", 1)[-1]
                if base.lower() not in names:
                    continue
                rel = _mk_rel(root, base)
                if rel and rel != val:
                    inp[key] = rel
                    fixes.append("файл " + base + " взят оттуда, где он у вас лежит (" + rel + ")")
        # LoRA ускорения. Файла, который просит граф, у человека может не быть, и одного
        # «считать без него» мало: ядро проверяет ВСЕ узлы заранее и отказывает всему запуску,
        # даже если узел стоит за выключенным переключателем. Поэтому сначала ищем похожий
        # файл той же серии, и только если его нет - просим граф считать без ускорения.
        loose = []
        for nid, n in graph.items():
            if n.get("class_type") != "LoraLoaderModelOnly":
                continue
            inp = n.get("inputs") or {}
            cur = str(inp.get("lora_name") or "")
            base = cur.rsplit("\\", 1)[-1]
            if not base or _mk_rel(root, base):
                continue
            alt = _mk_sibling(croot, base)
            if alt:
                inp["lora_name"] = alt
                fixes.append("файла ускорения " + base + " нет - взят похожий " + alt
                             + ": скорость та же, оттенок результата может немного отличаться")
            else:
                loose.append(nid)
        for n in graph.values():
            if n.get("class_type") != "ComfySwitchNode" or not loose:
                continue
            inp = n.get("inputs") or {}
            sw = inp.get("switch")
            for branch, other in (("on_true", "on_false"), ("on_false", "on_true")):
                tgt = inp.get(branch)
                if not (isinstance(tgt, list) and str(tgt[0]) in loose and isinstance(sw, list)):
                    continue
                boolnode = graph.get(str(sw[0]))
                if boolnode and boolnode.get("class_type") == "PrimitiveBoolean":
                    want = boolnode.get("inputs", {}).get("value")
                    boolnode["inputs"]["value"] = (branch == "on_false")
                    if want != boolnode["inputs"]["value"]:
                        fixes.append("файла ускорения (LoRA) нет - считаем без него, это дольше, "
                                     "но результат тот же")
        # Второй вход графа значков - ролик из примера автора. Его файла у человека нет, а
        # проверка ядра идёт по всем узлам: отказ получал весь запуск, хотя к картинке эта
        # ветка не относится (она за переключателем). Подставляем любой ролик человека: ветка
        # не считается, но проверку проходит.
        for n in graph.values():
            if n.get("class_type") != "LoadVideo":
                continue
            inp = n.get("inputs") or {}
            cur = str(inp.get("file") or "")
            if cur and _mk_video_has(croot, cur):
                continue
            alt = _mk_video_any(croot)
            if alt:
                inp["file"] = alt
                fixes.append("пример ролика из графа лежит не у вас - подставлен ваш " + alt
                             + " (эта ветка выключена и не считается)")
        return fixes

    def _mk_out(self, key):
        """Куда раздел кладёт результат и какие файлы из там показывать.

        У значков папка настраивается человеком (имя проекта в графе), поэтому берём самую
        свежую папку с подпапкой telegram в выводе ядра: иначе окно просмотра смотрело бы в
        старую, пока новый значок лежит под новым именем.
        """
        if key == "icon":
            root = self.comfy_root()
            base = Path(root) / "ComfyUI" / "output" if root else None
            if not base or not base.is_dir():
                return None, ()
            try:
                cands = [d.parent for d in base.glob("*/telegram") if d.is_dir()]
                cands += [base] if (base / "telegram").is_dir() else []
                cands.sort(key=lambda d: d.stat().st_mtime, reverse=True)
            except OSError:
                return None, ()
            return (cands[0] if cands else None), ("telegram/*.webm", "webp/*.webp", "*.webp")
        return DATA_DIR / "3d", ("*.glb", "*.obj", "*.fbx")

    async def h_maker_files(self, req):
        """GET: что уже лежит в папке результата - по этому списку страница и показывает
        готовые модели/значки, не заставляя человека идти в проводник."""
        key = (req.query.get("kind") or "td").split(":")[0]
        where, pats = self._mk_out(key)
        files = []
        if where and where.is_dir():
            for pat in pats:
                for p in where.glob(pat):
                    try:
                        st = p.stat()
                    except OSError:
                        continue
                    if p.is_file():
                        files.append({"name": p.relative_to(where).as_posix(), "size": st.st_size,
                                      "mtime": int(st.st_mtime)})
        files.sort(key=lambda f: f["mtime"], reverse=True)
        return web.json_response({"path": str(where) if where else "", "files": files[:24]})

    async def h_maker_file(self, req):
        """GET: один файл результата по имени - окно просмотра берёт его как обычный адрес.

        Имя берётся из списка выше, поэтому проверка одна: никаких разделителей пути и никаких
        выходов за папку раздела. Сетка и значок - файлы самого человека.
        """
        key = (req.query.get("kind") or "td").split(":")[0]
        where, _ = self._mk_out(key)
        raw = str(req.query.get("name") or "").replace("\\", "/")
        # значки лежат в подпапках (telegram/, webp/), поэтому путь относительный - но без
        # выхода за папку раздела: "..", диск и абсолютный путь не пропускаем
        if not where or not raw or raw.startswith("/") or ":" in raw or ".." in raw.split("/"):
            return web.json_response({"error": "имя файла не похоже на файл"}, status=400)
        f = where / raw
        try:
            if not f.is_file() or not str(f.resolve()).lower().startswith(str(where.resolve()).lower()):
                return web.json_response({"error": "такого файла в папке раздела нет"}, status=404)
        except OSError:
            return web.json_response({"error": "файл не открыть"}, status=404)
        return web.FileResponse(f)

    async def h_maker_open(self, req):
        """POST: открывает в проводнике папку с готовым результатом раздела.

        Человек спрашивает «что-то считалось, а где результат?»: путь в строчке под кнопкой он
        переписать руками не может, а окна просмотра сетки в программе ещё нет. Поэтому - одна
        кнопка до папки. Для значков это папка ядра: прозрачный webm для Telegram лежит там, а в
        Библиотеку попадает обычный mp4, который удобно смотреть.
        """
        key = (req.query.get("kind") or "td").split(":")[0]
        where, pats = self._mk_out(key)
        if where is None:
            return web.json_response({"error": "Папка значков появится после первого расчёта"}, status=409)
        if key != "icon":
            where.mkdir(parents=True, exist_ok=True)
        # значки лежат в подпапке telegram: открывать надо её, а не папку проекта
        target = (where / "telegram") if key == "icon" and (where / "telegram").is_dir() else where
        try:
            os.startfile(str(target))     # noqa: S606 - папка своя, её просит открыть сам человек
        except Exception as e:
            return web.json_response({"error": "Проводник не открылся: " + str(e)}, status=500)
        files = []
        for pat in pats:
            try:
                files += [p for p in where.glob(pat) if p.is_file()]
            except OSError:
                continue
        files.sort(key=lambda p: p.stat().st_mtime, reverse=True)
        return web.json_response({"ok": True, "path": str(target),
                                  "newest": str(files[0]) if files else ""})

    async def h_maker_make(self, req):
        """Наружный слой запуска: любая ошибка здесь обязана быть названа.

        Прежний голый 500 человек видел как «кнопка не работает»: в журнале установившейся
        версии трейсировки нет (у приложения нет консоли), поэтому причину приходилось искать
        перебором. Текст ошибки идёт и в окно, и в журнал.
        """
        try:
            return await self._maker_make(req)
        except Exception as e:      # noqa: BLE001 - показываем как есть, с трассировкой в журнал
            _applog("расчёт не начался: " + traceback.format_exc(limit=8).replace("\n", " ⏐ "))
            return web.json_response({"error": "Расчёт не начался: " + str(e)[:300]}, status=500)

    async def _maker_make(self, req):
        """POST байтами картинки: картинка -> Trellis 2 -> файл модели. Файл забирает
        jobs.finish_job (узел сохранения отдаёт путь строкой) и кладёт его в папку данных."""
        key = (req.query.get("kind") or "td").strip().lower()
        kind = KINDS.get(key)
        if not kind or not kind["make"]:
            return web.json_response({"error": "Этот режим пока только показывает готовность"}, status=400)
        if not self.comfy_root():
            return web.json_response({"error": "Папка ComfyUI не найдена"}, status=409)
        data = await self._maker_body(req)
        if not data:
            return web.json_response({"error": "пустой файл"}, status=400)
        if len(data) > MAX_PIC:
            return web.json_response({"error": "картинка больше %d МБ" % (MAX_PIC // 1024 // 1024)}, status=413)
        lost_nodes = [n["cls"] for n in await self._maker_nodes(kind) if n["have"] is False]
        if lost_nodes:
            return web.json_response({"error": "В ComfyUI нет узлов: " + ", ".join(lost_nodes)
                                      + ". Ставится пакет " + ", ".join(p["name"] for p in kind["packs"])
                                      + " - его нужно положить в custom_nodes."}, status=409)
        lost = [m["file"] for m in self._maker_models(kind) if not m["have"]]
        if lost:
            return web.json_response({"error": "Не хватает файлов моделей (" + str(kind_gb(kind))
                                      + " ГБ): " + ", ".join(lost)
                                      + ". Они скачиваются кнопками в «Настройках» → «Модели»."}, status=409)
        graph = self._maker_graph(kind)
        # сначала настройки страницы, потом подгонка файлов: если человек попросил ускорение,
        # а файла ускорения нет, подгонка имеет право передумать и сказать об этом вслух
        try:
            got = json.loads(req.query.get("s") or "{}")
        except ValueError:
            got = {}
        fixes = []
        if isinstance(got, dict):
            _mk_set_fields(key, graph, got, fixes)
        fixes += self._mk_fit_graph(kind, graph)
        if fixes:
            _applog("раздел «" + kind["title"] + "»: граф подогнан под файлы на диске - " + "; ".join(fixes))
        img = _one(graph, "LoadImage")
        if not img:
            return web.json_response({"error": "В графе нет ноды картинки"}, status=500)
        fd = FormData()
        fd.add_field("image", data, filename="kadr-3d.png", content_type="image/png")
        fd.add_field("type", "input")
        fd.add_field("overwrite", "true")
        status, res = await self.comfy_json("POST", "/upload/image", data=fd)
        if status != 200:
            return web.json_response({"error": "Не удалось передать картинку в ComfyUI"}, status=400)
        graph[img]["inputs"]["image"] = res["name"] if isinstance(res, dict) else "kadr-3d.png"
        save = _one(graph, "SSave3D")
        fmt = (req.query.get("format") or "glb").strip().lower()
        if fmt not in FORMATS:
            fmt = "glb"
        if save:
            graph[save]["inputs"]["format"] = fmt
            # узел «Save 3D» понимает это поле как ПУТЬ, а не как подпапку вывода: с коротким
            # "3D" он писал сетку в рабочую папку ComfyUI (C:\...\ComfyUI_windows_portable\3D),
            # где программа её не искала. Поэтому путь передаём настоящий, абсолютный
            graph[save]["inputs"]["folder"] = str(Path(self.comfy_root()) / "ComfyUI" / "output" / kind["sub"])
            # без этого узел считает сетку и НЕ пишет файл: в графе, пришедшем с чужой машины,
            # переключатель автосохранения был выключен (он для кнопки «сохранить» в ComfyUI),
            # и работа выглядела как успех без всякого результата
            graph[save]["inputs"]["autosave"] = True
            graph[save]["inputs"]["filename_prefix"] = "kadr-" + re.sub(r"[^\w\-]+", "-", str(req.query.get("name") or "model"))[:32]
        what = "3D-модель из картинки (Trellis 2)" if key == "td" else "Живой значок из картинки"
        meta = {"mode": "td" if key == "td" else "video", "seed": 0,
                "prompt": (what + ("" if not fixes else " · " + "; ".join(fixes)))[:220], "len": 0,
                "q": "", "res": ""}
        if key == "td":
            # формат нужен только сетке: значок в Библиотеке не должен получать ярлык GLB
            meta["td"] = {"format": fmt}
        return await self.queue(graph, customwf.stage_map(graph), meta)

    @staticmethod
    async def _maker_body(req):
        """Тело запроса байтами: файл из формы или голые байты, как в остальных разделах."""
        if req.content_type == "multipart/form-data":
            async for part in await req.multipart():
                if part.name == "file":
                    return await part.read()
            return b""
        return await req.read()


def kind_gb(kind):
    return round(sum(m["size"] for m in kind["models"]) / 1e9, 1)
