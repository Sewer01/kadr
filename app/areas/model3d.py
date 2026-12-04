"""Разделы «3D» и «2D анимация»: картинка -> 3D-модель (Trellis 2) и анимированные значки.

Графы - готовые API-графы из app/graphs3d (автор Yuliya1310, minimax-h3-workspace). Здесь только
то, что нужно программе: честный ответ «чего для этого не установлено» и запуск 3D-графа с
подставленной картинкой. Своего расчёта модели тут нет - тот же путь, что и в «Своих workflow».
"""

from aiohttp import web, FormData
import catalog
import customwf
import json
import re
from pathlib import Path
from paths import ROOT

KINDS = {
    # 3D: узел сохранения из пакета catalog.TD_PACK, четыре файла моделей на catalog.TD_GB ГБ
    "td": {"title": "3D-модель из картинки", "graph": catalog.TD_GRAPH, "classes": catalog.TD_CLASSES,
           "models": catalog.TD_MODELS, "packs": (catalog.TD_PACK,), "make": True, "sub": "3D",
           "note": ""},
    # значки: граф большой (131 нода) и просит узлы, которых у нас ещё нет; запуск не включён,
    # пока пакеты не закреплены коммитами и их модели не проверены - иначе кнопка врёт
    "icon": {"title": "Анимированные значки", "graph": catalog.ICON_GRAPH, "classes": catalog.ICON_CLASSES,
             "models": (), "packs": (), "make": False, "sub": "3D",
             "note": "Режим готовим: граф требует узлы MatAnyone2 и RMBG (их пакетов в программе "
                     "ещё нет) и два узла самого автора. Пока раздел только показывает, что установлено."},
}

FORMATS = ("glb", "obj", "fbx")
MAX_PIC = 20 * 1024 * 1024


def _one(graph, cls):
    """id первой ноды такого класса: в этих графах таких нод по одной."""
    return next((nid for nid, n in graph.items() if n["class_type"] == cls), None)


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
                        "have": hit is not None, "path": str(hit) if hit else ""})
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
        return web.json_response({
            "kind": key, "title": kind["title"], "note": kind["note"], "nodes": nodes, "models": models,
            "gb": round(sum(m["size"] for m in kind["models"]) / 1e9, 1),
            "packs": [{"name": p["name"], "url": "https://github.com/" + p["repo"]} for p in kind["packs"]],
            "can_make": kind["make"], "nodes_ready": bool(nodes) and all(n["have"] for n in nodes),
            "models_ready": all(m["have"] for m in models),
            "unknown": any(n["have"] is None for n in nodes)})

    async def h_maker_make(self, req):
        """POST байтами картинки: картинка -> Trellis 2 -> файл модели. Файл забирает
        jobs.finish_job (узел сохранения отдаёт путь строкой) и кладёт его в папку данных."""
        kind = KINDS.get((req.query.get("kind") or "td").strip().lower())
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
            graph[save]["inputs"]["folder"] = kind["sub"]
            graph[save]["inputs"]["filename_prefix"] = "kadr-" + re.sub(r"[^\w\-]+", "-", str(req.query.get("name") or "model"))[:32]
        meta = {"mode": "td", "seed": 0, "prompt": "3D-модель из картинки (Trellis 2)", "len": 0,
                "q": "", "res": "", "td": {"format": fmt}}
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
