"""ComfyUI API graphs for Minimax H3 Workspace modes.

Each builder returns (graph, stages): the API-format prompt and a map
node_id -> UI stage name, so progress can be shown in plain words.
The graphs mirror the user's workflows in the project root.
"""

import copy
import math
import re

FPS = 24

# Model files come in as `m`: role -> name as ComfyUI lists it (see catalog.py).

ASPECTS = {"16:9": (16, 9), "9:16": (9, 16), "1:1": (1, 1), "4:3": (4, 3), "3:4": (3, 4), "21:9": (21, 9)}
# sizes of the original workflow's table (16:9 base, multiples of 32); the four old ids are kept for saved settings
QUALITY = {"0.2": 608 * 352, "0.3": 736 * 416, "480p": 864 * 480, "0.5": 960 * 544, "0.6": 1056 * 608, "0.7": 1152 * 640,
           "0.8": 1216 * 672, "720p": 1280 * 736, "HD+": 1376 * 768, "1.2": 1504 * 832, "1.5": 1664 * 928,
           "1.8": 1824 * 1024, "1080p": 1920 * 1088}


def r32(v):
    return max(32, round(v / 32) * 32)


def resolution(aspect, quality, form=None):
    """Size from the format + quality, or the user's own width/height (rounded to a multiple of 32)."""
    if form and str(form.get("width", "")).isdigit() and str(form.get("height", "")).isdigit():
        cw, ch = int(form["width"]), int(form["height"])
        if cw >= 64 and ch >= 64:
            return min(2048, r32(cw)), min(2048, r32(ch))
    w, h = ASPECTS[aspect]
    px = QUALITY[quality]
    return r32(math.sqrt(px * w / h)), r32(math.sqrt(px * h / w))


def frames(seconds):
    # same formula as the workflow's ComfyMathExpression: 24 fps, length = 17k + 5
    f = max(5, round(seconds * FPS))
    return f + (5 - f % 17) % 17


def video_graph(m, prompt, width, height, seconds, seed, first=None, last=None, extra_loras=(), fast=None):
    """MINIMAXH3_FASTvideo_I2V: text / first frame / first + last frame."""
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {
            "unet_name": m["fast_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "MiniMaxH3SigmaShift", "inputs": {
            "model": ["1", 0], "shift_video": 10, "shift_audio": 3}},
        "3": {"class_type": "ModelAttentionBackend", "inputs": {
            "model": ["2", 0], "attention": "comfy kitchen attention"}},
        "4": {"class_type": "BlockSparseAttention", "inputs": {
            "model": ["3", 0], "selection": "vsa", "selection.keep_percent": 10.0,
            "start_percent": 0.2, "end_percent": 1.0, "dense_blocks": "",
            "min_tokens": 12288, "extra_tokens": 256,
            "sink_conditioning": "exact_kv_and_rows", "verbose": False}},
        "5": {"class_type": "CLIPLoader", "inputs": {
            "clip_name": m["text_encoder"], "type": "minimax", "device": "default"}},
        "6": {"class_type": "VAELoader", "inputs": {"vae_name": m["video_vae"]}},
        "7": {"class_type": "VAELoader", "inputs": {"vae_name": m["audio_vae"]}},
        "8": {"class_type": "MiniMaxH3ImageToVideo", "inputs": {
            "clip": ["5", 0], "vae": ["6", 0], "prompt": prompt,
            "width": width, "height": height, "length": frames(seconds)}},
        "9": {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}},
        "10": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "res_multistep"}},
        "11": {"class_type": "BasicScheduler", "inputs": {
            "model": ["4", 0], "scheduler": "simple", "steps": 8, "denoise": 1.0}},
        "12": {"class_type": "BasicGuider", "inputs": {"model": ["4", 0], "conditioning": ["8", 0]}},
        "13": {"class_type": "SamplerCustomAdvanced", "inputs": {
            "noise": ["9", 0], "guider": ["12", 0], "sampler": ["10", 0],
            "sigmas": ["11", 0], "latent_image": ["8", 1]}},
        "14": {"class_type": "VAEDecode", "inputs": {"samples": ["13", 0], "vae": ["6", 0]}},
        "15": {"class_type": "VAEDecodeAudio", "inputs": {"samples": ["13", 0], "vae": ["7", 0]}},
        "16": {"class_type": "CreateVideo", "inputs": {
            "images": ["14", 0], "audio": ["15", 0], "fps": float(FPS),
            "bit_depth": "auto", "color_space": "sRGB", "codec": "none"}},
        "17": {"class_type": "SaveVideo", "inputs": {
            "video": ["16", 0], "filename_prefix": "H3Workspace/video",
            "format": "auto", "format.codec": "auto"}},
    }
    for slot, (load_id, scale_id, image) in {
        "first_frame": ("20", "21", first), "last_frame": ("22", "23", last)}.items():
        if not image:
            continue
        g[load_id] = {"class_type": "LoadImage", "inputs": {"image": image}}
        g[scale_id] = {"class_type": "ImageScale", "inputs": {
            "image": [load_id, 0], "upscale_method": "lanczos",
            "width": width, "height": height, "crop": "center"}}
        g["8"]["inputs"][slot] = [scale_id, 0]
    loras = ([(fast, 1.0)] if fast else []) + list(extra_loras)  # Turbo-SLA first, then the user's own LoRAs
    if loras:
        g["2"]["inputs"]["model"] = _lora_chain(g, ["1", 0], loras)
    if fast:  # "fast draft": Turbo-SLA 4 steps, flow shifts 6 / 3; block-sparse attention is switched OFF (it left square
        # mosaic artifacts on busy scenes: debris, explosions), dense attention is cleaner and still about 1.3x faster
        g["2"]["inputs"].update(shift_video=6, shift_audio=3)
        g["11"]["inputs"]["model"] = ["3", 0]
        g["12"]["inputs"]["model"] = ["3", 0]
        g.pop("4", None)
        g["11"]["inputs"]["steps"] = 4

    stages = {n: "load" for n in ("1", "2", "3", "4", "5", "6", "7")}
    stages.update({n: "encode" for n in ("8", "20", "21", "22", "23")})
    stages.update({"13": "sample", "14": "decode", "15": "decode", "16": "save", "17": "save"})
    return g, stages


def scene_prompt(prompt, images, own, frame=None, base=10, auds=()):
    """Numbers in the interface are PLACES: <Picture 1..5> are the common places, and a scene's own media
    are numbered by decades - scene 1 gets 10..18, scene 2 gets 20..28 - so the same number always means
    the same scene, in the agent's text as well as here. A place without a picture keeps its number, so
    deleting one never moves the others. <Audio 1> is the sound of the whole film; a scene's own audio are
    <Audio 10..12>, <Audio 20..22> and so on, and they are applied where the text names them.
    The node takes the pictures without gaps, so every number in the text is moved onto the place its
    picture really takes. The frame of a continued video rides in front of all of them and has no
    number of its own."""
    empty = object()
    filled_common = sum(1 for x in images if x)
    filled_own = sum(1 for x in own if x)
    total = min(9, filled_common + filled_own + (1 if frame else 0))

    def place(seq, idx, before):
        """the number this picture gets in the node's list"""
        return (1 if frame else 0) + before + sum(1 for x in seq[:idx] if x) + 1

    def rep(m):
        k = int(m.group(1))
        if k < 10:
            i = k - 1
            if i >= len(images) or not images[i]:
                return m.group(0)                     # an empty place: the text is left alone
            n = place(images, i, 0)
        elif base <= k < base + 10:   # номер из десятка этой сцены; чужой десят оставляем как написано
            j = k - base
            if j >= len(own) or not own[j]:
                return m.group(0)
            n = place(own, j, filled_common)
        else:
            return m.group(0)   # a number from another scene's decade is left as written
        return m.group(0) if n > total else f"<Picture {n}>"

    # <Frame> is how the agent may point at the last frame of the video being continued: that frame is
    # the first picture in the node's list. The marker is put in AFTER the places have been recounted,
    # so that its own number is not shifted a second time. Without a frame the marker would be a lie,
    # so it turns into plain words instead of a wrong number.
    def rep_a(m):
        """<Audio 1> is the film's track and never moves. A scene's own audio are numbered in its
        decade and counted densely here, the same way the node receives them."""
        k = int(m.group(1))
        if k < base or k >= base + 10:
            return m.group(0)
        j = k - base
        if j >= len(auds) or not auds[j]:
            return m.group(0)
        return f"<Audio {sum(1 for x in auds[:j] if x) + 1}>"

    out = re.sub(r"<\s*Picture\s*(\d+)\s*>", rep, prompt or "")
    out = re.sub(r"<\s*Audio\s*(\d+)\s*>", rep_a, out)
    return re.sub(r"<\s*Frame\s*>", "<Picture 1>" if frame else "the previous shot", out)


def scene_gaps(prompt, images, own, base=10, auds=(), track=False):
    """Номера из текста сцены, под которые не едет ни одного файла: пустое место, чужой
    десяток или <Audio 1> без фонового трека. Движок читает такой номер в описании, не
    находит под ним картинки и рисует своё - так в сценах заводятся разные герои.
    Возвращает список найденных меток (без повторов), чтобы предупредить человека."""
    images, own, auds = list(images or []), list(own or []), list(auds or [])
    miss = []
    for m in re.finditer(r"<\s*(Picture|Audio)\s*(\d+)\s*>", prompt or ""):
        kind, k = m.group(1), int(m.group(2))
        if kind == "Picture":
            if 0 < k < 10:
                ok = bool(images[k - 1]) if k - 1 < len(images) else False
            elif base <= k < base + 10:
                ok = bool(own[k - base]) if k - base < len(own) else False
            else:
                ok = False
        elif k == 1:
            ok = bool(track)
        elif base <= k < base + 10:
            ok = bool(auds[k - base]) if k - base < len(auds) else False
        else:
            ok = False
        tag = f"<{kind} {k}>"
        if not ok and tag not in miss:
            miss.append(tag)
    return miss


def _refs(g, cond_node, images, videos=(), audios=(), base=100, vsize=None, abase=None, atrim=None):
    """LoadImage / VHS_LoadVideo (24 fps) / LoadAudio nodes wired into MiniMaxH3ReferenceToVideo.
    atrim - seconds to cut the reference audio down to: a whole song does not fit the audio VAE
    (encoding dies on the huge tensor), while the reference only needs its beginning."""
    inputs = g[cond_node]["inputs"]
    for i, name in enumerate([x for x in images[:9] if x]):
        nid = str(base + i)
        g[nid] = {"class_type": "LoadImage", "inputs": {"image": name}}
        inputs[f"ref_images.ref_image_{i}"] = [nid, 0]
    for i, name in enumerate(videos[:3]):
        nid = str(base + 10 + i)
        g[nid] = {"class_type": "VHS_LoadVideo", "inputs": {
            "video": name, "force_rate": 24, "custom_width": vsize[0] if vsize else 0, "custom_height": vsize[1] if vsize else 0,
            "frame_load_cap": 600, "skip_first_frames": 0, "select_every_nth": 1, "format": "None"}}
        # 600 frames at 24 fps: the reference video may now be as long as the 25 seconds the person
        # trims it to; 360 used to cut every clip down to 15 seconds silently
        inputs[f"ref_videos.ref_video_{i}"] = [nid, 0]
    for i, name in enumerate(audios[:3]):
        nid = str((abase if abase is not None else base + 20) + i)   # per-scene audio must not land on the next scene's nodes
        g[nid] = {"class_type": "LoadAudio", "inputs": {"audio": name}}
        src = [nid, 0]
        if atrim:
            tid = str(9000 + int(nid) + i)   # a quiet range: trim nodes never meet the loaders' ids
            g[tid] = {"class_type": "TrimAudioDuration", "inputs": {"audio": src, "start_index": 0.0, "duration": float(atrim)}}
            src = [tid, 0]
        inputs[f"ref_audios.ref_audio_{i}"] = src
    return [str(base + i) for i in range(len([x for x in images[:9] if x]))] \
        + [str(base + 10 + i) for i in range(len(videos[:3]))] \
        + [str(base + 20 + i) for i in range(len(audios[:3]))]


def _lora_chain(g, start, loras, base=60):
    """Stack LoraLoaderModelOnly nodes; returns the last model output."""
    prev = start
    for i, (name, strength) in enumerate(loras):
        nid = str(base + i)
        g[nid] = {"class_type": "LoraLoaderModelOnly", "inputs": {"model": prev, "lora_name": name, "strength_model": strength}}
        prev = [nid, 0]
    return prev


def _guide_frames(g, cond_node, vae, first=None, last=None, base=130):
    """Привязка картинок к кадрам будущего ролика нодой MiniMaxH3AddGuide (есть в ComfyUI).

    Ноду ставят после режима, который даёт conditioning и AV-латент одной нодой (у референсов
    это MiniMaxH3ReferenceToVideo: выход 0 - conditioning, выход 1 - латент). Первая привязка
    берёт conditioning у той ноды, вторая - у первой, поэтому кадры не спорят друг с другом.
    frame_idx 0 - первый кадр ролика, -1 - последний: отрицательные считают от конца.
    Картинки грузятся на нодах base и base+1, ноды привязки стоят на base+2 и base+3; номера
    взяты ВЫШЕ загрузок референсов (100+), чтобы «повторить настройки» возвращало референсы
    в прежнем порядке. Без картинок граф не меняется ни на одну ноду.
    Возвращает (conditioning для сэмплера, список новых нод).
    """
    cond, added = [cond_node, 0], []
    # картинка передаётся тем же способом, что в video_graph: (номер ноды-загрузки, её выход, имя файла)
    for k, (frame_idx, (load_id, out, image)) in enumerate(
            ((0, (str(base), "0", first)), (-1, (str(base + 1), "0", last)))):
        if not image:
            continue
        g[load_id] = {"class_type": "LoadImage", "inputs": {"image": image}}
        nid = str(base + 2 + k)
        g[nid] = {"class_type": "MiniMaxH3AddGuide", "inputs": {
            "positive": cond, "vae": vae, "latent": [cond_node, 1],
            "image": [load_id, int(out)], "frame_idx": frame_idx}}
        cond = [nid, 0]
        added += [load_id, nid]
    return cond, added


def ref_graph(m, prompt, width, height, seconds, seed, images, videos, audios, steps=6,
              ref_size="max", extra_loras=(), pika=None, first=None, last=None):
    """MinimaxH3_Ref to Video (ULTRA SPEED Singularity 4-step), single pass.

    The original samples with T8's Dual Clock node (shift video 12 / audio 4, beta);
    here the same shifts go through ComfyUI's built-in MiniMaxH3SigmaShift + beta scheduler.

    `first` и `last` - картинки первого и последнего кадра будущего ролика: они ставятся
    рядом с референсами (см. _guide_frames) и не обязательны.
    """
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["lipsync_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "ModelAttentionBackend", "inputs": {"model": ["1", 0], "attention": "comfy kitchen attention"}},
        "4": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["text_encoder"], "type": "minimax", "device": "default"}},
        "5": {"class_type": "VAELoader", "inputs": {"vae_name": m["video_vae"]}},
        "6": {"class_type": "VAELoader", "inputs": {"vae_name": m["audio_vae"]}},
        "8": {"class_type": "MiniMaxH3ReferenceToVideo", "inputs": {
            "clip": ["4", 0], "vae": ["5", 0], "audio_vae": ["6", 0], "prompt": prompt,
            "width": width, "height": height, "length": frames(seconds), "ref_image_size": ref_size}},
    }
    if pika:  # Pika H3 Flex Turbo (8 steps, HD): its own LoRA instead of the 4-step one; no sigma shift, scheduler "simple"
        mref = _lora_chain(g, ["2", 0], list(extra_loras) + [(pika, 1.0)])
        steps, scheduler = max(6, steps), "simple"
    else:
        model = _lora_chain(g, ["2", 0], list(extra_loras) + [(m["ref2v_turbo_lora"], 0.7)])
        g["9"] = {"class_type": "MiniMaxH3SigmaShift", "inputs": {"model": model, "shift_video": 12.0, "shift_audio": 4.0}}
        mref, scheduler = ["9", 0], "beta"
    g.update({
        "10": {"class_type": "BasicScheduler", "inputs": {"model": mref, "scheduler": scheduler, "steps": steps, "denoise": 1.0}},
        "11": {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}},
        "12": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
        "13": {"class_type": "BasicGuider", "inputs": {"model": mref, "conditioning": ["8", 0]}},
        "14": {"class_type": "SamplerCustomAdvanced", "inputs": {
            "noise": ["11", 0], "guider": ["13", 0], "sampler": ["12", 0], "sigmas": ["10", 0], "latent_image": ["8", 1]}},
        "15": {"class_type": "VAEDecode", "inputs": {"samples": ["14", 1], "vae": ["5", 0]}},
        "16": {"class_type": "VAEDecodeAudio", "inputs": {"samples": ["14", 1], "vae": ["6", 0]}},
        "17": {"class_type": "CreateVideo", "inputs": {
            "images": ["15", 0], "audio": ["16", 0], "fps": float(FPS), "bit_depth": "auto", "color_space": "sRGB", "codec": "none"}},
        "18": {"class_type": "SaveVideo", "inputs": {
            "video": ["17", 0], "filename_prefix": "H3Workspace/refs", "format": "auto", "format.codec": "auto"}},
    })
    loaders = _refs(g, "8", images, videos, audios)
    # кадры начала и конца ставятся ПОВЕРХ референсов: картинка привязывается к первому (0)
    # и к последнему (-1) кадру, а в сэмплер идёт conditioning последней привязки
    cond, guides = _guide_frames(g, "8", ["5", 0], first=first, last=last)
    if guides:
        g["13"]["inputs"]["conditioning"] = cond
    stages = {n: "load" for n in ["1", "2", "4", "5", "6"] + [k for k in g if k.isdigit() and 60 <= int(k) < 70]}
    stages.update({n: "encode" for n in ["8"] + loaders + guides})
    stages.update({"14": "sample", "15": "decode", "16": "decode", "17": "save", "18": "save"})
    return g, stages


def icons_motion_prompt(extra=""):
    """Текст для «повтор движений из видео»: герой берётся с картинки, из ролика - только движение.

    Узел референсов понимает этот текст буквально: <Video 1> - эталон движения, а не то, что
    надо показать. Своё уточнение (extra) человек дописывает на странице, оно необязательно."""
    extra = (extra or "").strip()
    return ("For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced. "
            "<Video 1> is used only as a motion reference.\n\n"
            "integrated_multimodal_description: [Shot 1] Game character animation. The character from <Picture 1> (same face, body, hair, "
            "clothes, colours and art style) performs exactly the body movements, poses, turns, jumps and strikes of the figure in <Video 1>, "
            "with the same timing and in the same direction. Only the motion is taken from <Video 1>: never show the figure of <Video 1>, "
            "its body, face, clothes, colours or background. The background stays the flat solid colour of <Picture 1>, no floor, no shadows. "
            "The camera is completely static, the whole body stays inside the frame. Only one character."
            + (" " + extra if extra else "")
            + "\n\noverall_soundscape: N/A\n\nnon_diegetic_music: N/A")


def icons_motion_graph(base, m, prompt, width, height, seconds, seed, video, keep=0):
    """Режим «повтор движений из видео» внутри графа значков.

    Граф значков (app/graphs3d/icons.json) умеет придумывать движение только из картинки: узла
    референсов в нём нет вовсе, поэтому он не перестраивается, а дополняется готовым графом
    «Референсов» (ref_graph):

    - картинка героя - та же, что уже прошла в графе значков шаги фона и размера (узел 163),
      поэтому загрузка картинки из ref_graph убирается, а ссылки на неё ведут на 163;
    - всё, что в графе значков читало видеовыход генерации (["105:91", 0]), начинает читать
      видеовыход референсов ("mo:17"): вырезание фона, зацикливание и все файлы значков
      (mp4, webp, прозрачный webm) остаются общими для обоих режимов;
    - узлы референсов получают префикс "mo:", иначе их номера столкнулись бы с номерами
      графа значков (там свои узлы 100+).

    keep - сколько кадров оставить: ролик короче того, что умеет модель, а выдуманный остаток
    движения выбрасывается нодой ImageFromBatch, иначе значок доигрывает лишнее.
    """
    g = copy.deepcopy(base)
    rg, _ = ref_graph(m, prompt, width, height, seconds, seed, ["-"], [video], [], steps=6, ref_size="match")
    rg.pop("18", None)     # SaveVideo: значок сохраняет сам граф значков, второй файл тому же человеку не нужен
    rg.pop("100", None)    # своей картинки нет: герой приходит из шагов картинки графа значков
    if "110" in rg:        # ролик с движениями: тот же размер, что у героя, и ровно нужное число кадров
        rg["110"]["inputs"].update(custom_width=int(width), custom_height=int(height), frame_load_cap=frames(seconds))
    for n in rg.values():
        for key, v in list(n["inputs"].items()):
            if isinstance(v, list) and len(v) == 2 and isinstance(v[0], str):
                n["inputs"][key] = ["163", 0] if v[0] == "100" else ["mo:" + v[0], v[1]]
    for n in g.values():
        for key, v in list(n["inputs"].items()):
            if v == ["105:91", 0]:
                n["inputs"][key] = ["mo:17", 0]
    g.update({"mo:" + k: n for k, n in rg.items()})
    if keep and "mo:17" in g:
        g["mo:trim"] = {"class_type": "ImageFromBatch",
                        "inputs": {"image": g["mo:17"]["inputs"]["images"], "batch_index": 0, "length": int(keep)}}
        g["mo:17"]["inputs"]["images"] = ["mo:trim", 0]
    return g


# MiniMax_H3_Direct-ai-Actor: one pass, 10 steps with the author's own sigma list
ACTOR_SIGMAS = "1, .9882, .973, .9524, .9231, .878, .8, .6316, .4737, .1579, 0"


def actor_graph(m, prompt, width, height, seconds, seed, images, audios, realism=None, extra_loras=()):
    """Acting scenes: first frame + a voice sample, new speech written in the prompt (<d>...</d>).

    Same Singularity Ref2V model as the references mode, but with sol-attn sparse attention,
    sigma shift 12.2 / 3, er_sde and the turbo LoRA at full strength, as in the original workflow.
    `realism` is the (file, strength) of the people-realism LoRA when it is on.
    """
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["lipsync_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "ModelAttentionBackend", "inputs": {"model": ["1", 0], "attention": "comfy kitchen attention"}},
        "3": {"class_type": "BlockSparseAttention", "inputs": {
            "model": ["2", 0], "selection": "sol-attn", "selection.tau": 1.3, "start_percent": 0.2, "end_percent": 1.0,
            "dense_blocks": "", "min_tokens": 12288, "extra_tokens": 256, "sink_conditioning": "exact_kv_and_rows",
            "verbose": False}},
        "4": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["text_encoder"], "type": "minimax", "device": "default"}},
        "5": {"class_type": "VAELoader", "inputs": {"vae_name": m["video_vae"]}},
        "6": {"class_type": "VAELoader", "inputs": {"vae_name": m["audio_vae"]}},
        "7": {"class_type": "MiniMaxH3SigmaShift", "inputs": {"model": ["3", 0], "shift_video": 12.2, "shift_audio": 3.0}},
        "8": {"class_type": "MiniMaxH3ReferenceToVideo", "inputs": {
            "clip": ["4", 0], "vae": ["5", 0], "audio_vae": ["6", 0], "prompt": prompt,
            "width": width, "height": height, "length": frames(seconds), "ref_image_size": "match"}},
    }
    loras = [(m["ref2v_turbo_lora"], 1.0)] + ([realism] if realism else []) + list(extra_loras)
    model = _lora_chain(g, ["7", 0], loras)
    g.update({
        "10": {"class_type": "ManualSigmas", "inputs": {"sigmas": ACTOR_SIGMAS}},
        "11": {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}},
        "12": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "er_sde"}},
        "13": {"class_type": "BasicGuider", "inputs": {"model": model, "conditioning": ["8", 0]}},
        "14": {"class_type": "SamplerCustomAdvanced", "inputs": {
            "noise": ["11", 0], "guider": ["13", 0], "sampler": ["12", 0], "sigmas": ["10", 0], "latent_image": ["8", 1]}},
        "15": {"class_type": "VAEDecode", "inputs": {"samples": ["14", 1], "vae": ["5", 0]}},
        "16": {"class_type": "VAEDecodeAudio", "inputs": {"samples": ["14", 1], "vae": ["6", 0]}},
        "17": {"class_type": "CreateVideo", "inputs": {
            "images": ["15", 0], "audio": ["16", 0], "fps": float(FPS), "bit_depth": "auto", "color_space": "sRGB", "codec": "none"}},
        "18": {"class_type": "SaveVideo", "inputs": {
            "video": ["17", 0], "filename_prefix": "H3Workspace/actor", "format": "auto", "format.codec": "auto"}},
    })
    loaders = _refs(g, "8", images, (), audios)
    stages = {n: "load" for n in ["1", "2", "3", "4", "5", "6", "7"] + [k for k in g if k.isdigit() and 60 <= int(k) < 70]}
    stages.update({n: "encode" for n in ["8"] + loaders})
    stages.update({"14": "sample", "15": "decode", "16": "decode", "17": "save", "18": "save"})
    return g, stages


def swap_prompt(whos, extra="", cuts=None, structured=True):
    """Prompt of the character swap preset. `whos`: who to replace with <Picture 1>, <Picture 2>... (one phrase each, in the
    user's words; a single string is accepted too). `extra`: optional addition. `cuts`: seconds where shot 2, 3... start (when
    several people are swapped in one pass: one person per shot). Tags follow the order the files are connected.
    `structured`: MiniMax's official three-field prompt (alignment line, [Shot N] timeline, soundscape, music), as References use."""
    whos = [whos] if isinstance(whos, str) else list(whos)
    tail = (" Retain the identity, attire, and style of the "
            + ("character from <Picture 1>." if len(whos) == 1 else "replacement characters from their pictures.")
            + " Simultaneously, preserve the camera angle, background, lighting, objects, and all other figures from the original video."
            " Ensure each replacement character aligns with the original figure in terms of position, scale, pose, and movement."
            + (" Only this one character is added: do not add any other figures, copies or people from the picture, and keep the background of <Video 1>."
               if len(whos) == 1 else " Do not add any other figures, copies or people, and keep the background of <Video 1>.")
            + " Do not display the reference images or their backgrounds.")
    names = [(w or "").strip() or ("the main person" if len(whos) == 1 else f"person {i + 1}") for i, w in enumerate(whos)]
    if not structured:
        t = " ".join(f"Replace {'only ' if len(whos) == 1 else ''}{w} in <Video 1> with the character from <Picture {i + 1}>."
                     for i, w in enumerate(names)) + tail
        return t + (" " + extra.strip() if extra and extra.strip() else "")
    pics = " ".join(f"<Picture {i + 1}> (from [Shot {i + 1}]) is fully referenced." for i in range(len(names)))
    head = (f"For the target video, at 0.00 seconds into the target video, {pics} <Video 1> is the video to edit: its motion, camera, "
            "timing, setting and sound are kept. The faces and identities of the replaced people must match the reference pictures exactly.")
    shots = []
    for i, w in enumerate(names):
        if i == 0:
            lead = "[Shot 1] Live-action, "
        else:
            t0 = (cuts[i - 1] if cuts and len(cuts) >= i else None)
            lead = (f"[Shot {i + 1}] At {int(t0 // 60):02d}:{t0 % 60:06.3f}, the camera cuts to the next shot of <Video 1>. " if t0 is not None
                    else f"[Shot {i + 1}] After the cut in <Video 1>, ")
        verb = "Replace" if lead.endswith(". ") else "replace"
        shots.append(lead + f"{verb} {'only ' if len(names) == 1 else ''}{w} in <Video 1> with the character from <Picture {i + 1}>.")
    body = " ".join(shots) + tail + (" " + extra.strip() if extra and extra.strip() else "")
    return f"{head}\n\nintegrated_multimodal_description: {body}\n\noverall_soundscape: N/A\n\nnon_diegetic_music: N/A"


def swap_graph(m, prompt, width, height, seconds, seed, images, video, extra_loras=(), pika=None, audio="original", small_ref=False):
    """Character swap preset (fallback group of Smart Bobo's «MiniMax H3 Character Swap» workflow):
    Ref2V model + swap LoRA 1.0 + turbo LoRA, sol-attn, sigma shift 12.2 / 3, er_sde, 10 manual sigmas.
    With `pika` (file name): the Pika H3 Flex Turbo LoRA instead of the turbo one, 8 steps, scheduler simple (as in References).
    `audio`: "original" - the sound of the video is put into the result; "lock" - the same, and Audio Lock makes the mouths follow
    that exact sound (lip sync); "model" - the sound the model invents (for videos that have no sound)."""
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["lipsync_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "ModelAttentionBackend", "inputs": {"model": ["1", 0], "attention": "comfy kitchen attention"}},
        "4": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["text_encoder"], "type": "minimax", "device": "default"}},
        "5": {"class_type": "VAELoader", "inputs": {"vae_name": m["video_vae"]}},
        "6": {"class_type": "VAELoader", "inputs": {"vae_name": m["audio_vae"]}},
        "8": {"class_type": "MiniMaxH3ReferenceToVideo", "inputs": {
            "clip": ["4", 0], "vae": ["5", 0], "audio_vae": ["6", 0], "prompt": prompt,
            "width": width, "height": height, "length": frames(seconds), "ref_image_size": "match"}},
    }
    if pika:
        model = _lora_chain(g, ["2", 0], [(m["swap_lora"], 1.0), (pika, 1.0)] + list(extra_loras))
        g.update({
            "10": {"class_type": "BasicScheduler", "inputs": {"model": model, "scheduler": "simple", "steps": 8, "denoise": 1.0}},
            "12": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
        })
    else:
        g["3"] = {"class_type": "BlockSparseAttention", "inputs": {
            "model": ["2", 0], "selection": "sol-attn", "selection.tau": 1.3, "start_percent": 0.2, "end_percent": 1.0,
            "dense_blocks": "", "min_tokens": 12288, "extra_tokens": 256, "sink_conditioning": "exact_kv_and_rows",
            "verbose": False}}
        g["7"] = {"class_type": "MiniMaxH3SigmaShift", "inputs": {"model": ["3", 0], "shift_video": 12.2, "shift_audio": 3.0}}
        model = _lora_chain(g, ["7", 0], [(m["swap_lora"], 1.0), (m["ref2v_turbo_lora"], 1.0)] + list(extra_loras))
        g.update({
            "10": {"class_type": "ManualSigmas", "inputs": {"sigmas": ACTOR_SIGMAS}},
            "12": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "er_sde"}},
        })
    latent, snd = ["8", 1], ["110", 2]
    if audio == "lock":   # exact sound of the video encoded into the latent: video is denoised while listening to it
        g["9"] = {"class_type": "MiniMaxH3NativeAudioLock", "inputs": {
            "model": ["1", 0], "av_latent": ["8", 1], "audio_vae": ["6", 0], "audio": ["110", 2]}}
        g["10"]["inputs"]["model"] = ["9", 0]
        latent, snd = ["9", 1], ["9", 2]
    g.update({
        "11": {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}},
        "13": {"class_type": "BasicGuider", "inputs": {"model": model, "conditioning": ["8", 0]}},
        "14": {"class_type": "SamplerCustomAdvanced", "inputs": {
            "noise": ["11", 0], "guider": ["13", 0], "sampler": ["12", 0], "sigmas": ["10", 0], "latent_image": latent}},
        "15": {"class_type": "VAEDecode", "inputs": {"samples": ["14", 1], "vae": ["5", 0]}},
        "17": {"class_type": "CreateVideo", "inputs": {
            "images": ["15", 0], "audio": snd, "fps": float(FPS), "bit_depth": "auto", "color_space": "sRGB", "codec": "none"}},
        "18": {"class_type": "SaveVideo", "inputs": {
            "video": ["17", 0], "filename_prefix": "H3Workspace/swap", "format": "auto", "format.codec": "auto"}},
    })
    images = [images] if isinstance(images, str) else list(images)
    if audio == "model":   # a video without sound: the result gets the sound the model invents
        g["16"] = {"class_type": "VAEDecodeAudio", "inputs": {"samples": ["14", 1], "vae": ["6", 0]}}
        g["17"]["inputs"]["audio"] = ["16", 0]
    loaders = _refs(g, "8", images[:2], [video], (), vsize=(width, height) if small_ref else None)   # node 110 = the video loader; its sound goes into the result
    stages = {n: "load" for n in ["1", "2", "3", "4", "5", "6", "7"] if n in g}
    stages.update({k: "load" for k in g if k.isdigit() and 60 <= int(k) < 70})
    stages.update({n: "encode" for n in ["8"] + loaders})
    stages.update({"14": "sample", "15": "decode", "17": "save", "18": "save"})
    return g, stages


def swap_shots_graph(m, shots, width, height, seed, images, video, extra="", pika=None, extra_loras=(), audio="original", small_ref=False):
    """Character swap over several shots (plans) of one video. The LoRA is made for one continuous shot, so every shot
    is swapped on its own and the pieces are joined again.

    shots: [{"s": start sec, "e": end sec, "pic": picture index or -1 (keep the original shot), "who": words}].
    VHS_LoadVideo takes just that part of the video (skip_first_frames / frame_load_cap, 24 fps), so no cutting is needed."""
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["lipsync_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "ModelAttentionBackend", "inputs": {"model": ["1", 0], "attention": "comfy kitchen attention"}},
        "4": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["text_encoder"], "type": "minimax", "device": "default"}},
        "5": {"class_type": "VAELoader", "inputs": {"vae_name": m["video_vae"]}},
        "6": {"class_type": "VAELoader", "inputs": {"vae_name": m["audio_vae"]}},
    }
    if pika:
        model = _lora_chain(g, ["2", 0], [(m["swap_lora"], 1.0), (pika, 1.0)] + list(extra_loras))
        g["10"] = {"class_type": "BasicScheduler", "inputs": {"model": model, "scheduler": "simple", "steps": 8, "denoise": 1.0}}
        g["12"] = {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}}
    else:
        g["3"] = {"class_type": "BlockSparseAttention", "inputs": {
            "model": ["2", 0], "selection": "sol-attn", "selection.tau": 1.3, "start_percent": 0.2, "end_percent": 1.0,
            "dense_blocks": "", "min_tokens": 12288, "extra_tokens": 256, "sink_conditioning": "exact_kv_and_rows",
            "verbose": False}}
        g["7"] = {"class_type": "MiniMaxH3SigmaShift", "inputs": {"model": ["3", 0], "shift_video": 12.2, "shift_audio": 3.0}}
        model = _lora_chain(g, ["7", 0], [(m["swap_lora"], 1.0), (m["ref2v_turbo_lora"], 1.0)] + list(extra_loras))
        g["10"] = {"class_type": "ManualSigmas", "inputs": {"sigmas": ACTOR_SIGMAS}}
        g["12"] = {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "er_sde"}}
    stages = {n: "load" for n in ["1", "2", "3", "4", "5", "6", "7"] if n in g}
    stages.update({k: "load" for k in g if k.isdigit() and 60 <= int(k) < 70})
    pieces = {}
    for k, sh in enumerate(shots):
        n = max(5, int(round((sh["e"] - sh["s"]) * 24)))
        skip = int(round(sh["s"] * 24))
        sec = min(15.0, max(2.0, (sh["e"] - sh["s"])))
        vid = f"V{k}"
        g[vid] = {"class_type": "VHS_LoadVideo", "inputs": {
            "video": video, "force_rate": 24, "custom_width": width if small_ref else 0, "custom_height": height if small_ref else 0,
            "frame_load_cap": min(360, n),
            "skip_first_frames": skip, "select_every_nth": 1, "format": "None"}}
        stages[vid] = "encode"
        if sh.get("pic", -1) < 0 or sh["pic"] >= len(images):   # this shot stays as it is, with its own sound
            g[f"C{k}"] = {"class_type": "CreateVideo", "inputs": {
                "images": [vid, 0], "audio": [vid, 2], "fps": float(FPS), "bit_depth": "auto", "color_space": "sRGB", "codec": "none"}}
            stages[f"C{k}"] = "decode"
            pieces[k] = [f"C{k}", 0]
            continue
        prompt = swap_prompt(sh.get("who") or "", extra)
        pic = f"I{k}"
        g[pic] = {"class_type": "LoadImage", "inputs": {"image": images[sh["pic"]]}}
        ref = f"R{k}"
        g[ref] = {"class_type": "MiniMaxH3ReferenceToVideo", "inputs": {
            "clip": ["4", 0], "vae": ["5", 0], "audio_vae": ["6", 0], "prompt": prompt, "width": width, "height": height,
            "length": frames(sec), "ref_image_size": "match", "ref_images.ref_image_0": [pic, 0], "ref_videos.ref_video_0": [vid, 0]}}
        latent, sigmas, snd = [ref, 1], ["10", 0], [vid, 2]
        if audio == "lock":   # this shot's own sound is locked in: the mouths follow it, and the right person speaks the right lines
            lock_audio = [vid, 2]
            a_end = sh.get("a_end")
            if a_end is not None and sh["s"] < a_end < sh["e"] - 0.1:
                # the sound leads the picture (the next person starts to speak while this one is still on the screen):
                # only the part up to a_end drives this person's mouth, the rest is silence; the real sound stays in the video
                g[f"X{k}"] = {"class_type": "TrimAudioDuration", "inputs": {"audio": [vid, 2], "start_index": 0.0, "duration": round(a_end - sh["s"], 3)}}
                g[f"Y{k}"] = {"class_type": "EmptyAudio", "inputs": {"duration": round(sh["e"] - a_end, 3), "sample_rate": 44100, "channels": 2}}
                g[f"W{k}"] = {"class_type": "AudioConcat", "inputs": {"audio1": [f"X{k}", 0], "audio2": [f"Y{k}", 0], "direction": "after"}}
                lock_audio = [f"W{k}", 0]
                stages.update({f"X{k}": "encode", f"Y{k}": "encode", f"W{k}": "encode"})
            g[f"K{k}"] = {"class_type": "MiniMaxH3NativeAudioLock", "inputs": {
                "model": ["1", 0], "av_latent": [ref, 1], "audio_vae": ["6", 0], "audio": lock_audio}}
            sch = dict(g["10"]["inputs"]); sch["model"] = [f"K{k}", 0]
            g[f"H{k}"] = {"class_type": g["10"]["class_type"], "inputs": sch}
            latent, sigmas = [f"K{k}", 1], [f"H{k}", 0]   # the video keeps the real sound of the shot (snd stays the original)
            stages[f"K{k}"] = "encode"
        g[f"G{k}"] = {"class_type": "BasicGuider", "inputs": {"model": model, "conditioning": [ref, 0]}}
        g[f"N{k}"] = {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}}
        g[f"S{k}"] = {"class_type": "SamplerCustomAdvanced", "inputs": {
            "noise": [f"N{k}", 0], "guider": [f"G{k}", 0], "sampler": ["12", 0], "sigmas": sigmas, "latent_image": latent}}
        g[f"D{k}"] = {"class_type": "VAEDecode", "inputs": {"samples": [f"S{k}", 1], "vae": ["5", 0]}}
        g[f"T{k}"] = {"class_type": "ImageFromBatch", "inputs": {"image": [f"D{k}", 0], "batch_index": 0, "length": n}}
        g[f"A{k}"] = {"class_type": "VAEDecodeAudio", "inputs": {"samples": [f"S{k}", 1], "vae": ["6", 0]}}
        g[f"C{k}"] = {"class_type": "CreateVideo", "inputs": {
            "images": [f"T{k}", 0], "audio": snd, "fps": float(FPS), "bit_depth": "auto", "color_space": "sRGB", "codec": "none"}}
        del g[f"A{k}"]   # the sound of the original video is kept, the one the model invents is not used
        stages.update({pic: "encode", ref: "encode", f"S{k}": "sample", f"D{k}": "decode", f"T{k}": "decode", f"C{k}": "decode"})
        pieces[k] = [f"C{k}", 0]
    if len(pieces) == 1:
        last = pieces[0]
    else:
        g["J"] = {"class_type": "ConcatenateVideo", "inputs": {**{f"videos.video{k}": v for k, v in pieces.items()}, "codec": "auto"}}
        stages["J"] = "decode"
        last = ["J", 0]
    g["Z"] = {"class_type": "SaveVideo", "inputs": {"video": last, "filename_prefix": "H3Workspace/swap",
                                                    "format": "auto", "format.codec": "auto"}}
    stages["Z"] = "save"
    return g, stages


# ---------- long video: scenes continue each other (Music-Video / Long-Shot workflow) ----------

def grain_graph(name, strength, seed):
    """Film-like grain on one clip: KJNodes' per-pixel noise (it differs from frame to frame). strength 0..1; the sound stays."""
    # Plain per-pixel colour noise looked like flicker. Film grain is a single-colour (brightness) noise with grains of 2-3 pixels:
    # noise is made at half size on mid-grey, taken from one channel, enlarged back and laid over the picture with «soft light».
    g = {"L": {"class_type": "LoadVideo", "inputs": {"file": name}},
         "N": {"class_type": "GetVideoComponents", "inputs": {"video": ["L", 0]}},
         "H": {"class_type": "ImageScaleBy", "inputs": {"image": ["N", 0], "upscale_method": "area", "scale_by": 0.5}},
         "Z": {"class_type": "ImageBlend", "inputs": {"image1": ["H", 0], "image2": ["H", 0], "blend_factor": 1.0, "blend_mode": "difference"}},   # black, same size and frame count
         "I": {"class_type": "ImageInvert", "inputs": {"image": ["Z", 0]}},
         "G": {"class_type": "ImageBlend", "inputs": {"image1": ["Z", 0], "image2": ["I", 0], "blend_factor": 0.5, "blend_mode": "normal"}},     # mid-grey
         "R": {"class_type": "ImageNoiseAugmentation", "inputs": {"image": ["G", 0], "noise_aug_strength": 0.3, "seed": seed}},
         "M": {"class_type": "ImageToMask", "inputs": {"image": ["R", 0], "channel": "red"}},
         "K": {"class_type": "MaskToImage", "inputs": {"mask": ["M", 0]}},
         "B": {"class_type": "ImageScaleBy", "inputs": {"image": ["K", 0], "upscale_method": "bilinear", "scale_by": 2.0}},
         "F": {"class_type": "ImageBlend", "inputs": {"image1": ["N", 0], "image2": ["B", 0], "blend_factor": round(min(1.0, strength * 2), 3), "blend_mode": "soft_light"}},   # measured: 30% (factor 0.3) gave only about 5 of 255 levels, too weak
         "W": {"class_type": "CreateVideo", "inputs": {"images": ["F", 0], "fps": ["N", 2], "audio": ["N", 1]}},
         "S": {"class_type": "SaveVideo", "inputs": {"video": ["W", 0], "filename_prefix": "H3Workspace/grain", "format": "auto", "codec": "auto"}}}
    return g, {k: "encode" for k in "LNHZIGRMKBF"} | {"W": "decode", "S": "save"}


def _fit_soundtrack(g, stages, names, cuts, timing, starts=None):
    """One soundtrack for the whole montage, built clip by clip: the sound of each clip is cut or padded with silence to the exact
    length of ITS picture, so the small differences (a few hundredths of a second per clip) do not add up over many clips.
    `timing[i]` = (picture seconds, sound seconds or None). Returns the audio output to give to ConcatenateVideo or None."""
    if not timing or any(t is None for t in timing) or all(t[1] is None for t in timing):
        return None
    out = None
    for i, (vdur, adur) in enumerate(timing):
        start = float(starts[i]) if starts and i < len(starts) and starts[i] else 0.0
        want = round(min(vdur - start, cuts[i]) if cuts and i < len(cuts) and cuts[i] else vdur - start, 3)
        if adur is None:   # a clip without sound: silence of its length
            piece = [f"Q{i}", 0]
            g[f"Q{i}"] = {"class_type": "EmptyAudio", "inputs": {"duration": want, "sample_rate": 48000, "channels": 2}}
        else:
            g[f"A{i}"] = {"class_type": "LoadAudio", "inputs": {"audio": names[i]}}
            piece = [f"A{i}", 0]
            if adur > want:
                g[f"R{i}"] = {"class_type": "TrimAudioDuration", "inputs": {"audio": piece, "start_index": start, "duration": want}}
                piece = [f"R{i}", 0]
            elif want - adur > 0.002:
                g[f"E{i}"] = {"class_type": "EmptyAudio", "inputs": {"duration": round(want - adur, 3), "sample_rate": 48000, "channels": 2}}
                g[f"P{i}"] = {"class_type": "AudioConcat", "inputs": {"audio1": piece, "audio2": [f"E{i}", 0], "direction": "after"}}
                piece = [f"P{i}", 0]
        if out is None:
            out = piece
        else:
            g[f"J{i}"] = {"class_type": "AudioConcat", "inputs": {"audio1": out, "audio2": piece, "direction": "after"}}
            out = [f"J{i}", 0]
    return out


def montage_graph(names, sizes, cuts=None, timing=None, starts=None):
    """Join clips end to end with ComfyUI's own nodes (no ffmpeg). Clips of another size than the first one are scaled to it
    first: the join node refuses clips of different sizes. `sizes`: (width, height) per clip or None when unknown."""
    g, ins, stages = {}, {}, {}
    first = next((s for s in sizes[:1] if s), None)
    for i, name in enumerate(names):
        g[f"L{i}"] = {"class_type": "LoadVideo", "inputs": {"file": name}}
        stages[f"L{i}"] = "encode"
        src = [f"L{i}", 0]
        start = float(starts[i]) if starts and i < len(starts) and starts[i] else 0.0
        if cuts and i < len(cuts) and cuts[i]:   # a piece of the clip is used: from `start`, `cuts[i]` seconds long
            g[f"T{i}"] = {"class_type": "Video Slice", "inputs": {"video": src, "start_time": start, "duration": float(cuts[i]), "strict_duration": False}}
            stages[f"T{i}"] = "encode"
            src = [f"T{i}", 0]
        if first and sizes[i] and tuple(sizes[i]) != tuple(first):
            g[f"G{i}"] = {"class_type": "GetVideoComponents", "inputs": {"video": src}}
            g[f"Z{i}"] = {"class_type": "ImageScale", "inputs": {"image": [f"G{i}", 0], "upscale_method": "lanczos",
                                                                 "width": first[0], "height": first[1], "crop": "center"}}
            g[f"V{i}"] = {"class_type": "CreateVideo", "inputs": {"images": [f"Z{i}", 0], "fps": [f"G{i}", 2], "audio": [f"G{i}", 1]}}
            stages.update({f"G{i}": "encode", f"Z{i}": "encode", f"V{i}": "decode"})
            src = [f"V{i}", 0]
        ins[f"videos.video{i}"] = src
    g["C"] = {"class_type": "ConcatenateVideo", "inputs": {**ins, "codec": "auto"}}
    sound = _fit_soundtrack(g, stages, names, cuts, timing, starts)
    if sound:
        g["C"]["inputs"]["complete_audio"] = sound
        stages.update({k: "decode" for k in g if k[:1] in "AEJPQR" and k[1:].isdigit()})
    g["S"] = {"class_type": "SaveVideo", "inputs": {"video": ["C", 0], "filename_prefix": "H3Workspace/montage",
                                                    "format": "auto", "codec": "auto"}}
    stages.update({"C": "decode", "S": "save"})
    return g, stages


LONG_MAX_SCENE = 15      # seconds per scene (the model is trained for about 5-15 s)
LONG_MAX_SCENE_LONG = 25  # seconds: the same scene when its long mode is switched on
LONG_OVERLAP = 1.0       # seconds of the previous scene that the next one continues from


def _snap(f):
    f = int(round(f))
    return f + (5 - f % 17) % 17


def _tokens(f):
    return round((f - 5) / 17 * 5 + 2)


def long_plan(scene_seconds, overlap=LONG_OVERLAP, cont_first=False, fresh=()):
    """Frame arithmetic of the original workflow: per scene (frames to generate, overlap frames, frames kept so far).
    `cont_first`: the first scene continues an existing video, so it is planned like a later scene.
    `fresh[i]`: scene i is a NEW SHOT: it does not continue the previous scene (no overlap, no saved tail), it starts from the
    reference pictures like scene 1, so the quality of a long video does not wear off from scene to scene."""
    plan, acc = [], 0
    for i, sec in enumerate(scene_seconds):
            # the ceiling of a single scene is decided where the scene is accepted (its long
        # mode allows 25 s); here only the absolute cap applies - otherwise a 20 s scene
        # silently came out as 15 s, and the film was shorter than the person ordered
        seg = frames(min(LONG_MAX_SCENE_LONG, max(1, sec)))
        if i > 0 and i < len(fresh) and fresh[i]:
            plan.append({"total": seg, "ov": 0, "acc_before": acc, "acc": acc + seg})
            acc += seg
        elif i == 0 and not cont_first:
            plan.append({"total": seg, "ov": 0, "acc_before": 0, "acc": seg})
            acc = seg
        else:
            total = _snap(seg + _snap(max(5, round(overlap * FPS))))
            ov = _snap(total - seg)
            plan.append({"total": total, "ov": ov, "acc_before": acc, "acc": acc - ov + total})
            acc = acc - ov + total
    return plan


def _with_preview(g, model, preview):
    """KJNodes' Model Preview Override: an ANIMATED live preview (a few frames of the video latent per step), like in the
    ComfyUI workflow. Without it ComfyUI shows only the first frame. `preview` is None when that node is not installed."""
    if not preview:
        return model
    g["14"] = {"class_type": "ModelPreviewOverrideKJ", "inputs": {
        "model": model, "max_resolution": 512, "jpeg_quality": 75, "suppress_default_preview": False,
        "preview_frames": 12, "preview_fps": 8, "tiny_vae": preview.get("tiny_vae", "none")}}
    return ["14", 0]


def _long_base(m, pika, extra_loras, draft=False, preview=None):
    """Model chain shared by the long-video graphs: Singularity Ref2V + memory savers + Pika (or the quality route).

    Здесь же то, что весь фильм и одна сцена всегда брали одинаковым: живой предпросмотр
    (`_with_preview`) и ноды 9/10 - выбор сэмплера и расписание шагов. Возвращает (граф,
    модель): `sched`, `sampler_name` и `steps` наружу больше не нужны, они уже вшиты в 9/10."""
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["lipsync_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "ModelAttentionBackend", "inputs": {"model": ["1", 0], "attention": "comfy kitchen attention"}},
        "3": {"class_type": "MiniMaxChunkFeedForward", "inputs": {"model": ["2", 0], "chunks": 2, "seq_threshold": 4096}},
        "4": {"class_type": "MiniMaxLowVRAMAttention", "inputs": {"model": ["3", 0], "head_chunks": 4}},
        "5": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["text_encoder"], "type": "minimax", "device": "default"}},
        "6": {"class_type": "VAELoader", "inputs": {"vae_name": m["video_vae"]}},
        "7": {"class_type": "VAELoader", "inputs": {"vae_name": m["audio_vae"]}},
    }
    steps = 8
    if pika:
        model = _lora_chain(g, ["4", 0], list(extra_loras) + [(pika, 1.0)])
        sched, sampler_name = "simple", "euler"
        if draft:   # a quick draft: `pika` is the DMAD 4-step LoRA here (lcm sampler, shifts as in the editor it comes from)
            g["8"] = {"class_type": "MiniMaxH3SigmaShift", "inputs": {"model": model, "shift_video": 12.0, "shift_audio": 2.0}}
            model, sampler_name, steps = ["8", 0], "lcm", 4
    else:  # quality route without a speed LoRA, as in the original (er_sde, beta, 12 steps)
        model = _lora_chain(g, ["4", 0], list(extra_loras)) if extra_loras else ["4", 0]
        g["8"] = {"class_type": "MiniMaxH3SigmaShift", "inputs": {"model": model, "shift_video": 12.0, "shift_audio": 4.0}}
        model, sched, sampler_name, steps = ["8", 0], "beta", "er_sde", 12
    model = _with_preview(g, model, preview)
    g["9"] = {"class_type": "KSamplerSelect", "inputs": {"sampler_name": sampler_name}}
    g["10"] = {"class_type": "BasicScheduler", "inputs": {"model": model, "scheduler": sched, "steps": steps, "denoise": 1.0}}
    return g, model


def _audio_tokens(frames):
    return round(frames * 5 / 3)   # the audio latent of H3 has 40 steps per second, a video frame is 1/24 s


FADE_DB = (-4, -9, -18, -40)   # 4 steps of 50 ms: the sound dies away (or swells up) around a join of two scenes, no click or jump
FADE_STEP = 0.05

# Своё аудио и звук, который сочинила модель, могут играть в готовом ролике вместе: музыка
# человека остаётся фоном, но приглушённой, а звук модели идёт своей громкостью, чтобы речь
# была слышна. -10 дБ - примерно втрое тише: фоном играет, но голоса не перекрывает. Это значение
# по умолчанию: в студии уровень задаёт ползунок, и он же приходит в графы как `bed_db`.
MUSIC_BG_DB = -10
BED_DB_MIN, BED_DB_MAX = -30, 6   # границы ползунка «Уровень музыки», децибелы: server.py сверяет с ними то, что пришло из формы
MIX_TRIM_DB = -3   # общая подтяжки готового звука сцены: сложение голоса с музыкой может дать пик
                   # выше единицы. Держим одной величиной: и в смеси (голос + музыка), и в проигрыше,
                   # где звука модели нет вовсе, - иначе трек в непоющей сцене играл бы на 3 дБ громче,
                   # чем тот же трек под голосом.


def _audio_fade(add, audio, dur, head=False, tail=False):
    """The same sound with a short fade-in at the start and/or a fade-out at the end (core nodes only: volume steps of 50 ms)."""
    n = len(FADE_DB)
    edge = n * FADE_STEP
    if dur < 2 * edge + 0.1 or not (head or tail):
        return audio
    t0 = edge if head else 0.0
    t1 = dur - (edge if tail else 0.0)
    parts = []
    if head:
        for j in range(n):
            piece = add("TrimAudioDuration", audio=audio, start_index=round(j * FADE_STEP, 3), duration=FADE_STEP)
            parts.append([add("AudioAdjustVolume", audio=[piece, 0], volume=FADE_DB[n - 1 - j]), 0])
    parts.append([add("TrimAudioDuration", audio=audio, start_index=round(t0, 3), duration=round(t1 - t0, 3)), 0])
    if tail:
        for j in range(n):
            piece = add("TrimAudioDuration", audio=audio, start_index=round(t1 + j * FADE_STEP, 3), duration=FADE_STEP)
            parts.append([add("AudioAdjustVolume", audio=[piece, 0], volume=FADE_DB[j]), 0])
    out = parts[0]
    for nxt in parts[1:]:
        out = [add("AudioConcat", audio1=out, audio2=nxt, direction="after"), 0]
    return out


def _audio_continue(add, old_audio, new_audio, ov, total):
    """The audio latent of a scene starts with the end of the previous scene's audio (kept as it is) and continues with new sound:
    the same trick as for the picture. Returns the audio latent for the sampler."""
    a_ov, a_tot = _audio_tokens(ov), _audio_tokens(total)
    cut = add("LatentCut", samples=old_audio, dim="y", index=-a_ov, amount=a_ov)
    cat = add("LatentConcat", samples1=[cut, 0], samples2=new_audio, dim="y")
    cut2 = add("LatentCut", samples=[cat, 0], dim="y", index=0, amount=a_tot)
    keep = add("SolidMask", value=0.0, width=a_ov, height=2)
    ones = add("SolidMask", value=1.0, width=a_tot, height=2)
    mask = add("MaskComposite", destination=[ones, 0], source=[keep, 0], x=0, y=0, operation="multiply")
    return [add("SetLatentNoiseMask", samples=[cut2, 0], mask=[mask, 0]), 0]

def _loop_track(add, src, have, need):
    """The background track is often shorter than the film: repeat it instead of letting the sound
    die halfway. `src` is an AUDIO output, `have` its usable seconds, `need` what the film lasts."""
    if not have or have <= 0.4 or need <= have + 0.2:
        return None
    copies = min(60, -(-int(need * 1000) // int(have * 1000) or 1))
    acc = [add("TrimAudioDuration", audio=src, start_index=0.0, duration=round(have, 3)), 0]
    for _ in range(copies - 1):
        again = [add("TrimAudioDuration", audio=src, start_index=0.0, duration=round(have, 3)), 0]
        acc = [add("AudioConcat", audio1=acc, audio2=again, direction="after"), 0]
    return acc


# Границы куска аудио. TrimAudioDuration сам обрезает конец по длине файла, но падает, когда
# старт не меньше конца (comfy_extras/nodes_audio.py, execute: start_frame >= end_frame ->
# «TrimAudioDuration: Start time must be less than end time and be within the audio length.»).
# Значит в графе не должно быть куска, у которого старт вышел за конец трека: либо настоящий
# цикл из копий, либо - честно - никакого куска.


def _mmss(sec):
    s = max(0, int(round(float(sec or 0))))
    return f"{s // 60}:{s % 60:02d}"


def _audio_piece(add, src, at, dur, src_len=0.0, loop=False, notes=None, what="кусок аудио", clamp=False):
    """(источник, старт, длительность), которые TrimAudioDuration точно примет.

    `src_len` - известная длина аудио в секундах; 0 - длина не известна, и тогда границы
    остаются ровно как раньше (резать нечем). `loop` - человек включил «пустой фон по
    кругу»: если старт ушёл за конец файла, кусок берётся из склейки копий (`_loop_track`
    из существующих нод TrimAudioDuration + AudioConcat), а старт считается по остатку от
    длины - это и есть обещанный цикл, рот и фон продолжают идти по музыке.
    `clamp` - так ведут себя ФОНОВЫЕ куски: повтора человек не просил, а тишина вместо
    музыки - не выход, поэтому кусок сдвигается к концу трека и играет то, что есть
    (длительность не меняется, конец узел обрежет сам). Прижатие голоса так не делают:
    подставить голос с другой отметки означало бы двигать рот не по тем словам - там
    возвращаем None, и вызывающий делает без прижатия.
    Ни цикл, ни сдвиг не помогли (длины нет) - None и честная строка в `notes`.
    Старт внутри трека, а хвост за него выходит - не ошибка: узел сам обрежет конец по длине
    файла (nodes_audio.py), поэтому число не трогаем, а правду пишем в `notes`. Когда границы
    и так влезали, значения возвращаются ровно как пришли - граф остаётся байт в байт.
    """
    neg = False   # старт правили (ушёл в минус) - тогда возвращаем исправленное число
    try:
        a, d = float(at or 0.0), float(dur or 0.0)
        ln = float(src_len or 0.0)
    except (TypeError, ValueError):
        return src, at, dur
    if a < 0:
        # отрицательный старт узел понимает как «отсчёт от конца трека» - этого человек не просил
        if notes is not None:
            notes.append(f"{what}: начало ушло в минус - берём с начала трека")
        a, neg = 0.0, True
    if ln <= 0.0 or (a + d <= ln and d > 0.0):
        return src, (a if neg else at), dur
    if d <= 0.0:
        if notes is not None:
            notes.append(f"{what}: длительность куска нулевая - куска не берём")
        return None
    if a >= ln:
        # вот настоящая причина ошибки ComfyUI: старт равен концу трека или вышел за него
        if loop and ln > 0.4:
            looped = _loop_track(add, src, ln, a + d)
            if looped is not None:
                if notes is not None:
                    notes.append(f"{what}: трек короче сцены: начало {_mmss(a)}, трек {_mmss(ln)} - "
                                 f"взяли этот кусок из зацикленного аудио, начало {_mmss(a % ln)}")
                return looped, round(a % ln, 3), round(d, 3)
        if clamp:
            # фон без повтора: играем то, что от трека осталось, сдвигая кусок к его концу
            a2 = round(max(0.0, ln - d), 3)
            if notes is not None:
                notes.append(f"{what}: этой отметки на треке нет (начало {_mmss(a)}, трек {_mmss(ln)}) - "
                             f"фон играет с {_mmss(a2)}, то, что осталось")
            return src, a2, dur
        if notes is not None:
            notes.append(f"{what}: трек короче сцены: начало {_mmss(a)}, трек {_mmss(ln)} - "
                         "куска там нет, делаем без прижатия и без фона")
        return None
    if a + d > ln:
        # старт внутри трека, а хвост за него выходит: TrimAudioDuration режет конец сам,
        # числа не трогаем (иначе граф перестал бы совпадать с эталонами), но правду говорим
        if notes is not None:
            notes.append(f"{what}: трек короче сцены: начало {_mmss(a)}, трек {_mmss(ln)}, "
                         f"остаток {_mmss(ln - a)} - дольше трек не играет")
    return src, at, dur


def _audio_bed_mix(add, bed, model_audio, stages=None, db=MUSIC_BG_DB):
    """Свой трек человека и звук модели остаются в ролике оба: трек лежит фоном приглушённым,
    а звук модели (или голос, который модель держит из файла) играет своей громкостью, чтобы речь
    была слышна. `bed` - готовая дорожка человека: та же, что считается сейчас (обрезанная с
    выбранного начала, а при повторе зацикленная `_loop_track`); `model_audio` - звук из звукового
    латента модели; `db` - насколько глушить трек, те самые децибелы с ползунка «Уровень музыки»
    (по умолчанию MUSIC_BG_DB). Глушим только свою копию трека: то, что слушает модель, остаётся
    исходной громкости, иначе модель слышала бы музыку тише, а это другое поведение. Сложение двух
    дорожек может дать пик выше единицы, и тогда AudioMerge сам протянет вниз всю смесь, а баланс
    речи с музыкой поедет, поэтому смесь сразу чуть тише. Возвращает звук для CreateVideo, а новые
    ноды помечает в `stages` так же, как соседние звуковые ноды.
    Первый вход AudioMerge - звук модели, а не трек человека: ядро задаёт длину смеси по первому
    входу, а второй обрезает или добирает тишиной до него (comfy_extras/nodes_audio.py, AudioMerge).
    Первым лежал трек человека, и короткий файл обрывал хвост звука модели ровно на своей длине;
    теперь длина смеси = длина звука ролика, а музыка кончается там, где кончился файл."""
    bg = add("AudioAdjustVolume", audio=bed, volume=db)
    mix = add("AudioMerge", audio1=model_audio, audio2=[bg, 0], merge_method="add")
    out = add("AudioAdjustVolume", audio=[mix, 0], volume=MIX_TRIM_DB)
    if stages is not None:
        stages.update({bg: "decode", mix: "decode", out: "decode"})
    return [out, 0]


# --- общее поведение студий ---------------------------------------------------
# Видеостудия (весь ролик и сцена по частям) и Экшн-студия собирали одних и тех же
# нод по три раза, и правка «как студии обращаются со звуком» ложилась трижды. Эти
# помощники - то общее место, где такая правка делается один раз. Каждый собирает ноды
# ровно в том же порядке, в каком они стояли внутри трёх строителей, поэтому номера нод,
# их классы, поля и карта этапов не меняются: доказательство - побайтовые эталоны
# tools/checks/golden (62 эталона, сверка до байта).


def _heard_audio(g, audio, vocals, bed_file, ids, sing=""):
    """Что слушает модель и откуда в фильме берётся фон - одна сборка для всех студий.

    `ids` - четыре номера нод, которые сборка занимает: (LoadAudio подлинника, загрузчик
    модели отделения голоса, сам отделитель, LoadAudio ровной копии). В Видеостудии это
    11/12/13/15, в Экшн-студии 14/15/16/17: номера задаёт вызывающий, чтобы перенос сборки
    не сдвинул ни одну из них. Возвращает (heard, bed_src, held):
      heard   - то, что слышит модель: подлинный файл, а с галочкой «модель слушает только
                голос» - отделённый голос (выход MelBandRoFormerSampler);
      bed_src - дорожка, из которой режут фон фильма: тот же подлинник, а когда включено
                выравнивание громкости - ровная копия `bed_file` (СВОЯ нода LoadAudio:
                нумерованные ноды референсов и то, что слушает модель, не сдвигаются);
      held    - прижимать ли звуковой латент (`_held_audio_latent`): модель держит звук из
                файла и потому сочинённый звук не продолжается на стыке и лесенка затухания
                ему не нужна (`_audio_fade`).
    Без `audio` ни одна нода не появляется: модель сочиняет звук сама, как когда файла нет.
    Фон фильма всегда берётся из файла, а не из отделённого голоса: в удержанном голосе музыки
    нет, и фоном играл бы только голос.

    `sing` - режим поющей сцены Большого музыкального клипа: на сцене включён флаг «Слова
    <Audio 1> этой сцены, только для информации», words = "". "" - как во всех студиях
    раньше. "vocal" - модель держит отделённый голос
    своего участка трека (губы идут за словами песни, как в разделе «Клип»), а в фильме играет
    подлинник трека: разделение нужно только для точных губ, из склеенных дорожек песня
    звучит хуже целого файла.
    "track" - модели отделения голоса в этом ComfyUI нет, поэтому держим подлинник целиком
    (ровно то, что делает раздел «Клип», когда ему дают песню как есть): губы идут за
    звуком трека.
    "bed" - сцена НЕ поёт («поёт» выключена): латент держится ТИШИНОЙ (`silence` в
    `_held_audio_latent`) - модели не под что открывать рот, и в фильме играет трек.
    Во всех трёх режимах звуком сцены становится кусок трека (`only` в `_bed_under_model`),
    а не сочинённый моделью звук, поэтому уровень музыки не скачет от сцены к сцене.
    """
    src_id, loader_id, sep_id, bed_id = ids
    heard = [src_id, 0]     # what the model hears; the finished video always carries the full track
    bed_src = [src_id, 0]   # откуда берётся фон фильма: свой файл, а с выравниванием - его ровная копия
    held = bool(audio and vocals)
    if audio:
        g[src_id] = {"class_type": "LoadAudio", "inputs": {"audio": audio}}
        if vocals:  # voice only: helps lip sync, the music in the result stays complete
            g[loader_id] = {"class_type": "MelBandRoFormerModelLoader", "inputs": {"model_name": vocals}}
            g[sep_id] = {"class_type": "MelBandRoFormerSampler", "inputs": {"model": [loader_id, 0], "audio": [src_id, 0]}}
            heard = [sep_id, 0]
            # `sing="vocal"` больше не переключает фон на минус: в клипе фильм играет вашим треком
            # целиком (как в источнике), а разделение нужно только чтобы держать вокал в латенте -
            # оно двигает губами. Из двух отделённых дорожек ролик звучал бы хуже целого файла.
        elif sing == "track":   # отделения голоса нет: держим трек целиком, как раздел «Клип»
            held = True
        if bed_file and bed_src == [src_id, 0]:   # ровная копия грузится СВОЕЙ нодой: нумерованные ноды
            g[bed_id] = {"class_type": "LoadAudio", "inputs": {"audio": bed_file}}   # референсов и то, что
            bed_src = [bed_id, 0]   # слушает модель, не сдвигаются; с минусом копия не нужна
    return heard, bed_src, held


def _held_audio_latent(add, heard, at, total, audio_vae, src_len=0.0, loop=False, notes=None, silence=False):
    """Прижатие звукового латента - то, что решает, под что модель открывает рот.

    С галочкой «модель слушает только голос» кусок голоса из файла держится нулевой маской
    (ноль в маске - держи как есть), поэтому губы точные, а голос в ролике подлинный. Без
    галочки помощник не вызывается вовсе: латент чистый, как когда файла нет вовсе, и модель
    сочиняет звук сама - иначе она продолжает трек человека, и в фильме слышна только музыка.
    `silence` - держать ТИШИНОЙ (`EmptyAudio` той же длины) вместо куска файла: так устроен
    проигрыш Большого клипа по образцу источника - модели нечего петь, под тишину она рот не
    открывает, а в фильме играет трек человека (его даёт вызывающий, не звуковой латент).
    Гранины куска тут не нужны: тишина имеет ровно длину сцены.
    `heard` - то, что слушает модель (`_heard_audio`), `at` - с какой секунды трека начинается
    эта сцена, `total` - кадров в сцене, `audio_vae` - нода звукового VAE.
    `src_len`/`loop`/`notes` - защита границ куска (`_audio_piece`): раньше сцена, старт
    которой ушёл за конец трека, ловила ошибку ComfyUI «TrimAudioDuration: Start time must be
    less than end time and be within the audio length.» Возвращает None, когда куска нет
    (трек короче сцены, а повтора человек не включал): вызывающий оставляет чистый латент,
    то есть делает без прижатия, и честно говорит об этом.
    """
    if silence:
        trim = add("EmptyAudio", duration=round(total / FPS, 3), sample_rate=48000, channels=2)
        enc = add("VAEEncodeAudio", audio=[trim, 0], vae=audio_vae)
        amask = add("SolidMask", value=0.0, width=_audio_tokens(total), height=2)
        return [add("SetLatentNoiseMask", samples=[enc, 0], mask=[amask, 0]), 0]
    piece = _audio_piece(add, heard, round(at, 3), round(total / FPS, 3), src_len, loop, notes,
                         "прижатие голоса из файла")
    if piece is None:
        return None
    heard, at, dur = piece
    trim = add("TrimAudioDuration", audio=heard, start_index=at, duration=dur)
    enc = add("VAEEncodeAudio", audio=[trim, 0], vae=audio_vae)
    amask = add("SolidMask", value=0.0, width=_audio_tokens(total), height=2)   # тот же пересчёт кадров в шаги звукового латента
    return [add("SetLatentNoiseMask", samples=[enc, 0], mask=[amask, 0]), 0]


def _stitch_prev_latent(add, old_latent, new_latent, ov, total):
    """Хвост прошлой сцены + новая сцена в один латент длиной ровно `total` кадров: те же
    LatentCut/LatentConcat, что три студии делали каждая у себя. Возвращает (латент, t_ov,
    t_tot): числа латент-кадров нужны ещё и для маски стыка (`_join_noise_mask`)."""
    t_ov, t_tot = _tokens(ov), _tokens(total)
    cut = add("LatentCut", samples=old_latent, dim="t", index=-t_ov, amount=t_ov)
    cat = add("LatentConcat", samples1=[cut, 0], samples2=new_latent, dim="t")
    return add("LatentCut", samples=[cat, 0], dim="t", index=0, amount=t_tot), t_ov, t_tot


def _join_noise_mask(add, lw, lh, t_ov, t_tot):
    """Маска стыка сцены: `t_ov` первых латент-кадров держать как есть (в маске они чёрные),
    остальные модель сочиняет (белые). `lw`, `lh` - размер латента в ячейках (кадр/16)."""
    black = add("EmptyImage", width=lw, height=lh, batch_size=t_ov, color=0)
    white = add("EmptyImage", width=lw, height=lh, batch_size=max(1, t_tot - t_ov), color=16777215)
    both = add("ImageBatch", image1=[black, 0], image2=[white, 0])
    return add("ImageToMask", image=[both, 0], channel="red")


def _bed_under_model(add, bed_src, at, dur, model_audio, stages, db=MUSIC_BG_DB, mark=None,
                     src_len=0.0, loop=False, notes=None, only=False):
    """Дорожка человека ложится под звук модели - финальная сборка звуковой дорожки сцены.

    `bed_src` - дорожка фона (`_heard_audio`, а при повторе трека её зацикленная копия
    `_loop_track`), `at` - с какой секунды брать, `dur` - секунд брать; глушение и смешивание
    делает `_audio_bed_mix`: трек играет фоном тише на `db` (уровень с ползунка), звук модели
    - своей громкостью и задаёт длину смеси, поэтому короткий трек не обрывает ролик.
    `mark` - этап, которым помечить обрезку фона (в Экшн-студии это "decode").
    `src_len`/`loop`/`notes` - защита границ куска (`_audio_piece`): если старт фона ушёл за
    конец файла, TrimAudioDuration падал с «Start time must be less than end time...»; теперь
    кусок берётся из зацикленного аудио, из остатка, либо фона честно нет (возвращается звук
    модели) и причина лежит в `notes`.
    """
    piece_src = _audio_piece(add, bed_src, at, dur, src_len, loop, notes, "фон ролика", clamp=True)
    if piece_src is None:
        return model_audio
    bed_src, at, dur = piece_src
    piece = add("TrimAudioDuration", audio=bed_src, start_index=at, duration=dur)
    if stages is not None and mark:
        stages[piece] = mark
    if only:
        # sing="bed" (Большой клип, «поёт» выключена): в фильме играет САМ трек, своей
        # громкостью, а сочинённый моделью звук выбрасывается - иначе он звучит поверх
        # музыки, и удержать рот закрытым текстом не выходит. Узлы звука модели остаются
        # в графе невостребованными: ComfyUI их не считает. Подтяжка та же, что у смеси
        # сцены с голосом, иначе уровень трека прыгал бы на стыке сцен.
        one = add("AudioAdjustVolume", audio=[piece, 0], volume=MIX_TRIM_DB)
        if stages is not None:
            stages[one] = mark or "decode"
        return [one, 0]
    return _audio_bed_mix(add, [piece, 0], model_audio, stages, db=db)


def _save_clip_and_state(add, frames, audio, last_latent, prefix):
    """Чем кончается сцена во всех студиях: собрать клип, сохранить его и отрезать хвост
    латента, по которому следующая сцена продолжает этот же ролик (хвост все студии кладут
    по одному пути: `H3Workspace/long_state`). Возвращает номера нод в порядке создания -
    вызывающий помечает их этапами по-своему."""
    vid = add("CreateVideo", images=frames, audio=audio, fps=float(FPS), bit_depth="auto", color_space="sRGB", codec="none")
    save = add("SaveVideo", video=[vid, 0], filename_prefix=prefix, format="auto", **{"format.codec": "auto"})
    sep = add("LTXVSeparateAVLatent", av_latent=last_latent)
    tail = add("LatentCut", samples=[sep, 0], dim="t", index=-LONG_STATE_TOKENS, amount=LONG_STATE_TOKENS)
    keep = add("SaveLatent", samples=[tail, 0], filename_prefix="H3Workspace/long_state")
    return vid, save, sep, tail, keep


def _sample_scene(add, v_latent, a_latent, cond, model, seed_scene, sampler_id="9", sigmas_id="10", video_vae=("6", 0)):
    """Один проход сэмплера над собранной сценой: склейка латентов картинки и звука, шум,
    BasicGuider (модель с текстом сцены), SamplerCustomAdvanced и декод картинки. `cond` -
    conditioning сцены (выход ноды `MiniMaxH3ReferenceToVideo`), `seed_scene` - шум сцены
    (`seed + 100 * номер сцены`), чтобы сцены не рисовались одинаково. Номера узлов сэмплера и
    расписания и видео-VAE задаёт вызывающий: у Экшн-студии они другие, там своя схема.
    Возвращает (номер семплера, номер декода картинки) - по семплеру студии ещё декодят звук и
    режут хвост латента."""
    lat = add("LTXVConcatAVLatent", video_latent=v_latent, audio_latent=a_latent)
    noise = add("RandomNoise", noise_seed=seed_scene)
    guider = add("BasicGuider", model=model, conditioning=cond)
    smp = add("SamplerCustomAdvanced", noise=[noise, 0], guider=[guider, 0], sampler=[sampler_id, 0], sigmas=[sigmas_id, 0],
              latent_image=[lat, 0])
    return smp, add("VAEDecode", samples=[smp, 1], vae=video_vae)


FACE_HINT = (" The last reference picture is the last frame of the previous shot: the same person, "
             "keep the face, hair and clothes identical to it.")


def _last_frame_of_prev(add, video_latent, video_vae=("6", 0), stages=None):
    """Последний кадр предыдущей сцены как КАРТИНКА-РЕФЕРЕНС для нового плана.

    Смена плана (галка «Сменить план здесь», и сама программа после трёх продолжений подряд)
    строит кадр заново по фото героя - и человек выходил другой. Хвост латента предыдущей сцены
    уже снят (он нужен для продолжений), поэтому режем из него последний латент-кадр, декодируем
    одной картинкой и кладём ПОСЛЕДНЕЙ ссылкой к тексту сцены: лицо, причёска и одежда переходят
    по кадру, а не рисуются по описанию. Номером он не участвует в `<Picture N>` - про него
    говорит `FACE_HINT`.
    """
    one = add("LatentCut", samples=video_latent, dim="t", index=-1, amount=1)
    dec = add("VAEDecode", samples=[one, 0], vae=video_vae)
    fr = add("ImageFromBatch", image=[dec, 0], batch_index=0, length=1)
    if stages is not None:
        stages.update({one: "encode", dec: "encode", fr: "encode"})
    return [fr, 0]


def long_graph(m, scenes, width, height, seed, images, audio=None, start=0.0, pika=None, extra_loras=(), ref_size="match", vocals=None, preview=None, fresh=(), audio_cont=False, draft=False, frame=None, loop=False, audio_dur=0.0, scene_audios=(), bed_db=MUSIC_BG_DB, bed_file=None, sing="", notes=None):
    """Scenes [(prompt, seconds), ...] rendered one after another; every next scene continues the last second of the
    previous one (latent cut + noise mask), with the same reference pictures, and optionally follows a music track.

    Singularity Ref2V + Pika H3 Flex Turbo (8 steps), as chosen for the app. Without `audio` the model makes its own sound
    for every scene (voices and music are written in the prompts). С общим файлом звук модели тоже
    остаётся в ролике, а файл играет под ним фоном тише (`_audio_bed_mix`); модель держит дорожку
    файла, только когда задан `vocals`. `bed_db` - уровень фона в децибелах (ползунок), `bed_file` -
    ровная по громкости копия файла: фон берётся из неё, а модель по-прежнему слушает подлинный файл.
    `sing` - поющая сцена Большого клипа ("vocal" - держим голос, фоном минус; "track" - держим
    весь трек, и отдельный фон не нужен: он и есть трек). См. `_heard_audio`.
    `notes` - список, куда сборка кладёт честные строки о том, что трек короче сцены и как это
    решено (прижатие без куска, остаток, зацикливание). Вызывающий показывает их человеку.
    """
    # модельная цепочка, предпросмотр и ноды сэмплера/расписания - общие на весь фильм и на одну сцену
    g, model = _long_base(m, pika, extra_loras, draft, preview)
    # то, что слушает модель, фон фильма и галочка «модель слушает только голос» - общей
    # сборкой (`_heard_audio`), как в сцене по частям и в Экшн-студии
    heard, bed_src, held = _heard_audio(g, audio, vocals, bed_file, ("11", "12", "13", "15"), sing=sing)
    stages = {n: "load" for n in g}
    plan = long_plan([sc[1] for sc in scenes], fresh=fresh)
    notes = notes if notes is not None else []
    nid = [200]

    def add(cls, **inputs):
        nid[0] += 1
        g[str(nid[0])] = {"class_type": cls, "inputs": inputs}
        return str(nid[0])

    prev_lat = prev_img = prev_aud = None
    scene_of = {}
    for i, (sc, p) in enumerate(zip(scenes, plan)):
        own = list(sc[2]) if len(sc) > 2 and sc[2] else []  # this scene's own places, counted from <Picture 10>
        # the node gets a gapless list; scene_prompt moves the numbers of the text onto it
        refs = [x for x in ([frame] if frame else []) + list(images) + own if x][:9]
        scene_aud = [x for x in (scene_audios[i] if i < len(scene_audios) else ()) if x][:3]
        prompt = scene_prompt(sc[0], images, own, frame, base=10 * (i + 1), auds=scene_aud)
        total, ov = p["total"], p["ov"]
        face_img = None
        if i and ov == 0 and prev_lat is not None and len(refs) < 9:
            # новый план внутри одного фильма: лицо не рисовать по описанию, а взять последний
            # кадр предыдущей сцены и положить его последней ссылкой - герой не подменяется
            sep0 = add("LTXVSeparateAVLatent", av_latent=prev_lat)
            face_img = _last_frame_of_prev(add, [sep0, 0], stages=stages)
            prompt += FACE_HINT
        ref = add("MiniMaxH3ReferenceToVideo", clip=["5", 0], vae=["6", 0], audio_vae=["7", 0], prompt=prompt,
                  width=width, height=height, length=total, ref_image_size=ref_size)
        # files whose tag is absent from the text are still only references: the model applies a
        # reference where the prompt names it, and the numbering stays by place (2, 3, 4)
        own_a = [x for x in (scene_audios[i] if i < len(scene_audios) else ()) if x][:3]
        _refs(g, ref, refs, audios=own_a, base=1000 + 10 * i, abase=5000 + 4 * i, atrim=15)
        if face_img is not None:
            g[ref]["inputs"][f"ref_images.ref_image_{len(refs)}"] = face_img
        new = add("LTXVSeparateAVLatent", av_latent=[ref, 1])
        a_lat = [new, 1]   # звук сочиняет модель: латент чистый, как когда общего файла нет
        hold = held or sing == "bed"   # по этой сцене: прижатие может и не состояться, если куска голоса нет
        if held or sing == "bed":   # кусок голоса (или тишина проигрыша) держится нулевой маской: `_held_audio_latent`
            ptr = start + (p["acc_before"] - ov) / FPS if i else start
            lat = _held_audio_latent(add, heard, ptr, total, ["7", 0], src_len=audio_dur, loop=loop, notes=notes,
                                     silence=(sing == "bed"))
            if lat:
                a_lat = lat
            else:
                hold = False   # куска нет: латент чистый, и лесенка на стыке снова нужна сочинённому звуку
        if i == 0 or ov == 0:   # the first scene, or a new shot: starts from the references only
            v_lat = [new, 0]
        else:
            old = add("LTXVSeparateAVLatent", av_latent=prev_lat)
            cut2, t_ov, t_tot = _stitch_prev_latent(add, [old, 0], [new, 0], ov, total)
            vmask = _join_noise_mask(add, round(width / 16), round(height / 16), t_ov, t_tot)
            v_lat = [add("SetLatentNoiseMask", samples=[cut2, 0], mask=[vmask, 0]), 0]
            # сочинённый звук продолжается от прошлой сцены, чтобы на стыке не было скачка; когда
            # модель держит голос из файла, прижатие важнее: это продолжение съело бы его целиком
            if audio_cont and not hold:   # the sound made by the model continues the sound of the previous scene (no jump at the join)
                a_lat = _audio_continue(add, [old, 1], [new, 1], ov, total)
        smp, img = _sample_scene(add, v_lat, a_lat, [ref, 0], model, seed + 100 * i)
        if i == 0:
            all_img = [img, 0]
        else:
            keep = add("ImageFromBatch", image=prev_img, batch_index=0, length=p["acc_before"] - ov)
            all_img = [add("ImageBatch", image1=[keep, 0], image2=[img, 0]), 0]
        # звук модели идёт в фильм в любом случае: без общего файла он единственный, а с файлом
        # играет вместе с музыкой человека - та ложится под него фоном тише (см. `_audio_bed_mix`)
        aud = add("VAEDecodeAudio", samples=[smp, 1], vae=["7", 0])
        if i == 0:
            all_aud = [aud, 0]
        else:
            kdur = round((p["acc_before"] - ov) / FPS, 3)
            kept = add("TrimAudioDuration", audio=prev_aud, start_index=0.0, duration=kdur)
            # лесенка на стыке нужна сочинённому звуку; держит модель голос - лесенка резала бы речь
            a_out = _audio_fade(add, [kept, 0], kdur, tail=not hold)           # the old scene dies away...
            a_in = _audio_fade(add, [aud, 0], round(total / FPS, 3), head=not hold)   # ...the new one swells up
            all_aud = [add("AudioConcat", audio1=a_out, audio2=a_in, direction="after"), 0]
        prev_aud = all_aud
        stages[aud] = "decode"
        stages.update({ref: "encode", smp: "sample", img: "decode"})
        scene_of[smp] = i
        prev_lat, prev_img = [smp, 1], all_img
    if audio:
        need = round(plan[-1]["acc"] / FPS, 3)
        left = max(0.0, float(audio_dur or 0) - float(start))
        bed_used, bed_at = bed_src, float(start)
        bed_len = float(audio_dur or 0)   # длину знаем только у подлинника: зацикленная копия длиннее
        if loop and left > 0.4:
            # the same background, repeated until the film ends: a three-minute clip must not
            # lose its music after the first thirty seconds
            looped = _loop_track(add, bed_src, left, need)
            if looped:
                bed_used, bed_at, bed_len = looped, 0.0, 0.0
        # Клип (`sing` не пустой) несёт в фильме ваш трек своей громкостью - как в источнике:
        # латент только двигает губами, а сочинённый моделью звук в ролик не кладётся. В
        # Киностудии и «Экшн фильме» (`sing=""`) сверху играет звук модели, а файл - фоном тише
        # с ползунка, иначе музыка забивает речь; длину смеси задаёт звук модели.
        final_a = _bed_under_model(add, bed_used, bed_at, need, prev_aud, stages, bed_db,
                                   src_len=bed_len, loop=loop, notes=notes, only=bool(sing))
    else:
        final_a = prev_aud
    vid, save, sep2, tail, keep = _save_clip_and_state(add, prev_img, final_a, prev_lat, "H3Workspace/long")
    stages.update({vid: "save", save: "save", sep2: "save", tail: "save", keep: "save"})
    stages["__scenes__"] = {"n": len(scenes), "map": scene_of}   # progress text "scene 2 of 4"
    return g, stages


LONG_STATE_TOKENS = 17   # latent tokens of the last second(s) of a scene that the next scene continues from


def long_part_graph(m, scenes, k, width, height, seed, images, audio=None, start=0.0, pika=None, extra_loras=(),
                    ref_size="match", vocals=None, state=None, preview=None, src=None, cont_plan=False, fresh=(), draft=False, loop=False, audio_dur=0.0, scene_audios=(),
                    bed_db=MUSIC_BG_DB, bed_file=None, sing="", notes=None, face=None):
    """Scene number `k` (0-based) of the long video as its own job. Scene 0 starts fresh; scene k > 0 continues from the saved
    latent tail of scene k-1 (`state`, a .latent file in ComfyUI's input folder). The clip it saves has the overlap with the
    previous scene cut off, so the clips join end to end. Also saves the tail of its own latent for scene k+1.
    `bed_db` и `bed_file` - то же, что в long_graph: уровень фона в децибелах и его ровная копия.
    `sing` - поющая сцена Большого клипа: "vocal" - модель держит отделённый голос своего участка
    трека (губы за словами песни), фоном играет минус; "track" - отделения голоса нет, держим весь
    трек и не кладём под него вторую копию. См. `_heard_audio`.
    `notes` - список честных строк о коротком треке (см. `_audio_piece`): показывать человеку.
    `face` - для НОВОГО плана: файл хвоста латента предыдущей сцены; его последний кадр идёт
    последней картинкой-референсом, чтобы на смене плана герой не подменялся (`_last_frame_of_prev`).
    """
    # модельная цепочка, предпросмотр и ноды сэмплера/расписания - общие на весь фильм и на одну сцену
    g, model = _long_base(m, pika, extra_loras, draft, preview)
    # то, что слушает модель, фон клипа и галочка «модель слушает только голос» - той же общей
    # сборкой, что в остальном фильме и в Экшн-студии (`_heard_audio`)
    heard, bed_src, held = _heard_audio(g, audio, vocals, bed_file, ("11", "12", "13", "15"), sing=sing)
    stages = {n: "load" for n in g}
    notes = notes if notes is not None else []
    cont = bool(src) and k == 0   # the first scene continues a video the user already has (src = (file in ComfyUI input, frames))
    plan = long_plan([sc[1] for sc in scenes], cont_first=bool(src) or cont_plan, fresh=fresh)   # a project that continues an existing video
    p, sc = plan[k], scenes[k]
    new_shot = k > 0 and k < len(fresh) and bool(fresh[k])   # does not continue scene k-1
    total, ov = p["total"], p["ov"]
    nid = [200]

    def add(cls, **inputs):
        nid[0] += 1
        g[str(nid[0])] = {"class_type": cls, "inputs": inputs}
        return str(nid[0])

    own = list(sc[2]) if len(sc) > 2 and sc[2] else []
    # СВОИ фото сцены не отменяют общие: сцена с одним своим кадром теряла все фото
    # основного блока, а текст продолжал считать номера от общих - модель брала чужие
    # лица вместо названных. Узел получает общие и свои вместе, как весь фильм.
    refs = [x for x in list(images) + own if x][:9]
    own_a = [x for x in (scene_audios[k] if k < len(scene_audios) else ()) if x][:3]
    # the text speaks in this scene's decade, the node gets a gapless list: move the numbers onto it,
    # exactly as the whole-film path does - otherwise one-by-one rendering ignored the tags
    face_img = None
    if new_shot and face and len(refs) < 9:
        # новый план снят с хвоста латента предыдущей сцены (`face`): последний её кадр идёт
        # последней ссылкой, и лицо, причёска и одежда переходят по кадру, а не рисуются заново
        lid = add("LoadLatent", latent=face)
        stages[lid] = "load"
        face_img = _last_frame_of_prev(add, [lid, 0], stages=stages)
    part_prompt = scene_prompt(sc[0], images, own, None, base=10 * (k + 1), auds=own_a)
    if face_img is not None:
        part_prompt += FACE_HINT
    ref = add("MiniMaxH3ReferenceToVideo", clip=["5", 0], vae=["6", 0], audio_vae=["7", 0],
              prompt=part_prompt,
              width=width, height=height, length=total, ref_image_size=ref_size)
    _refs(g, ref, refs, audios=own_a, base=100, abase=5000, atrim=15)
    if face_img is not None:
        g[ref]["inputs"][f"ref_images.ref_image_{len(refs)}"] = face_img
    new = add("LTXVSeparateAVLatent", av_latent=[ref, 1])
    a_lat = [new, 1]   # звук сочиняет модель: латент чистый, как когда общего файла нет
    hold = held or sing == "bed"   # прижатие может и не состояться: куска голоса может не быть (трек короче сцены)
    if hold:   # прижатие звукового латента - общее со всеми студиями (`_held_audio_latent`)
        ptr = max(0.0, start - ov / FPS) if cont else start + ((p["acc_before"] - ov) / FPS if k else 0)
        # "bed": держим тишину (образец источника) - нечего петь, рот закрыт; "vocal"/"track":
        # держим голос или трек, и губы идут за словами
        lat = _held_audio_latent(add, heard, ptr, total, ["7", 0], src_len=audio_dur, loop=loop, notes=notes,
                                 silence=(sing == "bed"))
        if lat:
            a_lat = lat
        else:
            hold = False   # куска нет: латент чистый, лесенка на стыке снова нужна сочинённому звуку
    if (k == 0 and not cont) or new_shot:
        v_lat = [new, 0]
    else:
        if cont:   # the tail of the existing video, encoded back into a latent
            vid_in = add("LoadVideo", file=src[0])
            comp = add("GetVideoComponents", video=[vid_in, 0])
            last = add("ImageFromBatch", image=[comp, 0], batch_index=max(0, src[1] - ov), length=ov)
            fit = add("ImageScale", image=[last, 0], upscale_method="lanczos", width=width, height=height, crop="center")
            old = add("VAEEncode", pixels=[fit, 0], vae=["6", 0])
            stages.update({vid_in: "encode", comp: "encode", last: "encode", fit: "encode", old: "encode"})
        else:
            old = add("LoadLatent", latent=state)
        cut2, t_ov, t_tot = _stitch_prev_latent(add, [old, 0], [new, 0], ov, total)
        vmask = _join_noise_mask(add, round(width / 16), round(height / 16), t_ov, t_tot)
        v_lat = [add("SetLatentNoiseMask", samples=[cut2, 0], mask=[vmask, 0]), 0]
        stages[old] = "load"
    smp, img = _sample_scene(add, v_lat, a_lat, [ref, 0], model, seed + 100 * k)
    clip_len = total - ov
    frames_out = [img, 0] if ((not k and not cont) or new_shot) else [add("ImageFromBatch", image=[img, 0], batch_index=ov, length=clip_len), 0]
    # звук модели идёт в клип в любом случае: без общего файла он единственный, а с файлом играет
    # вместе с музыкой человека - та ложится под него фоном тише (см. `_audio_bed_mix`)
    dec = add("VAEDecodeAudio", samples=[smp, 1], vae=["7", 0])
    stages[dec] = "decode"
    aud = [dec, 0] if ((not k and not cont) or new_shot) else [add("TrimAudioDuration", audio=[dec, 0], start_index=round(ov / FPS, 3),
                                                      duration=round(clip_len / FPS, 3)), 0]
    # soft edges: this clip is joined to the others later, a jump of sound at the join is hidden by a short fade
    # лесенка нужна только сочинённому звуку: держит модель голос из файла - лесенка резала бы речь
    aud = _audio_fade(add, aud, round(clip_len / FPS, 3), head=bool((k or cont) and not hold), tail=not hold)
    if audio:
        a0 = start + (p["acc_before"] / FPS if k else 0)
        bed_len = float(audio_dur or 0)
        if loop and audio_dur and a0 > float(audio_dur) - 0.4:
            # this scene sits past the end of the track: take its place inside the repeated copy
            srcb = _loop_track(add, bed_src, float(audio_dur), a0 + 20.0)
            if srcb:
                bed_len = 0.0   # длина склейки неизвестна, но она заведомо длиннее сцены
                a0 = a0 % float(audio_dur)
            else:
                srcb = bed_src
        else:
            srcb = bed_src
        # Клип (`sing` не пустой): звуком сцены становится кусок вашего трека своей громкостью -
        # как в источнике, где ролик с фоном всегда несёт файл, а латент лишь двигает губами.
        # Сочинённый моделью звук при этом выбрасывается, поэтому уровень музыки не скачет между
        # поющими и не поющими сценами. В остальных студиях (`sing=""`) трек играет фоном тише
        # звука модели, чтобы речь была слышна (см. `_audio_bed_mix`).
        aud = _bed_under_model(add, srcb, round(a0, 3), round(clip_len / FPS, 3), aud, stages, bed_db,
                               src_len=bed_len, loop=loop, notes=notes, only=bool(sing))
    vid, save, sep2, tail, keep = _save_clip_and_state(add, frames_out, aud, [smp, 1], "H3Workspace/long_part")
    stages.update({ref: "encode", smp: "sample", img: "decode", vid: "save", save: "save", sep2: "save", tail: "save", keep: "save"})
    stages["__scenes__"] = {"n": len(scenes), "map": {smp: k}}
    return g, stages


ACTION_LOWRES = 0.6  # SelfLift lowres_scale in the original


def action_graph(m, prompt, width, height, seconds, seed, images, audios, faithful, loras, usarp=2):
    """PM Minimax H3 Best Action Workflow (Prompt Mastery): hybrid model, sol-attn, 8 low-res + 4 high-res steps.

    faithful=True runs the original SelfLiftH3Sampler + H3SigmaRefiner; otherwise the same schedule is
    done with built-in nodes: pass 1 at 0.6x, learned latent upscale, pass 2 at full size.
    width/height are the final size.
    """
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["action_unet"], "weight_dtype": "default"}},
        "4": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["text_encoder"], "type": "minimax", "device": "default"}},
        "5": {"class_type": "VAELoader", "inputs": {"vae_name": m["video_vae"]}},
        "6": {"class_type": "VAELoader", "inputs": {"vae_name": m["audio_vae"]}},
    }
    model = _lora_chain(g, ["1", 0], loras)  # dmad 0.8, speed slider 4 in the original
    g.update({
        "2": {"class_type": "ModelAttentionBackend", "inputs": {"model": model, "attention": "comfy kitchen attention"}},
        "3": {"class_type": "BlockSparseAttention", "inputs": {
            "model": ["2", 0], "selection": "sol-attn", "selection.tau": 1.3, "start_percent": 0.2, "end_percent": 1.0,
            "dense_blocks": "", "min_tokens": 12288, "extra_tokens": 256, "sink_conditioning": "exact_kv_and_rows",
            "verbose": False}},
        "7": {"class_type": "MiniMaxH3SigmaShift", "inputs": {"model": ["3", 0], "shift_video": 12.0, "shift_audio": 3.0}},
        "10": {"class_type": "BasicScheduler", "inputs": {"model": ["7", 0], "scheduler": "simple", "steps": 12, "denoise": 1.0}},
        "11": {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}},
        "12": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
    })
    if faithful:
        g.update({
            "8": {"class_type": "MiniMaxH3ReferenceToVideo", "inputs": {
                "clip": ["4", 0], "vae": ["5", 0], "audio_vae": ["6", 0], "prompt": prompt,
                "width": width, "height": height, "length": frames(seconds), "ref_image_size": "max"}},
            "9": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["8", 0]}},
            "13": {"class_type": "H3SigmaRefiner", "inputs": {
                "sigmas": ["10", 0], "extra_steps": 1, "strength": 0.7, "offset": 0.0, "curve": "cosine"}},
            "14": {"class_type": "SelfLiftH3Sampler", "inputs": {
                "model": ["7", 0], "positive": ["8", 0], "negative": ["9", 0], "vae": ["5", 0],
                "latent_image": ["8", 1], "sampler": ["12", 0], "sigmas": ["13", 0], "seed": seed, "cfg": 1.0,
                "transition_step": 8, "lowres_scale": ACTION_LOWRES, "rho": 0.0, "w_min": 0.5, "w_max": 1.0,
                "upscaler_model": m["action_upscaler"], "highres_tiling": True}},
            "20": {"class_type": "VAEDecode", "inputs": {"samples": ["14", 0], "vae": ["5", 0]}},
            "21": {"class_type": "VAEDecodeAudio", "inputs": {"samples": ["14", 0], "vae": ["6", 0]}},
        })
        sample_stages = {"14": "sample"}
    else:
        lw, lh = r32(width * ACTION_LOWRES), r32(height * ACTION_LOWRES)
        g.update({
            "8": {"class_type": "MiniMaxH3ReferenceToVideo", "inputs": {
                "clip": ["4", 0], "vae": ["5", 0], "audio_vae": ["6", 0], "prompt": prompt,
                "width": lw, "height": lh, "length": frames(seconds), "ref_image_size": "max"}},
            "13": {"class_type": "BasicGuider", "inputs": {"model": ["7", 0], "conditioning": ["8", 0]}},
            "9": {"class_type": "SplitSigmas", "inputs": {"sigmas": ["10", 0], "step": 8}},
            "14": {"class_type": "SamplerCustomAdvanced", "inputs": {
                "noise": ["11", 0], "guider": ["13", 0], "sampler": ["12", 0], "sigmas": ["9", 0], "latent_image": ["8", 1]}},
            "15": {"class_type": "LTXVSeparateAVLatent", "inputs": {"av_latent": ["14", 1]}},
            "16": {"class_type": upscaler_node(m["upscaler"], usarp, (width, height))[0], "inputs": dict(
                {"latent": ["15", 0], "model_name": m["upscaler"], "mode": upscaler_mode(m["upscaler"]),
                 "align": 32, "force_unload": True, "device": "cuda", "precision": "fp16"},
                **upscaler_size(m["upscaler"], round(1 / ACTION_LOWRES, 3), (width, height)),
                **upscaler_node(m["upscaler"], usarp, (width, height))[1])},
            "17": {"class_type": "LTXVConcatAVLatent", "inputs": {"video_latent": ["16", 0], "audio_latent": ["15", 1]}},
            "18": {"class_type": "SamplerCustomAdvanced", "inputs": {
                "noise": ["11", 0], "guider": ["13", 0], "sampler": ["12", 0], "sigmas": ["9", 1], "latent_image": ["17", 0]}},
            "20": {"class_type": "VAEDecode", "inputs": {"samples": ["18", 1], "vae": ["5", 0]}},
            "21": {"class_type": "VAEDecodeAudio", "inputs": {"samples": ["18", 1], "vae": ["6", 0]}},
        })
        sample_stages = {"14": "sample", "15": "upscale", "16": "upscale", "17": "upscale", "18": "sample2"}
    g.update({
        "22": {"class_type": "CreateVideo", "inputs": {
            "images": ["20", 0], "audio": ["21", 0], "fps": float(FPS), "bit_depth": "auto", "color_space": "sRGB", "codec": "none"}},
        "23": {"class_type": "SaveVideo", "inputs": {
            "video": ["22", 0], "filename_prefix": "H3Workspace/action", "format": "auto", "format.codec": "auto"}},
    })
    loaders = _refs(g, "8", images, (), audios)
    stages = {n: "load" for n in ["1", "2", "3", "4", "5", "6", "7"] + [k for k in g if k.isdigit() and 60 <= int(k) < 70]}
    stages.update({n: "encode" for n in ["8"] + loaders})
    stages.update(sample_stages)
    stages.update({"20": "decode", "21": "decode", "22": "save", "23": "save"})
    return g, stages


# Экшн-видеостудия (перенесено из 1.1.15 автора): сцена k продолжает сохранённый латентный
# хвост сцены k-1 - та же идея, что у long_part_graph, но на экшн-модели: hybrid, DMAD +
# Speed Slider, 8 шагов в 0.6 размера, обученное увеличение латента, 4 шага в полном размере.
# Пока только графы: раздела в интерфейсе ещё нет, эти функции никто не вызывает.
def action_sizes(width, height):
    """(low-res w, h, full-res w, h) of the action route: pass 1 at 0.6x, the learned upscaler brings it back (aligned to 32)."""
    s = round(1 / ACTION_LOWRES, 3)
    lw, lh = r32(width * ACTION_LOWRES), r32(height * ACTION_LOWRES)
    return lw, lh, max(32, round(lw * s / 32) * 32), max(32, round(lh * s / 32) * 32)


def latent_fit(add, src, got_w, got_h, want_w, want_h):
    """The learned upscaler cannot land on an arbitrary size: it averages the scale over the two sides
       and rounds to 32, so at 1568x672 it returns 1568x704 while the tail of the previous scene is 672
       tall. Whatever it gave too much of is cut off - the concatenation of a continuation then always
       has identical sides, whatever size the user picked."""
    src2 = src
    if got_w > want_w:
        src2 = add("LatentCut", samples=[src2, 0], dim="x", index=0, amount=max(1, want_w))
    if got_h > want_h:
        src2 = add("LatentCut", samples=[src2, 0], dim="y", index=0, amount=max(1, want_h))
    return src2




def upscaler_mode(name):
    """How the size is handed to the chosen upscaler: the 3D node is driven by a scale factor, the 2D
       one by exact pixels (see upscaler_node), so the pair of inputs differs."""
    return "target dimensions" if "2d" in str(name or "").lower() else "scale by multiplier"


def upscaler_size(name, scale, target):
    if upscaler_mode(name) == "target dimensions":
        return {"mode.width": int(target[0]), "mode.height": int(target[1])}
    return {"mode.scale": scale}


def upscaler_node(name, usarp=2, target=None):
    """Which latent-upscaler node and which extra inputs a chosen weights file needs: the 2D pack
       (2026-11-10) answers to a sharpness tier and names its chunking input differently.
       usarp = that tier, 1 (closest to the original, softest) .. 6 (most detail, furthest).

       target=(w,h) - the exact size the picture must come out at. The 2D node rounds the result of a
       scale factor differently from the 3D one: at 1184x896 it returned 1184x864, and gluing the tail
       of the previous scene (896) to that failed inside LatentConcat. Where the output is concatenated,
       the size is therefore given in pixels instead of a multiplier."""
    low = str(name or "").lower()
    if "2d" in low:
        return "MinimaxH3LatentUpscalerNode2D", {"sharpness": max(1, min(6, int(usarp or 2))),
                                                 "temporal_chunking": "on", "chunk_frames": 4}
    return "MinimaxH3LatentUpscaler3D", {"enable_temporal_chunking": True}


def action_part_graph(m, scenes, k, width, height, seed, images, loras, preview=None, state=None, fresh=(), faithful=False,
                      ltxv=True,
                      refiner_args=None, single=False, sing=False, steps=12, usarp=2,
                      audio=None, audio_at=0.0, audio_dur=0.0, loop=False, vocals=None, scene_audios=(),
                      bed_db=MUSIC_BG_DB, bed_file=None, notes=None):
    """ACTION scene number `k` (0-based) of a scene-by-scene video, the same idea as long_part_graph (scene k continues the saved
    latent tail of scene k-1, the clip is cut off at the overlap) but with the action model: hybrid, DMAD + Speed Slider,
    8 steps at 0.6x size, learned latent upscale, 4 steps at full size. The sound is made by the model.

    The tail of the previous scene (full size) is decoded, scaled down and encoded again to continue pass 1 at low size; before
    pass 2 the true full-size tail is put back in front of the upscaled new part, so the join stays sharp.

    faithful=True: the exact scheme of the original workflow (SelfLiftH3Sampler + H3SigmaRefiner, cleaner picture). The sampler
    takes the full-size latent with the tail of the previous scene and a noise mask, so there is no separate low-size pass."""
    plan = long_plan([sc[1] for sc in scenes], fresh=fresh)
    notes = notes if notes is not None else []
    p, sc = plan[k], scenes[k]
    new_shot = k > 0 and k < len(fresh) and bool(fresh[k])
    total, ov = p["total"], p["ov"]
    cont = k > 0 and not new_shot
    lw, lh, fw, fh = action_sizes(width, height)
    if faithful or single:
        lw, lh, fw, fh = width, height, width, height
    g = {
        # `sing`: the model of the Video studio (Singularity Ref2V) under the same action modules (LoRAs, sparse attention, shifts)
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["lipsync_unet" if sing else "action_unet"], "weight_dtype": "default"}},
        "4": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["text_encoder"], "type": "minimax", "device": "default"}},
        "5": {"class_type": "VAELoader", "inputs": {"vae_name": m["video_vae"]}},
        "6": {"class_type": "VAELoader", "inputs": {"vae_name": m["audio_vae"]}},
    }
    model = _lora_chain(g, ["1", 0], loras)
    g.update({
        "2": {"class_type": "ModelAttentionBackend", "inputs": {"model": model, "attention": "comfy kitchen attention"}},
        "3": {"class_type": "BlockSparseAttention", "inputs": {
            "model": ["2", 0], "selection": "sol-attn", "selection.tau": 1.3, "start_percent": 0.2, "end_percent": 1.0,
            "dense_blocks": "", "min_tokens": 12288, "extra_tokens": 256, "sink_conditioning": "exact_kv_and_rows",
            "verbose": False}},
        "7": {"class_type": "MiniMaxH3SigmaShift", "inputs": {"model": ["3", 0], "shift_video": 12.0, "shift_audio": 3.0}},
    })
    mdl = ["7", 0]
    if preview:
        g["30"] = {"class_type": "ModelPreviewOverrideKJ", "inputs": {
            "model": ["7", 0], "max_resolution": 1024, "jpeg_quality": 80, "suppress_default_preview": True,
            "preview_frames": 1024, "preview_fps": 12, "tiny_vae": preview.get("tiny_vae", "none"), "vae": ["5", 0]}}
        mdl = ["30", 0]
    g.update({
        "10": {"class_type": "BasicScheduler", "inputs": {"model": mdl, "scheduler": "simple", "steps": steps, "denoise": 1.0}},
        "12": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
        "9": {"class_type": "SplitSigmas", "inputs": {"sigmas": ["10", 0], "step": 8}},
    })
    nid = [200]

    def add(cls, **inputs):
        nid[0] += 1
        g[str(nid[0])] = {"class_type": cls, "inputs": inputs}
        return str(nid[0])

    own = list(sc[2]) if len(sc) > 2 and sc[2] else []
    # the action studio shares the scene cards of the video studio, and those number their own media by
    # decades (scene 2 = 20..): the text has to be moved onto the gapless list the node receives, as in
    # long_part_graph - before this the action scenes took the tags as written and misread them
    ref = add("MiniMaxH3ReferenceToVideo", clip=["4", 0], vae=["5", 0], audio_vae=["6", 0],
              prompt=scene_prompt(sc[0], images, own, None, base=10 * (k + 1)),
              width=lw, height=lh, length=total, ref_image_size="max")
    own_a = [x for x in (scene_audios[k] if k < len(scene_audios) else ()) if x][:3]
    # общие фото едут вместе со своими и здесь - те же правила, что у длинной студии
    _refs(g, ref, [x for x in list(images) + own if x][:9], audios=own_a, base=100, abase=5000, atrim=15)
    new = add("LTXVSeparateAVLatent", av_latent=[ref, 1])
    # что слушает модель, фон фильма и галочка «модель слушает только голос» - той же общей
    # сборкой, что в Видеостудии (`_heard_audio`); здесь эти ноды занимают 14/15/16/17.
    # Фон ролика - подготовленная дорожка человека, то есть файл, а не тот звук, что слушает
    # модель: без галочки это один и тот же источник, а с галочкой в отделённом голосе музыки нет,
    # поэтому файл зацикливаем по тому же правилу отдельно. Выравнивание даёт фону СВОЮ ноду
    # LoadAudio с ровной копией: модель продолжает слушать подлинный файл (нода 14).
    heard, bed0, held = _heard_audio(g, audio, vocals, bed_file, ("14", "15", "16", "17"))
    hold = held   # прижатие может не состояться (куса голоса нет) - лесенка на стыке зависит от этого
    a_lat = [new, 1]   # звук сочиняет модель: латент чистый, как когда общего файла нет
    amask = None       # форма нулевой маски звукового потока: нужна для честной строки в журнал
    if audio:
        # прижатый латент режется из того, что слушает модель (heard), фон - из дорожки выше (bed0)
        src, at = (heard if held else bed0), float(audio_at)
        need = round(total / FPS, 3)
        src_len = float(audio_dur or 0)
        if loop and src_len > 0.4 and max(0.0, src_len - at) < need - 0.2:
            repeated = _loop_track(add, src, src_len, at + need)
            if repeated:
                src, at, src_len = repeated, at % src_len, 0.0   # длина склейки заведомо длиннее сцены
        bed, bed_at = (src, at) if not held else (bed0, float(audio_at))
        bed_len = src_len if not held else float(audio_dur or 0)
        if held and loop and float(audio_dur or 0) > 0.4 and max(0.0, float(audio_dur) - bed_at) < need - 0.2:
            rep = _loop_track(add, bed0, float(audio_dur), bed_at + need)
            if rep:
                bed, bed_at, bed_len = rep, bed_at % float(audio_dur), 0.0
        hold = held
        amask = None   # какую нулевую маску держит звуковой поток (для честной строки в журнал)
        if held and faithful:
            # Точная схема держать звуковой поток НЕ умеет, и маска AV-латента ей противопоказана.
            # `LTXVConcatAVLatent` (comfy_extras/nodes_lt.py:960-965) кладёт маски картинки и звука
            # вложенным tensor, а поток без маски получает `ones_like(латент)` - то есть маску с 24
            # каналами вместо одного. `_validate_latent_input` comfyui-SelfLift/nodes.py:129-139
            # принимает только одну форму [B,H,W]/[B,1,H,W]/[B,1,T,H,W] - отсюда окно «Сцена 1 из 6 не
            # получилась: noise_mask must have shape» (comfyui.log:17337, nodes.py:139). Даже если
            # форму починить, узел для звукового потока всё равно подставляет единицы
            # (nodes.py:286-290), то есть сочиняет звук заново, а маска вместе с highres_tiling
            # отвергается прямо (nodes.py:242-243). Поэтому маску здесь не вешаем вовсе и говорим
            # человеку правду: прижатие работает в обычной схеме и в схеме «как в Видеостудии».
            hold = False   # звук сочиняется - лесенка на стыках ему нужна, как без файла
            notes.append("точную схему не прижимаем: голос модель слушает, но звук в ролике сочиняет "
                         "сама (маска звукового потока этой схеме не подходит)")
        elif held:   # прижатие звукового латента - общее со всеми студиями (`_held_audio_latent`);
            # прижатый латент был причиной того, что в фильме играла одна музыка
            lat = _held_audio_latent(add, src, at, total, ["6", 0], src_len=src_len, loop=loop, notes=notes)
            if lat:
                a_lat = lat
                amask = (1, 1, 2, _audio_tokens(total))
            else:
                hold = False   # куска нет: латент чистый, лесенка на стыке снова нужна сочинённому звуку
    stages = {}
    old_full = None
    if not cont:
        v_lat = [new, 0]
    else:
        old_full = add("LoadLatent", latent=state)
        if faithful or single:   # full-size tail goes in as it is
            old_low = old_full
        else:
            dec = add("VAEDecode", samples=[old_full, 0], vae=["5", 0])
            n_dec = round((LONG_STATE_TOKENS - 2) / 5 * 17 + 5)   # frames in the saved tail
            last = add("ImageFromBatch", image=[dec, 0], batch_index=max(0, n_dec - ov), length=ov)
            fit = add("ImageScale", image=[last, 0], upscale_method="lanczos", width=lw, height=lh, crop="center")
            old_low = add("VAEEncode", pixels=[fit, 0], vae=["5", 0])
            stages.update({n: "encode" for n in (dec, last, fit)})
        cut2, t_ov, t_tot = _stitch_prev_latent(add, [old_low, 0], [new, 0], ov, total)
        vmask = _join_noise_mask(add, round(lw / 16), round(lh / 16), t_ov, t_tot)
        if ltxv:   # which latent frames are new must be said per frame: one mask per frame, and the
            # node for it comes from ComfyUI-LTXVideo; with a single mask for the whole clip the frames
            # kept from the previous scene and the frames being made blend into each other (double exposure)
            v_lat = [add("LTXVSetVideoLatentNoiseMasks", samples=[cut2, 0], masks=[vmask, 0]), 0]
        else:
            v_lat = [add("SetLatentNoiseMask", samples=[cut2, 0], mask=[vmask, 0]), 0]
        stages.update({n: "encode" for n in (old_full, old_low)})
    # честная строка о том, что легло на латент сэмплера: по ней в журнале и видно, почему сцена
    # звучит так, а не иначе (в точной схеме маски нет вовсе - её узел не переваривает)
    if audio:
        notes.append("маска сцены: " + ("нет - латент сочиняется целиком (точная схема)" if faithful else
                                        (("звук прижат %s" % (amask,)) if amask else
                                         ("голос не держится (флаг выключен или на сцене с погашенной «поёт»): латент сочиняется, трек играет фоном"
                                          if not vocals else "звука из файла не хватает - латент чистый"))
                                        + (", картинка держит %d первых кадров стыка" % ov if cont else "")))
    lat = add("LTXVConcatAVLatent", video_latent=v_lat, audio_latent=a_lat)
    noise = add("RandomNoise", noise_seed=seed + 100 * k)
    if faithful:
        neg = add("ConditioningZeroOut", conditioning=[ref, 0])
        refiner = add("H3SigmaRefiner", sigmas=["10", 0], **(refiner_args or {"extra_steps": 1, "strength": 0.7, "offset": 0.0, "curve": "cosine"}))
        # the sampler cannot tile the high-resolution stage together with a noise mask: only the first scene may use the tiling
        smp = add("SelfLiftH3Sampler", model=mdl, positive=[ref, 0], negative=[neg, 0], vae=["5", 0], latent_image=[lat, 0],
                  sampler=["12", 0], sigmas=[refiner, 0], seed=seed + 100 * k, cfg=1.0, transition_step=8, lowres_scale=ACTION_LOWRES,
                  rho=0.0, w_min=0.5, w_max=1.0, upscaler_model=m["action_upscaler"], highres_tiling=not cont, upscaler_unload=True)
    elif single:   # the way of the Video studio: one pass at full size, the tail of the previous scene kept by the noise mask
        guider = add("BasicGuider", model=mdl, conditioning=[ref, 0])
        smp1 = add("SamplerCustomAdvanced", noise=[noise, 0], guider=[guider, 0], sampler=["12", 0], sigmas=["10", 0], latent_image=[lat, 0])
    else:
        guider = add("BasicGuider", model=mdl, conditioning=[ref, 0])
        smp1 = add("SamplerCustomAdvanced", noise=[noise, 0], guider=[guider, 0], sampler=["12", 0], sigmas=["9", 0], latent_image=[lat, 0])
        sep = add("LTXVSeparateAVLatent", av_latent=[smp1, 1])
        # the target is the FULL size of the scene latent, not action_sizes(): that helper rounds the
        # low size back up (1376x768 -> 736), and the tail of the previous scene is 768 tall, so the
        # concatenation of a continuation failed with «Expected size 48 but got size 46»
        ucls, uextra = upscaler_node(m["upscaler"], usarp, (width, height))
        up = add(ucls, latent=[sep, 0], model_name=m["upscaler"], mode=upscaler_mode(m["upscaler"]),
                 align=32, force_unload=True, device="cuda", precision="fp16",
                 **upscaler_size(m["upscaler"], round(1 / ACTION_LOWRES, 3), (width, height)), **uextra)
        # what the node can really give back: the 3D one scales one way, the 2 one averages the scale
        # over the two sides; the larger of the two guesses is what we then trim down to the scene size
        s = round(1 / ACTION_LOWRES, 3)
        a32, b32 = action_sizes(width, height)[2:]
        eff = ((width / lw) + (height / lh)) / 2.0
        ew = max(a32, max(32, round(lw * eff / 32) * 32))
        eh = max(b32, max(32, round(lh * eff / 32) * 32))
        up = latent_fit(add, up, ew // 16, eh // 16, width // 16, height // 16)
    if faithful:
        final, smp_stages = [smp, 0], {smp: "sample", refiner: "encode"}
    elif single:
        final, smp_stages = [smp1, 1], {smp1: "sample"}
    elif cont:   # the sharp full-size tail of the previous scene in front of the new, upscaled part
        t_ov, t_tot = _tokens(ov), _tokens(total)
        tail_f = add("LatentCut", samples=[old_full, 0], dim="t", index=-t_ov, amount=t_ov)
        part = add("LatentCut", samples=[up, 0], dim="t", index=t_ov, amount=t_tot - t_ov)
        catf = add("LatentConcat", samples1=[tail_f, 0], samples2=[part, 0], dim="t")
        vmask = _join_noise_mask(add, round(fw / 16), round(fh / 16), t_ov, t_tot)
        v2 = [add("SetLatentNoiseMask", samples=[catf, 0], mask=[vmask, 0]), 0]
    else:
        v2 = [up, 0]
    if not faithful and not single:
        lat2 = add("LTXVConcatAVLatent", video_latent=v2, audio_latent=[sep, 1])
        smp2 = add("SamplerCustomAdvanced", noise=[noise, 0], guider=[guider, 0], sampler=["12", 0], sigmas=["9", 1], latent_image=[lat2, 0])
        final = [smp2, 1]
        smp_stages = {smp1: "sample", sep: "upscale", up: "upscale", smp2: "sample2"}
    img = add("VAEDecode", samples=final, vae=["5", 0])
    clip_len = total - ov
    frames_out = [img, 0] if not cont else [add("ImageFromBatch", image=[img, 0], batch_index=ov, length=clip_len), 0]
    dec_a = add("VAEDecodeAudio", samples=final, vae=["6", 0])
    aud = [dec_a, 0] if not cont else [add("TrimAudioDuration", audio=[dec_a, 0], start_index=round(ov / FPS, 3),
                                              duration=round(clip_len / FPS, 3)), 0]
    # лесенка на краях нужна только сочинённому звуку: держит модель голос из файла - лесенка резала
    # бы речь, а трек человека и вовсе не должен проседать на каждом стыке
    aud = _audio_fade(add, aud, round(clip_len / FPS, 3), head=cont and not hold, tail=not hold)
    if audio:
        # Кусок фона берётся тот же, что достался этой сцене (он уже зациклен, если включён повтор),
        # но глушится только в копии для ролика: то, что слушает модель, остаётся своей громкости.
        # Уровень фона - с ползунка; длину смеси задаёт звук модели, поэтому короткий трек не режет клип.
        aud = _bed_under_model(add, bed, round(bed_at + (ov / FPS if cont else 0.0), 3),
                               round((clip_len if cont else total) / FPS, 3), aud, stages, bed_db, mark="decode",
                               src_len=bed_len, loop=loop, notes=notes)
    vid, save, sep2, tail, keep = _save_clip_and_state(add, frames_out, aud, final, "H3Workspace/long_part")
    stages.update({n: "load" for n in ["1", "2", "3", "4", "5", "6", "7"] + [x for x in g if x.isdigit() and 60 <= int(x) < 70]})
    if preview:
        stages["30"] = "load"
    stages.update({ref: "encode", img: "decode", dec_a: "decode", vid: "save", save: "save", sep2: "save", tail: "save", keep: "save"})
    stages.update(smp_stages)
    stages["__scenes__"] = {"n": len(scenes), "map": {n: k for n, s in smp_stages.items() if s.startswith("sample")}}   # progress text "scene 2 of 4"
    return g, stages


def lipsync_scale(quality):
    return 2.0 if QUALITY.get(quality, 0) >= 1824 * 1024 else 1.5


def lipsync_prompt(text, n_refs, n_videos=0, ref_tags=None):
    """Wrap free text into H3's structured prompt unless the user already wrote one.
    Reference videos are tagged <Video N> as the official workflow asks; with pictures present the face comes from the pictures.
    Nothing here is added twice: if the text already carries the alignment line the model does not get a second one, and the
    two sound fields are filled with N/A only when nothing was said about sound - in the long mode the agent does write
    ambience and music, and "N/A" under such a scene contradicts it, which is the failure this model punishes hardest."""
    if "integrated_multimodal_description" in text:
        return text
    # The head must name the numbers the text really carries BEFORE the places are recounted:
    # a range 1..n lied whenever a row had a hole, and the model trusted it and invented faces.
    tags = list(ref_tags) if ref_tags else list(range(1, (n_refs or 0) + 1))
    refs = " ".join(f"<Picture {i}> (from [Shot 1]) is fully referenced." for i in tags)
    if n_videos:
        vids = ", ".join(f"<Video {i}>" for i in range(1, n_videos + 1))
        refs += f" {vids} {'is' if n_videos == 1 else 'are'} referenced for motion, camera and setting only."
        if tags:
            refs += " The faces and identities must match the reference pictures exactly."
    # Сценарист иногда пишет поля звука через дефис ("non-diegetic_music"). Движок понимает
    # только подчёркивание, и прежний поиск такую строку не находил: она оставалась внутри
    # описания, а сверху добавлялась вторая, пустая - сцена уходила с двумя противоречивыми
    # строками. Теперь находятся оба написания, убираются из текста и ставятся на место в
    # эталонном порядке: описание, overall_soundscape, non_diegetic_music.
    fields = {}
    for name in ("overall_soundscape", "non_diegetic_music"):
        pat = name.replace("_", "[-_]")
        m = re.search(rf"(?im)^[ \t]*{pat}[ \t]*:[ \t]*(.+?)[ \t]*$", text)
        if m and m.group(1).strip():
            fields[name] = m.group(1).strip()
        text = re.sub(rf"(?im)^[ \t]*{pat}[ \t]*:.*$\n?", "", text).strip()
    low = text.lower()
    parts = [] if "for the target video" in low else [
        f"For the target video, at 0.00 seconds into the target video, {refs}"]
    parts.append(f"integrated_multimodal_description: [Shot 1] {text}")
    for name in ("overall_soundscape", "non_diegetic_music"):
        if name in fields:
            parts.append(f"{name}: {fields[name]}")
        elif not re.search(name.replace("_", "[-_]"), low):
            parts.append(f"{name}: N/A")
    return "\n\n".join(parts)


def lipsync_graph(m, prompt, width, height, seconds, seed, audio, ref_images, scale, ref_size="max", extra_loras=()):
    """MiniMax H3 Singularity Ref2V + Audio Lock, two passes.

    width/height are pass 1 size; pass 2 upscales the latent by `scale`.
    `audio` is the already trimmed clip; the video length follows it.
    ref_size: "max" (best identity, several times slower) or "match" (refs scaled to the video area).
    """
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {
            "unet_name": m["lipsync_unet"], "weight_dtype": "default"}},
        # the original workflow uses KJNodes' SageAttention patch; the built-in INT8 attention
        # needs no extra install (sageattention is hard to set up on Windows)
        "2": {"class_type": "ModelAttentionBackend", "inputs": {
            "model": ["1", 0], "attention": "comfy kitchen attention"}},
        "3": {"class_type": "LoraLoaderModelOnly", "inputs": {
            "model": ["2", 0], "lora_name": m["ref2v_turbo_lora"], "strength_model": 0.55}},
        "4": {"class_type": "CLIPLoader", "inputs": {
            "clip_name": m["text_encoder"], "type": "minimax", "device": "default"}},
        "5": {"class_type": "VAELoader", "inputs": {"vae_name": m["video_vae"]}},
        "6": {"class_type": "VAELoader", "inputs": {"vae_name": m["audio_vae"]}},
        "7": {"class_type": "LoadAudio", "inputs": {"audio": audio}},
        "8": {"class_type": "MiniMaxH3ReferenceToVideo", "inputs": {
            "clip": ["4", 0], "vae": ["5", 0], "audio_vae": ["6", 0], "prompt": prompt,
            "width": width, "height": height, "length": frames(seconds), "ref_image_size": ref_size}},
        # Порядок узлов такой же, как в исходном шаблоне источника
        # (workflows/MiniMaxH3_NativeAudio_MusicVideo_TEMPLATE.json): там выход замка идёт и в
        # BasicScheduler, и в BasicGuider. Замок КЛОНИРУЕТ модель и включает флаг
        # minimax_h3_lock_audio_clean (ComfyUI-H3-NativeAudioLock/nodes.py:67-72), поэтому всё,
        # что правит модель - attention и все LoRA - стоит ДО замка (нода 3): денуазер получает
        # копию модели из замка, и иначе LoRA до сэмплера просто не доходят. На этой сборке
        # ComfyUI флаг никто не читает (comfy/, comfy_extras/, custom_nodes/ проверены), так что
        # звук фактически держит нулевая маска самого замка (nodes.py:63-65) - порядок при этом
        # обязан совпадать с источником.
        "9": {"class_type": "MiniMaxH3NativeAudioLock", "inputs": {
            "model": ["3", 0], "av_latent": ["8", 1], "audio_vae": ["6", 0], "audio": ["7", 0]}},
        "10": {"class_type": "BasicScheduler", "inputs": {
            "model": ["9", 0], "scheduler": "beta", "steps": 12, "denoise": 1.0}},
        "11": {"class_type": "SplitSigmas", "inputs": {"sigmas": ["10", 0], "step": 8}},
        "12": {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}},
        "13": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
        # и гидер, и расписание шагов берут одну и ту же модель - выход замка (нода 9), как в
        # исходном шаблоне; один проход сэмплера не должен считать шаги по одной модели, а
        # шагов денуазера - по другой. CLIP и VAE (ноды 4/5/6) замок не трогает: conditioning
        # и декод остаются со своими загрузчиками, точное аудио уходит в CreateVideo (нода 21)
        # вторым выходом замка
        "14": {"class_type": "BasicGuider", "inputs": {"model": ["9", 0], "conditioning": ["8", 0]}},
        # pass 1
        "15": {"class_type": "SamplerCustomAdvanced", "inputs": {
            "noise": ["12", 0], "guider": ["14", 0], "sampler": ["13", 0],
            "sigmas": ["11", 0], "latent_image": ["9", 1]}},
        # pass 2: upscale the video latent, keep the audio latent, finish the low sigmas
        "16": {"class_type": "LTXVSeparateAVLatent", "inputs": {"av_latent": ["15", 1]}},
        "17": {"class_type": upscaler_node(m["upscaler"])[0], "inputs": dict(
            {"latent": ["16", 0], "model_name": m["upscaler"],
             "mode": "scale by multiplier", "mode.scale": scale, "align": 32,
             "force_unload": True, "device": "cuda", "precision": "fp16"},
            **upscaler_node(m["upscaler"])[1])},
        "18": {"class_type": "LTXVConcatAVLatent", "inputs": {"video_latent": ["17", 0], "audio_latent": ["16", 1]}},
        "19": {"class_type": "SamplerCustomAdvanced", "inputs": {
            "noise": ["12", 0], "guider": ["14", 0], "sampler": ["13", 0],
            "sigmas": ["11", 1], "latent_image": ["18", 0]}},
        "20": {"class_type": "VAEDecode", "inputs": {"samples": ["19", 1], "vae": ["5", 0]}},
        # the saved video carries the original audio, not a regenerated one
        "21": {"class_type": "CreateVideo", "inputs": {
            "images": ["20", 0], "audio": ["9", 2], "fps": float(FPS),
            "bit_depth": "auto", "color_space": "sRGB", "codec": "none"}},
        "22": {"class_type": "SaveVideo", "inputs": {
            "video": ["21", 0], "filename_prefix": "H3Workspace/lipsync",
            "format": "auto", "format.codec": "auto"}},
    }
    for i, image in enumerate(ref_images[:9]):
        node_id = str(30 + i)
        g[node_id] = {"class_type": "LoadImage", "inputs": {"image": image}}
        g["8"]["inputs"][f"ref_images.ref_image_{i}"] = [node_id, 0]
    if extra_loras:  # optional LoRAs go in front of the speed LoRA, as in the original workflow
        g["3"]["inputs"]["model"] = _lora_chain(g, ["2", 0], list(extra_loras))

    stages = {n: "load" for n in ("1", "2", "3", "4", "5", "6", "7")}
    stages.update({n: "load" for n in g if n.isdigit() and 60 <= int(n) < 70})
    stages.update({n: "encode" for n in ["8", "9"] + [str(30 + i) for i in range(9)]})
    stages.update({"15": "sample", "16": "upscale", "17": "upscale", "18": "upscale",
                   "19": "sample2", "20": "decode", "21": "save", "22": "save"})
    return g, stages


# ---------- pictures: Krea 2 (text) and Qwen Image 2.1 (edit, character sheet) ----------

# Krea 2 works at about 1 MP only
KREA_SIZES = {"16:9": (1376, 768), "9:16": (768, 1376), "1:1": (1024, 1024), "4:3": (1184, 896),
              "3:4": (896, 1184), "3:2": (1248, 832), "2:3": (832, 1248), "21:9": (1568, 672)}
QWEN_MP = {"1": 1.0, "2": 2.0}
SHEET_SIZE = (1920, 1088)
SHEET6_SIZE = (2112, 960)  # six tall panels in one row, about 2 MP like the four-panel sheet
SHEET_BG = {"grey": "light grey", "white": "white", "black": "black"}


def krea_graph(m, prompt, width, height, seed):
    """Krea 2 Turbo, text to picture: 10 steps, CFG 1, no negative prompt (the model has none)."""
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["krea_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["krea_clip"], "type": "krea2", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": m["krea_vae"]}},
        "4": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
        "5": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["4", 0]}},
        "6": {"class_type": "EmptyLatentImage", "inputs": {"width": width, "height": height, "batch_size": 1}},
        "7": {"class_type": "KSampler", "inputs": {
            "seed": seed, "steps": 10, "cfg": 1, "sampler_name": "euler", "scheduler": "simple", "denoise": 1,
            "model": ["1", 0], "positive": ["4", 0], "negative": ["5", 0], "latent_image": ["6", 0]}},
        "8": {"class_type": "VAEDecode", "inputs": {"samples": ["7", 0], "vae": ["3", 0]}},
        "9": {"class_type": "SaveImage", "inputs": {"filename_prefix": "H3Workspace/krea", "images": ["8", 0]}},
    }
    stages = {"1": "load", "2": "load", "3": "load", "4": "encode", "5": "encode", "6": "encode",
              "7": "sample", "8": "decode", "9": "save"}
    return g, stages


KREA_REAL_SCALES = {"2k": 1.5, "4k": 2.5}


def krea_real_graph(m, prompt, width, height, seed, scale):
    """Krea 2 realism (RedCraft RedMix + Realism Engine LoRA 0.5), two passes: draw ~1 MP, enlarge the latent, refine with denoise 0.6."""
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["kreareal_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["krea_clip"], "type": "krea2", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": m["krea_vae"]}},
        "4": {"class_type": "LoraLoaderModelOnly", "inputs": {"lora_name": m["kreareal_lora"], "strength_model": 0.5, "model": ["1", 0]}},
        "5": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
        "6": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["5", 0]}},
        "7": {"class_type": "EmptyLatentImage", "inputs": {"width": width, "height": height, "batch_size": 1}},
        "8": {"class_type": "KSampler", "inputs": {
            "seed": seed, "steps": 8, "cfg": 1, "sampler_name": "euler_ancestral", "scheduler": "sgm_uniform", "denoise": 1,
            "model": ["4", 0], "positive": ["5", 0], "negative": ["6", 0], "latent_image": ["7", 0]}},
        "9": {"class_type": "LatentUpscaleBy", "inputs": {"upscale_method": "bicubic", "scale_by": scale, "samples": ["8", 0]}},
        "10": {"class_type": "KSampler", "inputs": {
            "seed": seed, "steps": 6, "cfg": 1, "sampler_name": "er_sde", "scheduler": "simple", "denoise": 0.6,
            "model": ["4", 0], "positive": ["5", 0], "negative": ["6", 0], "latent_image": ["9", 0]}},
        "11": {"class_type": "VAEDecode", "inputs": {"samples": ["10", 0], "vae": ["3", 0]}},
        "12": {"class_type": "SaveImage", "inputs": {"filename_prefix": "H3Workspace/krea_real", "images": ["11", 0]}},
    }
    stages = {"1": "load", "2": "load", "3": "load", "4": "load", "5": "encode", "6": "encode", "7": "encode",
              "8": "sample", "9": "upscale", "10": "sample2", "11": "decode", "12": "save"}
    return g, stages


def _qwen_base(m, image, megapixels, prompt, seed, size=None, extras=()):
    """The graph of the "One Image Edit" / "Character Sheet" workflows on plain ComfyUI nodes.
    `size` (width, height) gives an empty canvas of its own; otherwise the result keeps the picture's shape."""
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["qwen_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["qwen_clip"], "type": "qwen_image", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": m["qwen_vae"]}},
        "4": {"class_type": "QwenImage21Cache", "inputs": {"device": "auto", "dtype": "default", "model": ["1", 0]}},
        "5": {"class_type": "LoadImage", "inputs": {"image": image}},
        "6": {"class_type": "ImageScaleToTotalPixels", "inputs": {
            "upscale_method": "lanczos", "megapixels": megapixels, "resolution_steps": 32, "image": ["5", 0]}},
        "7": {"class_type": "TextEncodeQwenImage21", "inputs": {
            "prompt": prompt, "negative_prompt": "", "resolution": 0, "clip": ["2", 0],
            "images.image_1": ["6", 0], "vae": ["3", 0]}},
        "9": {"class_type": "KSampler", "inputs": {
            "seed": seed, "steps": 25, "cfg": 1, "sampler_name": "euler", "scheduler": "simple", "denoise": 1,
            "model": ["4", 0], "positive": ["7", 0], "negative": ["7", 1], "latent_image": ["7", 2]}},
        "10": {"class_type": "VAEDecode", "inputs": {"samples": ["9", 0], "vae": ["3", 0]}},
        "11": {"class_type": "SaveImage", "inputs": {"filename_prefix": "H3Workspace/qwen", "images": ["10", 0]}},
    }
    for k, img in enumerate(list(extras)[:2], 2):  # more reference pictures: <image2>, <image3>
        a, b = f"12{k}", f"13{k}"
        g[a] = {"class_type": "LoadImage", "inputs": {"image": img}}
        g[b] = {"class_type": "ImageScaleToTotalPixels", "inputs": {
            "upscale_method": "lanczos", "megapixels": megapixels, "resolution_steps": 32, "image": [a, 0]}}
        g["7"]["inputs"][f"images.image_{k}"] = [b, 0]
    if size:
        g["8"] = {"class_type": "EmptyLatentImage", "inputs": {"width": size[0], "height": size[1], "batch_size": 1}}
        g["9"]["inputs"]["latent_image"] = ["8", 0]
    stages = {"1": "load", "2": "load", "3": "load", "4": "load", "5": "encode", "6": "encode", "7": "encode",
              "8": "encode", "9": "sample", "10": "decode", "11": "save"}
    for k in (2, 3):
        stages[f"12{k}"] = stages[f"13{k}"] = "encode"
    return g, stages


H3IMG_MP = {"4": 4.0, "8": 8.0, "16": 16.0}   # the model is tuned for about 4 megapixels and up (2048x2048); best around 16
H3IMG_MAX_REFS = 5

def h3img_size(aspect, megapixels):
    """Width and height (multiples of 32) of the given aspect ratio and area in megapixels."""
    try:
        aw, ah = (float(x) for x in str(aspect).split(":"))
        assert aw > 0 and ah > 0
    except (ValueError, AssertionError):
        aw, ah = 1.0, 1.0
    px = megapixels * 1_000_000
    return r32(math.sqrt(px * aw / ah)), r32(math.sqrt(px * ah / aw))


def _h3img_base(m):
    return {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["h3img_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["text_encoder"], "type": "minimax", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": m["h3img_vae"]}},
        "4": {"class_type": "ModelAttentionBackend", "inputs": {"model": ["1", 0], "attention": "comfy kitchen attention"}},
    }


def h3img_t2i_graph(m, prompt, width, height, seed):
    """MiniMax H3 Image, picture by text (the official t2i workflow): 6 steps, CFG 1, no negative prompt. No prompt enhancer: the
    prompt is written by the agent's skill."""
    g = _h3img_base(m)
    g.update({
        "5": {"class_type": "MiniMaxH3ImageConditioning", "inputs": {"prompt": prompt, "width": width, "height": height,
                                                                        "clip": ["2", 0], "vae": ["3", 0]}},
        "6": {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}},
        "7": {"class_type": "BasicGuider", "inputs": {"model": ["4", 0], "conditioning": ["5", 0]}},
        "8": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
        "9": {"class_type": "BasicScheduler", "inputs": {"model": ["4", 0], "scheduler": "beta", "steps": 6, "denoise": 1.0}},
        "10": {"class_type": "SamplerCustomAdvanced", "inputs": {
            "noise": ["6", 0], "guider": ["7", 0], "sampler": ["8", 0], "sigmas": ["9", 0], "latent_image": ["5", 1]}},
        "11": {"class_type": "VAEDecode", "inputs": {"samples": ["10", 0], "vae": ["3", 0]}},
        "12": {"class_type": "SaveImage", "inputs": {"filename_prefix": "H3Workspace/h3img", "images": ["11", 0]}},
    })
    stages = {"1": "load", "2": "load", "3": "load", "4": "load", "5": "encode", "6": "encode", "7": "encode", "8": "encode",
              "9": "encode", "10": "sample", "11": "decode", "12": "save"}
    return g, stages


def h3img_edit_graph(m, prompt, images, megapixels, seed, size=None, ref_mp=None):
    """MiniMax H3 Image with reference pictures (up to H3IMG_MAX_REFS): <Picture 1> is the picture to edit (and gives the shape of the
    result unless `size` is given), the others are style / character / object references. Every picture is scaled to about
    `ref_mp` (default: `megapixels`); the size of the result follows the first picture scaled to `megapixels` (multiples of 32).
    A small `ref_mp` with a big `megapixels` gives a big clean result without feeding huge references to the model."""
    g = _h3img_base(m)
    ref_mp = ref_mp or megapixels
    stages = {"1": "load", "2": "load", "3": "load", "4": "load"}
    cond = {"prompt": prompt, "clip": ["2", 0], "vae": ["3", 0]}
    for i, name in enumerate(list(images)[:H3IMG_MAX_REFS]):
        lid, rid = f"2{i}0", f"2{i}1"
        g[lid] = {"class_type": "LoadImage", "inputs": {"image": name}}
        g[rid] = {"class_type": "ResizeImageMaskNode", "inputs": {
            "resize_type": "scale total pixels", "resize_type.megapixels": ref_mp, "scale_method": "area", "input": [lid, 0]}}
        last = rid
        if i == 0:
            src = rid
            if ref_mp != megapixels:   # the size of the result comes from the same picture at the bigger area
                g["219"] = {"class_type": "ResizeImageMaskNode", "inputs": {
                    "resize_type": "scale total pixels", "resize_type.megapixels": megapixels, "scale_method": "area", "input": [lid, 0]}}
                src = "219"
                stages["219"] = "encode"
            g["220"] = {"class_type": "ResizeImageMaskNode", "inputs": {
                "resize_type": "scale to multiple", "resize_type.multiple": 32, "scale_method": "area", "input": [src, 0]}}
            g["221"] = {"class_type": "GetImageSize", "inputs": {"image": ["220", 0]}}
            last = "220" if ref_mp == megapixels else rid   # the model gets the picture at `ref_mp`
            stages.update({"220": "encode", "221": "encode"})
        cond[f"images.image_{i}"] = [last, 0]
        stages.update({lid: "encode", rid: "encode"})
    cond["width"], cond["height"] = (size[0], size[1]) if size else (["221", 0], ["221", 1])
    g.update({
        "5": {"class_type": "MiniMaxH3ImageConditioning", "inputs": cond},
        "6": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["5", 0]}},
        "7": {"class_type": "KSampler", "inputs": {
            "seed": seed, "steps": 6, "cfg": 1, "sampler_name": "euler", "scheduler": "simple", "denoise": 1,
            "model": ["4", 0], "positive": ["5", 0], "negative": ["6", 0], "latent_image": ["5", 1]}},
        "8": {"class_type": "VAEDecode", "inputs": {"samples": ["7", 0], "vae": ["3", 0]}},
        "9": {"class_type": "SaveImage", "inputs": {"filename_prefix": "H3Workspace/h3img_edit", "images": ["8", 0]}},
    })
    stages.update({"5": "encode", "6": "encode", "7": "sample", "8": "decode", "9": "save"})
    return g, stages


H3IMG_SHEET_SIZE = (3840, 2176)    # about 8 MP: at 4 MP (the lower limit of the model) the picture is grainy, 8-16 MP is clean
H3IMG_SHEET6_SIZE = (4352, 1984)
H3IMG_FRAME_SIZE = (3328, 1856)    # one storyboard frame, about 6 MP


def h3img_tags(text):
    """The prompts written for Qwen call the pictures <image1>, <image2>; MiniMax H3 Image calls them <Picture 1>, <Picture 2>."""
    return re.sub(r"<image\s*(\d)>", r"<Picture \1>", text)


def h3img_sheet_graph(m, image, seed, headless=True, background="grey", marks="", panels=4, mp=None):
    """Character sheet from one picture on MiniMax H3 Image (the same sheet text as for Qwen, tags <Picture 1>).
    `mp`: area of the whole sheet in megapixels (the panels share it: a sheet needs 8-16 MP to look clean)."""
    prompt = h3img_tags(sheet_prompt(headless, background, marks, panels))
    size = h3img_size("11:5" if panels == 6 else "16:9", mp) if mp else (H3IMG_SHEET6_SIZE if panels == 6 else H3IMG_SHEET_SIZE)
    g, stages = h3img_edit_graph(m, prompt, [image], 2.0, seed, size)
    return g, stages, prompt


def h3img_story_graph(m, images, prompt, seed, size=H3IMG_SHEET_SIZE):
    """Storyboard as ONE picture from 1-5 pictures (character, location...): <Picture 1>, <Picture 2> in the prompt."""
    return h3img_edit_graph(m, prompt, images, 2.0, seed, size)


def h3img_frames_graph(m, refs, prompts, seed, size=H3IMG_FRAME_SIZE, line="white"):
    """The frame-by-frame storyboard on MiniMax H3 Image: every frame is its own picture, the sheet is glued from them."""
    g = _h3img_base(m)
    stages = {"1": "load", "2": "load", "3": "load", "4": "load"}
    scaled = []
    for i, img in enumerate(list(refs)[:H3IMG_MAX_REFS]):
        a, b = f"10{i}", f"11{i}"
        g[a] = {"class_type": "LoadImage", "inputs": {"image": img}}
        g[b] = {"class_type": "ResizeImageMaskNode", "inputs": {
            "resize_type": "scale total pixels", "resize_type.megapixels": 2.0, "scale_method": "area", "input": [a, 0]}}
        scaled.append(b)
        stages[a] = stages[b] = "encode"
    titles, frame_nodes = {}, []
    for i, text in enumerate(prompts):
        base = 200 + i * 10
        en, zr, ks, dc, sv = (str(base + k) for k in range(5))
        cond = {"prompt": text, "width": size[0], "height": size[1], "clip": ["2", 0], "vae": ["3", 0]}
        for k, b in enumerate(scaled):
            cond[f"images.image_{k}"] = [b, 0]
        g[en] = {"class_type": "MiniMaxH3ImageConditioning", "inputs": cond}
        g[zr] = {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": [en, 0]}}
        g[ks] = {"class_type": "KSampler", "inputs": {
            "seed": seed + i, "steps": 6, "cfg": 1, "sampler_name": "euler", "scheduler": "simple", "denoise": 1,
            "model": ["4", 0], "positive": [en, 0], "negative": [zr, 0], "latent_image": [en, 1]}}
        g[dc] = {"class_type": "VAEDecode", "inputs": {"samples": [ks, 0], "vae": ["3", 0]}}
        g[sv] = {"class_type": "SaveImage", "inputs": {"filename_prefix": "H3Workspace/story_frame", "images": [dc, 0]}}
        stages.update({en: "encode", zr: "encode", ks: "sample", dc: "decode", sv: "save"})
        titles[sv] = f"Кадр {i + 1}"
        frame_nodes.append([dc, 0])
    _glue(g, stages, titles, frame_nodes, line)
    return g, stages, titles


def is_flux3(name):
    """FLUX.3 klein needs its text encoder loaded as «flux3» and runs 16 steps without guidance."""
    return "flux3" in str(name or "").lower()


def flux_steps(m):
    """Both klein checkpoints are distilled, but for different step counts: FLUX.2 was distilled to 4,
       the author of FLUX.3 says its distilled checkpoint wants 16. Hard-coding 4 for both gave the new
       model a washed, unfinished picture, so the chosen weights decide here."""
    return 16 if is_flux3(m.get("flux_unet", "")) else 4


def flux_t2i_graph(m, prompt, width, height, seed):
    """FLUX.2 klein 4B (distilled), picture by text: 4 steps, CFG 1, no negative prompt."""
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["flux_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["flux_clip3"] if is_flux3(m["flux_unet"]) else m["flux_clip"], "type": "flux3" if is_flux3(m["flux_unet"]) else "flux2", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": m["flux_vae"]}},
        "4": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
        "5": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["4", 0]}},
        "6": {"class_type": "CFGGuider", "inputs": {"model": ["1", 0], "positive": ["4", 0], "negative": ["5", 0], "cfg": 1}},
        "7": {"class_type": "EmptyFlux2LatentImage", "inputs": {"width": width, "height": height, "batch_size": 1}},
        "8": {"class_type": "Flux2Scheduler", "inputs": {"steps": flux_steps(m), "width": width, "height": height}},
        "9": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
        "10": {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}},
        "11": {"class_type": "SamplerCustomAdvanced", "inputs": {
            "noise": ["10", 0], "guider": ["6", 0], "sampler": ["9", 0], "sigmas": ["8", 0], "latent_image": ["7", 0]}},
        "12": {"class_type": "VAEDecode", "inputs": {"samples": ["11", 0], "vae": ["3", 0]}},
        "13": {"class_type": "SaveImage", "inputs": {"filename_prefix": "H3Workspace/flux_t2i", "images": ["12", 0]}},
    }
    stages = {"1": "load", "2": "load", "3": "load", "4": "encode", "5": "encode", "6": "encode", "7": "encode",
              "8": "encode", "9": "encode", "10": "encode", "11": "sample", "12": "decode", "13": "save"}
    return g, stages


def qwen_t2i_graph(m, prompt, negative, width, height, seed):
    """Qwen Image 2.1, picture by text (no reference). With a negative prompt CFG goes above 1 so that it works."""
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["qwen_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["qwen_clip"], "type": "qwen_image", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": m["qwen_vae"]}},
        "4": {"class_type": "QwenImage21Cache", "inputs": {"device": "auto", "dtype": "default", "model": ["1", 0]}},
        "7": {"class_type": "TextEncodeQwenImage21", "inputs": {
            "prompt": prompt, "negative_prompt": negative, "resolution": 0, "clip": ["2", 0], "vae": ["3", 0]}},
        "8": {"class_type": "EmptyLatentImage", "inputs": {"width": width, "height": height, "batch_size": 1}},
        "9": {"class_type": "KSampler", "inputs": {
            "seed": seed, "steps": 25, "cfg": 3 if negative.strip() else 1, "sampler_name": "euler", "scheduler": "simple", "denoise": 1,
            "model": ["4", 0], "positive": ["7", 0], "negative": ["7", 1], "latent_image": ["8", 0]}},
        "10": {"class_type": "VAEDecode", "inputs": {"samples": ["9", 0], "vae": ["3", 0]}},
        "11": {"class_type": "SaveImage", "inputs": {"filename_prefix": "H3Workspace/qwen_t2i", "images": ["10", 0]}},
    }
    stages = {"1": "load", "2": "load", "3": "load", "4": "load", "7": "encode", "8": "encode",
              "9": "sample", "10": "decode", "11": "save"}
    return g, stages


STORY_SIZE = (1920, 1088)


def qwen_story_graph(m, images, prompt, seed, size=STORY_SIZE):
    """Storyboard from 1-3 pictures (character, location...) on Qwen Image 2.1: <image1>, <image2> in the prompt."""
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["qwen_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["qwen_clip"], "type": "qwen_image", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": m["qwen_vae"]}},
        "4": {"class_type": "QwenImage21Cache", "inputs": {"device": "auto", "dtype": "default", "model": ["1", 0]}},
    }
    enc = {"prompt": prompt, "negative_prompt": "", "resolution": 0, "clip": ["2", 0], "vae": ["3", 0]}
    stages = {"1": "load", "2": "load", "3": "load", "4": "load"}
    for i, img in enumerate(images, 1):
        a, b = f"10{i}", f"11{i}"
        g[a] = {"class_type": "LoadImage", "inputs": {"image": img}}
        g[b] = {"class_type": "ImageScaleToTotalPixels", "inputs": {
            "upscale_method": "lanczos", "megapixels": 1.0, "resolution_steps": 32, "image": [a, 0]}}
        enc[f"images.image_{i}"] = [b, 0]
        stages[a] = stages[b] = "encode"
    g["7"] = {"class_type": "TextEncodeQwenImage21", "inputs": enc}
    g["8"] = {"class_type": "EmptyLatentImage", "inputs": {"width": size[0], "height": size[1], "batch_size": 1}}
    g["9"] = {"class_type": "KSampler", "inputs": {
        "seed": seed, "steps": 25, "cfg": 1, "sampler_name": "euler", "scheduler": "simple", "denoise": 1,
        "model": ["4", 0], "positive": ["7", 0], "negative": ["7", 1], "latent_image": ["8", 0]}}
    g["10"] = {"class_type": "VAEDecode", "inputs": {"samples": ["9", 0], "vae": ["3", 0]}}
    g["11"] = {"class_type": "SaveImage", "inputs": {"filename_prefix": "H3Workspace/qwen_story", "images": ["10", 0]}}
    stages.update({"7": "encode", "8": "encode", "9": "sample", "10": "decode", "11": "save"})
    return g, stages


FRAME_COLS = {2: 2, 3: 3, 4: 2, 6: 3, 8: 4, 9: 3}  # frames -> columns of the sheet (rows follow)
FRAME_SIZE = (1376, 768)
FRAME_LINE = {"white": ("white", 6), "black": ("black", 4), "none": ("white", 0)}


def _glue(g, stages, titles, frame_nodes, line):
    """Glue the decoded frames into one sheet with ImageStitch (exact thin line), saved as "Лист раскадровки"."""
    n = len(frame_nodes)
    color, gap = FRAME_LINE.get(line, FRAME_LINE["white"])
    cols = FRAME_COLS.get(n, n)
    rows = [frame_nodes[k:k + cols] for k in range(0, n, cols)]
    row_out = []
    for r, items in enumerate(rows):
        cur = items[0]
        for k, nxt in enumerate(items[1:]):
            nid = f"4{r}{k}"
            g[nid] = {"class_type": "ImageStitch", "inputs": {
                "image1": cur, "direction": "right", "match_image_size": True, "spacing_width": gap, "spacing_color": color, "image2": nxt}}
            stages[nid] = "decode"
            cur = [nid, 0]
        row_out.append(cur)
    cur = row_out[0]
    for r, nxt in enumerate(row_out[1:]):
        nid = f"49{r}"
        g[nid] = {"class_type": "ImageStitch", "inputs": {
            "image1": cur, "direction": "down", "match_image_size": True, "spacing_width": gap, "spacing_color": color, "image2": nxt}}
        stages[nid] = "decode"
        cur = [nid, 0]
    g["500"] = {"class_type": "SaveImage", "inputs": {"filename_prefix": "H3Workspace/story_sheet", "images": cur}}
    stages["500"] = "save"
    titles["500"] = "Лист раскадровки"


def flux_frames_graph(m, refs, prompts, seed, size=FRAME_SIZE, line="white"):
    """Storyboard frame by frame on FLUX.2 klein: every frame is its own picture (saved separately, full size) and the
    sheet is glued from them by ImageStitch with an exact thin line, so there are no margins or double frames."""
    n = len(prompts)
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["flux_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["flux_clip3"] if is_flux3(m["flux_unet"]) else m["flux_clip"], "type": "flux3" if is_flux3(m["flux_unet"]) else "flux2", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": m["flux_vae"]}},
        "13": {"class_type": "EmptyFlux2LatentImage", "inputs": {"width": size[0], "height": size[1], "batch_size": 1}},
        "14": {"class_type": "Flux2Scheduler", "inputs": {"steps": flux_steps(m), "width": size[0], "height": size[1]}},
        "15": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
        "8": {"class_type": "CLIPTextEncode", "inputs": {"text": "", "clip": ["2", 0]}},
    }
    stages = {"1": "load", "2": "load", "3": "load", "13": "encode", "14": "encode", "15": "encode", "8": "encode"}
    lat = []
    for i, img in enumerate(refs[:3], 1):
        a, b, v = f"10{i}", f"11{i}", f"12{i}"
        g[a] = {"class_type": "LoadImage", "inputs": {"image": img}}
        g[b] = {"class_type": "ImageScaleToTotalPixels", "inputs": {
            "upscale_method": "lanczos", "megapixels": 1.0, "resolution_steps": 16, "image": [a, 0]}}
        g[v] = {"class_type": "VAEEncode", "inputs": {"pixels": [b, 0], "vae": ["3", 0]}}
        lat.append(v)
        for k in (a, b, v):
            stages[k] = "encode"
    g["9"] = {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["8", 0]}}
    neg = ["9", 0]
    for j, v in enumerate(lat):  # the negative side does not depend on the frame: build it once
        nid = f"15{j}"
        g[nid] = {"class_type": "ReferenceLatent", "inputs": {"conditioning": neg, "latent": [v, 0]}}
        neg = [nid, 0]
        stages[nid] = "encode"
    stages["9"] = "encode"
    titles, frame_nodes = {}, []
    for i, text in enumerate(prompts):
        base = 200 + i * 10
        t = str(base)
        g[t] = {"class_type": "CLIPTextEncode", "inputs": {"text": text, "clip": ["2", 0]}}
        pos = [t, 0]
        for j, v in enumerate(lat):
            nid = str(base + 1 + j)
            g[nid] = {"class_type": "ReferenceLatent", "inputs": {"conditioning": pos, "latent": [v, 0]}}
            pos = [nid, 0]
            stages[nid] = "encode"
        gd, nz, sm, dc, sv = (str(base + k) for k in (5, 6, 7, 8, 9))
        g[gd] = {"class_type": "CFGGuider", "inputs": {"model": ["1", 0], "positive": pos, "negative": neg, "cfg": 1}}
        g[nz] = {"class_type": "RandomNoise", "inputs": {"noise_seed": seed + i}}
        g[sm] = {"class_type": "SamplerCustomAdvanced", "inputs": {
            "noise": [nz, 0], "guider": [gd, 0], "sampler": ["15", 0], "sigmas": ["14", 0], "latent_image": ["13", 0]}}
        g[dc] = {"class_type": "VAEDecode", "inputs": {"samples": [sm, 0], "vae": ["3", 0]}}
        g[sv] = {"class_type": "SaveImage", "inputs": {"filename_prefix": "H3Workspace/story_frame", "images": [dc, 0]}}
        stages.update({t: "encode", gd: "encode", nz: "encode", sm: "sample", dc: "decode", sv: "save"})
        titles[sv] = f"Кадр {i + 1}"
        frame_nodes.append([dc, 0])
    _glue(g, stages, titles, frame_nodes, line)
    return g, stages, titles


def qwen_frames_graph(m, refs, prompts, seed, size=FRAME_SIZE, line="white"):
    """The same frame-by-frame storyboard on Qwen Image 2.1 (slower than FLUX, no commercial license)."""
    n = len(prompts)
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["qwen_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["qwen_clip"], "type": "qwen_image", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": m["qwen_vae"]}},
        "4": {"class_type": "QwenImage21Cache", "inputs": {"device": "auto", "dtype": "default", "model": ["1", 0]}},
        "8": {"class_type": "EmptyLatentImage", "inputs": {"width": size[0], "height": size[1], "batch_size": 1}},
    }
    stages = {"1": "load", "2": "load", "3": "load", "4": "load", "8": "encode"}
    scaled = []
    for i, img in enumerate(refs[:3], 1):
        a, b = f"10{i}", f"11{i}"
        g[a] = {"class_type": "LoadImage", "inputs": {"image": img}}
        g[b] = {"class_type": "ImageScaleToTotalPixels", "inputs": {
            "upscale_method": "lanczos", "megapixels": 1.0, "resolution_steps": 32, "image": [a, 0]}}
        scaled.append(b)
        stages[a] = stages[b] = "encode"
    titles, frame_nodes = {}, []
    for i, text in enumerate(prompts):
        base = 200 + i * 10
        en, ks, dc, sv = (str(base + k) for k in (0, 1, 2, 3))
        enc = {"prompt": text, "negative_prompt": "", "resolution": 0, "clip": ["2", 0], "vae": ["3", 0]}
        for k, b in enumerate(scaled, 1):
            enc[f"images.image_{k}"] = [b, 0]
        g[en] = {"class_type": "TextEncodeQwenImage21", "inputs": enc}
        g[ks] = {"class_type": "KSampler", "inputs": {
            "seed": seed + i, "steps": 25, "cfg": 1, "sampler_name": "euler", "scheduler": "simple", "denoise": 1,
            "model": ["4", 0], "positive": [en, 0], "negative": [en, 1], "latent_image": ["8", 0]}}
        g[dc] = {"class_type": "VAEDecode", "inputs": {"samples": [ks, 0], "vae": ["3", 0]}}
        g[sv] = {"class_type": "SaveImage", "inputs": {"filename_prefix": "H3Workspace/story_frame", "images": [dc, 0]}}
        stages.update({en: "encode", ks: "sample", dc: "decode", sv: "save"})
        titles[sv] = f"Кадр {i + 1}"
        frame_nodes.append([dc, 0])
    _glue(g, stages, titles, frame_nodes, line)
    return g, stages, titles


def flux_story_graph(m, images, prompt, seed, size=STORY_SIZE):
    """Storyboard from 1-3 pictures on FLUX.2 klein: every picture is one more ReferenceLatent (image 1, image 2 ...)."""
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["flux_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["flux_clip3"] if is_flux3(m["flux_unet"]) else m["flux_clip"], "type": "flux3" if is_flux3(m["flux_unet"]) else "flux2", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": m["flux_vae"]}},
        "7": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
        "8": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["7", 0]}},
    }
    stages = {"1": "load", "2": "load", "3": "load", "7": "encode", "8": "encode"}
    pos, neg = ["7", 0], ["8", 0]
    for i, img in enumerate(images, 1):
        a, b, v, rp, rn = f"10{i}", f"11{i}", f"12{i}", f"13{i}", f"14{i}"
        g[a] = {"class_type": "LoadImage", "inputs": {"image": img}}
        g[b] = {"class_type": "ImageScaleToTotalPixels", "inputs": {
            "upscale_method": "lanczos", "megapixels": 1.0, "resolution_steps": 16, "image": [a, 0]}}
        g[v] = {"class_type": "VAEEncode", "inputs": {"pixels": [b, 0], "vae": ["3", 0]}}
        g[rp] = {"class_type": "ReferenceLatent", "inputs": {"conditioning": pos, "latent": [v, 0]}}
        g[rn] = {"class_type": "ReferenceLatent", "inputs": {"conditioning": neg, "latent": [v, 0]}}
        pos, neg = [rp, 0], [rn, 0]
        for k in (a, b, v, rp, rn):
            stages[k] = "encode"
    g["12"] = {"class_type": "CFGGuider", "inputs": {"model": ["1", 0], "positive": pos, "negative": neg, "cfg": 1}}
    g["13"] = {"class_type": "EmptyFlux2LatentImage", "inputs": {"width": size[0], "height": size[1], "batch_size": 1}}
    g["14"] = {"class_type": "Flux2Scheduler", "inputs": {"steps": flux_steps(m), "width": size[0], "height": size[1]}}
    g["15"] = {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}}
    g["16"] = {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}}
    g["17"] = {"class_type": "SamplerCustomAdvanced", "inputs": {
        "noise": ["16", 0], "guider": ["12", 0], "sampler": ["15", 0], "sigmas": ["14", 0], "latent_image": ["13", 0]}}
    g["18"] = {"class_type": "VAEDecode", "inputs": {"samples": ["17", 0], "vae": ["3", 0]}}
    g["19"] = {"class_type": "SaveImage", "inputs": {"filename_prefix": "H3Workspace/flux_story", "images": ["18", 0]}}
    stages.update({"12": "encode", "13": "encode", "14": "encode", "15": "encode", "16": "encode",
                   "17": "sample", "18": "decode", "19": "save"})
    return g, stages


def flux_edit_graph(m, prompt, image, megapixels, seed, extras=(), size=None):
    """FLUX.2 klein 4B (distilled), edit a picture: the official ComfyUI template on plain nodes, 4 steps, CFG 1.
    The result keeps the shape of the picture (sides in steps of 16)."""
    g = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": m["flux_unet"], "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": m["flux_clip3"] if is_flux3(m["flux_unet"]) else m["flux_clip"], "type": "flux3" if is_flux3(m["flux_unet"]) else "flux2", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": m["flux_vae"]}},
        "4": {"class_type": "LoadImage", "inputs": {"image": image}},
        "5": {"class_type": "ImageScaleToTotalPixels", "inputs": {
            "upscale_method": "lanczos", "megapixels": megapixels, "resolution_steps": 16, "image": ["4", 0]}},
        "6": {"class_type": "GetImageSize", "inputs": {"image": ["5", 0]}},
        "7": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
        "8": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["7", 0]}},
        "9": {"class_type": "VAEEncode", "inputs": {"pixels": ["5", 0], "vae": ["3", 0]}},
        "10": {"class_type": "ReferenceLatent", "inputs": {"conditioning": ["7", 0], "latent": ["9", 0]}},
        "11": {"class_type": "ReferenceLatent", "inputs": {"conditioning": ["8", 0], "latent": ["9", 0]}},
    }
    pos, neg = ["10", 0], ["11", 0]
    for k, img in enumerate(list(extras)[:2]):  # more reference pictures: image 2, image 3
        a, b, v, rp, rn = (f"{p}{k}" for p in ("30", "31", "32", "33", "34"))
        g[a] = {"class_type": "LoadImage", "inputs": {"image": img}}
        g[b] = {"class_type": "ImageScaleToTotalPixels", "inputs": {
            "upscale_method": "lanczos", "megapixels": megapixels, "resolution_steps": 16, "image": [a, 0]}}
        g[v] = {"class_type": "VAEEncode", "inputs": {"pixels": [b, 0], "vae": ["3", 0]}}
        g[rp] = {"class_type": "ReferenceLatent", "inputs": {"conditioning": pos, "latent": [v, 0]}}
        g[rn] = {"class_type": "ReferenceLatent", "inputs": {"conditioning": neg, "latent": [v, 0]}}
        pos, neg = [rp, 0], [rn, 0]
    g.update({
        "12": {"class_type": "CFGGuider", "inputs": {"model": ["1", 0], "positive": pos, "negative": neg, "cfg": 1}},
        "13": {"class_type": "EmptyFlux2LatentImage", "inputs": {"width": ["6", 0], "height": ["6", 1], "batch_size": 1}},
        "14": {"class_type": "Flux2Scheduler", "inputs": {"steps": flux_steps(m), "width": ["6", 0], "height": ["6", 1]}},
        "15": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
        "16": {"class_type": "RandomNoise", "inputs": {"noise_seed": seed}},
        "17": {"class_type": "SamplerCustomAdvanced", "inputs": {
            "noise": ["16", 0], "guider": ["12", 0], "sampler": ["15", 0], "sigmas": ["14", 0], "latent_image": ["13", 0]}},
        "18": {"class_type": "VAEDecode", "inputs": {"samples": ["17", 0], "vae": ["3", 0]}},
        "19": {"class_type": "SaveImage", "inputs": {"filename_prefix": "H3Workspace/flux", "images": ["18", 0]}},
    })
    if size:  # own size: the picture is scaled to it, the result follows
        g["5"] = {"class_type": "ImageScale", "inputs": {
            "image": ["4", 0], "upscale_method": "lanczos", "width": size[0], "height": size[1], "crop": "center"}}
    stages = {str(i): "load" for i in (1, 2, 3)}
    stages.update({str(i): "encode" for i in range(4, 17)})
    stages.update({k: "encode" for k in g if k.startswith(("30", "31", "32", "33", "34")) and len(k) == 3})
    stages.update({"17": "sample", "18": "decode", "19": "save"})
    return g, stages


def qwen_edit_size(aspect, megapixels):
    """Canvas for a chosen aspect ratio (about 1 or 2 megapixels, sides in steps of 32); None = keep the picture's own shape."""
    if aspect not in KREA_SIZES:
        return None
    w, h = KREA_SIZES[aspect]
    k = (megapixels or 1.0) ** 0.5
    return (round(w * k / 32) * 32, round(h * k / 32) * 32)


def qwen_edit_graph(m, prompt, image, megapixels, seed, size=None, extras=()):
    return _qwen_base(m, image, megapixels, prompt, seed, size, extras)


def sheet_prompt(headless=True, background="grey", marks="", panels=4):
    """Four panels: full body front (without the head by default), full body back, close-up front, close-up profile.
    Tested on Qwen Image 2.1 with a cartoon character: same style and outfit on all panels."""
    bg = SHEET_BG.get(background, "light grey")
    first = ("full-body front view, the figure has no head at all, not a mannequin and not a neck stump, the collar is "
             "simply empty and the plain background shows through the neckline, standing in a relaxed neutral pose, "
             "showing the whole outfit from the neckline to the shoes." if headless else
             "full-body front view facing the viewer, standing in a relaxed neutral pose, showing the whole outfit "
             "from head to shoes.")
    keep = "Keep the same face, hairstyle, " + (marks.strip().rstrip(".,") + ", " if marks.strip() else "") \
        + "clothing, colors, proportions and art style as in <image1> in every panel."
    if panels == 6:
        return (
            "A character reference sheet of the character from <image1>, split into six equal tall panels side by side in one "
            "row, all at the same scale, in the same art style as <image1>.\n"
            f"Panel one: {first}\n"
            "Panel two: full-body three-quarter view of the same character, turned about forty-five degrees to the left, "
            "same pose and outfit, head fully visible.\n"
            "Panel three: full-body side view in profile facing left, same pose and outfit, head fully visible.\n"
            "Panel four: full-body back view of the same character, same pose and outfit, seen from behind, head fully visible.\n"
            "Panel five: close-up head-and-shoulders portrait facing the viewer with a neutral expression.\n"
            "Panel six: close-up head-and-shoulders portrait in three-quarter view, with the same lighting and scale as panel five.\n"
            f"{keep}\n"
            f"Plain solid {bg} background, soft even lighting, no text, no labels.")
    return (
        "A character reference sheet of the character from <image1>, split into four equal panels side by side in one "
        "row, all at the same scale, in the same art style as <image1>.\n"
        f"Panel one: {first}\n"
        "Panel two: full-body back view of the same character in the same pose and outfit, seen from behind, head fully visible.\n"
        "Panel three: close-up head-and-shoulders portrait facing the viewer with a neutral expression.\n"
        "Panel four: close-up head-and-shoulders portrait in profile, with the same lighting and scale as panel three.\n"
        f"{keep}\n"
        f"Plain solid {bg} background, soft even lighting, no text, no labels.")


def qwen_sheet_graph(m, image, seed, headless=True, background="grey", marks="", panels=4):
    prompt = sheet_prompt(headless, background, marks, panels)
    size = SHEET6_SIZE if panels == 6 else SHEET_SIZE
    g, stages = _qwen_base(m, image, size[0] * size[1] / 1048576, prompt, seed, size=size)
    return g, stages, prompt


# ---------- improve quality of a finished video: SeedVR2 on plain ComfyUI nodes, one step, tiled ----------

UPSCALE_SCALES = {"1.5": 1.5, "2": 2.0}
UPSCALE_SEC_PER_MP_FRAME = 3.24  # measured on an RTX 4060 Ti 16 GB: 5 s of 1056x608 -> 1584x912 took ~10 minutes


def upscale_image_graph(m, image, scale, seed, soften=0.0):
    """The same SeedVR2 one-step enlarge for a single picture."""
    g = {
        "1": {"class_type": "LoadImage", "inputs": {"image": image}},
        "3": {"class_type": "ImageScaleBy", "inputs": {"upscale_method": "lanczos", "scale_by": scale, "image": ["1", 0]}},
        "4": {"class_type": "SeedVR2Preprocess", "inputs": {"resized_images": ["3", 0]}},
        "5": {"class_type": "VAELoader", "inputs": {"vae_name": m["seedvr_vae"]}},
        "6": {"class_type": "UNETLoader", "inputs": {"unet_name": m["seedvr_unet"], "weight_dtype": "default"}},
        "7": {"class_type": "VAEEncodeTiled", "inputs": {
            "tile_size": 512, "overlap": 128, "temporal_size": 64, "temporal_overlap": 8, "pixels": ["4", 0], "vae": ["5", 0]}},
        "8": {"class_type": "SeedVR2Conditioning", "inputs": {"model": ["6", 0], "vae_conditioning": ["7", 0]}},
        "9": {"class_type": "KSampler", "inputs": {
            "seed": seed, "steps": 1, "cfg": 1, "sampler_name": "euler", "scheduler": "simple", "denoise": 1,
            "model": ["6", 0], "positive": ["8", 0], "negative": ["8", 1], "latent_image": ["7", 0]}},
        "10": {"class_type": "VAEDecodeTiled", "inputs": {
            "tile_size": 512, "overlap": 128, "temporal_size": 64, "temporal_overlap": 8, "samples": ["9", 0], "vae": ["5", 0]}},
        "11": {"class_type": "SeedVR2PostProcessing", "inputs": {
            "color_correction_method": "lab", "images": ["10", 0], "original_resized_images": ["3", 0]}},
        "12": {"class_type": "SaveImage", "inputs": {"filename_prefix": "H3Workspace/upscale", "images": ["11", 0]}},
    }
    stages = {"1": "load", "5": "load", "6": "load", "3": "encode", "4": "encode", "7": "encode", "8": "encode",
              "9": "sample", "10": "decode", "11": "decode", "12": "save"}
    if soften:  # soft result: SeedVR2 mixed with the plain enlarged picture (less "digital" sharpness)
        g["13"] = {"class_type": "ImageBlend", "inputs": {"image1": ["11", 0], "image2": ["3", 0], "blend_factor": soften, "blend_mode": "normal"}}
        g["12"]["inputs"]["images"] = ["13", 0]
        stages["13"] = "decode"
    return g, stages


RELAY_PIXEL_SECONDS = 10 * 1376 * 768  # the whole clip is decoded in memory: about 10 s at 1376x768 is the limit (author's note)
RELAY_SEC_PER_MP_FRAME = 0.7   # the author: 5 s of 720p in ~22 s on an RTX 5090 (0.2 s per megapixel-frame); a 4060 Ti is ~3.5x slower: an estimate, not measured here


def relay_graph(m, video, seed, detail=1.0):
    """RelayVSR x2: the whole video enlarged 2x in one sampling step (ComfyUI's built-in nodes), sound and fps kept."""
    g = {
        "1": {"class_type": "LoadVideo", "inputs": {"file": video}},
        "2": {"class_type": "GetVideoComponents", "inputs": {"video": ["1", 0]}},
        "3": {"class_type": "UNETLoader", "inputs": {"unet_name": m["relayvsr_unet"], "weight_dtype": "default"}},
        "4": {"class_type": "RelayVSRConditioning", "inputs": {"model": ["3", 0], "images": ["2", 0]}},
        "5": {"class_type": "KSampler", "inputs": {
            "seed": seed, "steps": 1, "cfg": 1, "sampler_name": "euler", "scheduler": "simple", "denoise": 1,
            "model": ["3", 0], "positive": ["4", 0], "negative": ["4", 0], "latent_image": ["4", 1]}},
        "6": {"class_type": "VAELoader", "inputs": {"vae_name": m["relayvsr_vae"]}},
        "7": {"class_type": "VSRDecode", "inputs": {"vae": ["6", 0], "samples": ["5", 0], "images": ["2", 0], "detail": detail}},
        "8": {"class_type": "CreateVideo", "inputs": {"images": ["7", 0], "audio": ["2", 1], "fps": ["2", 2]}},
        "9": {"class_type": "SaveVideo", "inputs": {
            "video": ["8", 0], "filename_prefix": "H3Workspace/upscale", "format": "auto", "format.codec": "auto"}},
    }
    stages = {"1": "load", "2": "load", "3": "load", "6": "load", "4": "encode", "5": "sample", "7": "decode", "8": "save", "9": "save"}
    return g, stages


def upscale_graph(m, video, scale, seed, soften=0.0):
    g = {
        "1": {"class_type": "LoadVideo", "inputs": {"file": video}},
        "2": {"class_type": "GetVideoComponents", "inputs": {"video": ["1", 0]}},
        "3": {"class_type": "ImageScaleBy", "inputs": {"upscale_method": "lanczos", "scale_by": scale, "image": ["2", 0]}},
        "4": {"class_type": "SeedVR2Preprocess", "inputs": {"resized_images": ["3", 0]}},
        "5": {"class_type": "VAELoader", "inputs": {"vae_name": m["seedvr_vae"]}},
        "6": {"class_type": "UNETLoader", "inputs": {"unet_name": m["seedvr_unet"], "weight_dtype": "default"}},
        "7": {"class_type": "VAEEncodeTiled", "inputs": {
            "tile_size": 512, "overlap": 128, "temporal_size": 64, "temporal_overlap": 8, "pixels": ["4", 0], "vae": ["5", 0]}},
        "8": {"class_type": "SeedVR2Conditioning", "inputs": {"model": ["6", 0], "vae_conditioning": ["7", 0]}},
        "9": {"class_type": "KSampler", "inputs": {
            "seed": seed, "steps": 1, "cfg": 1, "sampler_name": "euler", "scheduler": "simple", "denoise": 1,
            "model": ["6", 0], "positive": ["8", 0], "negative": ["8", 1], "latent_image": ["7", 0]}},
        "10": {"class_type": "VAEDecodeTiled", "inputs": {
            "tile_size": 512, "overlap": 128, "temporal_size": 64, "temporal_overlap": 8, "samples": ["9", 0], "vae": ["5", 0]}},
        "11": {"class_type": "SeedVR2PostProcessing", "inputs": {
            "color_correction_method": "lab", "images": ["10", 0], "original_resized_images": ["3", 0]}},
        "12": {"class_type": "CreateVideo", "inputs": {"images": ["11", 0], "audio": ["2", 1], "fps": ["2", 2]}},
        "13": {"class_type": "SaveVideo", "inputs": {
            "video": ["12", 0], "filename_prefix": "H3Workspace/upscale", "format": "auto", "format.codec": "auto"}},
    }
    stages = {"1": "load", "2": "load", "5": "load", "6": "load", "3": "encode", "4": "encode", "7": "encode", "8": "encode",
              "9": "sample", "10": "decode", "11": "decode", "12": "save", "13": "save"}
    if soften:  # softer result: SeedVR2 mixed with the plain enlarged video (the share of the plain one is `soften`)
        g["14"] = {"class_type": "ImageBlend", "inputs": {"image1": ["11", 0], "image2": ["3", 0], "blend_factor": soften, "blend_mode": "normal"}}
        g["12"]["inputs"]["images"] = ["14", 0]
        stages["14"] = "decode"
    return g, stages
