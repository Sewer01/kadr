import { $, $$, copyText, toast, warn, warnSoon } from '../core/util.js';
import { postJSON } from '../core/net.js';
import { goTo } from '../core/tabs.js';
import { earlyEvents, views } from '../core/state.js';
import { setDropFile } from './slots.js';
import { micToggle } from './mic.js';
import { MODE_NAME, studioCaps } from '../core/modes.js';

/* Вставить текст в поле туда, где курсор (или в конец, если курсора нет), и сказать полю, что
   текст изменился - иначе автосохранение его не увидит. Один способ на весь интерфейс: им
   пользуется и кнопка голоса, и плашки карточек актёров. */
export function insertAtCursor(ta, text) {
  if (!ta || !text) return false;
  const s = typeof ta.selectionStart === 'number' ? ta.selectionStart : ta.value.length;
  const e = typeof ta.selectionEnd === 'number' ? ta.selectionEnd : s;
  const head = ta.value.slice(0, s), tail = ta.value.slice(e);
  const pad = !head || /[\s(]$/.test(head) ? '' : ' ';
  ta.value = head + pad + text + ' ' + tail.replace(/^\s+/, ' ');
  const at = s + pad.length + text.length + 1;
  ta.focus();
  try { ta.setSelectionRange(at, at); } catch (err) { }
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

/* Этот модуль НЕ импортирует разделы: разделы сами объявляют себя в реестре. Прямой импорт
   раздела отсюда замыкал круг, и тело этого модуля не успевало исполниться раньше раздела -
   поле «Видео» не появлялось, а раздел падал на null.oninput. Значения разделов берутся из
   реестра внутри функции, а не на уровне модуля: так имена не дублируются и порядок
   загрузки модулей больше ничего не решает. */

export const promptHandlers = new Map();
export const previewHandlers = new Map();
export function onPrompt(id, fn) {
  promptHandlers.set(id, fn);
  (earlyEvents.get(id) || []).forEach(fn); earlyEvents.delete(id);
}
export function offPrompt(id) { promptHandlers.delete(id); }

/* Реестр окон по режиму. Сценаристу нужно положить готовый текст в окно нужного режима,
   а как это окно собрано он знать не должен: раздел сам говорит, где его окно. В студии
   сцен окно не одно, поэтому раздел отдаёт не окно, а способ его найти - тогда работает
   и после того, как сцены добавили или удалили. */
export const scenarioResolvers = new Map();
export function scenarioWindowOf(mode) {
  const find = scenarioResolvers.get(mode);
  let win = null;
  try { win = find ? find() : null; } catch (e) { win = null; }
  return win && win.ta && win.ta.isConnected ? win : null;
}
/* Окно «Сценарий» студии сцен - одно на всю студию: возвращаемый сценарий это
   целый текст, и в карточку одной сцены его класть нельзя (так и рождался
   «весь сценарий в сцене 7»). Раздел с сценами регистрирует сюда своё окно
   сценария; без него работает прежний поиск по сцене. */
export const scenarioSheetResolvers = new Map();
export function scenarioSheetOf(mode) {
  const find = scenarioSheetResolvers.get(mode);
  let win = null;
  try { win = find ? find() : null; } catch (e) { win = null; }
  if (win && win.sc && win.sc.isConnected) return win;
  return scenarioWindowOf(mode);
}
/* Кладёт текст в окно режима. Привязку фото и звука окно не делает: для этого человек
   остаётся в режиме, куда текст лёг, - там свои плашки картинок и песен. */
export function putScenarioDraft(mode, text) {
  const win = scenarioSheetOf(mode);
  if (!win) { toast('В этом режиме нет окна сценария: откройте его и попробуйте снова'); return false; }
  goTo(mode);
  const el = win.sc || win.ta;
  el.value = text;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.focus();
  toast('Сценарий лег в окно «Сценарий»: правьте его здесь, промт — кнопкой «Генерация промта»');
  return true;
}
export function putScenario(mode, text) {
  const win = scenarioWindowOf(mode);
  if (!win) { toast('В этом режиме нет окна сценария: откройте его и попробуйте снова'); return false; }
  goTo(mode);
  win.setValue(text);
  win.ta.focus();
  toast('Промт лёг в окно «Промт»: картинки и звук привязываете здесь же, потом «Генерация»');
  return true;
}

/* ── Окно «Сценарий»: единственное поле, где человек пишет текст для модели ─────────────
   Раньше каждое окно собирали у себя в разделе руками: поле, ряд кнопок тегов, подписи -
   семь копий одной и той же разметки, и в каждой она понемногу расходилась. Теперь окно
   строит этот модуль, а раздел только говорит, какое ему нужно поле.

   Контракт окна (именно так с ним и работают, поля руками больше не размечают):
     scenarioWindow(host, cfg) - собирает окно и ставит его в контейнер host:
       host  - пустая карточка вкладки (card) или место внутри чужой карточки (card: false,
               так стоит поле внутри карточки сцены в студиях сцен);
       cfg.kind        - короткое имя окна для раздела (по поле ищут только свои обработчики);
       cfg.num         - цифра в шапке карточки (нумерацию карточек правит раздел);
       cfg.hint        - подпись справа от заголовка; cfg.footNote - подпись под полем;
       cfg.counter     - { id?, cls?, text } - счётчик справа от заголовка (символы, места);
       cfg.placeholder, cfg.text, cfg.rows, cfg.min - чем задаётся поле;
       cfg.chips       - ряд кнопок тегов: 'below' под полем, 'above' над полем, false - ряда нет;
               в окне с двумя полями ('below') тот же ряд повторяется НАД полем сценария:
               плашки верхнего ряда вставляют тег в сценарий, нижнего - в промт;
       cfg.chipsCls    - класс ряда тегов этого раздела (по нему раздел и рисует свои плашки);
       cfg.head, cfg.tail - разметка раздела до поля и после окна (сегменты, поля «кусов»);
       cfg.wrap        - класс обёртки поля, если разделу нужно прятать поле целиком;
       cfg.buttons     - true - ряд кнопок поля, даже когда генерации в нём нет;
       cfg.generate    - { mode, text, scenes } - кнопка «Генерация промта» окна: тем же текстом
               и тем же вызовом, что и раньше; ответ сценариста возвращается в это же окно
               тем же путём sendPrompt.
     чем читается значение: api.value(); чем задаётся: api.setValue(text) - поле само
       сообщает об изменении; как вкладка узнаёт об изменении: api.onInput(fn);
     как вставить тег: api.insertTag('<Picture 3>') - в место курсора, как это делали плашки;
     ряд картинок и аудио: api.tokens - куда раздел кладёт плашки, api.showChips(on) -
       выключить и включить весь ряд, api.showGroup('pictures'|'audio'|'video', on) - одну группу;
     api.el, api.ta, api.foot, api.tokens, api.buttons, api.counter - живые ссылки, чтобы
       раздел не искал их по всему документу. */
/* Помощники окна объявлены функциями, а не стрелками в let/const, и это не придирка стиля:
   окно собирают из тел разделов, а разделы с этим модулем образуют круг импортов. Объявление
   функции готово до исполнения тела модуля, стрелка в const в такой момент ещё не существует,
   и сборка поля падала с "Cannot access 'scNode' before initialization". */
function scenarioTitle() { return 'Сценарий'; }
function scNode(tag) { return document.createElement(tag); }
/* Ряд над полем промта: человек должен видеть, какое из двух полей уходит в модель. */
function scPromptCaption() {
  const row = scNode('div');
  row.className = 'sc-prompt-cap';
  row.innerHTML = '<b>Промт</b><span class="hint">то, что уходит в модель: сюда кладёт ответ «Генерация промта», ниже - перевод только для чтения</span>';
  return row;
}

/* Наши слова в окне: поле сценария, а если раздела без него не трогает - то же поле. */
export function ownWords(ta) {
  const host = ta && ta.closest ? ta.closest('[data-scenario]') : null;
  const sc = host ? $('.sc-draft', host) : null;
  return String((sc && sc.value) || (ta && ta.value) || '').trim();
}

export function scenarioDraftOf(mode) {
  const win = scenarioWindowOf(mode);
  if (!win) return null;
  return win.sc || win.ta;
}

function scHint(html) { const s = scNode('span'); s.className = 'hint'; s.innerHTML = html; return s; }

/* Ряд кнопок тегов: одна сборка и для окна, и для общего ряда картинок студий сцен. */
export function scenarioTagRow(tokensCls, tokensId) {
  const row = scNode('div'); row.className = 'ta-foot';
  const chips = scNode('div');
  chips.className = 'tokens sc-src' + (tokensCls ? ' ' + tokensCls : '');
  if (tokensId) chips.id = tokensId;
  row.append(chips);
  return { row, chips };
}

/* Ряд-копия над полем сценария. Раздел перерисовывает свой ряд сам - он один знает, какие
   плашки живые, - поэтому копия не строится один раз, а повторяет оригинал при каждом
   изменении: состав, подписи, отключённые плашки и всю видимость ряда. Клик по копии
   вставляет тег в ТО поле, над которым ряд стоит: в сценарий, а не в промт, как нижний.
   Класс раздела копии не даём намеренно: раздел ищет свой ряд по нему и перекрасил бы
   копию вместо оригинала. */
function mirrorTagRow(src, dst, field) {
  if (!src || !dst || !field) return;
  const row = dst.parentElement;
  const sync = () => {
    const kids = Array.prototype.slice.call(src.children).filter(k => k.tagName === 'BUTTON');
    while (dst.children.length) dst.removeChild(dst.lastChild);
    kids.forEach(b => {
      const c = scNode('button');
      c.type = 'button';
      c.className = b.className;
      c.innerHTML = b.innerHTML;
      c.title = b.title;
      c.disabled = !!b.disabled;
      c.hidden = !!b.hidden;
      c.dataset.mIdx = String(Array.prototype.indexOf.call(src.children, b));
      dst.append(c);
    });
    const srcRow = src.parentElement;
    if (row) row.hidden = !kids.some(k => !k.hidden) || !!src.hidden || !!(srcRow && srcRow.hidden);
  };
  sync();
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(sync).observe(src, { childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'disabled', 'title'] });
    if (src.parentElement) new MutationObserver(sync).observe(src.parentElement, { attributes: true, attributeFilter: ['hidden'] });
  }
  dst.addEventListener('click', e => {
    const c = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!c || c.disabled) return;
    const b = src.children[+c.dataset.mIdx];
    if (!b || b.disabled) return;
    const tag = String((b.dataset && b.dataset.ins) || b.textContent || '').trim();
    if (tag) insertAtCursor(field, tag);
  });
}

export function scenarioWindow(host, cfg = {}) {
  if (!host) return null;
  const inline = cfg.card === false;              // врезка в чужую карточку: карточка сцены
  const root = inline ? scNode('div') : host;
  root.dataset.scenario = cfg.kind || 'field';    // окно находится по этому признаку, без нового класса
  const ta = scNode('textarea');
  if (cfg.cls) ta.className = cfg.cls;
  ta.placeholder = cfg.placeholder || '';
  if (cfg.rows) ta.rows = cfg.rows;
  if (cfg.min) ta.style.minHeight = cfg.min;
  ta.value = cfg.text || '';
  ta.setAttribute('spellcheck', 'true');          // промпт - текст, а не путь: опечатка стоит целого расчёта

  /* Выше поля промта стоит поле сценария: то, что пишет человек своими словами. Поле промта -
     то, что уходит в модель. Поля не повторяют друг друга: в них разный текст, ответ
     Сценариста кладётся в «Промт». */
  /* Окно сценария не ставим там, где карточка врезана в чужую (сцены студий) и в разделах
     картинок: там поле одно и человек пишет в него сам. */
  const sc = (cfg.prompt === false || cfg.card === false) ? null : scNode('textarea');
  if (sc) {
    sc.className = 'sc-draft';
    sc.placeholder = cfg.scPlaceholder || 'Что должно произойти: своими словами, можно по-русски';
    sc.rows = cfg.scRows || Math.max(3, Math.round((cfg.rows || 6) * 0.7));
    sc.style.minHeight = cfg.scMin || '72px';
    sc.value = cfg.scText || '';
    sc.setAttribute('spellcheck', 'true');
    /* Раздел мог вернуть в поле промта сохранённый черновик: тогда сценарий пустой, и наши
       слова живут в промте. Перекладываем их в сценарий, чтобы «Генерация промта» читала их. */
    if (!sc.value.trim() && String(ta.value || '').trim()) { sc.value = ta.value; }
  }

  /* Заголовок окна всегда один и тот же: в карточке - шапка с цифрой, во врезке - короткая строка. */
  const caption = scNode('div');
  let title, counter = null;
  if (inline) {
    caption.className = 'hint';
    caption.style.cssText = 'display:flex;align-items:center;gap:8px;margin:0 0 6px';
    title = scNode('b'); title.textContent = scenarioTitle();
  } else {
    caption.className = 'card-h';
    title = scNode('h3');
    if (cfg.num) { const n = scNode('span'); n.className = 'n'; n.textContent = String(cfg.num); title.append(n); }
    title.append(document.createTextNode(scenarioTitle()));
  }
  caption.append(title);
  if (cfg.hint) caption.append(scHint(cfg.hint));
  if (cfg.counter) {
    counter = scNode('span');
    counter.className = cfg.counter.cls || 'hint';
    counter.textContent = cfg.counter.text || '';
    if (cfg.counter.id) counter.id = cfg.counter.id;
    caption.append(counter);
  }

  let foot = null, tokens = null, buttons = null, promptCap = null;
  let scButtons = null;                            // ряд под полем сценария: диктовка стоит там
  if (sc && cfg.mic !== false) { scButtons = scNode('div'); scButtons.className = 'field-btns'; }
  const tagRow = cfg.chips ? scenarioTagRow(cfg.chipsCls) : null;
  if (tagRow) { tokens = tagRow.chips; foot = tagRow.row; }
  /* Второй ряд тех же плашек - над полем сценария. Раньше теги стояли только у поля промта
     и вставлялись в него, хотя пишет человек в сценарий. Нижний ряд остаётся: в окне промта
     тоже правят текст, и там теги нужны. Ряд над сценарием вставляет тег в сценарий. */
  const tagTop = (sc && tagRow && cfg.chips !== 'above') ? scenarioTagRow() : null;
  if (tagTop) tagTop.row.className = 'ta-foot sc-tags-top';
  if (!tagRow && cfg.footNote) { foot = scNode('div'); foot.className = 'ta-foot'; }
  if (foot && cfg.footNote) foot.append(scHint(cfg.footNote));
  if (cfg.generate || cfg.buttons || cfg.extra) { buttons = scNode('div'); buttons.className = 'field-btns'; }

  const wrap = cfg.wrap ? scNode('div') : null;   // разделу нужно прятать поле целиком (лист персонажа)
  if (wrap) wrap.className = cfg.wrap;
  const into = wrap || root;
  root.append(caption);
  if (wrap) root.append(wrap);
  if (cfg.head) into.insertAdjacentHTML('beforeend', cfg.head);
  if (tagRow && cfg.chips === 'above') { tagRow.row.style.margin = '0 0 8px'; into.append(tagRow.row); }
  if (tagTop) into.append(tagTop.row);
  if (sc) {
    into.append(sc);
    if (scButtons) into.append(scButtons);
    promptCap = scPromptCaption(); into.append(promptCap);
  }
  into.append(ta);
  if (tagRow && cfg.chips !== 'above') into.append(tagRow.row);
  if (buttons) into.append(buttons);
  /* cfg.mid - кусок раздела сразу под кнопками поля: у генерации картинки это блок списка
     промптов, он относится к тексту и раньше всегда шёл следом за полем. */
  if (cfg.mid) into.insertAdjacentHTML('beforeend', cfg.mid);
  if (foot && foot !== (tagRow || {}).row) into.append(foot);
  if (cfg.tail) root.insertAdjacentHTML('beforeend', cfg.tail);
  if (inline) host.append(root);

  /* Кнопки работы с текстом живут в ряду окна сценария: человек пишет там, там и нажимает.
         «Генерация промта» начинает новый разговор с моделью, «Исправить» продолжает тот же -
         поэтому правку можно делать репликами, не теряя уже сказанного. */
  if (cfg.generate) {
    /* Кнопка окна та же, что висела над полем раньше: тот же текст, та же подсказка, тот же
       вызов agGenerate. Перевод текста окна («Показать по-русски») из окна убран: человек
       пишет сюда сам и свой же текст переводить не просит. */
    const g = scNode('button');
    g.type = 'button'; g.className = 'btn gen-b';
    g.style.cssText = 'padding:4px 12px;font-size:12px';
    g.textContent = cfg.generate.caption || '🤖 Генерация промта';
    if (cfg.generate.captionTitle) g.title = cfg.generate.captionTitle;
    g.title = 'Сценарист сделает из этого текста готовый промпт своего режима и заменит им текст в поле. Файлы раздела и черновик уйдут в чат сценариста, ответ останется в его истории.';
    /* Текст для сценариста берётся из поля сценария: из него делают промт, а не из готового
       промта. Раздел своё значение не перечёркивает, если окна сценария у него нет. */
    g.onclick = () => views.agGenerate(g, sc
      ? Object.assign({}, cfg.generate, { text: () => (sc ? sc.value : ta.value) })
      : cfg.generate);
    const row = scButtons || buttons;
    row.append(g);
    if (sc) {
      const fix = scNode('button');
      fix.type = 'button'; fix.className = 'btn';
      fix.style.cssText = 'padding:4px 12px;font-size:12px';
      fix.textContent = cfg.kind === 'scenarist' ? 'Правка сценария' : 'Исправить';   // в окне «Сценарий» кнопка правит сценарий, в остальных - текст поля
      fix.title = 'Попросить сценариста поправить промт в том же разговоре: он помнит, что уже писал. Новый текст ляжет в окно «Промт».';
      fix.onclick = () => views.agGenerate(fix, Object.assign({}, cfg.generate, { text: () => sc.value, again: true }));
      row.append(fix);
    }
  }
  /* Ряд кнопок поля - общий: сюда раздел ставит свои кнопки после основной («Очистить текст»,
     «Вставить пример»). Кнопки раздела никогда не собираются внутри поля руками. */
  const addButton = node => { if (node) { if (!buttons) { buttons = scNode('div'); buttons.className = 'field-btns'; into.append(buttons); } buttons.append(node); } return node; };
  (cfg.extra || []).forEach(addButton);
  /* Голос под полем: диктует прямо в это поле, в то место, где стоит курсор. Кнопка одна и та же
     машина, что и в чате сценариста; про скачанную модель спрашиваем раздел через реестр. */
  if (cfg.mic !== false) {
    /* Диктовка - значок микрофона, как в чате сценариста: знак узнаётся сразу, а слово
       «Голос» спорило бы с подписями рядом. Диктуем в поле сценария: там наши слова. */
    const where = sc || ta;
    const m = scNode('button');
    m.type = 'button'; m.className = 'btn sc-mic';
    m.title = 'Продиктовать текст в поле сценария: нажмите, говорите, нажмите ещё раз. Распознавание идёт на вашей машине.';
    m.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><line x1="12" y1="18" x2="12" y2="21"/></svg>';
    m.onclick = () => micToggle(m, {
      guard: () => (views.speechReady ? views.speechReady() : false),
      hint: m.title,
      busy: text => { const was = where.placeholder; where.placeholder = text; return () => { where.placeholder = was; }; },
      onText: text => insertAtCursor(where, text)
    });
    if (scButtons) scButtons.append(m); else addButton(m);
  }

  /* «Скопировать в промт»: текст из «Сценария» ложится в «Промт» слово в слово - ни
     Сценариста, ни перевода, ни правок. Стоит в ряду кнопок перед «Очистить текст»: если
     свои слова и есть промт, их не нужно никуда перекладывать через модель. */
  if (sc && cfg.prompt !== false && !cfg.promptless) {
    const cp = scNode('button');
    cp.type = 'button'; cp.className = 'btn mini sc-to-prompt';
    cp.style.cssText = 'padding:3px 10px;font-size:12px';
    cp.textContent = 'Скопировать в промт';
    cp.title = 'Перенести текст из «Сценария» в «Промт» как есть: без Сценариста и без правок. Текст в «Промте» заменится этим; файлы на своих местах.';
    cp.onclick = () => {
      if (!sc.value.trim()) { toast('В окне «Сценарий» пока нет текста'); return; }
      ta.value = sc.value;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      toast('Сценарий лёг в «Промт» слово в слово: текст не менялся');
    };
    let crow = scButtons || buttons;
    if (!crow) { crow = scNode('div'); crow.className = 'field-btns'; buttons = crow; into.append(crow); }
    crow.append(cp);
  }

  /* Перевод промта: «как это по-русски» для человека, который пишет модели по-английски.
     Только чтение: в модель уходит текст поля, перевод никуда не подставляется. */
  let ruOut = null;
  if (cfg.translate !== false && cfg.prompt !== false) {
    const b = scNode('button');
    b.type = 'button'; b.className = 'btn ru-b';
    b.style.cssText = 'padding:4px 12px;font-size:12px';
    b.textContent = 'Перевод';
    b.title = 'Перевести промт на русский только для чтения: в модель уходит текст из поля';
    ruOut = scNode('div'); ruOut.className = 'ru-out'; ruOut.hidden = true;
    b.onclick = async () => {
      if (!ruOut.hidden) { ruOut.hidden = true; b.textContent = 'Перевод'; return; }
      const text = ta.value.trim();
      if (!text) { toast('В окне промта пока нет текста'); return; }
      b.disabled = true; b.textContent = 'Переводим...';
      try {
        const j = await postJSON('/api/agent/translate', { text });
        ruOut.innerHTML = '';
        const head = scNode('div'); head.className = 'ru-h';
        const cap = scNode('b'); cap.textContent = 'По-русски (только для чтения)';
        const cp = scNode('button'); cp.type = 'button'; cp.className = 'btn';
        cp.style.cssText = 'padding:3px 10px;font-size:12px'; cp.textContent = 'Копировать';
        cp.onclick = () => copyText(j.text || '');
        head.append(cap, cp);
        const body = scNode('div'); body.textContent = j.text || 'Перевод не пришёл';
        ruOut.append(head, body);
        ruOut.hidden = false; b.textContent = 'Скрыть перевод';
      } catch (e) { toast(e.message || 'Перевести не вышло'); b.textContent = 'Перевод'; }
      b.disabled = false;
    };
    addButton(b);
    into.append(ruOut);                            // блок перевода - сразу под рядом кнопок промта
  }

  /* Зеркала между полями больше нет: человек писал в «Сценарий» - слова появлялись и в
     «Промте», и одно было копией другого. Теперь поля живут отдельно: «Сценарий» - наши
     слова, «Промт» - то, что уходит в модель; ответ Сценариста кладёт текст в «Промт». */

  /* Окно без поля промта: в студии промты пишутся в сценах, здесь человек ведёт только
     сценарий. Поле промта остаётся в дереве - на него смотрят раздел и сохранение, - но
     оно скрыто: просить человека писать в два поля в студии незачем. */
  if (cfg.promptless) {
    root.classList.add('sc-promptless');
    ta.hidden = true;
    if (promptCap) promptCap.hidden = true;
    if (buttons) buttons.hidden = true;
    if (ruOut) ruOut.hidden = true;
  }

  /* Плашки файлов относятся к тексту, где человек пишет: в окне «Сценарий» (с полем «Промта»
     или без него) ряд тегов встаёт сразу под кнопки поля, а не под полем промта, как раньше. */
  if (sc && tagRow && cfg.chips !== 'above') {
    const br = (scButtons && scButtons.children.length ? scButtons : buttons) || null;
    if (br && br.parentElement) br.parentElement.insertBefore(tagRow.row, br.nextSibling);
  }
  /* Копия ряда над полем сценария заводится после того, как оригинал встал на своё место:
     слежение идёт за самим рядом плашек, а его раздел перерисовывает сколько угодно раз. */
  if (tagTop) mirrorTagRow(tokens, tagTop.chips, sc);

  const api = {
    el: root, ta, sc, scButtons, foot, tokens, tokensTop: tagTop ? tagTop.chips : null, buttons, counter, addButton,
    value: () => ta.value,
    draft: () => (sc ? sc.value : ta.value),
    setDraft: text => {
      const field = sc || ta;
      field.value = text == null ? '' : String(text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    },
    /* Ответ сценариста - это промт: он ложится в поле промта. */
    setValue: text => {
      ta.value = text == null ? '' : String(text);
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    },
    onInput: fn => { ta.addEventListener('input', fn); return fn; },
    insertTag: tag => {
      if (!tag) return;
      const s = typeof ta.selectionStart === 'number' ? ta.selectionStart : ta.value.length;
      ta.value = ta.value.slice(0, s) + tag + ' ' + ta.value.slice(ta.selectionEnd == null ? s : ta.selectionEnd);
      ta.focus();
      try { ta.setSelectionRange(s + tag.length + 1, s + tag.length + 1); } catch (e) { }
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    },
    showChips: on => { if (tokens) tokens.hidden = !on; },
    /* Плашки одного ряда живут группами: у картинок нет признака, у аудио и видео он есть. */
    showGroup: (kind, on) => {
      if (!tokens) return;
      $$('button', tokens).forEach(b => {
        const isAudio = !!b.dataset.audio, isVideo = !!b.dataset.video;
        const mine = kind === 'audio' ? isAudio : kind === 'video' ? isVideo : (!isAudio && !isVideo);
        if (mine) b.hidden = !on;
      });
    },
  };
  /* Окно находится по режиму: Сценарист, Библиотека и ряд тегов ищут его одинаково во
     всех разделах. Раздел называет свой режим сам: у студий режимов несколько на один
     вид, и угадать их по признаку окна нельзя. */
  if (!inline && cfg.register) scenarioResolvers.set(cfg.register, () => api);
  return api;
}

/* Поля «Видео» и «Клип» лежат в разметке страницы пустыми карточками: окно в них ставит
   этот модуль - так поле не собирается руками больше нигде. Имена полей названы здесь же
   буквами: на них смотрят селекторы разделов и снимок интерфейса. */
(() => {
  const box = document.querySelector('[data-scenarobox="video"]');
  if (box) {
    const w = scenarioWindow(box, {
      kind: 'video', num: 2,
      counter: { cls: 'hint', text: '0 символов' },
      placeholder: 'Опишите сцену: кто в кадре, что происходит, как движется камера, свет, звук…',
      chips: 'below', chipsCls: 'v-tokens',
      footNote: 'Первый кадр - тег &lt;Picture 1&gt;, последний - &lt;Picture 2&gt;: нажмите плашку, '
        + 'и тег встанет в текст туда, где стоит курсор. Имена героя тегами работают в «Видеостудии» и «Студии».',
      generate: { mode: 'video', text: () => ($('#vPrompt') || {}).value },
    });
    if (w) { w.ta.id = 'vPrompt'; if (w.counter) w.counter.id = 'vCount'; scenarioResolvers.set('video', () => w); }
  }
  const lip = document.querySelector('[data-scenarobox="lipsync"]');
  if (lip) {
    const w = scenarioWindow(lip, {
      kind: 'lipsync', num: 3,
      hint: 'опишите ровно те слова, что звучат во фрагменте',
      placeholder: '<Picture 1> стоит у окна и тихо поёт, глядя в камеру…',
      chips: 'below',
      generate: { mode: 'lipsync', text: () => ($('#lPrompt') || {}).value },
    });
    if (w) { w.ta.id = 'lPrompt'; if (w.tokens) w.tokens.id = 'tokens'; scenarioResolvers.set('lipsync', () => w); }
  }
})();

export function audioTokens(c, bs, film) {
  const ta = c.querySelector('textarea:not(.sc-draft)') || c.querySelector('textarea'), text = ta ? ta.value : '';
  const used = new Set((text.match(/<Audio\s*\d+>/g) || []).map(s => +s.replace(/\D+/g, '')));
  const list = [];
  (film || []).forEach((f, j) => { if (f && j > 0) list.push({ tag: 1 + j, name: f.name, own: false }); });   // №1 is the film's own sound, not a sample
  (c._auds || []).forEach((f, j) => { if (f) list.push({ tag: bs + j, name: f.name, own: true }); });
  const full = used.size >= 3;
  return list.map(x => {
    const here = used.has(x.tag), off = !here && full;
    /* Текст плашки - ровно тег: «· есть» живёт в классе и подсказке. Раньше пометка
       стояла внутри надписи, и копия ряда в окне «Сценарий» вставляла в текст
       калечное «<Audio 10 · есть>» - модель получала мусор вместо ссылки на звук. */
    return '<button class="token tok-aud' + (here ? ' tok-on' : '') + '" type="button" data-ins="&lt;Audio ' + x.tag + '&gt;" data-audio="1"' + (off ? ' disabled' : '') +
      ' title="&lt;Audio ' + x.tag + '&gt; - ' + (x.own ? 'аудио этой сцены' : 'общее аудио ролика') + ': ' + x.name +
      (here ? ' (уже в тексте)' : off ? ' - в сцене уже три аудио, модель слушает не больше трёх' : ': нажмите, чтобы вставить тег') + '">&lt;Audio ' +
      x.tag + '&gt;</button>';
  });
}

/* Теги файлов, которые РЕАЛЬНО лежат в студии в эту минуту: общие полки (по номеру места),
   свои фото и песни сцен (их декада) и фон ролика <Audio 1..3>. Ответ Сценариста часто
   называет номера, которых человек не клал: лёгкая модель честно повторяет правило инструкции
   про «у сцены свои номера десятками» и пишет <Audio 10>, <Audio 11> там, где лежит только
   фон. Дырявый номер движок не видит, и студия перед каждым запуском открывала окно «Движок не
   увидит эти ссылки». Ссылка на файл ДРУГОЙ сцены законна (программа копирует файл в сцену,
   которая его назвала), поэтому тег считается живым, если файл есть где угодно в ленте. */
export function studioTagSet(root) {
  const set = new Set();
  if (!root) return set;
  const add = t => set.add(String(t).toLowerCase().replace(/\s+/g, ' '));
  $$('label.ref:not(.frame):not(.own)', root).forEach((r, j) => { if (r._file) add('Picture ' + (j + 1)); });
  $$('.rm-imgs .slot', root).forEach((r, j) => { if (r._file) add('Picture ' + (j + 1)); });
  $$('.rm-auds .slot', root).forEach((r, j) => { if (r._file) add('Audio ' + (j + 1)); });
  $$('.rm-vids .slot', root).forEach((r, j) => { if (r._file) add('Video ' + (j + 1)); });
  const fr = root._faudRow;
  if (fr && fr.files) fr.files.forEach((f, j) => { if (f) add('Audio ' + (1 + j)); });
  const films = (typeof root._filmFiles === 'function' ? root._filmFiles() : []) || [];
  films.forEach((f, j) => { if (f) add('Audio ' + (1 + j)); });
  $$('.sc', root).forEach((c, i) => {
    const bs = (c && c._baseFixed) || (c && c._base) || 10 * (i + 1);
    (c._files || []).forEach((f, j) => { if (f) add('Picture ' + (bs + j)); });
    (c._auds || []).forEach((f, j) => { if (f) add('Audio ' + (bs + j)); });
  });
  return set;
}

/* Вырезать из текстов сцен теги, под которые в студии нет ни одного файла, и вернуть, что
   убрано. Это лечение ответа Сценариста, а не проверки запуска: окно «Движок не увидит эти
   ссылки» остаётся честным сигналом про настоящую дыру (файл убрали после ответа, номер
   уехал при переносе), а не напоминанием о выдуманном теге при каждой генерации. */
export function stripSceneTags(root, kinds) {
  if (!root || root._restoring) return [];
  const cards = $$('.sc', root);
  if (!cards.length) return [];
  const real = studioTagSet(root);
  const tidy = s => s.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+([,.;!?])/g, '$1').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const gone = [];
  cards.forEach((c, i) => {
    const ta = c.querySelector('textarea:not(.sc-draft)') || c.querySelector('textarea');
    if (!ta || !ta.value) return;
    const dead = [];
    const out = ta.value.replace(/<\s*(Picture|Audio|Video)\s*(\d+)\s*>/gi, (whole, kind, n) => {
      if (real.has((kind + ' ' + n).toLowerCase())) return whole;
      /* kinds - срезать только нужный вид ссылок: убрали трек - режем звук, фото при этом
         человек мог приложить позже, и его номер в тексте живёт. */
      if (kinds && kinds.indexOf(kind.toLowerCase()) < 0) return whole;
      const tag = '<' + kind.charAt(0).toUpperCase() + kind.slice(1).toLowerCase() + ' ' + n + '>';
      if (dead.indexOf(tag) < 0) dead.push(tag);
      return '';
    });
    if (!dead.length) return;
    ta.value = tidy(out);
    try { ta.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) { }
    gone.push({ n: i + 1, tags: dead });
  });
  if (gone.length && root._save) root._save();
  return gone;
}

/* What a scene really sends: the files whose tags stand in its text, in the order of those tags, never
   more than the three places the model has. A text that names no audio sends the scene's own files, as
   always. The copy handed to the model gets the tags renumbered to the places the files took - the
   numbers on the screen stay the ones the person wrote.
   A scene may also name a file that stands in ANOTHER scene (pool): tags never collide across the
   strip, so such a file is copied into this scene's send row and its tag moves onto the place it
   takes there. The card of the other scene keeps the file; nothing moves on the shelf. */
export function sceneAudioPlan(c, film, bs, pool, room) {
  /* Numbers written on the cards belong to the SCENE, not to the place it happens to stand in:
     the person moved a scene and its text kept <Picture 30>, while the server waits for the decade
     of the new place and leaves a foreign number exactly as written - the model then invents what
     the missing picture should show, and a fox becomes a sack. Here every number of this scene's
     own decade is moved onto the place the file really takes; a number whose file stands in another
     scene copies that file into this scene; a number with no file behind it ANYWHERE is taken out
     of the text and named in the report, because a tag with nothing behind it is a lie to the model. */
  const ta = c.querySelector('textarea:not(.sc-draft)') || c.querySelector('textarea'), raw = ta ? ta.value : '';
  const own = (c && c._baseFixed) || bs;      // the decade written on the cards of this scene
  const byTag = new Map();
  (film || []).forEach((f, j) => { if (f && j > 0) byTag.set(1 + j, f); });   // the background has its own road to the model
  (c._auds || []).forEach((f, j) => { if (f) byTag.set(own + j, f); });
  (pool || []).forEach(p => (p.auds || []).forEach((f, j) => { if (f && !byTag.has(p.base + j)) byTag.set(p.base + j, f); }));
  const seen = (raw.match(/<Audio\s*\d+/g) || []).map(s => +s.replace(/\D+/g, ''));
  const picked = [];
  seen.forEach(t => { if (byTag.has(t) && picked.indexOf(t) < 0 && picked.length < 3) picked.push(t); });
  const left = [];
  /* Под номером звука должен лежать файл: фон ролика (его номера 1..3 ряда «Аудио») или своё
     аудио сцены. Раньше тег без файла ОСТАВАЛСЯ в тексте: убрали трек - а <Audio 1> уезжал в
     модель, и она сочиняла звук там, где человек трек убрал. Фото так не поступает: мёртвый
     номер вычёркивается и называется в отчёте. Теперь и звук - теми же словами. */
  const live = new Set(byTag.keys());
  (film || []).forEach((f, j) => { if (f) live.add(1 + j); });
  const lostA = [];
  let text = raw.replace(/<Audio\s*(\d+)>/g, (whole, t) => {
    const k = picked.indexOf(+t);
    if (k >= 0) return '<Audio ' + (bs + k) + '>';
    if (byTag.has(+t)) { left.push(+t); return ''; }   // the fourth and further: the quota is three, the tag goes
    if (!live.has(+t)) { lostA.push(+t); return ''; }   // файла под номером нет (фон удалён): модель не должна угадывать звук
    return whole;                              // a number typed by hand with no file behind it stays
  });
  const slots = (c && c._files) || [];
  const lostP = [];
  const borrow = {};                           // free slot of this scene -> file borrowed from another one
  const borrowed = [];                         // for the report: { tag, n } - whose file came over
  const ownFilled = slots.filter(Boolean).length;
  const roomLeft = room == null ? 9 : room;    // how many pictures the model can take with the common ones
  /* Что стояло под этими номерами в прошлый раз. При повторном запуске сцена может
     встать в другой десяток, а файл остаться тот же: номер в тексте устарел, и раньше
     такой тег просто вычёркивался - модель оставалась без референса и рисовала сцену
     по одному описанию. Теперь устаревший номер догоняется по имени файла. */
  const was = (c && c._tagNames) || {};
  const names = {};
  const placeByName = nm => {
    if (!nm) return null;
    for (let j = 0; j < 9; j++) if (slots[j] && slots[j].name === nm) return { j: j, file: slots[j], src: null };
    for (const p of (pool || [])) {
      const k = (p.files || []).findIndex(f => f && f.name === nm);
      if (k >= 0) return { j: k, file: p.files[k], src: p };
    }
    return null;
  };
  text = text.replace(/<Picture\s*(\d+)>/g, (whole, t) => {
    t = +t;
    if (t < 10) return whole;                  // the common references count by their own places
    const j = t - own;
    if (j >= 0 && j < 9 && slots[j]) { names['Picture ' + t] = slots[j].name; return '<Picture ' + (bs + j) + '>'; }
    let src = (pool || []).find(p => t >= p.base && t < p.base + 9 && p.files[t - p.base]);
    let file = src ? src.files[t - src.base] : null;
    if (!file) {
      /* номер устарел: ищем то же фото по имени. Если оно лежит в этой же сцене -
         просто переставляем тег на его настоящее место; если в другой - переносим. */
      const hit = placeByName(was['Picture ' + t]);
      if (hit && !hit.src) { names['Picture ' + t] = hit.file.name; return '<Picture ' + (bs + hit.j) + '>'; }
      if (hit) { src = hit.src; file = hit.file; }
    }
    if (src && file) {
      if (ownFilled + Object.keys(borrow).length >= roomLeft) { lostP.push(t); return ''; }
      let jf = 0; while (jf < 9 && (slots[jf] || borrow[jf])) jf++;
      borrow[jf] = file;
      borrowed.push({ tag: t, n: src.n });
      names['Picture ' + t] = file.name;
      return '<Picture ' + (bs + jf) + '>';
    }
    lostP.push(t); return '';                  // no such photo in the whole strip: the model must not guess one
  });
  try { c._tagNames = Object.assign({}, was, names); } catch (e) { }   // помним, чьё фото пряталось под номером
  const dropped = left.filter((v, i) => left.indexOf(v) === i);
  const lostPics = lostP.filter((v, i) => lostP.indexOf(v) === i);
  const lostAud = lostA.filter((v, i) => lostA.indexOf(v) === i);
  const tidy = s => s.replace(/ {2,}/g, ' ').replace(/\s+([,.;!?])/g, '$1').trim();
  const out = tidy(text);
  if (!picked.length) return { files: (c._auds || []).slice(0, 3), text: out, rewritten: out !== raw.trim(), dropped: [], lostPics: lostPics, lostAud: lostAud, borrow: borrow, borrowed: borrowed };
  return { files: picked.map(t => byTag.get(t)), text: out, rewritten: out !== raw.trim(), dropped: dropped, lostPics: lostPics, lostAud: lostAud, borrow: borrow, borrowed: borrowed };
}

/* Отчёт сценариста о референсах: последним в блоке он пишет «REFS:» и строки
   вида «<Picture 20> -> <Picture 31>» (файл переезжает на полку сцены 3, слот 1;
   в текстах сценарист сам зовёт его уже новым тегом, и программа тексты не
   трогает), «<Picture 10> -> scene 3» (старая форма: программа сама ищет
   свободное место и переписывает теги) или «<Picture 20> -> shared».
   Сначала блок снимается с текста (в сцены ему нельзя), потом по нему
   раскладываются файлы. */
export function parseRefReport(text) {
  const out = [];
  const m = String(text || '').match(/(?:^|\n)[ \t]*REFS\b[^\n]*\n?[\s\S]*$/i);
  if (!m) return { entries: out, text: String(text || '') };
  const re = /<\s*(Picture|Audio)\s*(\d+)\s*>\s*(?:->|→|=>)\s*(?:scene\s*(\d+)|shared|общ\w*|<\s*(?:Picture|Audio)\s*(\d+)\s*>)/gi;
  let x;
  while ((x = re.exec(m[0]))) {
    const kind = x[1].toLowerCase() === 'audio' ? 'Audio' : 'Picture';
    const n = +x[2];
    if (n < 10) continue;
    if (x[3]) out.push({ kind, n, to: +x[3] });
    else if (x[4] && +x[4] >= 1 && +x[4] <= 98) out.push({ kind, n, dest: +x[4] });
    else out.push({ kind, n, to: 'shared' });
  }
  return { entries: out, text: String(text).slice(0, m.index) };
}

/* Раскладка по отчёту: файл из декады переезжает в названную сцену или в общее
   место. По новому формату («<Picture 20> -> <Picture 31>») тексты не трогаются
   вовсе: сценарист сам зовёт файл новым тегом, и программа лишь кладёт файл на
   полку - так теги не сбиваются. По старой форме («-> scene 3») программа сама
    ищет свободное место и переписывает теги во всех текстах. Из сцены-источника
    файл уходит только если её текст больше не зовёт старый тег. Повторы
    (карточки перестраиваются не сразу) ничего не дублируют: применённая строка
    помечена, а файл узнаётся по имени. */
export async function applyRefReport(root2, entries, final) {
  const moved = [], gone = [];
  if (!entries || !entries.length) return { moved, gone };
  const cards = $$('.sc', root2);
  if (!cards.length) return { moved, gone };
  const same = (a, b) => !!a && !!b && a.name === b.name;
  const taOf = c => c.querySelector('textarea:not(.sc-draft)') || c.querySelector('textarea');
  const findIn = (kind, n) => {
    for (const c of cards) {
      const b = (c._baseFixed || c._base || 0), j = n - b;
      if (j < 0 || j > 8) continue;
      if (kind === 'Picture' && (c._files || [])[j]) return { f: c._files[j], from: c, j };
      if (kind === 'Audio' && j < 3 && (c._auds || [])[j]) return { f: c._auds[j], from: c, j };
    }
    return null;
  };
  const reTag = (oldTag, newTag) => cards.forEach(c => {
    const ta = taOf(c);
    if (ta && ta.value.indexOf(oldTag) >= 0) { ta.value = ta.value.split(oldTag).join(newTag); ta.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  const dropFrom = (e, hit, tagOld) => {
    const txt = (taOf(hit.from) || {}).value || '';
    if (txt.indexOf(tagOld) >= 0) return;   // текст сцены всё ещё зовёт этот тег - файл остаётся
    if (e.kind === 'Picture') { if (hit.from._setOwn) hit.from._setOwn(hit.j, null); else { (hit.from._files || [])[hit.j] = null; hit.from._paint?.(); } }
    else { hit.from._auds[hit.j] = null; hit.from._audSrc[hit.j] = null; hit.from._audSel[hit.j] = null; hit.from._paintAuds?.(); hit.from._paint?.(); }
  };
  for (const e of entries) {
    if (e.done) continue;
    const hit = findIn(e.kind, e.n);
    if (!hit) continue;                     // файл ещё не долёг (deliver повторяется) - попробуем снова
    const tagOld = '<' + e.kind + ' ' + e.n + '>';
    if (e.dest != null) {
      /* Переезд по новому формату отчёта: сценарист сам переименовал тег в
         текстах, программа только кладёт файл на названное место и ни одного
         слова в текстах не меняет - отсюда и нет конфликтов тегов. */
      const d = e.dest;
      if (e.kind === 'Picture' && d >= 1 && d <= 5) {
        const slot = $$('label.ref:not(.own)', root2)[d - 1];
        if (!slot) { gone.push(tagOld + ' - общего места Picture ' + d + ' нет'); e.done = true; continue; }
        if (same(slot._file, hit.f)) { e.done = true; continue; }
        if (slot._file) { gone.push(tagOld + ' - общее Picture ' + d + ' занято'); e.done = true; continue; }
        await setDropFile($$('input', slot)[0] || slot.querySelector('input'), hit.f);
        moved.push(tagOld + ' -> общие (Picture ' + d + ')');
      } else if (e.kind === 'Audio' && d >= 2 && d <= 3) {
        const row = root2._faudRow;
        if (!row) { gone.push(tagOld + ' - ряда общего аудио нет'); e.done = true; continue; }
        if (same(row.files[d - 1], hit.f)) { e.done = true; continue; }
        if (row.files[d - 1]) { gone.push(tagOld + ' - общее Audio ' + d + ' занято'); e.done = true; continue; }
        row.set(d - 1, hit.f);
        moved.push(tagOld + ' -> общие (Audio ' + d + ')');
      } else if (d >= 10) {
        const t = cards.find(c => { const b = (c._baseFixed || c._base || 0); return d >= b && d < b + (e.kind === 'Picture' ? 9 : 3); });
        if (!t) { gone.push(tagOld + ' - сцены для полки ' + e.kind + ' ' + d + ' в ленте нет'); e.done = true; continue; }
        const j = d - (t._baseFixed || t._base || 0);
        if (e.kind === 'Picture') {
          t._files = t._files || new Array(9).fill(null);
          if (t._files[j]) {
            if (same(t._files[j], hit.f)) { e.done = true; continue; }
            gone.push(tagOld + ' - полка <' + e.kind + ' ' + d + '> занята'); e.done = true; continue;
          }
          if (t._setOwn) t._setOwn(j, hit.f); else { t._files[j] = hit.f; t._paint?.(); }
        } else {
          t._auds = t._auds || []; t._audSrc = t._audSrc || []; t._audSel = t._audSel || []; t._audWords = t._audWords || [];
          if (t._auds[j]) {
            if (same(t._auds[j], hit.f)) { e.done = true; continue; }
            gone.push(tagOld + ' - полка <' + e.kind + ' ' + d + '> занята'); e.done = true; continue;
          }
          t._auds[j] = hit.f; t._audSrc[j] = hit.f; t._audSel[j] = null; if (!hit.f.__key) window.audioKey(hit.f);
          const w = (hit.from._audWords || [])[hit.j]; if (w && !(t._audWords[j] || '').trim()) t._audWords[j] = w;
          t._paintAuds?.(); t._paint?.();
        }
        moved.push(tagOld + ' -> <' + e.kind + ' ' + d + '>');
        if (cards.some(c => ((taOf(c) || {}).value || '').indexOf(tagOld) >= 0))
          gone.push(tagOld + ' - сценарист зовёт старый тег в тексте, а файл уже на новой полке');
      } else {
        gone.push(tagOld + ' - названного места нет на полках'); e.done = true; continue;
      }
      dropFrom(e, hit, tagOld);
      e.done = true;
      continue;
    }
    if (e.to === 'shared') {
      if (e.kind === 'Picture') {
        const all = $$('label.ref:not(.own)', root2);
        if (all.some(r => r._file && same(r._file, hit.f))) { e.done = true; continue; }
        const freeIdx = all.findIndex(r => !r._file);
        if (freeIdx < 0) { gone.push(tagOld + ' - общие фото заняты'); e.done = true; continue; }
        await setDropFile($$('input', all[freeIdx])[0] || all[freeIdx].querySelector('input'), hit.f);
        reTag(tagOld, '<Picture ' + (freeIdx + 1) + '>');
        moved.push(tagOld + ' -> общие (Picture ' + (freeIdx + 1) + ')');
      } else {
        const row = root2._faudRow;
        if (!row) { gone.push(tagOld + ' - ряда общего аудио нет'); e.done = true; continue; }
        if ([1, 2].some(j => same(row.files[j], hit.f))) { e.done = true; continue; }
        const j = [1, 2].find(k => !row.files[k]);   // фон ролика (Audio 1) не трогаем: его выбирает человек
        if (j === undefined) { gone.push(tagOld + ' - общие аудио заняты'); e.done = true; continue; }
        row.set(j, hit.f);
        reTag(tagOld, '<Audio ' + (1 + j) + '>');
        moved.push(tagOld + ' -> общие (Audio ' + (1 + j) + ')');
      }
      dropFrom(e, hit, tagOld);
      e.done = true;
      continue;
    }
    const t = cards[e.to - 1];
    if (!t) { gone.push(tagOld + ' - сцены ' + e.to + ' в ленте нет'); e.done = true; continue; }
    const tb = (t._baseFixed || t._base || 10 * e.to);
    if (e.kind === 'Picture') {
      t._files = t._files || new Array(9).fill(null);
      if (t === hit.from || t._files.some(f => same(f, hit.f))) { e.done = true; continue; }
      const j = t._files.findIndex(f => !f);
      if (j < 0) { gone.push(tagOld + ' - в сцене ' + e.to + ' нет места'); e.done = true; continue; }
      if (t._setOwn) t._setOwn(j, hit.f); else { t._files[j] = hit.f; t._paint?.(); }
      reTag(tagOld, '<Picture ' + (tb + j) + '>');
      moved.push(tagOld + ' -> сцена ' + e.to + ' (Picture ' + (tb + j) + ')');
    } else {
      t._auds = t._auds || []; t._audSrc = t._audSrc || []; t._audSel = t._audSel || []; t._audWords = t._audWords || [];
      if (t === hit.from || t._auds.some(f => same(f, hit.f))) { e.done = true; continue; }
      const j = [0, 1, 2].findIndex(k => !t._auds[k]);
      if (j < 0) { gone.push(tagOld + ' - в сцене ' + e.to + ' нет места для песни'); e.done = true; continue; }
      t._auds[j] = hit.f; t._audSrc[j] = hit.f; t._audSel[j] = null; if (!hit.f.__key) window.audioKey(hit.f);
      const w = (hit.from._audWords || [])[hit.j]; if (w && !(t._audWords[j] || '').trim()) t._audWords[j] = w;
      t._paintAuds?.(); t._paint?.();
      reTag(tagOld, '<Audio ' + (tb + j) + '>');
      moved.push(tagOld + ' -> сцена ' + e.to + ' (Audio ' + (tb + j) + ')');
    }
    if (hit.from !== t) dropFrom(e, hit, tagOld);
    e.done = true;
  }
  if (final) entries.forEach(e => { if (!e.done) { gone.push('<' + e.kind + ' ' + e.n + '> - файла с таким тегом в ленте нет'); e.done = true; } });
  if (moved.length) { root2._save?.(); toast('По отчёту сценариста разложено: ' + moved.join('; ')); }
  if (gone.length) { warn('Отчёт сценариста не лёг на полки: ' + gone.join(', ')); warnSoon('Сценарист изменил ленту'); }
  return { moved, gone };
}

export async function sendPrompt(blk, to) {
  const { AG, IMG, RM } = views;   // разделы к этому моменту объявили себя в реестре
  let prompt = $('pre', blk).textContent;
  /* Режимы со своим окном «Промт» и без страницы в RM («3D», «2D анимация») принимают весь
     текст целиком: файлы уже лежат в самом разделе, перекладывать их некуда. Прежний путь
     обращался к RM[to], у таких режимов его нет - ответ падал, и человек не получал ничего. */
  if (scenarioWindowOf(to) && !studioCaps(to).scenes) { putScenario(to, prompt); return; }
  // pictures of a reopened chat exist only as data URLs; turn them back into files
  const toFile = (u, i) => { const [h, b] = u.split(','); const bin = atob(b); const a = new Uint8Array(bin.length); for (let k = 0; k < bin.length; k++) a[k] = bin.charCodeAt(k); return new File([a], `picture${i + 1}.jpg`, { type: h.slice(5, h.indexOf(';')) }); };
  const own = m => (m.files && m.files.length ? m.files
    : (m.images || []).slice(0, (m.images || []).length - (m.nframes || 0)).map(toFile));
  const msgIdx = +(blk.closest('.msg')?.dataset.i ?? -1);
  const answer = msgIdx >= 0 ? AG.msgs[msgIdx] : null;
  const fix = answer ? answer.edit !== false : true;   // этот ответ — правка или продолжение сюжета
  // a draft that left a mode is expected back in the very same field: the files of the mode stay
  // where the person put them, and the tags in the text point at THOSE files, not at the chat's
  const back = !!(AG.draft && AG.draft.to && (answer && answer.to ? answer.to === AG.draft.to : to === AG.draft.to));
  if (back) AG.draft = null;
  // only the pictures the prompt actually names go along, in the order they are named, and the
  // numbers in the text are rewritten to the slots they will take: otherwise "Picture 3" lands
  // on the first free cell and the prompt describes somebody else's face
  const allFiles = AG.msgs.filter(m => m.role === 'user').flatMap(own);   // Picture N counts exactly these (frames excluded)
  const order = [];
  if (!back) prompt = prompt.replace(/<image(\d+)>|Picture\s+(\d+)|image\s+(\d+)/gi, (m, t1, p, f) => {
    const n = +(t1 || p || f);
    if (n < 1 || n > allFiles.length) return m;
    if (!order.includes(n)) order.push(n);
    return m.replace(/\d+/, String(order.indexOf(n) + 1));
  });
  let files = [];
  if (order.length) files = order.map(n => allFiles[n - 1]);
  else if (fix) {   // no numbers in the text: the pictures that were discussed in that message
    for (let k = msgIdx - 1; k >= 0; k--) {
      const m = AG.msgs[k];
      if (m.role !== 'user') continue;
      files = own(m);
      if (files.length) break;
    }
  }
  if (!files.length) files = AG.msgs.flatMap(own);
  if (back) files = [];   // the mode keeps its own pictures: replacing them would move the tags
  // the videos the agent watched travel as real files: a section takes as many as it has places for,
  // beginning with the first one - the rest are named in the word about the transfer
  const vidFiles = [];
  for (const m of AG.msgs) (m.videos || [m.videoFile].filter(Boolean)).forEach(v => { if (v && !vidFiles.some(x => x.name === v.name && x.size === v.size)) vidFiles.push(v); });
  if (back) vidFiles.length = 0;   // the video the person put in the mode stays there
  let vUsed = 0, vAll = 0;
  const handVids = async box => {
    const slots = $$('.rm-vids input', box);
    let used = 0;
    for (const v of vidFiles.slice(0, slots.length)) { await setDropFile(slots[used], v); used++; }
    return { used, all: slots.length };
  };
  if (to === 'story' && (AG.storyFrames || (files.length && AG.storyModel !== 'krea'))) {
    IMG.qwen.fill({ prompt, kind: 'story', engine: AG.storyFrames && AG.storyModel === 'krea' ? 'flux' : AG.storyModel, frames: AG.storyFrames });
    // a draft coming home belongs to the pictures that are already here: clearing them threw the
    // person's own photos away, because the round trip deliberately carries no files
    if (!back) for (const [i, sel] of ['#qwDrop', '#qwDrop2', '#qwDrop3', '#qwDrop4', '#qwDrop5'].entries()) {
      $(sel + ' .x')?.click();
      if (files[i]) await setDropFile($(sel + ' input'), files[i]);
    }
    to = 'qwen';
  } else if (to === 'plist') {
    IMG.krea.fillList(prompt); to = 'krea';
  } else if (to === 'krea' || to === 'story' || to === 'sheet' || to === 'sheet6' || to === 'fluxt' || to === 'qwent' || to === 'h3t') {
    const six = AG.target === 'sheet6' || to === 'sheet6';
    const engine = to === 'h3t' || AG.target === 'h3t' ? 'h3img' : to === 'fluxt' ? 'flux' : to === 'qwent' ? 'qwen' : (AG.target === 'fluxt' ? 'flux' : AG.target === 'qwent' ? 'qwen' : AG.target === 'story' ? AG.storyModel : 'krea');
    IMG.krea.fill({ prompt, engine, aspect: six ? '21:9' : AG.target === 'sheet' || to === 'sheet' || AG.target === 'story' ? '16:9' : undefined }); to = 'krea';
  } else if (to === 'qwen' || to === 'h3e') {
    IMG.qwen.fill(to === 'h3e' || AG.target === 'h3e' ? { prompt, engine: 'h3img' } : { prompt });
    // a draft coming home belongs to the pictures that are already here: clearing them threw the
    // person's own photos away, because the round trip deliberately carries no files
    if (!back) for (const [i, sel] of ['#qwDrop', '#qwDrop2', '#qwDrop3', '#qwDrop4', '#qwDrop5'].entries()) {
      $(sel + ' .x')?.click();
      if (files[i]) await setDropFile($(sel + ' input'), files[i]);
    }
  } else if (to === 'video') {
    $('#vPrompt').value = prompt; $('#vPrompt').oninput({ target: $('#vPrompt') });
    if (files.length) { $('#dFirst .x')?.click(); if (fix) $('#dLast .x')?.click(); }   // a fix replaces both frames
    if (files[0]) await setDropFile($('#dFirst input'), files[0]);
    if (files[1]) await setDropFile($('#dLast input'), files[1]);
  } else if (studioCaps(to).scenes) {   // сценная лента общая: её собирает любой сценный режим
    const L2 = RM[to] || RM.long, list = []; let cur = null;   // the same sheet of scenes fits both studios
    /* Отчёт о референсах снимаем с текста до разбора сцен и раскладываем файлы
       после доставки: сначала файлы долетают до полок, потом переезжают по отчёту. */
    const rr = parseRefReport(prompt);
    const refEntries = rr.entries; prompt = rr.text;
    /* Лёгкая модель иногда прилепляет к ответу свою служебную шапку - имена движка и скиллов
       одним куском («hailuo-h3…sceny-studii»): заголовок «SCENE 1 | 10» от этого сидит не с
       начала строки, и студия перестает узнавать лист - тексты не возвращались вообще.
       Всё, что стоит перед первым заголовком, текстом сцены быть не может: снимаем его.
       Обычный случай (заголовок с начала строки, а сверху вступительная фраза) не трогается:
       такая фраза и раньше не мешала, лист узнаётся по заголовку со своей строки. */
    const junk = prompt.search(/SCENE\s*1\s*\|/i);
    if (junk > 0 && !/^\s*SCENE\s*\d+\s*\|/im.test(prompt)) prompt = prompt.slice(junk);
    const hasHead = /^\s*SCENE\s*\d+\s*\|/im.test(prompt);   // text before "SCENE 1" (a stray roles line) is not a scene
    for (const line of prompt.split('\n')) {
      if (hasHead && !cur && !/^\s*SCENE\s*\d+\s*\|/i.test(line)) continue;
      /* Лёгкая модель любит прилепить текст сцены к её заголовку в одну строку
         («SCENE 2 | 12 | new As they pass…»): раньше такой лист не узнавался и весь
         ответ ложился в первую сцену одним текстом. Хвост строки - первый текст сцены. */
      const mm = line.match(/^\s*SCENE\s*(\d+)\s*\|\s*(\d+(?:\.\d+)?)(\s*\|\s*new)?\s*(.*)$/i);
      if (mm) { cur = { sec: +mm[2], fresh: !!mm[3], text: [] }; list.push(cur); if (mm[4].trim()) cur.text.push(mm[4]); } else if (cur) cur.text.push(line); else if (line.trim()) { cur = { sec: 10, text: [line] }; list.push(cur); }
    }
    // строки про звук принадлежат сцене: раньше такая строка вырезалась вместе со всем текстом,
    // написанным на ней; снимаем только префикс поля описания, чтобы программа поставила выравнивание сама
    const clean = t => t.split('\n')
      .map(l => l.replace(/^\s*integrated_multimodal_description\s*:\s*(\[Shot \d+\]\s*)?/i, ''))
      /* Та же метка приходит и без префикса поля: «[Shot 1] Live-action, cinematic…» первой
         строкой. Это разметка ответа, а не описание кадра - в модели она только мешает. */
      .map(l => l.replace(/^\s*\[shot\s*\d+\]\s*/i, ''))
      .join('\n').trim();
    const scenesMade = list.map(x => ({ prompt: clean(x.text.join('\n')), sec: x.sec, fresh: x.fresh })).filter(x => x.prompt);
    {   // the model sometimes copies a scene instead of moving the story on: say it out loud, do not generate the same clip four times
      const key = s => s.prompt.toLowerCase().replace(/<[^>]+>/g, '').replace(/\W+/g, ' ').trim();
      const by = {};
      scenesMade.forEach((s, i) => { (by[key(s)] = by[key(s)] || []).push(i + 1); });
      const twins = Object.keys(by).filter(k => by[k].length > 1 && k.length > 40).map(k => by[k].join(', '));
      if (twins.length) { warn('Сценарист повторил сцены ' + twins.join(' · ') + ' одинаковым текстом: поправьте текст или попросите его продолжить дальше'); warnSoon('Сценарист изменил ленту'); }
    }
    /* Границы сцен (длительность и их количество) фильтрует сама вставка сцен:
       одна точка, куда приходит ответ Сценариста. */
    L2.root._setScenes(scenesMade);
    /* Своё фото и своя песня сцены живут под её номером места: у второй сцены это 20.
       В чате эти номера сохраняются в подписях вложений, поэтому на обратном пути
       картинка и песня кладутся ровно в ту сцену, которая их назвала. Без этого в
       раздел возвращались только тексты и общие фото, а теги вида <Picture 20>
       оставались без файлов - и модель рисовала их по своему вкусу. */
    const tagNum = (txt, kind) => {
      const m = new RegExp('<\\s*' + kind + '\\s*(\\d+)\\s*>', 'i').exec(txt || '');
      return m ? +m[1] : 0;
    };
    const home = { pics: 0, auds: 0, gone: [], where: [], said: -1 };
    const sameFile = (a, b) => !!a && !!b && a.name === b.name && a.size === b.size;
    /* Файл, обрезанный человеком, носит имя оригинала, но весит иначе. Он и есть
       подготовленный файл сцены: целая копия из чата не должна ложиться вторым
       файлом - иначе в модель уходит не то, что человек готовил. */
    const sameName = (a, b) => !!a && !!b && a.name === b.name;
    const deliver = () => {
      const cards = $$('.sc', L2.root);
      if (!cards.length) return;
      const nums = (typeof window.agAttTags === 'function' ? window.agAttTags() : []) || [];
      for (let ai = 0; ai < (AG.att || []).length; ai++) {
        const a = AG.att[ai];
        if (!a || a.frame || !a.file) continue;
        const n = tagNum(a.note, 'Picture') || nums[ai] || 0;   // подпись вложения, а если её нет - число на плитке
        if (n < 10) continue;                                   // общие места переносит обычный перенос
        const dec = Math.floor(n / 10) * 10;                    // последняя цифра - место, остальное - сцена
        const c = cards.filter(x => (x._baseFixed || x._base) === dec)[0] || cards[Math.floor(n / 10) - 1];
        if (!c) { if (!home.gone.some(s => s === '<Picture ' + n + '>')) home.gone.push('<Picture ' + n + '>'); continue; }
        c._files = c._files || new Array(9).fill(null);
        if (c._files.some(f => sameName(f, a.file))) continue;  // в сцене уже лежит файл с этим именем - человек подготовил свой
        let j = (n % 10 <= 8 && !c._files[n % 10]) ? n % 10 : c._files.findIndex(f => !f);
        if (j < 0) { home.gone.push('<Picture ' + n + '> - в сцене нет свободного места'); continue; }
        if (c._setOwn) c._setOwn(j, a.file); else { c._files[j] = a.file; c._paint?.(); }
        home.pics++;
        home.where.push('<Picture ' + n + '> -> сцена ' + Math.floor(n / 10) + ', место ' + (dec + j) + ' · ' + a.file.name);
        files = files.filter(f => !sameFile(f, a.file));        // тот же файл не встанет ещё и на общую полку
      }
      for (const a of (AG.audios || [])) {
        if (!a || !a.file) continue;
        const n = tagNum(a.where, 'Audio');
        if (n < 10) continue;
        const dec = Math.floor(n / 10) * 10;
        const c = cards.filter(x => (x._baseFixed || x._base) === dec)[0] || cards[Math.floor(n / 10) - 1];
        if (!c) { if (!home.gone.some(s => s === '<Audio ' + n + '>')) home.gone.push('<Audio ' + n + '>'); continue; }
        c._auds = c._auds || []; c._audSrc = c._audSrc || []; c._audSel = c._audSel || [];
        if ((c._auds || []).some(f => sameName(f, a.file))) continue;   // обрезанная версия этой же песни - уже подготовленный файл сцены
        let j = (n % 10 <= 2 && !c._auds[n % 10]) ? n % 10 : [0, 1, 2].findIndex(k => !c._auds[k]);
        if (j < 0) { home.gone.push('<Audio ' + n + '> - в сцене нет свободного места для песни'); continue; }
        c._auds[j] = a.file; c._audSrc[j] = a.file; c._audSel[j] = null; if (!a.file.__key) window.audioKey(a.file);
        c._audWords = c._audWords || [];
        // слова уже услышаны в сценаристе: переносим их в карточку сцены, а не слушаем заново
        if ((a.text || '').trim() && !(c._audWords[j] || '').trim()) c._audWords[j] = String(a.text).trim();
        c._paintAuds?.(); c._paintWords?.(); c._paint?.(); home.auds++;
        home.where.push('<Audio ' + n + '> -> сцена ' + Math.floor(n / 10) + ' · ' + a.file.name);
      }
      const now = home.pics + home.auds;
      if (now > home.said) {
        home.said = now;
        if (now) {
          L2.root._save?.();
          toast('В сцены вернулось из чата: ' + [home.pics ? 'фото ' + home.pics : '', home.auds ? 'песен ' + home.auds : ''].filter(Boolean).join(' · ')
            + (home.where.length ? ' (' + home.where.join('; ') + ')' : ''));
          if (home.gone.length) { warn('В чате есть ' + home.gone.join(', ') + ', но такой сцены в ответе нет - файл некуда положить'); warnSoon('Сценарист изменил ленту'); }
        } else if (home.gone.length) {
          warn('В чате есть ' + home.gone.join(', ') + ', но такой сцены в ответе нет - файл некуда положить'); warnSoon('Сценарист изменил ленту');
        }
      }
    };
    deliver();
    /* Ответ лёгкой модели часто зовёт полки, под которые человек ничего не клал: при одном фоне
       на весь ролик в сцены приходили <Audio 10>, <Audio 11>. Вырезаем такие теги из текстов,
       когда файлы уже лежат на своих местах (после отчёта о переносе), и говорим об этом один раз.
       Окно «Движок не увидит эти ссылки» после этого зовёт только настоящие дыры. */
    const deadSaid = [];
    const tidyReturn = () => {
      stripSceneTags(L2.root).forEach(g => g.tags.forEach(t => {
        const s = 'сцена ' + g.n + ' - ' + t;
        if (deadSaid.indexOf(s) < 0) deadSaid.push(s);
      }));
    };
    const pass = final => {
      deliver();
      return applyRefReport(L2.root, refEntries, final).then(tidyReturn, () => { });
    };
    pass(false);
    /* Карточки раздела перестраиваются не в тот же миг: доставка, сделанная один раз,
       попадала в карточки, которые потом заменялись новыми, и фото сцены исчезало.
       Поэтому она повторяется, когда Киностудия уже на экране. Повтор ничего не
       дублирует: лежащий в сцене файл узнаётся по имени и размеру. */
    setTimeout(() => { pass(false); }, 400);
    setTimeout(() => {
      pass(true).then(() => {
        if (!deadSaid.length) return;
        warn('Сценарист назвал теги, под которые в разделе нет файлов; они убраны из текстов, чтобы движок не встал на пустой ссылке: '
          + deadSaid.join(', '));
        warnSoon('Сценарист изменил ленту');
      });
    }, 1400);
    // the studio never receives the frames from the chat: a <Video N> in the text would point at nothing,
    // and the numbers would land on the person's photos. What the studio really has is the base frame.
    prompt = prompt.replace(/<\s*Video\s*\d+\s*>/g, '<Frame>');
    if (studioCaps(to).baseVideo && vidFiles.length) {   // видео продолжает только тот режим, у которого есть база
      const got = await L2.root._takeVideo(vidFiles[0]);
      vUsed = 1; vAll = 1;
      const who = MODE_NAME[to] || 'Киностудия';
      toast(got.frame
        ? `${who} продолжит «${vidFiles[0].name}»: режим «продолжить своё видео» включён, его последний кадр встал перед вашими фото`
        : `${who} продолжит «${vidFiles[0].name}», но последний кадр взять не удалось (${got.why || 'не читается'}): ваших мест тогда 9`);
    }
    /* Правка не имеет права выбрасывать фото основного блока: человек готовил их сам,
       а чат может нести совсем другие (или старые) картинки - «файл не соответствовал
       тому, что я подготовил». Чатные фото встают только в свободные места ниже. */
    for (const f of files) {   // existing references (e.g. the last frame of the video being continued) stay; new pictures take the free slots
      /* Плитки собственных фото сцен носят тот же класс ref: без оговорки ниже лишние
         картинки из чата заполняли места сцен и затирали то, что легло туда по номеру
         тега - возвращённое из чата фото сцены пропадало под чужим файлом. */
      const have = $$('label.ref:not(.own).filled', L2.root).some(r => r._file && r._file.name === f.name && r._file.size === f.size);
      const free = $$('label.ref:not(.own):not(.filled) input', L2.root)[0];
      if (have || !free) continue;
      await setDropFile(free, f);
    }
  } else {
    /* Ряд картинок «Клипа» ищется по DOM: раздел его не экспортирует сюда (круг импортов),
       а здесь стояло просто refsEl - имя в этом модуле неопределённое. Ответ «Клипа» падал
       на этой строке с «refsEl is not defined» и до поля промта не долетал. */
    const box = (to === 'lipsync' ? $('#refs') : null) || RM[to].root;
    (to === 'lipsync' ? $('#lPrompt') : RM[to].prompt()).value = prompt;
    if (files.length) {
      // картинки из чата - это референсы: свои кадры начала и конца человек выбрал сам, их не трогаем
      $$('.ref:not(.frame).filled .x', box).forEach(x => x.click());
      const slots = $$('.ref:not(.frame) input', box);
      for (let i = 0; i < Math.min(files.length, slots.length); i++) await setDropFile(slots[i], files[i]);
    }
  }
  // the song itself goes to Lipsync together with the prompt (the whole clip; trim it there if needed)
  const au = [...AG.msgs].reverse().find(m => m.audioFile)?.audioFile;
  if (to === 'lipsync' && au && !back) await setDropFile($('#aFile'), au);   // a returned draft keeps its own song
  if (to === 'swap' || to === 'refs') { const r = await handVids(RM[to].root); vUsed = r.used; vAll = r.all; }
  goTo(to);
  const name = ({ video: '«Видео»', lipsync: '«Клип»', refs: '«Видеостудия»', actor: '«Актёр»', swap: '«Замена»', action: '«Экшн-видео»', actionsc: '«Экшн фильм»', long: '«Киностудия»', clipsc: '«Большой музыкальный клип»', krea: '«Изображение по тексту»', qwen: '«Изображения»' })[to]
    || 'свой раздел';   // имени нет в списке - пусть toast скажет общее слово, а не «undefined»
  toast(`${back ? 'Черновик вернулся в' : 'Промпт перенесён в режим'} ${name}` + (back ? ', ваши файлы остались на местах' : '') + (files.length && to !== 'video' && to !== 'krea' ? ' вместе с изображениями' : '')
    + (vUsed ? ` и видео: ${vUsed}` : '') + (vidFiles.length > vUsed ? ` (видео в чате ${vidFiles.length}, раздел принимает ${vAll || 1}: лишние не перенесены)` : '') + (to === 'lipsync' && !back ? (au ? ' и аудио — выделите нужный фрагмент' : ' — добавьте аудио') : ''));
}
/* Right mouse button over a field where a person writes: the browser's own menu does not offer
   spelling fixes here, so the local model is asked. It gives up to three ways to write the word, and
   the chosen one replaces exactly that word - the caret and the undo history stay in the field. */
