"""The version of this build. Keep it equal to AppVersion in build/h3studio.iss and to the tag of the GitHub release.

Our own builds number above the version they are taken from: the updater offers a release only when its
number is higher. 2.0.0 is the first release of the independent repository: the program no longer
follows the fork it grew from, and UPDATE_REPO below names the releases it looks at now.
"""

APP_VERSION = "2.2.213"
UPDATE_REPO = "Sewer01/kadr"   # whose releases this program follows
# 2.2.213: Клип: ближе 3 с к другой линии (и к краю трека) маркер не ставится и линия не
#   едет - программа говорит почему, потому что короче 3 с сцена не собирается.
# 2.2.212: Клип: длины сцен перекладываются внутри куска между линиями (начало сцены на
#   маркере не двигается, длина ролика та же), движение линии меняет длины сцен сразу,
#   флаг «Сохранить общее время клипа» - своим рядом под кнопками разметки, а не в «Сцены».
# 2.0.13: the joined film's own copy fades too, and the attempt is written to the log.
# 2.2.183: 3D и 2D: режим видно в строке карточки при свёрнутой карточке, выбор
#   «Иконки / Стикеры» компактной полосой, номер варианта - общим блоком с кнопками
#   «Новый» и «Копировать» и пояснением под строкой (так же в «Изображениях»).
# 2.2.182: 2D: выбор «Иконки и персонажи / Стикеры для Telegram» - полосой вверху, третий режим
#   источника «Из видео» (герой вырезается из ролика, генерация не считается), настройки вернулись
#   к общему виду, кнопки перестали терять нажатие.
# 2.2.181: «3D» и «2D анимация»: настройки в одну строку, папка выбора Windows, режим «Стикеры для Telegram».
