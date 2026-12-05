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
import ffrun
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
import uuid
import workflows as wf
import zipfile
from pathlib import Path
from paths import DATA_DIR, ROOT

# Режимы «2D анимации» - как в исходном разделе: одно и то же окно, но разные задачи.
# Они не заменяют друг друга, поэтому страница показывает плюсы и минусы каждого, а не
# «лучший режим по умолчанию»: по картинке считает только раздел, а движение из ролика
# просит файлы «Референсов» и честный исходный ролик.
ICON_MODES = {
    "image": {
        "title": "По картинке",
        "what": "Картинка и слова: движение придумывает модель.",
        "pros": "видео не нужно; герой остаётся таким, как на картинке; нужны только файлы самого раздела",
        "cons": "точное движение не повторить: удар или прыжок модель делает «похожее», а не как в образце",
        "fields": "icon",
    },
    "video": {
        "title": "Из видео",
        "what": "Герой берётся прямо из вашего ролика: программа вырезает его из кадров и делает живой значок.",
        "pros": "ничего не придумывается: герой и движение ровно как в ролике; считает быстрее генерации, "
                "модели движения не нужны",
        "cons": "нужен ролик, где герой виден целиком на ровном фоне: на пёстром фоне край вырежется рвано; "
                "картинка героя не нужна - берётся то, что в ролике",
        "fields": "icon-video",
        "classes": ("LoadVideo", "MatAnyone2", "LoopCleanup"),
        "core": ("LoadVideo",),
        "no_models": True,
    },
    "motion": {
        "title": "Повтор движений из видео",
        "what": "Герой с картинки, движение - из вашего ролика: темп, направление и позы повторяются.",
        "pros": "повторяет движение кадра в кадр; движение можно взять из чужого ролика, игры или своего скетча",
        "cons": "нужен ролик 3-10 секунд: один герой виден целиком, камера не двигается, фон однотонный; "
                "нужны те же файлы моделей, что у раздела «Референсы»",
        "fields": "icon-motion",
        "classes": ("MiniMaxH3ReferenceToVideo", "VHS_LoadVideo"),
        "core": ("MiniMaxH3ReferenceToVideo",),
        "vhs": True,
        "no_models": True,
    },
}

# Чем заканчивается «2D анимация» - те два выхода, что есть у автора графов. Это не галки
# «сохранить побольше»: в режиме стикера ненужные выходные узлы вырезаются из графа до пуска,
# иначе ядро считало бы PNG-кадры и WEBP впустую и человек ждал бы вдвое дольше (так же
# поступает автор - workflows.py её сборки, где outputs просто удаляются из копии графа).
ICON_OUTS = {
    "icons": {"title": "Иконки и персонажи",
              "what": "кадры PNG, анимированный WEBP и стикер - всё, что сохраняет граф; "
                      "анимация считается та же, просто сохраняем сразу три файла"},
    "tg": {"title": "Стикеры для Telegram",
           "what": "та же анимация, но в расчёте остаётся только WebM-стикер: кадры и WEBP "
                   "вырезаются до пуска, поэтому быстрее; прозрачный фон, до 3 секунд, до 256 КБ"},
}
TG_HIDE = ("dur", "sizeorig", "size", "speed")   # стикер сам знает свои размеры; "side" здесь
# не прячем: это его единственная настоящая настройка размера (256 или 512)
# Узел стикера в графе один и тот же в обоих режимах источника: режим «повтор движений»
# не перестраивает граф значков, а подменяет только видеовыход генерации, поэтому ветки
# файлов (mp4, PNG, WEBP, стикер) у обоих режимов общие.
TG_KEEP = ("242",)                                       # TelegramStickerWebM: <папка>/telegram/sticker
TG_SECONDS = 3.0                                         # дольше Telegram всё равно не берёт

# «Из видео» - не ещё один пресет, а другой источник кадров: зелёная ветка графа
# (214 LoadVideo -> 189 GetVideoComponents -> 218 RMBG + 219 MatAnyone2 -> 241 LoopCleanup)
# со своими выходными узлами. Генерация при этом не нужна вовсе, и её мы вырезаем: ядро
# считает всё, что прислали, и человек ждал бы вдвое дольше ради того же результата.
VID_OUT = {"icons": ("191", "192", "245"), "tg": ("245",)}
VID_TAIL = (("191", "/frame"), ("192", "/animation"), ("245", "/telegram/sticker"))
VID_BASE = "vk-folder"        # узел папки, которого в авторском графе нет (там имена литеральные)
VID_DEFAULT_FOLDER = "video_alpha"

# Два режима 3D - те же два, что у автора графов: «Чисто» (Trellis 2) и «Точно» (TripoSplat).
# Мы взяли только Trellis, поэтому в разделе был один режим вместо двух. Они не заменяют друг
# друга: один делает гладкую поверхность и съедает мелочи, другой держит форму и мелкие детали,
# но поверхность у него грубее. Файлы моделей, узлы и настройки у них разные.
TD_MODES = {
    "clean": {
        "title": "Чисто",
        "what": "Гладкая и аккуратная поверхность: Trellis 2 ведёт предмет в три прохода и "
                "полирует форму.",
        "pros": "поверхность чистая, без крупки - такую приятно открыть в Blender или отдать "
                "печатнику; фон можно взять прозрачностью своей картинки",
        "cons": "файлов на 8 ГБ, считается дольше и просит больше видеопамяти; мелкие детали - "
                "надписи, тонкие пальцы - сглаживает",
        "need": "нужны 4 файла моделей на 8 ГБ; узел сохранения - тот же, что у «Точно»",
        "graph": catalog.TD_GRAPH, "fields": "td", "models": catalog.TD_MODELS,
    },
    "exact": {
        "title": "Точно",
        "what": "Ближе к картинке: TripoSplat держит форму и мелкие детали, которые «Чисто» "
                "сглаживает.",
        "pros": "обычно считается быстрее и весит втрое меньше (3,8 ГБ); видно мелкие детали "
                "картинки - рельеф, узор, тонкие части",
        "cons": "поверхность грубее, заметна зернистость; фон убирается всегда - прозрачность "
                "своей картинки здесь не взять",
        "need": "нужны 4 файла моделей на 3,8 ГБ (BiRefNet общий с «Чисто»); узел сохранения "
                "тот же",
        "graph": catalog.TD_EXACT_GRAPH, "fields": "td-exact", "models": catalog.TD_MODELS_EXACT,
    },
}

KINDS = {
    # 3D: узел сохранения из пакета catalog.TD_PACK, четыре файла моделей на catalog.TD_GB ГБ
    "td": {"title": "3D-модель из картинки", "graph": catalog.TD_GRAPH, "classes": catalog.TD_CLASSES,
           "models": catalog.TD_MODELS, "packs": (catalog.TD_PACK,), "own": (), "make": True, "sub": "3D",
           "modes": TD_MODES,
           "fields": "td",
           "note": ""},
    # значки: граф большой (131 нода) и просит четыре узла, которых нет в ядре: два - свои
    # файлы программы, два - закреплённые пакеты. Ставятся кнопкой «Установить узлы».
    # Расчёт включён: файлы режима проверяются так же, как в 3D, а модель движения стоит
    # строкой в «Настройках» → «Модели» в группе игр, рядом с файлами 3D.
    "icon": {"title": "Анимированные значки", "graph": catalog.ICON_GRAPH, "classes": catalog.ICON_CLASSES,
             "models": catalog.ICON_MODELS, "packs": catalog.ICON_PACKS, "own": catalog.ICON_OWN, "make": True, "sub": "3D",
             "modes": ICON_MODES,
             "note": "Узлы этого раздела программа ставит сама кнопкой «Установить узлы»: два узла - "
                     "свои файлы, два - пакетами, закреплёнными версией и контрольной суммой. Модель "
                     "движения (21 ГБ) скачивается в «Настройках» → «Модели», в группе «Модели и "
                     "анимация для игр», той же кнопкой, что и файлы 3D. Режим «повтор движений из "
                     "видео» берёт те же файлы, что раздел «Референсы»."},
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
        {"k": "outfolder", "t": "folder", "label": "Папка для модели", "w": (("342", "folder"),),
         "hint": "это папка по умолчанию; кнопка открывает окно Windows и можно выбрать другую"},
        {"k": "bg", "t": "bool", "label": "Убирать фон автоматически", "w": (("332:248", "switch"),),
         "hint": "выключите, чтобы взять прозрачность самой картинки"},
        {"k": "quality", "t": "preset", "label": "Качество расчёта", "opts": (
            ("fast", "Быстрее: 15 / 10 / 3 шага", (("332:3", "steps", 15), ("332:18", "steps", 10), ("332:23", "steps", 3))),
            ("normal", "Обычно: 30 / 20 / 5 шагов", (("332:3", "steps", 30), ("332:18", "steps", 20), ("332:23", "steps", 5))),
            ("slow", "Чище: 45 / 30 / 8 шагов", (("332:3", "steps", 45), ("332:18", "steps", 30), ("332:23", "steps", 8))))},
        {"k": "batch", "t": "sel", "label": "Вариантов моделей", "w": (("332:87", "batch_size"),),
         "opts": ((1, "1"), (2, "2"), (3, "3"), (4, "4")), "hint": "каждый вариант считается заново"},
        {"k": "rand", "t": "rand", "label": "Seed — «номер варианта»", "w": (("329", "value"),),
         "hint": "тогда номер варианта не используется"},
        {"k": "seed", "t": "int", "label": "Номер варианта", "w": (("329", "value"),),
         "min": 0, "max": 9_000_000_000_000_000, "step": 1},
    ),
    # «Точно» (TripoSplat): те же вопросы к человеку, что у «Чисто», но узлы другие - поля
    # смотрят в свой граф. «Размер картинки» здесь делает узел подготовки картинки, «подробность
    # формы» - узел превращения гауссиан в сетку, «качество расчёта» - один сэмплер вместо трёх.
    # Поля «убирать фон» и «вариантов за пуск» нет: фон этот режим убирает всегда, а батча в
    # графе нет вовсе - врать галкой, которая ни на что не влияет, мы не будем.
    "td-exact": (
        {"k": "pic", "t": "sel", "label": "Размер картинки", "w": (("107:2", "size"),),
         "opts": ((512, "512 - быстрее"), (768, "768"), (1024, "1024 - подробнее")),
         "hint": "картинку перед расчётом приводят к этому размеру"},
        {"k": "form", "t": "sel", "label": "Подробность формы", "w": (("107:76", "resolution"),),
         "opts": ((192, "192 - быстро"), (256, "256"), (384, "384 - обычно"), (512, "512"),
                  (768, "768 - очень подробно")),
         "hint": "сетка, из которой собирают форму: больше - дольше и больше видеопамяти"},
        {"k": "gauss", "t": "sel", "label": "Запас формы (гауссиан)", "w": (("107:55", "num_gaussians"),),
         "opts": ((131072, "131 тыс. - легче"), (262144, "262 тыс. - обычно"), (524288, "524 тыс. - подробнее")),
         "hint": "из этого набора строят сетку: больше - точнее мелкие детали и дольше"},
        {"k": "mesh", "t": "sel", "label": "Плотность сетки", "w": (("107:100", "resolution"),),
         "opts": ((256, "256 - грубо"), (384, "384"), (512, "512 - подробно"), (768, "768 - очень долго")),
         "hint": "плотнее - тяжелее файл и дольше"},
        {"k": "faces", "t": "int", "label": "Граней в итоговой модели", "w": (("107:101", "target_face_count"),),
         "min": 0, "max": 2_000_000, "step": 10_000, "hint": "0 - не ограничивать"},
        {"k": "crease", "t": "int", "label": "Сглаживание рёбер, градусов", "w": (("107:102", "crease_angle"),),
         "min": 0, "max": 180, "step": 5, "hint": "30 - держать острые рёбра, 180 - всё мягко"},
        {"k": "outfolder", "t": "folder", "label": "Папка для модели", "w": (("116", "folder"),),
         "hint": "это папка по умолчанию; кнопка открывает окно Windows и можно выбрать другую"},
        {"k": "quality", "t": "preset", "label": "Качество расчёта", "opts": (
            ("fast", "Быстрее: 10 шагов", (("107:6", "steps", 10),)),
            ("normal", "Обычно: 20 шагов", (("107:6", "steps", 20),)),
            ("slow", "Чище: 30 шагов", (("107:6", "steps", 30),)))},
        {"k": "rand", "t": "rand", "label": "Seed — «номер варианта»", "w": (("106", "value"),),
         "hint": "тогда номер варианта не используется"},
        {"k": "seed", "t": "int", "label": "Номер варианта", "w": (("106", "value"),),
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
        {"k": "side", "t": "sel", "label": "Сторона стикера", "w": (("242", "side"), ("245", "side")),
         "opts": ((256, "256 - лёгкий файл"), (512, "512 - предел Telegram")),
         "hint": "Telegram всё равно сожмёт значок до 256 КБ"},
        {"k": "folder", "t": "folder", "under": True, "label": "Папка для значков", "w": (("138", "value"),),
         "hint": "папка внутри вывода ComfyUI; в неё лягут webm, webp и кадры"},
        {"k": "subject", "t": "subject", "label": "Кто в кадре и что делает", "w": (("105:104", "prompt"),),
         "split": "The background is",
         "hint": "лучше по-английски; хвост про ровный фон и петлю программа оставит свой"},
        {"k": "rand", "t": "rand", "label": "Seed — «номер варианта»", "w": (("105:15", "noise_seed"),)},
        {"k": "seed", "t": "int", "label": "Номер варианта", "w": (("105:15", "noise_seed"),),
         "min": 0, "max": 9_000_000_000_000_000, "step": 1},
    ),
}

# Настройки режима «повтор движений из видео». Вырезание фона, край, зацикливание и файлы
# значков - те же узлы графа, что и в режиме «по картинке»: после склейки графа они общие,
# поэтому поля берутся оттуда же, а не переписываются вторым списком (два списка всегда
# разъезжаются). Свои у режима три поля, и в граф они не пишутся ("t": "run"): длительность
# и размер становятся числами только когда известны ролик и картинка, а уточнение к движению
# входит в текст запроса, который пишет программа.
_ICON_SHARED = ("bg", "edge", "despill", "edgecolor", "seam", "side", "folder")
FIELDS["icon-motion"] = (
    {"k": "mdur", "t": "sel", "run": True, "label": "Длительность", "d": "auto",
     "opts": (("auto", "Как в ролике (до 10 секунд)"), (3, "3 секунды"), (5, "5 секунд"), (10, "10 секунд - предел")),
     "hint": "ролик длиннее 10 секунд обрезается: больше модель не считает"},
    {"k": "mside", "t": "sel", "run": True, "label": "Размер видео", "d": "pic",
     "opts": (("pic", "Как у картинки (до 768 px)"), (384, "384 px - быстрее"), (512, "512 px"), (768, "768 px - предел")),
     "hint": "сторона округляется до кратной 32: иначе ядро падает на выборке"},
    {"k": "subject", "t": "subject", "run": True, "label": "Уточнение к движению", "d": "",
     "hint": "можно оставить пустым: движение берётся из ролика; сюда пишут только то, чего в ролике нет"},
) + tuple(d for d in FIELDS["icon"] if d["k"] in _ICON_SHARED) + (
    {"k": "rand", "t": "rand", "label": "Seed — «номер варианта»", "w": (("mo:11", "noise_seed"),),
     "hint": "тогда номер варианта не используется"},
    {"k": "seed", "t": "int", "label": "Номер варианта", "w": (("mo:11", "noise_seed"),),
     "min": 0, "max": 9_000_000_000_000_000, "step": 1},
)


# Настройки режима «из видео». Вырезание, петля и файлы - узлы зелёной ветки, с синей
# (генерацией) они не пересекаются, поэтому список свой: общие поля из «по картинке» писали бы
# в узлы, которых в этом режиме в графе уже нет. Поле «Растянуть WEBP» названо "size": в режиме
# стикера WEBP не пишется, и TG_HIDE убирает его сам.
FIELDS["icon-video"] = (
    {"k": "vedge", "t": "int", "label": "Край персонажа шире", "w": (("235", "expand"),),
     "min": -10, "max": 40, "step": 2,
     "hint": "по краю осталась полоса фона - прибавьте; край героя обкусан - убавьте"},
    {"k": "despill", "t": "bool", "label": "Убирать цвет фона с краёв", "w": (("241", "despill"),),
     "hint": "снимает цветную кайму от фона; на пёстром фоне может слегка съесть край героя"},
    {"k": "loop", "t": "bool", "label": "Зациклить движение", "w": (("241", "find_loop"),),
     "hint": "значок ищет место, где движение повторяется, и обрывает цикл там"},
    {"k": "size", "t": "bool", "label": "Растянуть WEBP до 2048 px", "w": (("213", "value"),),
     "hint": "нужно для большой картинки; значку и стикеру не нужно - файл станет тяжелее"},
    {"k": "side", "t": "sel", "label": "Сторона стикера", "w": (("245", "side"),),
     "opts": ((256, "256 - лёгкий файл"), (512, "512 - предел Telegram")),
     "hint": "Telegram всё равно сожмёт значок до 256 КБ"},
    {"k": "folder", "t": "folder", "under": True, "d": VID_DEFAULT_FOLDER,
     "label": "Папка для значков", "w": ((VID_BASE, "value"),),
     "hint": "папка внутри вывода ComfyUI; в неё лягут кадры, webp и стикер"},
)
for _d in FIELDS["icon-video"]:
    _d["g"] = "out" if _d["k"] in ("side", "folder") else "gen"


# Настройки человек видит двумя группами: чем модель считает (генерация) и каким получается
# файл (вывод). Группу держим здесь, а не в каждом описании поля: новое поле без записи попадёт
# в генерацию, а не потеряется, и весь список деления виден в одном месте.
_GROUPS = {
    "td": ("faces", "crease", "outfolder"),
    "td-exact": ("mesh", "faces", "crease", "outfolder"),
    "icon": ("bg", "edge", "despill", "edgecolor", "seam", "side", "folder"),
}
for _key, _out in _GROUPS.items():
    for _d in FIELDS[_key]:
        _d["g"] = "out" if _d["k"] in _out else "gen"
for _d in FIELDS["icon-motion"]:      # общие с «по картинке» словари помечены выше своим циклом
    _d.setdefault("g", "gen")


def _mk_folder(raw, under, root_out=""):
    """Папка, которую человек выбрал кнопкой: в Windows это обычное окно выбора папки.

    Значки пишет ядро, а оно понимает только свою папку вывода - поэтому туда идёт имя
    подпапки внутри вывода, а не путь с диском. Сетку пишет узел «Save 3D», и он принимает
    путь настоящий, абсолютный, и кладёт файл прямо в него. Пусто = обычная папка программы.
    None - человек прислал то, что принимать нельзя: в графе остаётся своё значение.
    """
    raw = str(raw or "").strip().strip('"').strip()
    if not raw:
        return ""
    parts = [p for p in raw.replace("\\", "/").split("/") if p]
    if under:
        if ".." in parts:
            return None
        if os.path.isabs(raw) or ":" in raw:
            # поле показало путь целиком (так человеку понятнее): если это путь внутри
            # папки вывода ядра, сводим его к имени подпапки, которое и понимает ядро
            base = os.path.normpath(str(root_out or ""))
            here = os.path.normpath(raw)
            if not base or not os.path.normcase(here).startswith(os.path.normcase(base) + os.sep):
                return None
            parts = [x for x in here[len(base):].replace("\\", "/").split("/") if x]
        return re.sub(r"[^\w\-. ]+", "-", "/".join(parts))[:80]
    if os.path.isabs(raw) and os.path.isdir(os.path.dirname(os.path.normpath(raw))):
        return os.path.normpath(raw)
    return None


def _mk_keep(graph, outputs):
    """Копия графа, в которой осталось только то, что нужно выбранным выходным узлам.

    Ядро считает все узлы, присланные в пуске, а не только те, что ведут к результату: без
    этого «сделать один стикер» означало бы посчитать ещё и PNG-кадры с WEBP. Ссылка в API-
    графе - это пара [узел, выход], и узлом считается только то, что есть среди ключей графа,
    поэтому обычное число вроде [1024, 512] за ссылку не принимается.
    """
    keep, stack = set(), [str(o) for o in outputs]
    while stack:
        nid = stack.pop()
        if nid in keep or nid not in graph:
            continue
        keep.add(nid)
        for val in ((graph[nid].get("inputs") or {}).values()):
            if (isinstance(val, list) and len(val) == 2 and isinstance(val[1], int)
                    and str(val[0]) in graph):
                stack.append(str(val[0]))
    return {k: v for k, v in graph.items() if k in keep}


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


def _mk_set_fields(key, graph, got, fixes, root_out=""):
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
        # поля с "run" читает сборка графа (длительность и размер режима «из видео» нельзя
        # записать в узел, пока не известны ролик и картинка), в узлы они не пишутся
        if k not in (got or {}) or d["t"] in ("rand", "preset") or d.get("run"):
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
        if d["t"] == "folder":
            # папку человек берёт кнопкой из окна Windows, руками её не пишет: пустое значение
            # означает «обычная папка», поэтому оно тоже записывается, а не игнорируется
            val = _mk_folder(raw, d.get("under"), root_out)
            if val == "" and "d" in d:
                val = str(d["d"])       # пустое поле = обычная папка этого режима, а не корень вывода
            if val is None:
                fixes.append(d["label"] + ": папку не принял, писал в обычную")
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


def _mk_fields_ui(key, graph, root_out="", tg=False, sub=""):
    """Те же описания для страницы: с текущим значением из графа, чтобы человек видел, что
    программа собирается отправить, а не общими словами. root_out - папка вывода ядра: она
    нужна полю «папка», чтобы кнопка открывалась в нужном месте. tg - режим стикера: настройки,
    которые стикер держит жёстко (размер, длительность, ускорение), человеку не показываем:
    поле, которое ни на что не влияет, хуже, чем его отсутствие. sub - подпапка вывода этого
    режима: пустое поле папки означает именно её, и человек должен видеть путь целиком."""
    out = []
    for d in FIELDS.get(key, ()):
        if tg and d["k"] in TG_HIDE:
            continue
        if tg and d["k"] == "mdur":
            # Telegram не берёт дольше 3 секунд: варианты «5» и «10» в этом режиме значили бы
            # «посчитать кадры, которые в файл всё равно не попадут»
            d = dict(d, opts=tuple(("auto", "Как в ролике, но не дольше 3 секунд")
                                   if str(o[0]) == "auto" else o
                                   for o in d["opts"] if str(o[0]) in ("auto", "3")),
                     hint="Telegram держит 3 секунды - лишние кадры не считаем")
        if tg and d["k"] == "mside":
            d = dict(d, label="Размер стикера",
                     hint="сторона кадра для расчёта; сам стикер Telegram сожмёт до 256 КБ")
        nid, fld = (d["w"][0] if d.get("w") else (None, None))
        cur = ((graph.get(nid) or {}).get("inputs") or {}).get(fld) if nid else None
        if isinstance(cur, list):
            cur = None
        # поля, у которого нет узла (оно рождается при сборке графа), показывается своим
        # значением по умолчанию: страница обязана показывать ровно то, что уйдёт в ядро
        if cur is None and "d" in d:
            # поля, у которого нет узла (узел рождается при сборке графа), показывается своим
            # значением по умолчанию: страница обязана показывать ровно то, что уйдёт в ядро
            cur = d["d"]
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
        if d["k"] == "side" and not tg:
            # 242 и 245 - оба TelegramStickerWebM: это сторона стикера Telegram, а не PNG-кадров
            # и не WEBP, которые сохраняются в размере расчёта. В режиме «Иконки и персонажи»
            # поле только путало: стикер там - файл рядом, и он берёт сторону из графа (512)
            continue
        opts = [] if d["t"] in ("rand", "bool", "subject", "text", "folder") else \
            [{"v": o[0], "label": o[1]} for o in d.get("opts") or ()]
        item = {"k": d["k"], "t": d["t"], "label": d["label"], "hint": d.get("hint", ""),
                "value": cur, "min": d.get("min"), "max": d.get("max"), "step": d.get("step"),
                "opts": opts, "g": d.get("g", "gen")}
        if d["t"] == "folder":
            # кнопка открывается там, где папка сейчас и лежит; "under" говорит странице,
            # что дальше этой границы выходить нельзя (значки пишет ядро)
            item["under"] = str(root_out or "") if d.get("under") else ""
            item["start"] = (os.path.dirname(str(cur)) if os.path.isabs(str(cur or ""))
                             else str(root_out or ""))
            item["def"] = str(cur or "")
            # куда файл попадёт на самом деле, если поле не трогать: значки ядро кладёт в
            # свою подпапку вывода, сетку - в подпапку режима ("3D")
            here = os.path.normpath(root_out) if root_out else ""
            mine = str(cur or "").strip()
            if d.get("under"):
                tail = mine or str(d.get("d") or "")
                item["path"] = (os.path.normpath(os.path.join(here, tail))
                                if here and tail else (tail or here))
            elif mine and os.path.isabs(mine):
                item["path"] = os.path.normpath(mine)
            else:
                item["path"] = (os.path.normpath(os.path.join(here, sub))
                                if here and sub else here)
        out.append(item)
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
# ролик с движениями для режима «повтор движений»: ядро читает его целиком, поэтому
# 200 МБ - это не «сколько человек принёс», а предел, за которым расчёт встанет
MAX_VIDEO = 200 * 1024 * 1024
VIDEO_EXT = ("mp4", "mov", "webm", "mkv", "m4v", "avi")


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


def _vhs_pack():
    """Пакет, который читает видео с движениями: закреплён там же, где для «Референсов»."""
    p = next((x for x in catalog.NODE_PACKS if x["name"] == "ComfyUI-VideoHelperSuite"), None)
    if not p:
        return None
    return {"name": p["name"], "title": "ComfyUI-VideoHelperSuite (читает видео с движениями)",
            "repo": p["repo"], "commit": p["commit"], "classes": ("VHS_LoadVideo",), "libs": ()}


def _mk_mode_view(kind, mode):
    """Что нужно конкретному режиму раздела: узлы, пакеты, файлы моделей и список настроек.

    «Повтор движений из видео» просит два узла сверх обычных (референсы и чтение видео) и пакет
    VideoHelperSuite, но НЕ просит модель «первый и последний кадр»: её ветка в этом режиме не
    считается. Сказать человеку «скачай 21 ГБ», когда эти файлы не нужны, - значит соврать.
    Файлы же режима лежат в группе «Референсы»: те же модель и энкодер, что у «Клипа».
    У 3D режимы устроены иначе: это не надстройка, а другой граф целиком - свои узлы, свои
    файлы моделей и свой список настроек, поэтому режим может сам назвать граф и файлы."""
    m = (kind.get("modes") or {}).get(mode) or {}
    packs = list(kind.get("packs") or ())
    if m.get("vhs"):
        v = _vhs_pack()
        if v:
            packs.append(v)
    return {"mode": mode, "fields": m.get("fields") or kind.get("fields") or "icon",
            "graph": m.get("graph") or kind["graph"],
            "classes": tuple(m["classes"]) if m.get("classes") and m.get("own_classes")
                       else tuple(kind["classes"]) + tuple(m.get("classes") or ()),
            "packs": tuple(packs), "own": tuple(kind.get("own") or ()),
            "models": () if m.get("no_models")
                      else (tuple(m["models"]) if m.get("models") else tuple(kind.get("models") or ())),
            "core": tuple(m.get("core") or ())}


def _mk_default_mode(kind):
    """Режим по умолчанию - первый в списке раздела: у значков это «по картинке», у 3D -
    «Чисто» (Trellis), тот единственный режим, который в разделе был раньше."""
    return next(iter(kind.get("modes") or {}), "image")


class MakerMixin:
    """Методы области «maker»: готовность режима и запуск 3D-графа."""

    def _maker_graph(self, kind, path=None):
        p = ROOT / (path or kind["graph"])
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

    async def _maker_nodes(self, classes):
        """Есть ли нужные узлы в движке: True/False, None - движок не ответил."""
        await self.core_wait()
        out = []
        for cls in classes:
            try:
                status, got = await self.comfy_json("GET", f"/object_info/{cls}", timeout=15)
                have = status == 200 and isinstance(got, dict) and cls in got
            except Exception:
                have = None
            out.append({"cls": cls, "have": have})
        return out

    def _maker_models(self, models):
        """Файлы режима на диске. Ищем по имени файла во всей папке категории: программа
        складывает свои модели в подпапку MinimaxH3, человек - куда хочет, а ComfyUI видит
        файлы рекурсивно. Ссылку берём без подпапки: на Hugging Face эти файлы лежат прямо
        в папке категории (проверено HEAD-запросами, размеры совпали с каталогом)."""
        root = self._maker_models_root()
        out = []
        for m in models:
            folder = (root / m["folder"]) if root else None
            hit = next((p for p in folder.rglob(m["file"]) if p.is_file()), None) if folder and folder.is_dir() else None
            out.append({"file": m["file"], "folder": m["folder"], "size": m["size"],
                        "url": catalog.HF.format(repo=m["repo"], path=m["folder"]) + "/" + m["file"],
                        "have": hit is not None, "path": str(hit) if hit else "",
                        "rel": _mk_rel(root, m["file"])})
        return out

    async def h_maker_state(self, req):
        """GET ?kind=td|icon&mode=image|motion: что установлено, чего не хватает и сколько это весит.

        Готовность считается для того режима, на котором человек стоит: у «повтора движений»
        свои узлы и свои файлы моделей, и светить ему отсутствующей моделью «первый и последний
        кадр», которую он не использует, - значит гонять человека качать 21 ГБ впустую."""
        key = (req.query.get("kind") or "td").strip().lower()
        kind = KINDS.get(key)
        if not kind:
            return web.json_response({"error": "Не знаю такой режим"}, status=400)
        mode = (req.query.get("mode") or "").strip().lower()
        if mode not in (kind.get("modes") or {}):
            mode = _mk_default_mode(kind)
        mv = _mk_mode_view(kind, mode)
        # чем заканчивается работа: значки или только стикер Telegram (у «3D» такого выбора нет)
        outk = (req.query.get("out") or "").strip().lower()
        if key != "icon" or outk not in ICON_OUTS:
            outk = "icons"
        graph = self._maker_graph(kind, mv["graph"])
        if graph is None:
            return web.json_response({"error": "Файл графа не найден: " + mv["graph"]}, status=404)
        if mode == "motion" and not self.model_names:
            try:
                await self.resolve_models()
            except Exception:      # список моделей не готов - режим покажет файлы как «не известно»
                pass
        nodes = await self._maker_nodes(mv["classes"])
        models = self._maker_models(mv["models"])
        # человек должен видеть, ОТКУДА берётся каждый недостающий узел: свой файл программы
        # или конкретный пакет со ссылкой, а не просто «нет»
        src = {}
        for p in mv["packs"]:
            for c in p.get("classes") or ():     # у пакета 3D списка узлов нет - был бы KeyError
                src[c] = {"title": p["title"], "url": "https://github.com/" + p["repo"]}
        own = set(mv["own"])
        nodes = [dict(n, src=src.get(n["cls"]), own=n["cls"] in own, core=n["cls"] in mv["core"]) for n in nodes]
        extra = self._mk_refs_files() if mode == "motion" else []
        ready = (bool(nodes) and all(n["have"] for n in nodes) and all(m["have"] for m in models)
                 and all(f["have"] for f in extra))
        note = kind["note"] if (kind["make"] or not ready) else (
            "Узлы этого раздела на месте. Расчёт пока выключен: его включим после первой проверки "
            "на живом кадре на вашей видеокарте - кнопка, которая обещает модель и падает "
            "на середине графа, честнее не делает.")
        modes = [{"key": k, "title": v["title"], "what": v["what"], "pros": v["pros"], "cons": v["cons"],
                  "need": v.get("need", "")} for k, v in (kind.get("modes") or {}).items()]
        _cr = self.comfy_root() or ""   # корень ядра: в его выводе живут значки, туда и ведём кнопку
        return web.json_response({
            "kind": key, "title": kind["title"], "note": note, "nodes": nodes, "models": models,
            "mode": mode, "modes": modes, "mode_files": extra,
            "out": outk,
            "outs": ([] if key != "icon" else
                     [{"key": k, "title": v["title"], "what": v["what"]} for k, v in ICON_OUTS.items()]),
            "mode_note": (kind.get("modes") or {}).get(mode, {}).get("need", ""),
            "fields": _mk_fields_ui(mv["fields"], graph,
                                    str(Path(_cr) / "ComfyUI" / "output") if _cr else "",
                                    outk == "tg", kind.get("sub") or ""),
            "gb": round(sum(m["size"] for m in mv["models"]) / 1e9, 1)
                  + round(sum(f["gb"] for f in extra), 1),
            "own": sorted(own),
            "packs": [{"name": p["name"], "title": p.get("title") or p["name"], "url": "https://github.com/" + p["repo"],
                       "classes": list(p.get("classes") or ()), "gb": round(sum(w["size"] for w in p.get("weights") or ()) / 1e9, 2)}
                      for p in mv["packs"]],
            "can_make": kind["make"], "nodes_ready": bool(nodes) and all(n["have"] for n in nodes),
            "models_ready": all(m["have"] for m in models) and all(f["have"] for f in extra),
            "unknown": any(n["have"] is None for n in nodes) or any(f["have"] is None for f in extra),
            # ядро ещё поднимается: узлы не проверяли, и «не хватает» было бы неправдой
            "booting": self.core_booting()})

    def _mk_refs_files(self):
        """Файлы, без которых «повтор движений из видео» не считается.

        Это те же файлы, что у раздела «Референсы»: та же основная модель Singularity Ref2V,
        тот же энкодер и оба VAE. Своего списка качать не просим - просили бы дважды об одном
        и том же. Если список моделей ещё не прочитан, вердаём «не известно», а не «не хватает»."""
        known = bool(self.model_names)
        lost = {m["role"] for m in (getattr(self, "missing", None) or ())}
        try:
            choice = self.choice() or {}
        except Exception:
            choice = {}
        out = []
        for role in catalog.MODE_ROLES.get("refs", ()):
            v = catalog.VARIANTS.get(role, {}).get(choice.get(role)) or {}
            out.append({"role": role, "title": catalog.ROLE_TITLES.get(role, role),
                        "file": (self.model_names or {}).get(role, ""),
                        "have": (None if not known else role not in lost),
                        "gb": round((v.get("size") or 0) / 1e9, 2)})
        return out

    async def _mk_emit(self, text, pct=None, err=False):
        await self.broadcast({"type": "mkn", "state": "error" if err else ("done" if pct == 100 else "run"),
                              "label": text, "pct": pct})

    async def h_maker_nodes(self, req):
        """POST ?kind=icon&mode=image|motion: ставит узлы режима - свои файлы программы и
        недостающие пакеты, затем перезапускает ComfyUI, потому что узлы читаются только при старте.

        Режим «повтор движений» просит сверх обычного ещё пакет чтения видео, поэтому список
        пакетов берётся по режиму: иначе кнопка на этой странице поставила бы половину узлов."""
        key = (req.query.get("kind") or "icon").strip().lower()
        kind = KINDS.get(key)
        if not kind or not (kind.get("own") or kind.get("packs")):
            return web.json_response({"error": "В этом режиме ставить узлы не нужно"}, status=400)
        mode = (req.query.get("mode") or "").strip().lower()
        if mode not in (kind.get("modes") or {}):
            mode = _mk_default_mode(kind)
        mv = _mk_mode_view(kind, mode)
        root = self.comfy_root()
        if not root:
            return web.json_response({"error": "Папка ComfyUI не найдена: укажите её в настройках"}, status=409)
        if self.jobs:
            return web.json_response({"error": "Идёт генерация: дождитесь её конца"}, status=409)
        if getattr(self, "mk_task", None) and not self.mk_task.done():
            return web.json_response({"error": "Установка узлов уже идёт"}, status=409)
        have = {n["cls"]: n["have"] for n in await self._maker_nodes(mv["classes"])}
        steps = []
        if mv["own"] and any(have.get(c) is not True for c in mv["own"]):
            steps.append(("own", None))
        for p in mv["packs"]:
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
                             + "; на значок эта ветка не влияет, но ядро её всё равно прогоняет "
                               "и кладёт свои файлы в video_alpha")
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
        jobs.finish_job (узел сохранения отдаёт путь строкой) и кладёт его в папку данных.

        У «2D анимации» два режима, и оба считаются по-настоящему. «По картинке» берёт одну
        картинку и придумывает движение по словам. «Повтор движений из видео» берёт картинку
        героя И ролик: к графу значков добавляется граф «Референсов», поэтому движение
        повторяет кадры ролика, а не додумывается. Режимы не заменяют друг друга, и второй не
        имеет права молча превращаться в первый."""
        key = (req.query.get("kind") or "td").strip().lower()
        kind = KINDS.get(key)
        if not kind or not kind["make"]:
            return web.json_response({"error": "Этот режим пока только показывает готовность"}, status=400)
        if not self.comfy_root():
            return web.json_response({"error": "Папка ComfyUI не найдена"}, status=409)
        mode = (req.query.get("mode") or "").strip().lower()
        if mode not in (kind.get("modes") or {}):
            mode = _mk_default_mode(kind)
        mv = _mk_mode_view(kind, mode)
        outk = (req.query.get("out") or "").strip().lower()
        if key != "icon" or outk not in ICON_OUTS:
            outk = "icons"
        bodies = await self._maker_bodies(req)
        fname, data = bodies.get("file") or ("", b"")
        vname, vdat = bodies.get("ref") or ("", b"")
        from_video = key == "icon" and mode == "video"
        if from_video:
            # картинка героя этому режиму не нужна вовсе: герой берётся из кадров ролика
            if not vdat:
                return web.json_response({"error": "Выберите ролик, из которого берём героя"}, status=400)
        elif not data:
            return web.json_response({"error": "пустой файл"}, status=400)
        if len(data) > MAX_PIC:
            return web.json_response({"error": "картинка больше %d МБ" % (MAX_PIC // 1024 // 1024)}, status=413)
        lost_nodes = [n["cls"] for n in await self._maker_nodes(mv["classes"]) if n["have"] is False]
        if lost_nodes:
            return web.json_response({"error": "В ComfyUI нет узлов: " + ", ".join(lost_nodes)
                                      + ". Ставится пакет " + ", ".join(p["name"] for p in mv["packs"])
                                      + " - его нужно положить в custom_nodes."}, status=409)
        lost = [m["file"] for m in self._maker_models(mv["models"]) if not m["have"]]
        if lost:
            return web.json_response({"error": "Не хватает файлов моделей (" + str(kind_gb(mv["models"]))
                                      + " ГБ): " + ", ".join(lost)
                                      + ". Они скачиваются кнопками в «Настройках» → «Модели»."}, status=409)
        graph = self._maker_graph(kind, mv["graph"])
        # сначала настройки страницы, потом подгонка файлов: если человек попросил ускорение,
        # а файла ускорения нет, подгонка имеет право передумать и сказать об этом вслух
        try:
            got = json.loads(req.query.get("s") or "{}")
        except ValueError:
            got = {}
        fixes = []
        sub = ""
        if key == "icon" and mode == "image" and not from_video \
                and not str((got or {}).get("subject") if isinstance(got, dict) else "").strip():
            # без описания нечего оживлять: программа не знает ни кто герой, ни что он делает,
            # а в графе на этом месте лежит нейтральная заготовка - считать её вслепую нельзя
            return web.json_response({"error": "Опишите в окне «Сценарий», кто в кадре и что делает "
                                               "- без этого нечего оживлять."}, status=400)
        if from_video:
            # зелёная ветка: пока не вырезана генерация, поля режима писались бы в узлы,
            # которые в пуск не идут вовсе
            graph, err, sub = await self._mk_video_graph(graph, outk, vname, vdat)
            if err is not None:
                return err
        if key == "icon" and mode == "motion":
            # поля этого режима пишут уже в склеенный граф: узел номера варианта рождается при
            # добавлении графа «Референсов», до этого писать в него некуда
            graph, err, sub = await self._mk_motion_graph(graph, got if isinstance(got, dict) else {},
                                                          fname, data, *(bodies.get("ref") or ("", b"")),
                                                          tg=(outk == "tg"))
            if err is not None:
                return err
        if isinstance(got, dict):
            _cr = self.comfy_root() or ""
            _mk_set_fields(mv["fields"], graph, got, fixes,
                           str(Path(_cr) / "ComfyUI" / "output") if _cr else "")
        # подгонка под файлы на диске касается генерации; в режиме «из видео» её в графе нет
        if not from_video:
            fixes += self._mk_fit_graph(kind, graph)
        if fixes:
            _applog("раздел «" + kind["title"] + "»: граф подогнан под файлы на диске - " + "; ".join(fixes))
        img = _one(graph, "LoadImage")
        if not img and not from_video:
            return web.json_response({"error": "В графе нет ноды картинки"}, status=500)
        if not (key == "icon" and mode in ("motion", "video")):
            # в режимах с роликом картинка и ролик ушли в ядро при сборке графа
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
            # где программа её не искала. Поэтому путь передаём настоящий, абсолютный. Свою
            # папку человек берёт кнопкой из окна Windows - если она есть, пишем её; копия файла
            # всё равно ляжет в папку раздела, откуда её показывает окно просмотра.
            mine = _mk_folder(str((got or {}).get("outfolder") or ""), None) if isinstance(got, dict) else ""
            graph[save]["inputs"]["folder"] = mine or str(Path(self.comfy_root()) / "ComfyUI" / "output" / kind["sub"])
            # без этого узел считает сетку и НЕ пишет файл: в графе, пришедшем с чужой машины,
            # переключатель автосохранения был выключен (он для кнопки «сохранить» в ComfyUI),
            # и работа выглядела как успех без всякого результата
            graph[save]["inputs"]["autosave"] = True
            graph[save]["inputs"]["filename_prefix"] = "kadr-" + re.sub(r"[^\w\-]+", "-", str(req.query.get("name") or "model"))[:32]
        if key == "icon" and outk == "tg" and not from_video:
            # стикер Telegram: из графа вырезаем PNG-кадры, WEBP и mp4. Ядро считает ВСЁ, что
            # ему прислали, а не только путь к результату, - иначе «один стикер» стоил бы
            # человеку ровно столько же, сколько вся анимация. Длительность держим 3 секунды:
            # дольше Telegram не берёт, а кадры сверх этого считались бы зря.
            graph = _mk_keep(graph, TG_KEEP)
            if "105:111" in graph:
                graph["105:111"]["inputs"]["value"] = TG_SECONDS
            fixes.append("стикер Telegram: считаем только WebM (512 px, до 256 КБ, до 3 секунд)")
        what = ("3D-модель из картинки (Trellis 2)" if key == "td"
                else "Стикер Telegram" if outk == "tg"
                else "Живой значок: движение из видео" if mode == "motion"
                else "Живой значок из ролика" if mode == "video" else "Живой значок из картинки")
        meta = {"mode": "td" if key == "td" else "video", "seed": 0,
                "prompt": (what + ("" if not fixes else " · " + "; ".join(fixes)))[:220], "len": 0,
                "q": "", "res": "", "sub": sub}
        if key == "td":
            # формат нужен только сетке: значок в Библиотеке не должен получать ярлык GLB
            meta["td"] = {"format": fmt}
        return await self.queue(graph, customwf.stage_map(graph), meta)

    def _mk_probe(self, raw, name):
        """Ширина, высота и длина файла: ffmpeg читает заголовки сам, ffprobe программе не нужен.
        Режиму «повтор движений» нужны обе: размер значка берут из картинки героя, а длительность -
        из ролика. Нули и None - файл не открылся: вызывающий честно об этом скажет."""
        ff = self._ffmpeg()
        if not ff:
            return 0, 0, None
        ext = re.sub(r"[^\w]", "", Path(name or "").suffix.lower())[:5]
        tmp = Path(tempfile.gettempdir()) / ("kadr_probe_%s.%s" % (uuid.uuid4().hex[:8], ext or "bin"))
        w = h = 0
        dur = None
        try:
            tmp.write_bytes(raw)
            w, h = ffrun.probe_size(ff, tmp)
            dur = ffrun.probe_duration(ff, tmp)
        except OSError:
            pass
        finally:
            try:
                tmp.unlink(missing_ok=True)
            except OSError:
                pass
        return w, h, dur

    async def _mk_upload(self, raw, name, content_type):
        """Кладёт файл в папку input ядра и отдаёт имя, под которым его видят узлы. Имя своё и
        неповторимое: узел чтения видео список подпапок не обходит, а одно и то же имя два
        соседних расчёта путало бы."""
        stem = re.sub(r"[^\w\-]", "-", Path(name or "file").stem)[:24] or "file"
        ext = re.sub(r"[^\w]", "", Path(name or "").suffix.lower())[:5]
        fd = FormData()
        fd.add_field("image", raw, filename="kadr-%s-%s.%s" % (stem, uuid.uuid4().hex[:6], ext or "bin"),
                     content_type=content_type)
        fd.add_field("type", "input")
        fd.add_field("overwrite", "true")
        status, res = await self.comfy_json("POST", "/upload/image", data=fd)
        if status != 200 or not isinstance(res, dict):
            return ""
        return res.get("name") or ""

    async def _mk_video_graph(self, graph, outk, vname, vdat):
        """Значок из ролика: (граф, ошибка, подпись режима).

        Здесь не генерируется ничего: из графа остаётся зелёная ветка - вырезание персонажа из
        загруженного ролика (LoadVideo -> GetVideoComponents -> RMBG + MatAnyone2 -> LoopCleanup)
        и её же выходные узлы. Генерацию мы вырезаем целиком: ядро считает всё, что прислали, и
        человек ждал бы модель впустую.

        Имена файлов в авторском графе литеральные («video_alpha/frame»), поэтому для них
        заводим ту же цепочку «папка + хвост», что у синей ветки: поле «папка» пишет одно
        значение, а кадры, WEBP и стикер расходятся по своим подпапкам.
        """
        ext = re.sub(r"[^\w]", "", Path(vname or "").suffix.lower())
        if ext not in VIDEO_EXT:
            return None, web.json_response({"error": "Нужен ролик: mp4, mov, webm или mkv"}, status=400)
        if len(vdat) > MAX_VIDEO:
            return None, web.json_response({"error": "ролик больше %d МБ" % (MAX_VIDEO // 1024 // 1024)}, status=413)
        src = _one(graph, "LoadVideo")
        if not src:
            return None, web.json_response({"error": "В графе значков нет ноды чтения видео"}, status=500)
        name = await self._mk_upload(vdat, vname or "geroy.mp4", "video/mp4")
        if not name:
            return None, web.json_response({"error": "Не удалось передать ролик в ComfyUI"}, status=400)
        g = _mk_keep(graph, VID_OUT.get(outk) or VID_OUT["icons"])
        g[src]["inputs"]["file"] = name
        g[VID_BASE] = {"class_type": "PrimitiveString", "inputs": {"value": VID_DEFAULT_FOLDER}}
        for i, (nid, tail) in enumerate(VID_TAIL):
            if nid not in g:
                continue
            g["vk-tail%d" % i] = {"class_type": "StringConcatenate",
                                  "inputs": {"string_a": [VID_BASE, 0], "string_b": tail, "delimiter": ""}}
            g[nid]["inputs"]["filename_prefix"] = ["vk-tail%d" % i, 0]
        w, h, dur = self._mk_probe(vdat, vname)
        _applog("раздел «2D анимация»: значок из ролика - ролик %.2f с, %d×%d, узлов в пуске %d (генерации нет)"
                % (dur or 0, w, h, len(g)))
        return g, None, "значок из ролика · %.0f с · %d×%d · без генерации" % (dur or 0, w, h)

    async def _mk_motion_graph(self, graph, got, pic_name, pic, vid_name, vid, tg=False):
        """Сборка графа для «повтор движений из видео»: (граф, ошибка, подпись режима).

        Каждая ошибка названа словами - молча подставить режим «по картинке» вместо ролика
        значок не имеет права: человек ждёт движение из своего видео и получит чужое.
        """
        ext = re.sub(r"[^\w]", "", Path(vid_name or "").suffix.lower())
        if ext not in VIDEO_EXT:
            return None, web.json_response({"error": "Нужен ролик с движениями: mp4, mov, webm или mkv"}, status=400)
        if len(vid) > MAX_VIDEO:
            return None, web.json_response({"error": "ролик больше %d МБ" % (MAX_VIDEO // 1024 // 1024)}, status=413)
        lost = [f["title"] for f in self._mk_refs_files() if f["have"] is False]
        if lost:
            return None, web.json_response({"error": "Режиму «повтор движений из видео» нужны файлы раздела "
                                                      "«Референсы» - те же, что у «Клипа»: " + ", ".join(lost)
                                                      + ". Скачиваются в «Настройках» → «Модели»."}, status=409)
        if not self.model_names:
            await self.resolve_models()
        pw, ph, _ = self._mk_probe(pic, pic_name)
        if not pw:
            return None, web.json_response({"error": "Картинку героя не прочитать: сохраните её PNG или JPG"}, status=400)
        _, _, dur = self._mk_probe(vid, vid_name)
        want = str(got.get("mdur") or "auto")
        try:
            seconds = float(want) if want not in ("auto", "") else (dur or 3.0)
        except ValueError:
            seconds = dur or 3.0
        seconds = min(10.0, max(3.0, seconds))
        if tg and seconds > TG_SECONDS:
            # Telegram держит 3 секунды: считать дольше означало бы гонять кадры, которые
            # всё равно не попадут в стикер (записывающий узел обрывает ролик на трёх)
            seconds = TG_SECONDS
        keep = 0
        if dur:
            # ролик короче того, что считает модель: лишние кадры выбрасываем, иначе значок
            # доигрывает движение, которого в ролике не было
            vid_frames = wf.frames(min(dur, seconds))
            keep = vid_frames if vid_frames < wf.frames(seconds) else 0
        big = max(pw, ph)
        side = str(got.get("mside") or "pic")
        lim = big if side in ("pic", "") else min(big, _mk_int(side, 512))
        scale = min(1.0, (lim or big) / big)
        width, height = _even32(pw * scale), _even32(ph * scale)
        pic_id = await self._mk_upload(pic, pic_name or "geroy.png", "image/png")
        vid_id = await self._mk_upload(vid, vid_name or "dvizhenie.mp4", "video/mp4")
        if not pic_id or not vid_id:
            return None, web.json_response({"error": "Не удалось передать файлы в ComfyUI"}, status=400)
        img = _one(graph, "LoadImage")
        g = wf.icons_motion_graph(graph, self.model_names,
                                  wf.icons_motion_prompt(str(got.get("subject") or "")),
                                  width, height, seconds, random.randrange(2 ** 50), vid_id, keep)
        if img in g:
            g[img]["inputs"]["image"] = pic_id
        sub = ("движение из видео · %.0f с · %d×%d" % (seconds, width, height)
               + ("" if not keep else " · обрезано по ролику"))
        _applog("раздел «2D анимация»: режим «повтор движений» - ролик %.2f с, значок %d×%d, %d кадров"
                % (dur or 0, width, height, keep or wf.frames(seconds)))
        return g, None, sub

    @staticmethod
    async def _maker_bodies(req):
        """Файлы из формы: {имя поля: (имя файла, байты)}. У значков их два - картинка героя и
        ролик с движениями; раньше читался только первый, и второй молча терялся. Голые байты
        (страница старше) считаются картинкой."""
        out = {}
        if req.content_type == "multipart/form-data":
            async for part in await req.multipart():
                if part.name in ("file", "ref"):
                    out[part.name] = (part.filename or "", await part.read())
            return out
        return {"file": ("", await req.read())}

    @staticmethod
    async def _maker_body(req):
        """Тело запроса байтами: файл из формы или голые байты, как в остальных разделах."""
        if req.content_type == "multipart/form-data":
            async for part in await req.multipart():
                if part.name == "file":
                    return await part.read()
            return b""
        return await req.read()


def _mk_int(v, default):
    try:
        return int(float(str(v).replace(",", ".")))
    except (TypeError, ValueError):
        return default


def _even32(v):
    """Сторона, кратная 32: ядро округляет кадр до 32 и падает на некруглом размере."""
    return max(32, int(round(max(64, v) / 32.0)) * 32)


def kind_gb(kind):
    """Сколько это весит в гигабайтах: подходит и режим (kind), и просто список файлов."""
    models = kind["models"] if isinstance(kind, dict) else kind
    return round(sum(m["size"] for m in models) / 1e9, 1)
