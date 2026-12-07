"""What a fresh install needs: ComfyUI build, node packs, and model variants per GPU class.

Every model has a role (what the workflows use it for). A role can have several
variants; `choose_models` picks one per role from the detected hardware.
"""
import re

COMFY_VERSION = "0.47.0"  # RelayVSR + новые узлы MiniMax H3 (0.45), узел H3 Image и frontend 1.59 (0.46), ModelMergeMiniMaxH3 (0.47)
# Проверка перед подъёмом 0.46.0 -> 0.47.0 (скачаны исходники обоих тегов): ядро ничего не
# убрало (1052 имени классов -> 1083, добавлены 31 партнёрский узел), и все 75 классов ядра,
# которые встречаются в наших эталонах графов, в 0.47.0 на месте. Имена, которые наши закреплённые
# нод-паки импортируют из ядра, тоже все найдены в 0.47.0 - паки поднимаем не нужно.
MIN_DRIVER = 580  # the bundled PyTorch is built for CUDA 13
COMFY_URL = ("https://github.com/Comfy-Org/ComfyUI/releases/download/"
             f"v{COMFY_VERSION}/ComfyUI_windows_portable_nvidia.7z")
COMFY_SIZE = 2_107_960_067  # the real size of the asset (read from GitHub), so the bar and the estimate do not lie
# GitHub publishes no digest for this asset, and the value that stood here belonged to 0.44.0: keeping it
# would reject a perfectly good 0.45.0 file. The download is https from GitHub, and the archive is unpacked
# into its own folder; put a digest here once we have computed and trusted one, and it will be enforced.
COMFY_SHA256 = ""
COMFY_DIRNAME = "ComfyUI_windows_portable"

# Nodes the fast RelayVSR upscale needs: they are part of the ComfyUI core, but not of every build,
# so the mode is offered only when the running ComfyUI actually knows them (see App.relay_ready).
RELAY_CLASSES = ("RelayVSRConditioning", "VSRDecode")
LONG_MAX_SCENES = 20   # scenes in one long video; each scene is a separate render (3-15 s, up to 25 s in the scene's long mode), so this is a time budget, not a model limit

# Downloaded as GitHub archives of a fixed commit, so users need no git.
NODE_PACKS = [
    {"name": "ComfyUI-H3-NativeAudioLock", "repo": "SveSop/ComfyUI-H3-NativeAudioLock",
     "commit": "699e58e51b1c8e12b8c0f0dd55da603d870d20e6"},
    {"name": "Comfyui_Minimax_h3_latent_Upscaler", "repo": "LBH-123-AI/Comfyui_Minimax_h3_latent_Upscaler",
     "commit": "f34cadb19f10fee7e36091b690cac39b4eb40573"},
    # separates the voice from music in the lipsync audio editor
    {"name": "ComfyUI-MelBandRoFormer", "repo": "kijai/ComfyUI-MelBandRoFormer",
     "commit": "92c86854e6654f4aacc97484471af95c98ea16d4"},
    # loads reference videos at 24 fps for the references mode
    {"name": "ComfyUI-VideoHelperSuite", "repo": "Kosinkadink/ComfyUI-VideoHelperSuite",
     "commit": "775ae691ecbab6a6d09a2c186f95d130cf8a10d3"},
    # memory savers (MiniMaxChunkFeedForward, MiniMaxLowVRAMAttention) used by the long video graphs
    {"name": "ComfyUI-KJNodes", "repo": "kijai/ComfyUI-KJNodes",
     "commit": "187868f53a7d9df007dbfe85891dab41453f7933"},
    # the exact scheme of the action workflow (Prompt Mastery): a SelfLift sampler and a finishing step.
    # Both repos were read before adding: no network, no shell, no exec, no extra pip packages; commits pinned.
    {"name": "comfyui-SelfLift", "repo": "facok/comfyui-SelfLift",
     "commit": "835c3cf7919410f71f414688f049c6ca497789d0"},          # no LICENSE file in the repository
    # the exact action scheme masks every latent frame on its own; this node comes from the LTXVideo pack
    {"name": "ComfyUI-LTXVideo", "repo": "Lightricks/ComfyUI-LTXVideo",
     "commit": "ced6bad92b82f90028e1e1fd5a37527302550fc5"},
    {"name": "ComfyUI-YCNodes-MiniMax-H3", "repo": "yichengup/ComfyUI-YCNodes-MiniMax-H3",
     "commit": "efbe83f69ffa97a251a575ce42edc7bf8005da0c"},          # MIT; the version the workflow was made with
]

# Voice Lab: паки нод, которые человек ставит сам кнопкой в разделе. Их НЕТ в NODE_PACKS выше:
# голосовая модель каждого пакета весит около 2-3 ГБ, и свежей установке незачем качать их, пока
# человек не открыл раздел. Способ скачивания тот же - архив коммита с GitHub, git не нужен.
VOICE_PACK = {"name": "ComfyUI-omnivoice-tts", "repo": "Saganaki22/ComfyUI-OmniVoice-TTS",
              "commit": "3fe8e42a6d4a03628471aa1ba8506657e2e96dea"}
# «Своя интонация» (преобразование голоса): запись переозвучивается чужим голосом, слова и подача остаются
VC_PACK = {"name": "ComfyUI-Chatterbox", "repo": "wildminder/ComfyUI-Chatterbox",
           "commit": "7175b1e42d652e12482da57c1b44f74194649c4a"}
# имена нод, о которых раздел спрашивает движок: первая отвечает ещё и списком голосовых моделей
VOICE_CLASS = "OmniVoiceVoiceDesignTTS"
VOICE_CLASSES = ("OmniVoiceVoiceDesignTTS", "OmniVoiceVoiceCloneTTS", "OmniVoiceLongformTTS", "OmniVoiceMultiSpeakerTTS")
VC_CLASS = "ChatterboxVC"

# 3D-модель из одной картинки («Чисто», Trellis 2). Граф лежит в app/graphs3d/trellis.json -
# это готовый API-граф, он заходит в раздел «Свои workflow» как есть; здесь только то, чего для
# него не хватает в движке. Посторонний граф и чужие узлы: автор Yuliya1310 (minimax-h3-workspace),
# граф и пакет прочитаны перед добавлением.
TD_PACK = {"name": "sofiakholina-s_tools", "repo": "sofiakholina/sofiakholina-s_tools",
           "commit": "7a3bc7f8acd2f495aac7e27d14fc2a51b703d2e2"}
# два узла сохранения модели: всё остальное (Trellis2*, ремеш, decimate, smooth, вырезание
# фона) уже есть в ядре ComfyUI 0.47 - проверено по исходникам тега
TD_CLASSES = ("SSave3D", "SMeshClay")
TD_GRAPH = "graphs3d/trellis.json"
# файлы моделей: папка ядра, имя, размер и ссылка (Hugging Face, те же файлы, что в README
# пакета 3D-Generation). Всего 7.97 ГБ - раздел «Настройки» качает их по кнопке, а не молча.
TD_MODELS = (
    {"role": "td_unet", "folder": "diffusion_models", "file": "trellis_2_bf16.safetensors",
     "title": "3D — основная модель Trellis 2 (форма предмета)",
     "size": 10_338_297_616, "repo": "Comfy-Org/TRELLIS.2", "page": "https://huggingface.co/Comfy-Org/TRELLIS.2"},
    {"role": "td_clip", "folder": "clip_vision", "file": "dino_v3_L_naf_fp32.safetensors",
     "title": "3D — зрение модели (DINOv3, читает картинку)",
     "size": 1_215_214_176, "repo": "Comfy-Org/Pixal3D", "page": "https://huggingface.co/Comfy-Org/Pixal3D"},
    {"role": "td_vae", "folder": "vae", "file": "trellis_2_shape_vae_bf16.safetensors",
     "title": "3D — сжатие формы (VAE)",
     "size": 1_095_844_024, "repo": "Comfy-Org/Pixal3D", "page": "https://huggingface.co/Comfy-Org/Pixal3D"},
    {"role": "td_bg", "folder": "background_removal", "file": "birefnet.safetensors",
     "title": "3D — вырезание фона перед расчётом (BiRefNet)",
     "size": 444_473_596, "repo": "Comfy-Org/BiRefNet", "page": "https://huggingface.co/Comfy-Org/BiRefNet"},
)
TD_GB = round(sum(m["size"] for m in TD_MODELS) / 1e9, 1)
# Второй режим 3D - «Точно» (TripoSplat). У автора оба графа появились одним коммитом, мы же
# взяли только Trellis, поэтому в разделе был один режим вместо двух. «Точно» ближе к картинке
# и передаёт мелкие детали, считается быстрее и весит втрое меньше, но поверхность выходит
# грубее; «Чисто» - наоборот, гладкая, зато 8 ГБ и дольше. Файлы у них разные, поэтому список
# отдельный; BiRefNet общий и в «Настройках» не удваивается (роль td2_bg отдельная, файл тот же).
TD_EXACT_GRAPH = "graphs3d/triposplat.json"
# узлы, которых нет в ядре у этого режима: свои два узла сохранения те же, что у «Чисто»
TD_EXACT_CLASSES = ("SSave3D", "SMeshClay")
TD_MODELS_EXACT = (
    {"role": "td2_unet", "folder": "diffusion_models", "file": "triposplat_fp16.safetensors",
     "title": "3D «Точно» — основная модель TripoSplat (форма предмета)",
     "size": 741_106_994, "repo": "VAST-AI/TripoSplat", "page": "https://huggingface.co/VAST-AI/TripoSplat"},
    {"role": "td2_clip", "folder": "clip_vision", "file": "dino_v3_vit_h.safetensors",
     "title": "3D «Точно» — зрение модели (DINOv3 vit-h, читает картинку)",
     "size": 1_681_247_696, "repo": "VAST-AI/TripoSplat", "page": "https://huggingface.co/VAST-AI/TripoSplat"},
    {"role": "td2_vae", "folder": "vae", "file": "triposplat_vae_decoder_fp16.safetensors",
     "title": "3D «Точно» — сжатие формы (VAE-декодер)",
     "size": 576_148_442, "repo": "VAST-AI/TripoSplat", "page": "https://huggingface.co/VAST-AI/TripoSplat"},
    {"role": "td2_img", "folder": "vae", "file": "flux2-vae.safetensors",
     "title": "3D «Точно» — сжатие картинки (VAE)",
     "size": 336_213_556, "repo": "VAST-AI/TripoSplat", "page": "https://huggingface.co/VAST-AI/TripoSplat"},
    {"role": "td2_bg", "folder": "background_removal", "file": "birefnet.safetensors",
     "title": "3D «Точно» — вырезание фона перед расчётом (BiRefNet)",
     "size": 444_473_596, "repo": "Comfy-Org/BiRefNet", "page": "https://huggingface.co/Comfy-Org/BiRefNet"},
)
TD_GB_EXACT = round(sum(m["size"] for m in TD_MODELS_EXACT) / 1e9, 1)
# интерфейс не должен угадывать по префиксу роли, какие файлы относятся к играм и анимации:
# список идёт в статус, и «Настройки» рисуют из него отдельную группу. Собирается ниже, когда
# каталогу известны и файлы 3D, и файлы «2D анимации» - разделы собираются одним местом
GAME_ROLES = ()
# ссылка на файл: HF.format(repo=..., path=папка + "/3D") + "/" + имя (та же подпапка 3D, что у
# графа); HF определён ниже, поэтому сборкой ссылки занимается вызывающий код

# 2D-анимация (анимированные значки и стикеры Telegram): тот же путь, что с 3D - граф автора.
# Четыре узла, которых нет в ядре ComfyUI, делятся честно: два - свои файлы программы
# (ICON_OWN, лежат в app/icon_nodes и просто копируются в custom_nodes), два - чужие пакеты
# (ICON_PACKS). Пакеты закреплены адресом архива и его контрольной суммой: та версия, на
# которой граф проверял автор, а не «самая свежая из интернета» - завтрашний пакет может
# зарегистрировать маршрут, который уже есть в ядре, и тогда ComfyUI не запустится вовсе.
ICON_GRAPH = "graphs3d/icons.json"
ICON_CLASSES = ("MatAnyone2", "RMBG", "TelegramStickerWebM", "LoopCleanup")
ICON_OWN = ("LoopCleanup", "TelegramStickerWebM")
# Файлы, которые просит граф «2D анимации». Текст-модель и оба VAE он берёт те же, что и
# режимы видео, - они и так в списке моделей. Не хватает одной вещи: модели движения
# «первый и последний кадр». Её роль числится в играх (GAME_ROLES), поэтому файл стоит
# строкой в той же группе «Настроек», что и файлы 3D, и попадает в «Скачать комплект».
# Файлы весов MatAnyone2 (141 МБ) и модель вырезания RMBG лежат НЕ в папке моделей, а внутри
# своих пакетов узлов, - их ставит кнопка «Установить узлы», а не список моделей.
ICON_MODELS = (
    {"role": "icon_unet", "folder": "diffusion_models", "file": "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
     "title": "2D анимация — модель движения (оживляет картинку, первый и последний кадр)",
     "size": 20_970_379_616, "repo": "Comfy-Org/MiniMax-H3", "page": "https://huggingface.co/Comfy-Org/MiniMax-H3"},
)
ICON_PACKS = (
    # Файл вырезания лежит в папке моделей ядра (здесь это models/RMBG/RMBG-2.0), а не внутри
    # пакета: без него узел сам идёт за ним на Hugging Face и зависает на пустой загрузке - на
    # этом встали «анимированные значки» впервые. Префикс "@models/" означает «папка моделей».
    {"name": "comfyui-rmbg", "title": "ComfyUI-RMBG", "repo": "1038lab/ComfyUI-RMBG",
     "zip": "https://cdn.comfy.org/ailab/comfyui-rmbg/3.0.0/node.zip", "size": 3361959,
     "sha": "eb09e23f3775802483c899eb7edf225822fec08fec778b1267540bca788262d9",
     "classes": ("RMBG",), "libs": ("timm",),
     "weights": ({"file": "model.safetensors", "sub": "@models/RMBG/RMBG-2.0", "size": 884_878_856,
                  "url": "https://huggingface.co/1038lab/RMBG-2.0/resolve/main/model.safetensors"},
                 {"file": "config.json", "sub": "@models/RMBG/RMBG-2.0", "size": 405,
                  "url": "https://huggingface.co/1038lab/RMBG-2.0/resolve/main/config.json"})},
    {"name": "matanyone", "title": "ComfyUI-MatAnyone2", "repo": "pq-yang/MatAnyone2",
     "zip": "https://cdn.comfy.org/fuoumarinas/matanyone/2.1.4/node.zip", "size": 1059243,
     "sha": "e455447e4a1f5560c66d8b91ba3194a651d514aad837b9e1e30a98771c193575",
     "classes": ("MatAnyone2",), "libs": ("omegaconf",),
     "weights": ({"file": "matanyone2.pth", "sub": "checkpoint", "size": 141429115,
                  "url": "https://github.com/pq-yang/MatAnyone2/releases/download/v1.0.0/matanyone2.pth"},)},
)

# What each mode needs from custom nodes: checked in a user's own ComfyUI (a new install gets them by itself).
# `classes` are node names ComfyUI must know; `optional` ones only switch a feature on.
NODE_CHECKS = [
    {"pack": "ComfyUI-H3-NativeAudioLock", "classes": ["MiniMaxH3NativeAudioLock"], "modes": ["lipsync", "swap"],
     "optional": False, "why": "точный липсинг под ваше аудио (в замене персонажа звук тоже замораживается этой нодой)"},
    {"pack": "Comfyui_Minimax_h3_latent_Upscaler", "classes": ["MinimaxH3LatentUpscaler3D"], "modes": ["lipsync", "action"],
     "optional": False, "why": "второй проход (увеличение кадра)"},
    {"pack": "ComfyUI-MelBandRoFormer", "classes": ["MelBandRoFormerSampler", "MelBandRoFormerModelLoader"],
     "modes": ["lipsync"], "optional": True, "why": "кнопка «Отделить голос» в редакторе аудио"},
    {"pack": "ComfyUI-VideoHelperSuite", "classes": ["VHS_LoadVideo"], "modes": ["refs", "swap"],
     "optional": False, "why": "видео, в котором меняем персонажа"},
    {"pack": "ComfyUI-KJNodes", "classes": ["MiniMaxChunkFeedForward", "MiniMaxLowVRAMAttention", "ImageNoiseAugmentation"], "modes": ["long", "clipsc"],
     "optional": False, "why": "экономия видеопамяти в длинном видео и зерно плёнки в монтаже"},
    # without these two the exact action mode simply is not offered: the picture stays the same, just less clean
    {"pack": "ComfyUI-LTXVideo", "classes": ["LTXVSetVideoLatentNoiseMasks"], "modes": ["action", "actionsc"],
     "optional": True, "why": "точная копия экшн-workflow: маска движения на каждый кадр (со 2-й сцены)"},
    {"pack": "comfyui-SelfLift", "classes": ["SelfLiftH3Sampler"], "modes": ["action", "actionsc"],
     "optional": True, "why": "точный режим экшн-сцен (чище картинка)"},
    {"pack": "ComfyUI-YCNodes-MiniMax-H3", "classes": ["H3SigmaRefiner"], "modes": ["action", "actionsc"],
     "optional": True, "why": "точный режим экшн-сцен (доводочный шаг)"},
]


def node_repo(pack):
    return next(p["repo"] for p in NODE_PACKS if p["name"] == pack)


HF = "https://huggingface.co/{repo}/resolve/main/{path}"
SUB = "MinimaxH3"  # subfolder inside each model category, same as the original workflows
IMG_SUB = "Images"


def _m(repo, path, size_gb, category, name=None, sub=SUB):
    """A downloadable file. `name` is how it is saved (defaults to the file name in the repo)."""
    fname = name or path.rsplit("/", 1)[-1]
    return {"url": HF.format(repo=repo, path=path), "size": int(size_gb * 1e9), "category": category,
            "file": fname, "name": f"{sub}\\{fname}" if sub else fname}


# the same file is published under two names; either one counts as present
FILE_ALIASES = {
    "minimax_h3_latent_upscaler_3d_bf16.safetensors": ("minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors",),
    # the SelfLift upscaler of the action scheme also exists in full precision under another name
    "h3_upscaler_lms_v0.1.safetensors": ("h3_upscaler_lms_v0.1_fp32.safetensors",),
    "minimax_h3_latent_upscaler_2d_conv_v1/minimax_h3_latent_upscaler_2d_conv_v1_fp16.safetensors":
        ("minimax_h3_latent_upscaler_2d_conv_v1_fp16.safetensors",),
    "minimax_h3_latent_upscaler_2d_conv_v1/minimax_h3_latent_upscaler_2d_conv_v1_bf16.safetensors":
        ("minimax_h3_latent_upscaler_2d_conv_v1_bf16.safetensors",),
}

VARIANTS = {
    "fast_unet": {
        "int8": _m("FastVideo/FastVideo-FastH3-Comfy",
                   "diffusion_models/fastvideo_fasth3_8step_v2_pruned_int8_convrot.safetensors", 22.13, "diffusion_models"),
        # точная (bf16) версия той же модели: 44 ГБ вместо 22, качество выше, расчёт медленнее
        "bf16": _m("FastVideo/FastVideo-FastH3-Comfy",
                   "diffusion_models/fastvideo_fasth3_8step_v2_pruned_bf16.safetensors", 44.08, "diffusion_models"),
        "nvfp4": _m("FastVideo/FastVideo-FastH3-8-Step-V2-NVFP4-Comfy",
                    "diffusion_models/fastvideo_fasth3_8step_v2_pruned_nvfp4.safetensors", 13.61, "diffusion_models"),
    },
    "lipsync_unet": {
        "full": _m("WarmBloodAban/Minimax-h3_Singularity",
                   "Minimax-h3_Singularity_ref2va_v1.3_int8.safetensors", 34.0, "diffusion_models"),
        "pruned": _m("WarmBloodAban/Minimax-h3_Singularity",
                     "Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors", 20.97, "diffusion_models"),
        "lite": _m("WarmBloodAban/Minimax-h3_Singularity",
                   "Minimax-h3_Singularity_ref2va_v1.3_Pruned_w4a8.safetensors", 11.77, "diffusion_models"),
        # v2: viewers reported that v1.3 generates sound badly
        "v2": _m("WarmBloodAban/Minimax-h3_Singularity",
                 "Minimax-h3_Singularity_ref2va_v2_pruned_int8.safetensors", 20.97, "diffusion_models"),
        "v2_full": _m("WarmBloodAban/Minimax-h3_Singularity",
                      "Minimax-h3_Singularity_ref2va_v2_int8.safetensors", 34.0, "diffusion_models"),
    },
    "text_encoder": {
        "nvfp4": _m("Comfy-Org/MiniMax-H3", "text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
                    15.69, "text_encoders"),
        "int8": _m("Comfy-Org/MiniMax-H3", "text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
                   27.14, "text_encoders"),
        # полная точность читалки текста: 51 ГБ, держится в оперативной памяти
        "bf16": _m("Comfy-Org/MiniMax-H3", "text_encoders/qwen3vl_32b_minimax_h3_bf16.safetensors",
                   51.51, "text_encoders"),
    },
    "video_vae": {
        "int8": _m("Comfy-Org/MiniMax-H3", "vae/minimax_h3_video_vae_int8_convrot.safetensors", 2.81, "vae"),
        # full-precision decoder: он же отвечает за чёткость граней на готовом кадре
        "fp16": _m("Comfy-Org/MiniMax-H3", "vae/minimax_h3_video_vae_fp16.safetensors", 5.21, "vae"),
    },
    "audio_vae": {
        "fp32": _m("Comfy-Org/MiniMax-H3", "vae/minimax_h3_audio_vae_fp32.safetensors", 0.61, "vae"),
    },
    "ref2v_turbo_lora": {
        "bf16": _m("Comfy-Org/MiniMax-H3", "loras/minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors",
                   1.96, "loras"),
        # lightx2v refreshed its ref2v LoRAs (repo updated 2026-11-12); the 8-step one fits the 8 steps
        # our reference sections really run, the shipped v0.1 is a 4-step accelerator
        "v1.1_8step": _m("lightx2v/Minimax-h3-Turbo",
                         "minimax_h3_ref2v_turbo_8step_v1.1_768p_comfyui_bf16.safetensors", 1.96, "loras"),
    },
    "upscaler": {
        # same file (same sha256) the original workflow knows as minimax_h3_latent_upscaler_3d_bf16
        "bf16": _m("LBH-123-AI/Minimax_h3_latent_Upscaler",
                   "minimax_h3_latent_upscaler_3d_conv_v1/minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors",
                   0.69, "latent_upscale_models", name="minimax_h3_latent_upscaler_3d_bf16.safetensors", sub=None),
        # 2D-свёртка (2026-11-10): по проверке автора на 2500 парах она бьёт 3D на 32 из 36 масштабов,
        # меньше сдвигает цвет (16,4% против 17,9%) и отвечает на резкость 1-6: 1 = точность, 6 = детали
        "2d_fp16": _m("LBH-123-AI/Minimax_h3_latent_Upscaler",
                      "minimax_h3_latent_upscaler_2d_conv_v1/minimax_h3_latent_upscaler_2d_conv_v1_fp16.safetensors",
                      0.36, "latent_upscale_models",
                      name="minimax_h3_latent_upscaler_2d_conv_v1_fp16.safetensors", sub=None),
        "2d_bf16": _m("LBH-123-AI/Minimax_h3_latent_Upscaler",
                      "minimax_h3_latent_upscaler_2d_conv_v1/minimax_h3_latent_upscaler_2d_conv_v1_bf16.safetensors",
                      0.36, "latent_upscale_models",
                      name="minimax_h3_latent_upscaler_2d_conv_v1_bf16.safetensors", sub=None),
    },
    # Turbo-SLA (lightx2v): 4-step LoRA for the first/last frame model; used on top of FastH3 for the "fast" switch
    "sla_lora": {
        "bf16": _m("lightx2v/Minimax-h3-Turbo-SLA", "minimax_h3_fl2v_turbo_4step_v0.1_768p_sla_comfyui_bf16.safetensors",
                   1.96, "loras"),
    },
    "preview": {
        "taeh3": _m("Alissonerdx/Minimax-H3-ComfyUI", "vae_approx/taeh3.safetensors", 0.02, "vae_approx", sub=None),
    },
    # voice / music separation (MelBand RoFormer), used by the audio editor in Lipsync
    "vocal_model": {
        "fp16": _m("Kijai/MelBandRoFormer_comfy", "MelBandRoformer_fp16.safetensors", 0.456, "diffusion_models"),
    },
    # action scenes (Prompt Mastery workflow): FL2VA/Ref2VA hybrid
    "action_unet": {
        "int8": _m("smhfacct/Minimax-H3-fl2va-ref2va-hybrid-models",
                   "minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors", 20.97, "diffusion_models"),
        "lite": _m("binglingzhimeng/minimax_h3_hybrid_fl2va_ref2va_b25-49_w6a8",
                   "minimax_h3_hybrid_fl2va_ref2va_b25-49_w6a8.safetensors", 15.98, "diffusion_models"),
    },
    "speed_slider_lora": {
        "v1.1": _m("RunningHubAI/rh-h3-speed-slider-1.1-lora", "H3_speed_slider_1.1.safetensors", 0.01, "loras"),
    },
    "action_upscaler": {
        "lms": _m("Alissonerdx/Minimax-H3-ComfyUI", "latent_upscaler/h3_upscaler_lms_v0.1.safetensors",
                  0.69, "latent_upscale_models", sub=None),
    },
    # optional LoRAs for the references mode
    "realism_lora": {
        "v1": _m("fal/MiniMax-H3-Realism-People-LoRA", "h3-realism-people-t2v-i2v-r2v.safetensors", 0.13, "loras"),
    },
    "motion_repair_lora": {
        "v1": _m("JOKER141/MiniMax-H3-General-Motion-Continuity-Repair", "Motion_Repair.safetensors", 0.16, "loras"),
        # V2 of the same pack (2026-10-25): aimed at fast movement - jumps, turns, landings
        "v2": _m("JOKER141/MiniMax-H3-General-Motion-Continuity-Repair", "Motion_Repair_V2.safetensors", 0.16, "loras"),
    },
    # four-step speed-up of the teacher: the "Черновик" of Видеостудия runs on it
    "dmad_lora": {
        "v1": _m("Kijai/MiniMax-H3-experimental", "loras/minimax_h3_DMAD_4step_full_lora_avg_rank_39_bf16.safetensors", 0.34, "loras"),
    },
    # Character swap (akatz-ai): replaces a person in a video with a character from a picture
    "swap_lora": {
        "v15": _m("akatz-ai/MiniMax-H3-Character-Swap-LoRA", "h3_character_swap_v1.5.safetensors", 0.16, "loras"),
    },
    # Pika H3 Flex Turbo: 8-step HD LoRA for references; a viewer favourite for the generated sound
    "pika_lora": {
        "hd8": _m("Pika-Labs/Pika-H3-Flex-Turbo-LoRA", "pika_h3_flex_turbo_8step_hd_ref2va.safetensors", 3.91, "loras"),
    },
    # improve quality of a finished video (SeedVR2, plain ComfyUI nodes)
    "seedvr_unet": {
        "int8": _m("Comfy-Org/SeedVR2", "diffusion_models/seedvr2_3b_int8_convrot.safetensors", 3.46,
                   "diffusion_models", sub=IMG_SUB),
        "3b_fp16": _m("Comfy-Org/SeedVR2", "diffusion_models/seedvr2_3b_fp16.safetensors", 6.78,
                      "diffusion_models", sub=IMG_SUB),
    },
    "seedvr_vae": {
        "fp16": _m("Comfy-Org/SeedVR2", "vae/seedvr2_ema_vae_fp16.safetensors", 0.5, "vae", sub=IMG_SUB),
    },
    # fast video enlarge x2 in one sampling step (RelayVSR, built into ComfyUI); video only
    "relayvsr_unet": {
        "x2": _m("Comfy-Org/RelayVSR", "diffusion_models/relayvsr_x2_lightx2v_int8_convrot.safetensors", 5.16,
                 "diffusion_models", sub=IMG_SUB),
    },
    "relayvsr_vae": {
        "x2": _m("Comfy-Org/RelayVSR", "vae/relayvsr_flash_vae_x2_fp32.safetensors", 0.13, "vae", sub=IMG_SUB),
    },
    # pictures: Krea 2 (by text) and Qwen Image 2.1 (edit a picture, character sheet); both are plain ComfyUI nodes
    "krea_unet": {
        "int8": _m("Comfy-Org/Krea-2", "diffusion_models/krea2_turbo_int8_convrot.safetensors", 13.49,
                   "diffusion_models", sub=IMG_SUB),
        "bf16": _m("Comfy-Org/Krea-2", "diffusion_models/krea2_turbo_bf16.safetensors", 26.28,
                   "diffusion_models", sub=IMG_SUB),
    },
    "krea_clip": {
        "fp8": _m("Comfy-Org/Krea-2", "text_encoders/qwen3vl_4b_fp8_scaled.safetensors", 5.24,
                  "text_encoders", sub=IMG_SUB),
        "bf16": _m("Comfy-Org/Krea-2", "text_encoders/qwen3vl_4b_bf16.safetensors", 8.88,
                   "text_encoders", sub=IMG_SUB),
    },
    "krea_vae": {
        "bf16": _m("Comfy-Org/Krea-2", "vae/qwen_image_vae.safetensors", 0.25, "vae", sub=IMG_SUB),
    },
    # Krea 2 for realistic people and photos: RedCraft RedMix + the Realism Engine LoRA (two passes)
    "kreareal_unet": {
        "fp8": _m("Kerstal/krea-2_model", "redcraftKREA2RedMix_krea2Edition.safetensors", 13.14,
                  "diffusion_models", sub=IMG_SUB),
    },
    "kreareal_lora": {
        "v2": _m("uzumix/realism_engine_krea2_v2", "realism_engine_krea2_v2.safetensors", 1.56, "loras", sub=IMG_SUB),
    },
    "qwen_unet": {
        "int8": _m("Comfy-Org/Qwen-Image-2.1", "diffusion_models/qwen_image_2.1_int8_convrot.safetensors", 7.26,
                   "diffusion_models", sub=IMG_SUB),
        "bf16": _m("Comfy-Org/Qwen-Image-2.1", "diffusion_models/qwen_image_2.1_bf16.safetensors", 14.23,
                   "diffusion_models", sub=IMG_SUB),
    },
    "qwen_clip": {
        "int8": _m("Comfy-Org/Qwen-Image-2.1", "text_encoders/qwen3vl_8b_int8_convrot.safetensors", 9.35,
                   "text_encoders", sub=IMG_SUB),
        "bf16": _m("Comfy-Org/Qwen-Image-2.1", "text_encoders/qwen3vl_8b_bf16.safetensors", 17.53,
                   "text_encoders", sub=IMG_SUB),
    },
    "qwen_vae": {
        "bf16": _m("Comfy-Org/Qwen-Image-2.1", "vae/qwen_image_2.1_vae_bf16.safetensors", 0.68, "vae", sub=IMG_SUB),
    },
    # MiniMax H3 Image: picture by text and edit by up to 5 reference pictures, the same 6-step scheme.
    # W4A8 is the light one (12.5 GB, fits 16 GB cards); int8 is heavier and cleaner; bf16 - точная версия.
    "h3img_unet": {
        "w4a8": _m("Comfy-Org/MiniMax-H3-Image", "diffusion_models/minimax_h3_image_pruned_w4a8.safetensors",
                   12.55, "diffusion_models"),
        "int8": _m("Comfy-Org/MiniMax-H3-Image", "diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors",
                   20.98, "diffusion_models"),
        "bf16": _m("Comfy-Org/MiniMax-H3-Image", "diffusion_models/minimax_h3_image_pruned_bf16.safetensors",
                   40.23, "diffusion_models"),
    },
    "h3img_vae": {
        "fp16": _m("Comfy-Org/MiniMax-H3-Image", "vae/minimax_h3_image_vae_fp16.safetensors", 1.17, "vae"),
    },
    # FLUX.2 klein 4B (Apache 2.0, free for commercial use): edit a picture by text
    "flux_unet": {
        "fp8": _m("black-forest-labs/FLUX.2-klein-4b-fp8", "flux-2-klein-4b-fp8.safetensors", 4.07,
                  "diffusion_models", sub=IMG_SUB),
        # FLUX.3 klein (2026-11-02, лицензия flux-kommunity - читать перед коммерческим использованием).
        # Те же ноды, что у FLUX.2; энкодер грузится как flux3, шагов 16: чекпойнт дистиллированный
        "flux3_int8": _m("black-forest-labs/flux-3-image-klein-comfy",
                         "diffusion_models/flux3-image-klein-int8-convrot.safetensors", 5.83, "diffusion_models",
                         name="flux3-image-klein-int8-convrot.safetensors", sub=None),
        "flux3_nvfp4": _m("black-forest-labs/flux-3-image-klein-comfy",
                          "diffusion_models/flux3-image-klein-nvfp4.safetensors", 5.28, "diffusion_models",
                          name="flux3-image-klein-nvfp4.safetensors", sub=None),
    },
    "flux_clip": {
        "bf16": _m("Comfy-Org/z_image_turbo", "split_files/text_encoders/qwen_3_4b.safetensors", 8.04,
                   "text_encoders", sub=IMG_SUB),
        # FLUX.3 klein не принимает прежний энкодер: ядро падает на размере текстовых эмбеддингов,
        # у этой модели свой Qwen3-VL-4B из того же репозитория
        "flux3_qwen": _m("black-forest-labs/flux-3-image-klein-comfy",
                         "text_encoders/qwen3vl_4b_int8_convrot.safetensors", 4.86, "text_encoders",
                         name="qwen3vl_4b_flux3_int8_convrot.safetensors", sub=None),
    },
    "flux_vae": {
        "bf16": _m("Comfy-Org/flux2-dev", "split_files/vae/flux2-vae.safetensors", 0.34, "vae", sub=IMG_SUB),
    },
}

# sha256 of every model file this program downloads, exactly as Hugging Face publishes it
# (the LFS oid of the file, read through their API - nothing was downloaded to build this).
# A mirror or a damaged CDN answer must never quietly become someone else's weights.
# Files that Hugging Face keeps as plain git objects have no published sum and are not here.
MODEL_SHA256 = {
    "Comfy-Org/MiniMax-H3-Image|diffusion_models/minimax_h3_image_pruned_w4a8.safetensors":
        "517cc19b85348386f4df7c806dce80d839d0899e7cdaa3e1dbb09de964381dbb",
    "Comfy-Org/MiniMax-H3-Image|diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors":
        "83eb140f1ff95c068f8a6886e6d3f3d0d4ab2e07bb2fe6d2ef992a51146ee622",
    "Comfy-Org/MiniMax-H3-Image|vae/minimax_h3_image_vae_fp16.safetensors":
        "d80e9c2e5cfc9844869961ff5a58c9a9e52182df6bfb30b26018dd7f348721af",
    "Alissonerdx/Minimax-H3-ComfyUI|latent_upscaler/h3_upscaler_lms_v0.1.safetensors": "40d4228227146245ef2b65480b647c50222465ca125de5880f192e3259e40d59",
    "Alissonerdx/Minimax-H3-ComfyUI|vae_approx/taeh3.safetensors": "4fd022bfcab08772fe0536b17ea1a3bbb5625be11e397868d1c5d891863d4c13",
    "Comfy-Org/Krea-2|diffusion_models/krea2_turbo_int8_convrot.safetensors": "8e4eeda70dd5037ab1ba2bef6b417f9f901e26093117cf397f741fc1fdaaf3f1",
    "Comfy-Org/Krea-2|text_encoders/qwen3vl_4b_fp8_scaled.safetensors": "54bd5144df0bbc25dd6ccadfcb826b521445a1b06ae5a42570bdd2974ca87094",
    "Comfy-Org/Krea-2|vae/qwen_image_vae.safetensors": "a70580f0213e67967ee9c95f05bb400e8fb08307e017a924bf3441223e023d1f",
    "Comfy-Org/MiniMax-H3|loras/minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors": "5b9ab5ade15d0775676d01a907268a69a1468dc6033b3b0d3ded5502f3ebb84c",
    "Comfy-Org/MiniMax-H3|text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors": "35a88d51044231fe332301d7a62aa81e3f2cba62febeb446e2c1e3e0ef76f2c6",
    "Comfy-Org/MiniMax-H3|vae/minimax_h3_audio_vae_fp32.safetensors": "8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48",
    "Comfy-Org/MiniMax-H3|vae/minimax_h3_video_vae_int8_convrot.safetensors": "52a2c8c73583c86e4f41cdcce3a6ad0ea562987bc0bf3d60a0cef5f5c8e60c0e",
    "Comfy-Org/Qwen-Image-2.1|diffusion_models/qwen_image_2.1_int8_convrot.safetensors": "cb74113cb03faecd79611b01fd7fd642f0aa60d6f0b95086abee214d75eaa57d",
    "Comfy-Org/Qwen-Image-2.1|text_encoders/qwen3vl_8b_int8_convrot.safetensors": "8bfd0f6e12abf2d2d697ecc888e5e90b0d6741d6708f05799f53afa560452e8f",
    "Comfy-Org/Qwen-Image-2.1|vae/qwen_image_2.1_vae_bf16.safetensors": "bb21f7473051e1ac368515dd3f2e15cd44d7a11748ee8823e1ddca3e4876b7c9",
    "Comfy-Org/Krea-2|diffusion_models/krea2_turbo_bf16.safetensors": "78bbf8f4165eda19cea3cb06c78089221932a39e2eed8af9da741f942c47ffb3",
    "Comfy-Org/Krea-2|text_encoders/qwen3vl_4b_bf16.safetensors": "36f3ff447ef59201722e8f9ce6020c9819fdcfba6aa2608c4e09b1c0ce114e34",
    "Comfy-Org/MiniMax-H3-Image|diffusion_models/minimax_h3_image_pruned_bf16.safetensors": "a767f5325db019588b3491a93d80288d336c826a7aeb87bec67675e554367222",
    "Comfy-Org/MiniMax-H3|text_encoders/qwen3vl_32b_minimax_h3_bf16.safetensors": "600d567f6a9629c8574e8e7041b199bdd9c59a986afa7906910a81919610607d",
    "Comfy-Org/MiniMax-H3|text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors": "bc2ced0fbea64757fa9acddccfc0b3f4819d1dcf1da6c124d690d368be283923",
    "Comfy-Org/MiniMax-H3|vae/minimax_h3_video_vae_fp16.safetensors": "7c1f131492e7eddacaac9069a61b81bdd39de5cc96561e677c5eab1cdce5e522",
    "Comfy-Org/Qwen-Image-2.1|diffusion_models/qwen_image_2.1_bf16.safetensors": "89f4158d066cc33906a199fca85634f766892dd78f49b6698dabf187ac86c4bc",
    "Comfy-Org/Qwen-Image-2.1|text_encoders/qwen3vl_8b_bf16.safetensors": "68bdc82bc1b66851162ae656225e7e2068166b603db19bd5d5a3b90eb12669a9",
    "Comfy-Org/SeedVR2|diffusion_models/seedvr2_3b_fp16.safetensors": "98669fd2c06df5eca88baf68cd5c478775c8e61fc110e598c52b350145ea2660",
    "Comfy-Org/TRELLIS.2|diffusion_models/trellis_2_bf16.safetensors": "bf8ebe29f2d73722ca8a17b7aa65ef07650eb26d04799ae600482058f96921b5",
    "FastVideo/FastVideo-FastH3-Comfy|diffusion_models/fastvideo_fasth3_8step_v2_pruned_bf16.safetensors": "d44a963fc56784dc38696a40680e6aa17c6b221e80a32f01d33f9a3ccc3a2ebd",
    "Comfy-Org/RelayVSR|diffusion_models/relayvsr_x2_lightx2v_int8_convrot.safetensors": "240e75e0c17cf2845d559b25254a230ff7458f81449d7a8c5e7e3fb8275c7b3c",
    "Comfy-Org/RelayVSR|vae/relayvsr_flash_vae_x2_fp32.safetensors": "b5bb0339acb5b52545911ea29a51b4c5b805776a779222b5a14591571f42e21c",
    "Comfy-Org/SeedVR2|diffusion_models/seedvr2_3b_int8_convrot.safetensors": "c3dec8bcc5916843a8a858572970597462e1f2dc598d6dfd818f6cd40f53a157",
    "Comfy-Org/SeedVR2|vae/seedvr2_ema_vae_fp16.safetensors": "20678548f420d98d26f11442d3528f8b8c94e57ee046ef93dbb7633da8612ca1",
    "Comfy-Org/flux2-dev|split_files/vae/flux2-vae.safetensors": "d64f3a68e1cc4f9f4e29b6e0da38a0204fe9a49f2d4053f0ec1fa1ca02f9c4b5",
    "Comfy-Org/z_image_turbo|split_files/text_encoders/qwen_3_4b.safetensors": "6c671498573ac2f7a5501502ccce8d2b08ea6ca2f661c458e708f36b36edfc5a",
    "FastVideo/FastVideo-FastH3-8-Step-V2-NVFP4-Comfy|diffusion_models/fastvideo_fasth3_8step_v2_pruned_nvfp4.safetensors": "49371f21b546e59813984938a1b4fbea9348eb5003e07a01d48083efcc5a1d94",
    "FastVideo/FastVideo-FastH3-Comfy|diffusion_models/fastvideo_fasth3_8step_v2_pruned_int8_convrot.safetensors": "0922785978dc9bfe1adf27d8b291b0ca763f9f165f882e6cb297c72fbb6deda8",
    "JOKER141/MiniMax-H3-General-Motion-Continuity-Repair|Motion_Repair.safetensors": "a678a3657cefd5c2c2712f892da2f71be53c3f252e335557e918854f8abc579f",
    "Kerstal/krea-2_model|redcraftKREA2RedMix_krea2Edition.safetensors": "92e8d4eecbf4f89b30140dc231e377118823be3a30c5c04342bcf394fe27e73b",
    "Kijai/MelBandRoFormer_comfy|MelBandRoformer_fp16.safetensors": "6119aef379a6c7264e0b37db65ae1e6488b8ca4a00baf56d6d244737b8488226",
    "LBH-123-AI/Minimax_h3_latent_Upscaler|minimax_h3_latent_upscaler_3d_conv_v1/minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors": "4f57821f5837f32f7142b67d815606dbd7550f194e5c769f7d6c3f83b146a5e6",
    "Pika-Labs/Pika-H3-Flex-Turbo-LoRA|pika_h3_flex_turbo_8step_hd_ref2va.safetensors": "dfe46d972408d1094053ff1f30c720bf16176ec334962009767ab0fff29e6de2",
    "RunningHubAI/rh-h3-speed-slider-1.1-lora|H3_speed_slider_1.1.safetensors": "593b074e8eb17bf9f858c3586fc12f53038dbfdd9634e146fe34a17e2661ca40",
    "WarmBloodAban/Minimax-h3_Singularity|Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors": "412a7b126595a958964193f3b42513d7cf2df4196ef04223a0f05e3622949cce",
    "WarmBloodAban/Minimax-h3_Singularity|Minimax-h3_Singularity_ref2va_v1.3_Pruned_w4a8.safetensors": "2a319b6fafbd646c123ac12a28b1908c7468b148a8c03164172b2f72370264ec",
    "WarmBloodAban/Minimax-h3_Singularity|Minimax-h3_Singularity_ref2va_v1.3_int8.safetensors": "551915097b8727537a82f3a2c5acec965165ec84e780b3e9a5f28ce867fddf08",
    "WarmBloodAban/Minimax-h3_Singularity|Minimax-h3_Singularity_ref2va_v2_int8.safetensors": "db3ec568863db6f5ec1840210d41653afef73d4df7b0cb489c52ad458b6f8a7f",
    "WarmBloodAban/Minimax-h3_Singularity|Minimax-h3_Singularity_ref2va_v2_pruned_int8.safetensors": "d7637c2c35cd30facd9e93778c491f6d82f91c4a441aecbdb4c384a62a5f3d9f",
    "akatz-ai/MiniMax-H3-Character-Swap-LoRA|h3_character_swap_v1.5.safetensors": "8f2c3c3eba161df8d0c6099598b4730f641f5ce01e04cd16d2427cff8a35218f",
    "binglingzhimeng/minimax_h3_hybrid_fl2va_ref2va_b25-49_w6a8|minimax_h3_hybrid_fl2va_ref2va_b25-49_w6a8.safetensors": "156f0c302593777c25b49d87565b02239715b128595128ef683a759ee6ab0406",
    "black-forest-labs/FLUX.2-klein-4b-fp8|flux-2-klein-4b-fp8.safetensors": "97ed34fe0567e436200f2faee3939b88f2b5d99f8af2a4dc16532c4245c0ccb6",
    "fal/MiniMax-H3-Realism-People-LoRA|h3-realism-people-t2v-i2v-r2v.safetensors": "acc529601d2da117fb81179e76c56e488a3beab1171659d305f04fa3655b787e",
    "lightx2v/Minimax-h3-Turbo-SLA|minimax_h3_fl2v_turbo_4step_v0.1_768p_sla_comfyui_bf16.safetensors": "5cae6df40a06ea825f85fc8876c9ea1c9692c833a9af07bb8b3bac9ce2a71bac",
    "smhfacct/Minimax-H3-fl2va-ref2va-hybrid-models|minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors": "a629cfea8d89a071b140c6e1935dc9a23e72de6badc18975a2bb9e6d1423d76d",
    "uzumix/realism_engine_krea2_v2|realism_engine_krea2_v2.safetensors": "1815c6ac01216ad62f8dd17edab7c1fd31edf16c1b11434317123bae60e33257",
    "Motion_Repair_V2.safetensors": "edfa0e2858caeba7be9108883f61da8525d3c58af998c94ac7a449d9603d7574",
    "minimax_h3_latent_upscaler_2d_conv_v1_bf16.safetensors": "f35307b93a19415acf1ec544148592f2a9c76c67421db5ee41fdfbe6360ecf44",
    "minimax_h3_latent_upscaler_2d_conv_v1_fp16.safetensors": "6e0f35692784ba2376704a48a90fb07f90aef76ef21200d5525d6627a54fe909",
    "minimax_h3_ref2v_turbo_8step_v1.1_768p_comfyui_bf16.safetensors": "e56863a7524e0300729cbb7b64cc8b548d90698c1abbf7d83898b0122fbe1e81",
    "flux3-image-klein-int8-convrot.safetensors": "847d8933548afd93df4af2cac2498e70891bf28d9dae06d695f536992e168fe2",
    "flux3-image-klein-nvfp4.safetensors": "15d421e2558443fcf83ba46f3cd884d9d181c2c7a0a7bdcd2974af234a2d4f5c",
    "qwen3vl_4b_flux3_int8_convrot.safetensors": "32de113cbf8282b02cbff0794b637b9d6676da09314a1db5a30bcea9bf4ee01c",
}


LICENSES = {
    # Классы: nc — нельзя в коммерции; h3 — MiniMax H3 Community License (коммерция разрешена, но
    # продукт обязан показывать «MiniMax H3» на интерфейсе, при доходе свыше 20 млн $ в год нужно
    # письменное разрешение MiniMax, на результатах нельзя обучать чужие модели); mixed — ролики
    # ваши, а саму модель как сервис не сдавать; unknown — в карточке лицензии нет.
    "Comfy-Org/Qwen-Image-2.1": ("nc", "Qwen Image 2.1 — исследовательская лицензия: только личное использование"),
    "Comfy-Org/flux2-dev": ("nc", "FLUX.2 dev — некоммерческая лицензия"),
    "Comfy-Org/Krea-2": ("unknown", "Krea 2 Community License — условия в PDF, перед коммерцией проверьте"),
    "uzumix/realism_engine_krea2_v2": ("unknown", "лицензия не указана — для коммерции уточните у автора"),
    "RunningHubAI/rh-h3-speed-slider-1.1-lora": ("unknown", "лицензия не указана — для коммерции уточните у автора"),
    "Kijai/MelBandRoFormer_comfy": ("unknown", "лицензия не указана — для коммерции уточните у автора"),
    "Alissonerdx/Minimax-H3-ComfyUI": ("mixed", "ролики можно и в коммерции; саму LoRA как сервис не сдавать"),
    "noctrex/Huihui-Qwen3-VL-8B-Instruct-abliterated-GGUF": ("unknown", "производная модель без указанной лицензии"),
}
H3_NOTE = "MiniMax H3: в коммерческом продукте на интерфейсе должно быть указано «MiniMax H3»"
LIC_BADGE = {"nc": "нельзя в коммерцию", "unknown": "лицензия не указана",
             "mixed": "ролик можно, модель — нет", "h3": "MiniMax H3: условия"}


def license_of(url):
    """(класс, пояснение) для файла по его адресу. Пустой класс — свободная лицензия (Apache/MIT)."""
    if "huggingface.co/" not in (url or ""):
        return "", ""
    repo = url.split("huggingface.co/", 1)[1].split("/resolve/", 1)[0]
    if repo in LICENSES:
        return LICENSES[repo]
    low = repo.lower()
    if "minimax" in low or "-h3" in low or "h3-" in low or low.endswith("h3"):
        return "h3", H3_NOTE
    return "", ""


def file_sha256(url):
    """The sha256 Hugging Face publishes for this model file, or "" when we have none."""
    if "huggingface.co/" not in url or "/resolve/" not in url:
        return ""
    try:
        repo, tail = url.split("huggingface.co/", 1)[1].split("/resolve/", 1)
        _rev, path = tail.split("/", 1)
    except ValueError:
        return ""
    return MODEL_SHA256.get(f"{repo}|{path}", "")


# What a file name of each role must contain (any of these words, any case). Used only to warn when a file is picked
# by hand that does not look like the right one, and to say what to check when ComfyUI fails with a shape error.
ROLE_MARKS = {
    "fast_unet": ["fasth3", "h3"], "lipsync_unet": ["singularity", "h3"], "text_encoder": ["32b"],
    "video_vae": ["video_vae"], "audio_vae": ["audio_vae"], "ref2v_turbo_lora": ["turbo"],
    "upscaler": ["upscaler"], "preview": ["taeh3"], "action_unet": ["hybrid", "fl2va"],
    "speed_slider_lora": ["speed"], "action_upscaler": ["upscaler"], "vocal_model": ["melband"],
    "realism_lora": ["realism"], "motion_repair_lora": ["motion"], "pika_lora": ["pika"], "swap_lora": ["swap"], "sla_lora": ["sla"],
    "seedvr_unet": ["seedvr"], "seedvr_vae": ["seedvr"], "relayvsr_unet": ["relayvsr"], "relayvsr_vae": ["relayvsr"], "krea_clip": ["qwen3vl", "qwen3-vl"],
    "krea_vae": ["qwen_image", "qwen-image"], "kreareal_unet": ["krea"], "kreareal_lora": ["realism"],
    "qwen_unet": ["qwen"], "qwen_clip": ["qwen3vl", "qwen3-vl"], "qwen_vae": ["qwen"],
    "flux_unet": ["flux"], "flux_clip": ["qwen_3", "qwen3"], "flux_vae": ["flux"],
    "h3img_unet": ["h3_image", "h3-image"], "h3img_vae": ["h3_image_vae", "image_vae"],
}


def looks_right(role, filename):
    """False only when the role has a name rule and the file name breaks it."""
    marks = ROLE_MARKS.get(role)
    n = filename.replace("/", "\\").split("\\")[-1].lower()
    return not marks or any(m in n for m in marks)


def marks_text(role):
    return " или ".join(f"«{m}»" for m in ROLE_MARKS.get(role, [])[:2])


# Plain words for the "another version" choice in the Models section (only versions of the same model replace each other)
VARIANT_LABELS = {
        "flux_clip": {"bf16": "Qwen3-VL-4B · прежнее поколение",
                  "flux3_qwen": "Qwen3-VL-4B из репозитория FLUX.3 · подхватывается сам"},
"upscaler": {"bf16": "3D-свёртка · прежняя",
                 "2d_fp16": "2D-свёртка fp16 · качество (резче на замере, есть шкала резкости)",
                 "2d_bf16": "2D-свёртка bf16 · качество"},
    "motion_repair_lora": {"v1": "Исправление движения v1 · прежняя",
                           "v2": "Исправление движения v2 · качество (быстрые движения)"},
    "ref2v_turbo_lora": {"bf16": "Ref2V Turbo 4 шага v0.1 · быстрая",
                         "v1.1_8step": "Ref2V Turbo 8 шагов v1.1 · качество (свежее, 12.11)"},
    "flux_unet": {"fp8": "FLUX klein 4B fp8 · прежнее поколение",
                  "flux3_int8": "FLUX.3 klein int8 · качество",
                  "flux3_nvfp4": "FLUX.3 klein NVFP4 · быстрая"},
    "h3img_unet": {"w4a8": "лёгкая W4A8 · быстрая (12,5 ГБ)", "int8": "обычная int8 · качество (21 ГБ)"},
    "fast_unet": {"int8": "обычная int8 · качество", "nvfp4": "лёгкая NVFP4 · быстрая — только для видеокарт RTX 50-й серии"},
    "lipsync_unet": {"full": "v1.3 полная · качество (самая тяжёлая)", "pruned": "v1.3 облегчённая · быстрая", "lite": "v1.3 лёгкая · быстрая (качество ниже)",
                     "v2": "v2 облегчённая · быстрая, по отзывам звук лучше", "v2_full": "v2 полная · качество"},
    "action_unet": {"int8": "обычная int8 · качество", "lite": "лёгкая · быстрая (меньше памяти, качество чуть ниже)"}
}

# LoRA from the original action workflow that has no public download; used when the user has it
ACTION_DMAD_LORA = "minimax_h3_dmad_full_dareties_v4_step600_comfy_fro"
# the same file under the names it circulates with: the repository one and the Civitai one
ACTION_DMAD_FILES = (ACTION_DMAD_LORA + ".safetensors",
                     "minimax_h3_fl2v_lightx2v_v0.1_dareties_v4_step600_comfy_fro.safetensors")


# LoRA, сделанная для одной семьи моделей, молча портит другую: файловая LoRA для картинок Krea,
# положенная в папку loras, раньше подмешивалась и во все видео-разделы. По названию видно, для чего
# файл сделан, поэтому раздел чужой семьи его пропускает; кнопка в этом разделе включает его вручную.
LORA_FAMILY = (
    ("krea", ("krea", "realism_engine")),
    ("flux", ("flux-2", "flux2", "flux_2")),
    ("qwen", ("qwen_image", "qwen-image", "qwen image")),
    ("h3img", ("h3_image", "h3-image")),
    ("upscale", ("seedvr", "relayvsr", "lms_upscaler")),
    ("video", ("minimax_h3", "minimax-h3", "h3_", "h3-", "pika_h3", "dmad", "speed_slider",
               "motion_repair", "ref2v", "fl2v", "sla", "character_swap", "ref2va",
               "t2v", "i2v", "r2v", "singularity")),
)

MODE_FAMILY = {"video": "video", "lipsync": "video", "refs": "video", "actor": "video", "swap": "video",
               "action": "video", "actionsc": "video", "long": "video", "clipsc": "video",
               "krea": "krea", "kreareal": "krea", "qwen": "qwen", "flux": "flux", "h3img": "h3img",
               "upscale": "upscale", "relayvsr": "upscale"}


def lora_family(name):
    """Which family a LoRA file was made for, by its name; "" when the name says nothing."""
    low = str(name or "").replace("/", "\\").lower()
    for family, marks in LORA_FAMILY:
        if any(m in low for m in marks):
            return family
    return ""


def lora_fits_mode(name, mode):
    """Mix this own LoRA into the section by default? Unknown by name - yes, as before; known and of
       another family - no, until the person switches it on in that section by hand."""
    fam = lora_family(name)
    if not fam or not mode:
        return True
    return fam == MODE_FAMILY.get(mode, "")


def is_action_dmad(name):
    """Does this LoRA name mean the action acceleration file (any of its published names)?"""
    base = re.split(r"[\\/]", name or "")[-1].lower()   # ComfyUI writes subfolders with a backslash, browsers with a slash
    names = {n.lower() for n in ACTION_DMAD_FILES}
    names |= {n.replace(".safetensors", "") + " (1).safetensors" for n in names}   # a browser adds "(1)" on a repeat
    if base in names or base.replace(".safetensors", "") in {n.replace(".safetensors", "") for n in names}:
        return True
    # the file this app downloads itself (dmad_lora in VARIANTS) is not one of the historic names, so
    # the action route silently ran without it; any name of that family counts, and the family marker
    # is the same one the LoRA rows use
    own = {v["file"].lower() for v in VARIANTS.get("dmad_lora", {}).values()}
    return base in own or "dmad" in base

ROLE_TITLES = {
    "h3img_unet": "Основная модель — Изображения MiniMax H3 Image (по тексту и правка по референсам)",
    "h3img_vae": "VAE для MiniMax H3 Image",
    "fast_unet": "Основная модель — «Видео» (FastH3)",
    "lipsync_unet": "Основная модель — «Клип» (Singularity)",
    "text_encoder": "Текстовый энкодер (Qwen3-VL 32B)",
    "video_vae": "Видео VAE",
    "audio_vae": "Аудио VAE",
    "ref2v_turbo_lora": "LoRA ускорения для «Клипа»",
    "upscaler": "Апскейлер второго прохода",
    "2d_fp16": "2D-свёртка (новее, мягче цвет, есть резкость)",
    "2d_bf16": "2D-свёртка в bf16",
    "v1.1_8step": "Ref2V Turbo 8 шагов v1.1 (светлее по шагам, свежее)",
    "preview": "Декодер живого превью",
    "action_unet": "Основная модель — «Экшн-видео» (Hybrid FL2VA/Ref2VA)",
    "speed_slider_lora": "LoRA Speed Slider (экшн)",
    "action_upscaler": "Апскейлер SelfLift (экшн, точный режим)",
    "vocal_model": "Отделение голоса от музыки (MelBand RoFormer)",
    "realism_lora": "LoRA «Реализм людей» (по желанию)",
    "dmad_lora": "Ускорение черновика (DMAD, 4 шага, по желанию)",
    "motion_repair_lora": "LoRA «Исправление движения» (по желанию)",
    "swap_lora": "LoRA «Замена персонажа» (akatz-ai)",
    "pika_lora": "LoRA Pika H3 Flex Turbo (ускорение для «Видеостудии», хороший звук)",
    "sla_lora": "LoRA Turbo-SLA (быстрое ускорение для «Видео»)",
    "seedvr_unet": "Апскейлинг видео и изображений — модель SeedVR2 (3B)",
    "seedvr_vae": "Апскейлинг видео и изображений — VAE SeedVR2",
    "relayvsr_unet": "Апскейлинг видео быстро — модель RelayVSR ×2",
    "relayvsr_vae": "Апскейлинг видео быстро — VAE RelayVSR ×2",
    "krea_unet": "Основная модель — Изображение по тексту (Krea 2)",
    "krea_clip": "Текстовый энкодер Krea 2 (Qwen3-VL 4B)",
    "krea_vae": "VAE для Krea 2",
    "kreareal_unet": "Основная модель — Изображение: реализм (RedCraft, Krea 2)",
    "kreareal_lora": "LoRA Realism Engine для Krea 2 (реализм)",
    "qwen_unet": "Основная модель — «Изображения» (Qwen Image 2.1)",
    "qwen_clip": "Текстовый энкодер Qwen (Qwen3-VL 8B)",
    "qwen_vae": "VAE для Qwen Image 2.1",
    "flux_unet": "Основная модель — «Изображения» (FLUX klein)",
    "flux_clip": "Текстовый энкодер этой модели (Qwen3 4B)",
    "flux_vae": "VAE этого семейства",
}

MODE_TITLES = {"video": "Видео", "lipsync": "Клип", "refs": "Видеостудия", "actor": "Актёр", "swap": "Замена", "action": "Экшн-видео",
               "krea": "Изображение по тексту", "kreareal": "Изображение по тексту: реализм", "qwen": "Изменение изображения", "flux": "Изменение изображения: FLUX klein", "h3img": "Изображения MiniMax H3 Image (по тексту и по референсам)",
               "upscale": "Апскейлинг видео и изображений", "relayvsr": "Апскейлинг видео быстро (RelayVSR)", "long": "Киностудия",
    "actionsc": "Экшн-студия (сцены подряд)",
 "clipsc": "Клип-студия (клип по треку)"}

# Which roles each mode needs.
MODE_ROLES = {
    "video": ["fast_unet", "text_encoder", "video_vae", "audio_vae"],
    "lipsync": ["lipsync_unet", "text_encoder", "video_vae", "audio_vae", "ref2v_turbo_lora", "upscaler"],
    "refs": ["lipsync_unet", "text_encoder", "video_vae", "audio_vae", "ref2v_turbo_lora"],
    # same models as references: dialogue scenes with a voice sample, acting-first prompts
    "actor": ["lipsync_unet", "text_encoder", "video_vae", "audio_vae", "ref2v_turbo_lora"],
    "action": ["action_unet", "text_encoder", "video_vae", "audio_vae", "upscaler"],
    # the action studio: the same scene-by-scene road as the video studio, on the action model
    "actionsc": ["action_unet", "text_encoder", "video_vae", "audio_vae", "upscaler"],
    # character swap preset: same Ref2V model as References + a small swap LoRA
    "swap": ["lipsync_unet", "text_encoder", "video_vae", "audio_vae", "ref2v_turbo_lora", "swap_lora"],
    # long video / clips: scenes that continue each other (Singularity Ref2V + Pika LoRA, same files as References)
    "long": ["lipsync_unet", "text_encoder", "video_vae", "audio_vae", "pika_lora"],
 # клип-студия: та же дорога по сценам и та же модель, что у Киностудии
 "clipsc": ["lipsync_unet", "text_encoder", "video_vae", "audio_vae", "pika_lora"],
    "krea": ["krea_unet", "krea_clip", "krea_vae"],
    "kreareal": ["kreareal_unet", "kreareal_lora", "krea_clip", "krea_vae"],
    "qwen": ["qwen_unet", "qwen_clip", "qwen_vae"],
    "flux": ["flux_unet", "flux_clip", "flux_vae"],
    "h3img": ["h3img_unet", "text_encoder", "h3img_vae"],
    "upscale": ["seedvr_unet", "seedvr_vae"],
    "relayvsr": ["relayvsr_unet", "relayvsr_vae"],
}
# Small extras downloaded with a mode but not required to run it.
MODE_OPTIONAL = {
    "video": ["sla_lora"],
    "lipsync": ["realism_lora", "vocal_model"],
    "refs": ["pika_lora", "realism_lora", "motion_repair_lora"],
    "actor": ["realism_lora"],
    "swap": ["pika_lora", "realism_lora", "motion_repair_lora"],
    "action": ["speed_slider_lora", "action_upscaler"],
    "long": ["vocal_model", "dmad_lora"],
 "clipsc": ["vocal_model", "dmad_lora"],
    # точная экшн-схема берёт свою LoRA DMAD по имени файла (ACTION_DMAD_FILES), а роль dmad_lora -
    # это файл ускорения ЧЕРНОВИКА Видеостудии; черновика в Экшн-студии нет, и предлагать здесь файл,
    # который эта студия никогда не читает, значит врать человеку
    "actionsc": ["speed_slider_lora"],
}
ALL_ROLES = list(VARIANTS)

# The user's original files, for connecting to an existing ComfyUI that already has them.
DEFAULT_CHOICE = {"h3img_unet": "bf16", "h3img_vae": "fp16", "fast_unet": "bf16", "lipsync_unet": "full", "text_encoder": "int8", "video_vae": "fp16",
                  "audio_vae": "fp32", "ref2v_turbo_lora": "v1.1_8step", "upscaler": "2d_fp16", "preview": "taeh3",
                  "action_unet": "int8", "speed_slider_lora": "v1.1", "action_upscaler": "lms", "vocal_model": "fp16",
                  "realism_lora": "v1", "motion_repair_lora": "v2", "pika_lora": "hd8", "dmad_lora": "v1", "swap_lora": "v15", "sla_lora": "bf16",
                  "krea_unet": "bf16", "krea_clip": "bf16", "krea_vae": "bf16", "kreareal_unet": "fp8", "kreareal_lora": "v2",
                  "qwen_unet": "bf16", "qwen_clip": "bf16", "qwen_vae": "bf16",
                  "flux_unet": "flux3_int8", "flux_clip": "bf16", "flux_vae": "bf16",
                  "seedvr_unet": "3b_fp16", "seedvr_vae": "fp16", "relayvsr_unet": "x2", "relayvsr_vae": "x2"}

# Файлы 3D регистрируются теми же ролями, что и все остальные модели, - только тогда они
# появляются в «Настройках» → «Модели» такими же строками с настоящей кнопкой «Скачать»: тот же
# Installer, та же полоса прогресса, докачка с того же места. Режимами они не числятся (в
# MODE_ROLES их нет), поэтому ни одна установка их не качает, ни одна оценка «добавить режим» их
# не считает и ни один раздел из-за них не ругается на нехватку: в списке они помечены
# «по желанию», как LoRA, которые ставят по желанию.
for _t3d in TD_MODELS + TD_MODELS_EXACT:
    # BiRefNet у обоих режимов один и тот же файл: второй строкой в «Моделях» он висеть не
    # должен, человек бы скачивал 444 МБ дважды. Готовность режима при этом проверяет файл
    # по имени, поэтому «Точно» его видит, даже если роль не зарегистрирована.
    if _t3d["role"] == "td2_bg":
        continue
    VARIANTS[_t3d["role"]] = {"full": _m(_t3d["repo"], _t3d["folder"] + "/" + _t3d["file"],
                                         round(_t3d["size"] / 1e9, 2), _t3d["folder"])}
    VARIANTS[_t3d["role"]]["full"]["size"] = _t3d["size"]   # точный размер, а не округлённые гигабайты
    ROLE_TITLES[_t3d["role"]] = _t3d["title"]
    DEFAULT_CHOICE[_t3d["role"]] = "full"
MODE_OPTIONAL["td"] = [m["role"] for m in TD_MODELS] + [m["role"] for m in TD_MODELS_EXACT if m["role"] != "td2_bg"]

# Файл «2D анимации» регистрируется точно так же: строкой в «Настройках» → «Модели», с той же
# полосой прогресса и докачкой. Подпапка MinimaxH3 в имени совпадает с тем, что просит граф,
# поэтому скачанный файл для раздела уже на месте.
for _icn in ICON_MODELS:
    VARIANTS[_icn["role"]] = {"full": _m(_icn["repo"], _icn["folder"] + "/" + _icn["file"],
                                         round(_icn["size"] / 1e9, 2), _icn["folder"])}
    VARIANTS[_icn["role"]]["full"]["size"] = _icn["size"]
    ROLE_TITLES[_icn["role"]] = _icn["title"]
    DEFAULT_CHOICE[_icn["role"]] = "full"
MODE_OPTIONAL["icon"] = [m["role"] for m in ICON_MODELS]
# группа «Модели и анимация для игр»: файлы обоих разделов вместе, чтобы разделы собирались
# одним местом и одной кнопкой «Скачать комплект»
GAME_ROLES = (tuple(m["role"] for m in TD_MODELS)
              + tuple(m["role"] for m in TD_MODELS_EXACT if m["role"] != "td2_bg")
              + tuple(m["role"] for m in ICON_MODELS))


PROFILES = {
    "lite": {"title": "Лёгкий", "h3img_unet": "w4a8", "lipsync_unet": "lite", "action_unet": "lite",
             "about": "Самые лёгкие версии: меньше качать и меньше памяти, качество немного ниже"},
    "standard": {"title": "Стандарт", "h3img_unet": "w4a8", "lipsync_unet": "v2", "action_unet": "int8",
                 "about": "Облегчённая (pruned) Singularity v2: ~20 ГБ вместо 34, качество почти как у полной. Подходит для видеокарт 12–16 ГБ"},
    "max": {"title": "Максимум", "h3img_unet": "bf16", "lipsync_unet": "v2_full", "action_unet": "int8",
            "about": "Полные модели точных весов: Singularity v2 целиком (34 ГБ), H3 Image в bf16 - "
                     "качество выше, расчёт медленнее"},
}


def recommended_profile(hw):
    """Приоритет - качество: «Максимум» ставится всякий раз, когда полные веса куда лечь.

    ComfyUI держит не влезшее в видеопамять в оперативной, поэтому бюджет - это VRAM + RAM,
    а не одна видеопамять: 16 ГБ карты и 64 ГБ памяти хватает на полную модель, просто
    расчёт идёт медленнее. Скорость здесь сознательно вторична.
    """
    vram, ram = hw.get("vram_gb") or 0, hw.get("ram_gb") or 0
    if vram >= 16 and ram >= 48:
        return "max"
    if vram + ram >= 40:
        return "standard"
    return "lite"


def roles_for(modes, optional=True):
    # the live-preview decoder (taeh3) is no longer added here: server.preview_opts() keeps previews off, and a
    # file nothing uses must not make the setup say "models are missing" nor force a download
    roles = {r for m in modes for r in MODE_ROLES[m]}
    if optional:
        roles |= {r for m in modes for r in MODE_OPTIONAL.get(m, [])}
    return [r for r in ALL_ROLES if r in roles]


def plan_size(choice, modes):
    return sum(VARIANTS[r][choice[r]]["size"] for r in roles_for(modes))


def choose_models(hw, profile=None):
    """Pick a variant per role for this computer. Returns (choice, notes, verdict, profile).

    ComfyUI keeps what does not fit in VRAM in system RAM, so the real budget is VRAM + RAM.
    """
    vram, ram = hw.get("vram_gb") or 0, hw.get("ram_gb") or 0
    blackwell = (hw.get("compute_cap") or 0) >= 12
    profile = profile if profile in PROFILES else recommended_profile(hw)
    choice = dict(DEFAULT_CHOICE, lipsync_unet=PROFILES[profile]["lipsync_unet"],
                  action_unet=PROFILES[profile]["action_unet"],
                     h3img_unet=PROFILES[profile].get("h3img_unet", "int8"))
    notes = []

    if blackwell and vram >= 16 and ram < 48:
        choice["fast_unet"] = "nvfp4"
        notes.append("Видеокарта RTX 50-й серии, но памяти мало: для генерации видео берём NVFP4 — она легче и быстрее. "
                     "Полную bf16-версию можно выбрать вручную в «Настройках» → «Модели».")

    if hw.get("nvidia") and 0 < (hw.get("driver") or 0) < MIN_DRIVER:
        notes.insert(0, f"Драйвер видеокарты устарел ({hw['driver']:g}). Нужен {MIN_DRIVER} или новее, иначе ComfyUI не запустится — обновите драйвер.")

    cap = hw.get("compute_cap") or 0
    if not hw.get("nvidia"):
        verdict = "unsupported"
        notes.insert(0, "Приложение работает только с видеокартами NVIDIA (RTX 20-й серии и новее, от 8 ГБ памяти). "
                        "Видеокарты AMD Radeon, встроенная графика Intel и компьютеры Mac не поддерживаются.")
    elif 0 < cap < 7.5:
        verdict = "unsupported"
        notes.insert(0, "Ваша видеокарта слишком старая для этой программы. Нужна NVIDIA RTX 20-й серии или новее "
                        "(например, RTX 2060, 3060, 4060) с памятью от 8 ГБ.")
    elif vram < 8:
        verdict = "unsupported"
        notes.insert(0, f"Видеопамяти {vram:g} ГБ — для работы нужно минимум 8 ГБ (лучше 16). "
                        "На такой видеокарте генерация видео не поместится в память.")
    elif vram < 12 or ram < 32:
        verdict = "weak"
        if vram < 12:
            notes.insert(0, f"Видеопамяти {vram:g} ГБ — генерация будет медленной, лучше выбирать 480p или 720p.")
        if ram < 32:
            notes.insert(0, f"Оперативной памяти {ram:g} ГБ, а рекомендуется 32 ГБ: модели могут не поместиться, "
                            "Windows начнёт использовать файл подкачки и всё сильно замедлится.")
    else:
        verdict = "ok"
    return choice, notes, verdict, profile


MAIN_ROLE = {"video": "fast_unet", "lipsync": "lipsync_unet", "refs": "lipsync_unet", "actor": "lipsync_unet", "swap": "lipsync_unet",
             "long": "lipsync_unet", "clipsc": "lipsync_unet", "action": "action_unet", "actionsc": "action_unet", "krea": "krea_unet", "qwen": "qwen_unet", "flux": "flux_unet", "h3img": "h3img_unet",
             "upscale": "seedvr_unet", "kreareal": "kreareal_unet", "relayvsr": "relayvsr_unet", "flux": "flux_unet",
              "h3img": "h3img_unet"}
ROLE_FAMILY = {"lipsync_unet": "ref2", "fast_unet": "fast", "action_unet": "hybrid",
               "ref2v_turbo_lora": "ref2", "pika_lora": "ref2", "swap_lora": "ref2", "sla_lora": "fast", "speed_slider_lora": "hybrid"}
FAMILY_TITLE = {"ref2": "Ref2V / Singularity (Видеостудия, «Клип», Актёр)", "fast": "FastH3 («Видео»)", "hybrid": "Hybrid FL2VA/Ref2VA (экшн)"}


def model_family(filename):
    """The kind of an H3 video model by its file name (None when the name does not say)."""
    n = filename.replace("/", "\\").split("\\")[-1].lower()
    if "hybrid" in n:
        return "hybrid"
    if "ref2v" in n or "singularity" in n:
        return "ref2"
    if "fasth3" in n or "fl2v" in n:
        return "fast"
    return None


def compat_notes(mode, role, filename, compute_cap=0.0):
    """Plain-language notes about an own model file picked for `role` in `mode`: [(level, text)], level is bad / warn / info."""
    n = filename.replace("/", "\\").split("\\")[-1].lower()
    notes = []
    if n.endswith(".gguf"):
        notes.append(("bad", "Файл в формате GGUF: наши сценарии грузят обычные .safetensors, такой файл не заработает."))
    if "nvfp4" in n and compute_cap and compute_cap < 10:
        notes.append(("warn", f"Формат nvfp4 рассчитан на видеокарты RTX 50-й серии. На вашей (compute {compute_cap}) он может не запуститься или дать ошибку."))
    want = ROLE_FAMILY.get(role)
    got = model_family(filename)
    if want and got and got != want:
        notes.append(("warn", f"По названию это модель другого типа: {FAMILY_TITLE[got]}. Этот раздел рассчитан на {FAMILY_TITLE[want]}. Скорее всего, будет ошибка или плохой результат."))
    loras = [r for r in MODE_ROLES.get(mode, []) + MODE_OPTIONAL.get(mode, []) if r.endswith("_lora") and r in ROLE_FAMILY]
    if want and role == MAIN_ROLE.get(mode) and loras:
        fam = got or want
        titles = ", ".join(f"«{ROLE_TITLES.get(r, r)}»" for r in loras)
        if got and any(ROLE_FAMILY[r] != got for r in loras):
            bad = ", ".join(f"«{ROLE_TITLES.get(r, r)}»" for r in loras if ROLE_FAMILY[r] != got)
            notes.append(("warn", f"Ускоряющие файлы этого раздела ({bad}) сделаны для другого типа моделей, чем выбранный. "
                                  "Звук, губы или картинка могут разойтись. Отключите ускорение (в разделе есть «Без Pika» или «Прежнее»)."))
        elif not got:
            notes.append(("info", f"Тип выбранной модели по названию не определить. Ускоряющие файлы раздела ({titles}) сделаны для типа {FAMILY_TITLE[fam]}: "
                                  "если ваша модель того же типа, всё будет работать. Если результат плохой, отключите ускорение."))
    if not notes:
        notes.append(("info", "Название файла подходит. Это своя модель: если генерация сломается, нажмите «Вернуть встроенную»."))
    return notes


def model_entry(role, variant):
    return dict(VARIANTS[role][variant], role=role, variant=variant, title=ROLE_TITLES[role])


# modes that appeared after the first release: the app offers them once after an update
OFFER_MODES = ["flux", "long", "h3img", "clipsc"]
