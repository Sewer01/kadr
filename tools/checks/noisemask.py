#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Какая маска шума доезжает до ноды сэмплинга и принимает ли её узел.

Зачем. Экшн-фильм в точной схеме падал окном «Сцена 1 из 6 не получилась:
SelfLiftH3Sampler: SelfLift: noise_mask must have shape [B, H, W], [B, 1, H, W], or
[B, 1, T, H, W]». Причина не в тексте сообщения, а в том, что маска в AV-логине живёт
не одна: картинка и звук несут СВОИ маски, а LTXVConcatAVLatent (ComfyUI,
comfy_extras/nodes_lt.py:944-969) складывает их во вложенный tensor и потоку без маски
подставляет ones_like(латент) - то есть маску с числом каналов латента вместо единицы.
Прижатие голоса (`workflows._held_audio_latent`) приносит маску туда, где её раньше не
было, - и узел её отвергает. Этот сторож и показывает, у какой ноды какая маска висит.

Откуда он знает правила узла. Правила НЕ переписаны сюда из памяти: они вытаскиваются
из кода установленной ноды `custom_nodes/comfyui-SelfLift/nodes.py`:
  - формы, которые называет правильными `_validate_latent_input` (сравнения `mask.ndim`
    и `mask.shape[1]` в том же условии, что и сообщение об ошибке);
  - запрет маски вместе с `highres_tiling` в `progressive_sample`.
Поменяют узел - сторож прочитает новые числа или скажет, что не смог их прочитать.

Что считается. Фикстурами (те же входы, что в tools/checks/golden.py) собирается сцена,
затем граф обходится с символическими размерами латентов H3 (видео [B, 24, T, h, w],
звук [B, 32, 2, T_a] - comfy/latent_formats.py:622-674) по правилам нод, которые маску
трогают: SetLatentNoiseMask, LTXVSetVideoLatentNoiseMasks, LTXVConcatAVLatent,
LTXVSeparateAVLatent, LatentCut, LatentConcat, VAEEncode, VAEEncodeAudio, LoadLatent.
Для каждой ноды сэмплинга печатается вердикт; случай может быть задуман и «красным» -
тогда он доказывает, что узел правда отвергает такую форму.

Запуск из корня репы:
  python tools/checks/noisemask.py                  # все случаи
  python tools/checks/noisemask.py C:\\путь\\до\\репы

Код возврата 0 - если фактический вердикт каждой ноды совпал с ожидаемым.
Ничего не считается на видеокарте, в очередь ComfyUI ничего не ставится.
"""
import ast
import re
import sys
from pathlib import Path

sys.dont_write_bytecode = True      # .pyc не должны появляться внутри app/
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import env  # noqa: E402

SELF_LIFT = Path(r"C:\Video\ComfyUI_windows_portable\ComfyUI\custom_nodes\comfyui-SelfLift\nodes.py")

# ноды, для которых важен латент и его маска (остальные - AUDIO/IMAGE, мимо проверки)
DIM = {"b": 0, "c": 1, "t": 2, "h": 3, "w": 4}


# --- правила узла: читаем из его кода, а не из памяти --------------------------------

def _raise_text(n):
    if isinstance(n, ast.Raise) and getattr(n.exc, "args", None):
        try:
            v = ast.literal_eval(n.exc.args[0])
            return v if isinstance(v, str) else ""
        except Exception:                                       # noqa: BLE001
            return ""
    return ""


def selflift_rules(path=SELF_LIFT):
    """Формы маски, которые объявляет правильными `_validate_latent_input`, + строки узла."""
    out = {"ok": False, "error": "", "shapes": [], "video_ndim": None, "image_ndim": None,
           "chan_at": None, "chan_value": None, "line": 0, "tiling_line": 0, "where": str(path)}
    if not path.is_file():
        out["error"] = "нет файла узла %s" % path
        return out
    tree = ast.parse(path.read_text(encoding="utf-8"))
    fns = {n.name: n for n in tree.body if isinstance(n, ast.FunctionDef)}
    fn = fns.get("_validate_latent_input")
    if fn is None:
        out["error"] = "в узле нет функции _validate_latent_input"
        return out
    for n in ast.walk(fn):
        txt = _raise_text(n)
        if "noise_mask must have shape" in txt:
            out["error"], out["line"] = txt, n.lineno
            out["shapes"] = re.findall(r"\[[^\]]+\]", txt)
        # `if mask.ndim != (5 if video else 4) or mask.shape[1] != 1:`
        if isinstance(n, ast.If) and isinstance(n.test, ast.BoolOp):
            nd = ch = None
            for cmp_ in [x for x in n.test.values if isinstance(x, ast.Compare)]:
                left, comp = cmp_.left, cmp_.comparators
                if (isinstance(left, ast.Attribute) and left.attr == "ndim"
                        and len(comp) == 1 and isinstance(comp[0], ast.IfExp)):
                    a, b = comp[0].body, comp[0].orelse      # `(5 if video else 4)`
                    if (isinstance(a, ast.Constant) and isinstance(b, ast.Constant)
                            and isinstance(a.value, int) and isinstance(b.value, int)):
                        nd = [a.value, b.value]            # [для видео, для картинки]
                if (isinstance(left, ast.Subscript) and isinstance(left.value, ast.Attribute)
                        and left.value.attr == "shape" and len(comp) == 1
                        and isinstance(comp[0], ast.Constant)):
                    idx = [c.value for c in ast.walk(left.slice)
                           if isinstance(c, ast.Constant) and isinstance(c.value, int)]
                    if idx:
                        ch = (idx[0], comp[0].value)
            if nd and ch:
                out["image_ndim"], out["video_ndim"] = nd[1], nd[0]
                out["chan_at"], out["chan_value"] = ch
    prog = fns.get("progressive_sample")
    for n in ast.walk(prog) if prog is not None else []:
        if "highres_tiling" in _raise_text(n):
            out["tiling_line"] = n.lineno
    if not out["shapes"]:
        out["error"] = out["error"] or "в узле не найдено сообщение про формы маски"
    out["ok"] = bool(out["shapes"] and out["video_ndim"] and out["image_ndim"] and out["chan_value"] == 1)
    return out


# --- символические размеры -------------------------------------------------------------

# что допустимо считать одинаковым, когда размер задан именем, а не числом
FAM = {"t_ov": ("t_ov", "t_tot"), "t_state": ("t_state", "t_tail"), "t_tail": ("t_tail", "t_state")}


def same(a, b):
    if isinstance(a, int) and isinstance(b, int):
        return a == b
    if isinstance(a, str) and isinstance(b, str):
        return a == b
    if isinstance(a, str):
        return b in FAM.get(a, ())
    if isinstance(b, str):
        return a in FAM.get(b, ())
    return False


class Msk:
    """Маска на латенте: форма + как её понимает ComfyUI.

    mode="spatial" - первая размерность это batch латента (одна маска на весь ролик);
    mode="frame"   - первая размерность это кадры ролика: так ComfyUI кладёт покадровую
    маску (SetLatentNoiseMask делает из [N, H, W] именно [N, 1, H, W]).
    """

    def __init__(self, shape, mode="spatial"):
        self.shape = tuple(shape)
        self.mode = mode

    def __str__(self):
        return "[" + ", ".join(str(x) for x in self.shape) + "]"


class Lat:
    """Латент: потоки (видео первым) и маска; у вложенного AV-латента маска - список из двух."""

    def __init__(self, streams, mask=None, nested=False):
        self.streams = [tuple(s) for s in streams]
        self.mask = mask
        self.nested = nested

    def __str__(self):
        return "(" + ") + (".join(", ".join(str(d) for d in s) for s in self.streams) + ")"

    @property
    def video(self):
        return bool(self.streams) and len(self.streams[0]) == 5


def link(v):
    return (str(v[0]), int(v[1])) if isinstance(v, (list, tuple)) else (str(v), 0)


def mask_text(m):
    return "вложенная [" + " + ".join(str(x) for x in m) + "]" if isinstance(m, list) else str(m)


# --- обход графа -----------------------------------------------------------------------

class Trace:
    """Символический проход по графу: считает только то, что нужно для маски."""

    def __init__(self, g, size, tokens):
        self.g = g
        self.size = size              # (width, height) сцены в пикселах: латент = размер/16
        self.tokens = tokens          # латент-кадров в сцене (wf._tokens)
        self.memo = {}
        self.stack = []               # защита от цикла в графе
        self.lines = []               # как получилась маска (для отчёта)

    def value(self, nid, out):
        key = (nid, out)
        if key not in self.memo:
            node = self.g.get(nid)
            if node is None:
                self.memo[key] = None
            else:
                if key in self.stack:               # граф обязан быть без циклов - иначе это ошибка сборки
                    raise ValueError("цикл в графе: " + " -> ".join(
                        "%s:%s %s" % (n, o, self.g[n]["class_type"]) for n, o in self.stack[self.stack.index(key):]))
                self.stack.append(key)
                try:
                    self.memo[key] = self._node(nid, node, out)
                finally:
                    self.stack.pop()
        return self.memo[key]

    def inp(self, v):
        nid, out = link(v)
        return self.value(nid, out)

    def lat(self, v):
        got = self.inp(v)
        return got if isinstance(got, Lat) else None

    def msk(self, v):
        got = self.inp(v)
        return got if isinstance(got, Msk) else None

    def img(self, v):
        got = self.inp(v)
        return got if isinstance(got, tuple) else None

    def _node(self, nid, node, out):                       # noqa: C901 - таблица нод
        ct, i = node["class_type"], node["inputs"]

        if ct == "MiniMaxH3ReferenceToVideo":               # выход 1 - AV-латент сцены
            if out != 1:
                return None
            w, h = int(i["width"]), int(i["height"])
            return Lat([(1, 24, self.tokens, h // 16, w // 16),
                        (1, 32, 2, round(self.tokens * 5 / 3))], nested=True)   # latent_formats.py:667-673
        if ct == "LTXVSeparateAVLatent":                    # nodes_lt.py:989-1002
            src = self.lat(i["av_latent"])
            if src is None or not src.streams:
                return None
            if out == 0:
                return Lat([src.streams[0]], src.mask[0] if isinstance(src.mask, list) else src.mask)
            if len(src.streams) < 2:
                return None
            return Lat([src.streams[1]], src.mask[1] if isinstance(src.mask, list) else None)
        if ct == "LTXVConcatAVLatent":                      # nodes_lt.py:944-969
            v, a = self.lat(i["video_latent"]), self.lat(i["audio_latent"])
            if v is None or a is None:
                return None
            vm = v.mask if v.streams else None
            am = a.mask if a.streams else None
            streams = ([v.streams[0]] if v.streams else []) + ([a.streams[0]] if a.streams else [])
            if vm is None and am is None:
                return Lat(streams, None, nested=True)
            if vm is None:                                  # ровно то, что делает узел
                vm = Msk(tuple(v.streams[0]), "spatial")
                self.lines.append("нода %s: у картинки маски нет - LTXVConcatAVLatent подставляет "
                                  "ones_like(латент) = %s, то есть %d каналов вместо 1 "
                                  "(nodes_lt.py:962)" % (nid, vm, vm.shape[1]))
            if am is None:
                am = Msk(tuple(a.streams[0]), "spatial")
            return Lat(streams, [vm, am], nested=True)
        if ct == "SetLatentNoiseMask":                      # nodes.py:1576-1579
            src, m = self.lat(i["samples"]), self.msk(i["mask"])
            if src is None or m is None:
                return None
            shape = (m.shape[0], 1, m.shape[-2], m.shape[-1])
            return Lat(src.streams, Msk(shape, "spatial" if m.shape[0] == 1 else "frame"), src.nested)
        if ct == "LTXVSetVideoLatentNoiseMasks":            # ComfyUI-LTXVideo/latents.py:146-174
            src = self.lat(i["samples"])
            if src is None or not src.streams or len(src.streams[0]) != 5:
                return None
            b, c, t, h, w = src.streams[0]
            return Lat(src.streams, Msk((b, 1, t, h, w), "spatial"), src.nested)
        if ct == "LatentCut":
            src = self.lat(i["samples"])
            if src is None or not src.streams:
                return None
            d = DIM.get(str(i.get("dim", "t")), 2)
            amt = i.get("amount")
            rows = []
            for s in src.streams:
                row = list(s)
                if not isinstance(amt, int):
                    row[d] = "t_cut"
                elif d == 2 and isinstance(row[2], int):
                    row[2] = min(row[2], amt)               # отрезок не бывает длиннее самого латента
                else:
                    row[d] = amt
                rows.append(tuple(row))
            return Lat(rows, src.mask, src.nested)
        if ct == "LatentConcat":
            a, b = self.lat(i["samples1"]), self.lat(i["samples2"])
            if a is None or b is None or not a.streams or not b.streams:
                return None
            d = DIM.get(str(i.get("dim", "t")), 2)
            rows = []
            for x, y in zip(a.streams, b.streams):
                rows.append(tuple(p if same(p, q) else ("t?" if n == d else "?")
                                  for n, (p, q) in enumerate(zip(x, y))))
            return Lat(rows, a.mask, a.nested)
        if ct == "VAEDecode":                             # картинка из латента: важны размер и число кадров
            lat = self.lat(i["samples"])
            if lat is None or not lat.streams or len(lat.streams[0]) != 5:
                return None
            _, c, t, h, w = lat.streams[0]
            return (h * 16, w * 16, t)
        if ct == "VAEEncode":
            img = self.img(i["pixels"])
            if img is None or img[0] is None:
                return None
            return Lat([(1, 24, "t_lat", img[0] // 16, img[1] // 16)])
        if ct == "VAEEncodeAudio":
            return Lat([(1, 32, 2, "a_t")])
        if ct == "LoadLatent":                              # сохранённый хвост прошлой сцены
            return Lat([(1, 24, "t_state", self.size[1] // 16, self.size[0] // 16)])
        if ct == "SolidMask":
            return Msk((1, int(i["height"]), int(i["width"])))
        if ct == "EmptyImage":
            return (int(i["height"]), int(i["width"]), int(i.get("batch_size", 1)))
        if ct == "ImageToMask":
            img = self.img(i["image"])
            return None if img is None else Msk((img[2], img[0], img[1]))
        if ct == "ImageBatch":
            a, b = self.img(i["image1"]), self.img(i["image2"])
            if a is None or b is None:
                return None
            n = a[2] + b[2] if isinstance(a[2], int) and isinstance(b[2], int) else "t?"
            return (a[0], a[1], n)
        if ct == "ImageScale":
            img = self.img(i["image"])
            return None if img is None else (int(i["height"]), int(i["width"]), img[2])
        if ct == "ImageFromBatch":                        # размер кадра остаётся прежним
            img = self.img(i["image"])
            return None if img is None else (img[0], img[1], int(i["length"]))
        return None


# --- вердикты нод сэмплинга ------------------------------------------------------------

SELF_LIFT_SINKS = ("SelfLiftH3Sampler", "SelfLiftImageSampler")
COMFY_SINKS = ("SamplerCustomAdvanced", "SamplerCustom", "KSampler", "KSamplerAdvanced")


def selflift_verdict(lat, rules, tiling):
    """Светло/красно и почему. Порядок проверок - как в самом узле: сначала форма, потом tiling."""
    m, where = lat.mask, "%s:%d" % (Path(rules["where"]).name, rules["line"])
    if m is None:
        return True, "маски нет - сэмплер сочиняет весь латент"
    if isinstance(m, list):
        return False, ("AV-латент несёт вложенную маску %s, а `_validate_latent_input` умеет только "
                       "одну форму из %s (%s)" % (mask_text(m), "/".join(rules["shapes"]), where))
    n = len(m.shape)
    if n > (rules["video_ndim"] if lat.video else rules["image_ndim"]):
        return False, ("маска %d-мерная, узел ждёт не больше %d (%s)" % (n, rules["video_ndim"], where))
    if n >= 4 and m.shape[rules["chan_at"]] != rules["chan_value"]:
        return False, ("у маски %d в размерности %d, а должен быть 1 (%s)" % (
            m.shape[rules["chan_at"]], rules["chan_at"], where))
    if m.mode == "frame":
        return False, ("покадровая маска: узел читает её как [B, 1, H, W], то есть B = %d кадров вместо "
                       "batch = %d (%s)" % (m.shape[0], lat.streams[0][0], where))
    if m.shape[0] != lat.streams[0][0]:
        return False, ("batch маски %d != batch латента %d (%s)" % (
            m.shape[0], lat.streams[0][0], "%s:%d" % (Path(rules["where"]).name, rules["line"] + 2)))
    if tiling:
        return False, ("маска есть вместе с highres_tiling - узел это прямо отвергает (%s:%d)" % (
            Path(rules["where"]).name, rules["tiling_line"]))
    return True, "форма %s узлу подходит" % m


def comfy_verdict(lat):
    """Обычный SamplerCustomAdvanced: comfy/samplers.py:1298-1313 разбирает маску по потокам."""
    m = lat.mask
    if m is None:
        return True, "маски нет"
    if not isinstance(m, list):
        return True, "одна маска на все потоки - ComfyUI растянёт её сам (comfy/utils.py:1383)"
    if len(m) != len(lat.streams):
        return False, "масок %d, а потоков %d" % (len(m), len(lat.streams))
    return True, "по маске на поток, каждую ComfyUI подгонит под свой латент (comfy/samplers.py:1308-1309)"


# --- случаи ----------------------------------------------------------------------------

def cases(wf, G):
    """Фикстуры Экшн-студии (actionsc) и Видеостудии: те же входы, что в golden.py."""
    M, SCENES, LORAS = G["M"], G["SCENES"], G["LORAS"]
    act = lambda **kw: (wf.action_part_graph,                                    # noqa: E731
                        dict(dict(m=M, scenes=SCENES, k=0, width=G["W"], height=G["H"], seed=G["SEED"],
                                  images=G["IMAGES"], loras=LORAS, audio_dur=G["AUDIO_DUR"]), **kw))
    lon = lambda **kw: (wf.long_part_graph,                                       # noqa: E731
                        dict(dict(m=M, scenes=SCENES, k=0, width=G["W"], height=G["H"], seed=G["SEED"],
                                  images=G["IMAGES"], pika=M["pika_lora"]), **kw))
    A, V = G["AUDIO"], G["VOCALS"]
    return [
        {"name": "Экшн-студия · сцена 1 из 6, точная схема (SelfLift), прижатие голоса",
         "build": act(k=0, faithful=True, audio=A, vocals=V, preview=G["PREVIEW"]), "expect": "ok"},
        {"name": "Экшн-студия · сцена 1, точная схема (SelfLift), БЕЗ прижатия",
         "build": act(k=0, faithful=True, audio=A), "expect": "ok"},
        {"name": "Экшн-студия · сцена 1, обычная схема, прижатие голоса",
         "build": act(k=0, audio=A, vocals=V), "expect": "ok"},
        {"name": "Экшн-студия · сцена 2 продолжает 1-ю, прижатие голоса",
         "build": act(k=1, state=G["STATE"], fresh=G["FRESH"], audio=A, audio_at=5.2, loop=True, vocals=V),
         "expect": "ok"},
        {"name": "Экшн-студия · сцена 1, обычная схема, звук от модели (файла нет)",
         "build": act(k=0), "expect": "ok"},
        {"name": "Видеостудия (Киностудия) · сцена 2 по частям, прижатие голоса",
         "build": lon(k=1, state=G["STATE"], audio=A, start=G["START"], vocals=V, loop=True,
                      audio_dur=G["AUDIO_DUR"], fresh=G["FRESH"]), "expect": "ok"},
        # В живой программе точная схема даётся только сцене 1 (app/areas/studio.py:468), но случай
        # держим: он доказывает, что покадровая маска продолжения этому узлу тоже не подходит.
        {"name": "СПРАВОЧНЫЙ · Экшн-студия, точная схема НА продолжении сцены",
         "build": act(k=1, faithful=True, state=G["STATE"], fresh=G["FRESH"]), "expect": "bad"},
    ]


# --- проверка настоящим кодом ComfyUI и ноды (--real) ---------------------------------

def load_real():
    """Настоящий код ComfyUI и установленной ноды: формы маски считает не наша таблица, а сам узел.

    Ноды грузим как пакеты (в них относительные импорты) и ничто не считаем на видеокарте:
    латенты - нули нужной формы на процессоре. Нужен torch (он есть в python ComfyUI).
    """
    com = SELF_LIFT.parents[2]
    sys.path.insert(0, str(com))
    import torch                                          # noqa: F401
    import types
    import importlib.util
    from comfy.nested_tensor import NestedTensor
    import comfy_extras.nodes_post_processing             # первым: иначе nodes_latent зацикливается
    from comfy_extras import nodes_lt, nodes_latent
    import nodes as core_nodes

    def mod_of(dir_, fname):
        pkg = "probe_" + dir_.name.replace("-", "_")
        if pkg not in sys.modules:
            m = types.ModuleType(pkg)
            m.__path__ = [str(dir_)]
            sys.modules[pkg] = m
        spec = importlib.util.spec_from_file_location(pkg + ".m", str(dir_ / fname))
        m = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = m
        spec.loader.exec_module(m)
        return m
    ltx_dir = com / "custom_nodes" / "ComfyUI-LTXVideo"
    ltx = None
    if (ltx_dir / "latents.py").is_file():
        try:
            ltx = mod_of(ltx_dir, "latents.py")
        except Exception as e:                            # noqa: BLE001 - без него просто меньше случаев
            print("   ComfyUI-LTXVideo не загружен (%s), случай с покадровой маской пропущен" % str(e)[:90])
    return dict(torch=torch, NT=NestedTensor, nodes_lt=nodes_lt, nodes_latent=nodes_latent,
                core=core_nodes, selflift=mod_of(SELF_LIFT.parent, "nodes.py"), ltx=ltx)


def first(res):
    res = getattr(res, "result", res)
    return res[0] if isinstance(res, (tuple, list)) else res


def real_cases(R, t=37, a=207):
    """(что проверяем, латент, ожидаем пройдёт или нет) - формы как в Экшн-студии, только маленькие."""
    torch, NT = R["torch"], R["NT"]
    vid, aud = torch.zeros(1, 24, t, 4, 4), torch.zeros(1, 32, 2, a)
    held = first(R["core"].SetLatentNoiseMask().set_mask({"samples": aud}, torch.zeros(1, 2, a)))
    out = []
    out.append(("было: картинка без маски + прижатый звук",
                first(R["nodes_lt"].LTXVConcatAVLatent.execute(video_latent={"samples": vid},
                                                              audio_latent=held)), False))
    out.append(("стало: картинка без маски + чистый звук (точную схему не прижимаем)",
                first(R["nodes_lt"].LTXVConcatAVLatent.execute(video_latent={"samples": vid},
                                                              audio_latent={"samples": aud})), True))
    if R["ltx"] is not None:      # маска покадровая (продолжение прошлой сцены) поверх AV-латента
        v2 = first(R["ltx"].LTXVSetVideoLatentNoiseMasks().set_mask({"samples": vid}, torch.ones(t, 40, 72)))
        out.append(("точная схема на продолжении сцены (покадровая маска стыка)",
                    first(R["nodes_lt"].LTXVConcatAVLatent.execute(video_latent=v2,
                                                                  audio_latent={"samples": aud})), False))
    # единственная форма маски, которую узел берёт с AV-латента: ordinary [B, 1, H, W], положенная
    # уже на склеенный латент (SetLatentNoiseMask понимает и вложенные samples)
    av = first(R["nodes_lt"].LTXVConcatAVLatent.execute(video_latent={"samples": vid},
                                                       audio_latent={"samples": aud}))
    out.append(("маска [1, 1, H, W], положенная на AV-латент ПОСЛЕ склейки",
                first(R["core"].SetLatentNoiseMask().set_mask(av, torch.ones(1, 4, 4))), True))
    return out


def real_report(R):
    """Прогоняет эти латенты через настоящую `_validate_latent_input` ноды."""
    bad = []
    for name, lat, want in real_cases(R):
        m = lat.get("noise_mask")
        forms = ("вложенная [" + " + ".join(str(tuple(x.shape)) for x in m.unbind()) + "]"
                 if m is not None and getattr(m, "is_nested", False)
                 else (None if m is None else str(tuple(m.shape))))
        try:
            got = R["selflift"]._validate_latent_input(lat)
            verdict, why = True, "принято" + ("" if got is None else ", маска %s" % (tuple(got.shape),))
        except Exception as e:                            # noqa: BLE001 - это и есть проверяемое поведение
            verdict, why = False, "%s: %s" % (type(e).__name__, str(e)[:130])
        ok = want is None or verdict == want
        print("   %s %s\n      маска %s - %s%s" % ("ОК    " if ok else "КРАСНО", name, forms, why,
                                                   "" if ok else "   << ждали другое"))
        if not ok:
            bad.append(name)
    return bad


def fixtures():
    """Постоянные входы берём у golden.py, чтобы не заводить второй набор."""
    import golden                                     # noqa: E402 - только константы
    return {k: getattr(golden, k) for k in ("M", "SCENES", "LORAS", "AUDIO", "AUDIO_DUR", "VOCALS",
                                            "STATE", "FRESH", "W", "H", "SEED", "IMAGES", "PREVIEW", "START")}


def run_case(wf, case):
    """Один случай: собрать граф, пройти по нему, вернуть (строки отчёта, была ли красная нода)."""
    fn, kw = case["build"]
    out, red = [], False
    notes = []
    try:
        g, _stages = fn(notes=notes, **kw)
    except Exception as e:                            # noqa: BLE001 - один случай не глушает остальные
        return ["   ПАДЕНИЕ сборки графа: %s: %s" % (type(e).__name__, str(e)[:160])], None, None
    k = kw.get("k", 0)
    plan = wf.long_plan([sc[1] for sc in kw["scenes"]], fresh=tuple(kw.get("fresh") or ()))
    lw, lh = kw["width"], kw["height"]
    if fn is wf.action_part_graph and not (kw.get("faithful") or kw.get("single")):
        lw, lh = wf.action_sizes(kw["width"], kw["height"])[:2]
    tr = Trace(g, (lw, lh), wf._tokens(plan[k]["total"]))
    rules = RULES
    for nid in sorted(g, key=lambda x: (len(x), x)):
        ct = g[nid]["class_type"]
        if ct in ("SetLatentNoiseMask", "LTXVSetVideoLatentNoiseMasks", "LTXVConcatAVLatent"):
            lat = tr.value(nid, 0)
            if isinstance(lat, Lat) and lat.mask is not None:
                how = "покадровая" if isinstance(lat.mask, Msk) and lat.mask.mode == "frame" else "одна на ролик"
                out.append("нода %s %-28s маска %s на латенте %s (%s)" % (nid, ct, mask_text(lat.mask), lat, how))
        if ct not in SELF_LIFT_SINKS + COMFY_SINKS:
            continue
        lat = tr.lat(g[nid]["inputs"].get("latent_image"))
        if not isinstance(lat, Lat):
            out.append("нода %s %-28s латент не прослеживается - пропуск" % (nid, ct))
            continue
        if ct in SELF_LIFT_SINKS:
            good, why = selflift_verdict(lat, rules, bool(g[nid]["inputs"].get("highres_tiling")))
        else:
            good, why = comfy_verdict(lat)
        red = red or not good
        out.append("нода %s %-28s %s - %s" % (nid, ct, "ОК" if good else "КРАСНО", why))
    for line in tr.lines:
        out.append("(как получилось) " + line)
    for n in notes:
        out.append("(заметка сборки) " + n)
    return out, red, notes


RULES = None


def main(argv):
    global RULES
    repo = env.repo([a for a in argv if not a.startswith("--")], "noisemask.py")
    sys.path.insert(0, str(repo / "app"))
    import workflows as wf                            # noqa: E402
    RULES = selflift_rules()
    print("правила ноды SelfLift (%s):" % RULES["where"])
    if not RULES["ok"]:
        print("   НЕ ПРОЧИТАНЫ: %s" % RULES["error"])
        return 1
    print("   принимает формы %s; канал %d должен быть %d (строк %d); маска вместе с highres_tiling - строк %d"
          % ("/".join(RULES["shapes"]), RULES["chan_at"], RULES["chan_value"], RULES["line"], RULES["tiling_line"]))
    print()
    real_fails = []
    if "--real" in argv:
        print("=== проверка настоящим кодом ComfyUI и ноды (torch, только процессор)")
        try:
            R = load_real()
        except Exception as e:                            # noqa: BLE001
            print("   НЕ СОСТОЯЛАСЬ: %s: %s" % (type(e).__name__, str(e)[:150]))
            return 1
        real_fails = real_report(R)
        print()
    G = fixtures()
    fails = []
    for case in cases(wf, G):
        print("=== %s" % case["name"])
        out, red, _notes = run_case(wf, case)
        for line in out:
            print("   " + line)
        if red is None:
            fails.append("%s: граф не собрался" % case["name"])
            print("   ожидание: %s · факт: падение   << НЕ ТАК" % case["expect"])
        else:
            got = "bad" if red else "ok"
            if got != case["expect"]:
                fails.append("%s: ожидалось %s, вышло %s" % (case["name"], case["expect"], got))
            print("   ожидание: %s · факт: %s%s" % (case["expect"], got, "" if got == case["expect"] else "   << НЕ ТАК"))
        print()
    print("ИТОГ:", "вердикты совпали с ожиданиями" if not fails else "расхождений: %d" % len(fails))
    for f in fails:
        print("   %s" % f)
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
