/* VibeFeedback interface localization — RU / EN */
(function () {
  'use strict';
  const dictionaries = {
    en: {
      'Язык':'Language','Язык интерфейса':'Interface language','О VibeFeedback':'About VibeFeedback','Обзор':'Overview','📝 Форма':'📝 Feedback form',
      '📊 Дашборд':'📊 Dashboard','🗂 Бэклог':'🗂 Backlog','👤 Аккаунт':'👤 Account','❓ Справка':'❓ Help',
      '✦ Платформа обратной связи нового поколения':'✦ Next-generation feedback platform',
      'Клиенты говорят.':'Customers speak.','Вы становитесь лучше.':'You get better.',
      'Собирайте идеи, вопросы и замечания в одном пространстве. Отвечайте клиентам прямо в переписке, превращайте обратную связь в действия и ничего не упускайте.':'Collect ideas, questions, and issues in one place. Reply to customers in the conversation, turn feedback into action, and never miss a thing.',
      'Оставить отзыв':'Leave feedback','Открыть бэклог':'Open backlog',
      'Идея':'Idea','Ошибка':'Bug','Похвала':'Praise','Вопрос':'Question',
      'Новый':'New','В работе':'In progress','Готово':'Done','Отклонено':'Declined',
      'Высокий':'High','Средний':'Medium','Низкий':'Low',
      'Все отзывы':'All feedback','Поиск':'Search','Фильтр':'Filter','Приоритет':'Priority','Статус':'Status',
      'Сохранить':'Save','Отмена':'Cancel','Удалить':'Delete','Закрыть':'Close','Отправить':'Send',
      'Ваше сообщение':'Your message','Отправить сообщение':'Send message',
      'Переписка с командой':'Conversation with the team',
      'Сохраните эту ссылку, чтобы вернуться к разговору.':'Save this link to return to the conversation.',
      'Сохраните ссылку, чтобы вернуться к разговору.':'Save the link to return to the conversation.',
      'Ваш отзыв':'Your feedback','Ответ команды':'Team reply','Вы':'You',
      'Пока ответа нет. Как только команда ответит, сообщение появится здесь.':'There is no reply yet. The team’s response will appear here.',
      'Напишите команде продукта…':'Message the product team…',
      'Переписка доступна по вашей персональной ссылке. Email и регистрация не нужны.':'This conversation is available through your personal link. No email or registration required.',
      'Светлая':'Light','Тёмная':'Dark','Системная':'System','Тема':'Theme',
      'Имя проекта':'Project name','Создать проект':'Create project','Мой первый проект':'My first project',
      'Войти':'Sign in','Регистрация':'Sign up','Выйти':'Sign out','Электронная почта':'Email address','Пароль':'Password',
      'Создать аккаунт':'Create account','Войти в аккаунт':'Sign in to your account',
      'Участники проекта':'Project members','Пригласить участника':'Invite a member','Скопировать ссылку':'Copy link',
      'Ссылка создана. Она действует 7 дней и используется один раз.':'Invitation link created. It is valid for 7 days and can be used once.',
      'Ответы':'Replies','Назначить':'Assign','Без исполнителя':'Unassigned',
      'Экспорт CSV':'Export CSV','Экспорт JSON':'Export JSON','Загрузить':'Upload',
      'Справка':'Help','Настройки':'Settings','Дата':'Date','Тип':'Type','Оценка':'Rating',
      'Страница':'Page','Теги':'Tags','Текст':'Text','Действия':'Actions','Всего отзывов':'Total feedback','Новые отзывы':'New feedback','Средняя оценка':'Average rating','Последние отзывы':'Recent feedback','Распределение по типам':'Feedback by type','Распределение по статусам':'Feedback by status','Нет данных':'No data','Показать ещё':'Show more','Обновить':'Refresh','Сбросить':'Reset','Применить':'Apply','Скопировать':'Copy','Скопировано':'Copied','Ссылка':'Link','Исполнитель':'Assignee','Назначен':'Assigned','Не назначен':'Unassigned','Выберите проект':'Select a project','Проекты':'Projects','Мои проекты':'My projects','Создание проекта':'Create project','Название проекта':'Project name','Сохранить изменения':'Save changes','Изменения сохранены':'Changes saved','Загрузить отзывы':'Load feedback','Подключиться':'Connect','Отключиться':'Disconnect','Демо-данные':'Demo data','Показать демо':'Show demo','Очистить':'Clear','Очистить бэклог':'Clear backlog','Экспорт':'Export','Импорт':'Import','Выберите файл':'Choose file','Комментарий':'Comment','Напишите ответ клиенту…':'Write a reply to the customer…','Ответить клиенту':'Reply to customer','Личная ссылка':'Private link','Ссылка действует 7 дней':'Link is valid for 7 days',
      'Нет отзывов':'No feedback yet','Загрузка…':'Loading…','Подождите…':'Please wait…',
      'Отзыв сохранён на сервере:':'Feedback saved to the server:','Отзыв сохранён только в этом браузере:':'Feedback saved in this browser only:',
      'Сохраните личную ссылку на переписку':'Save your private conversation link',
      'Команда сможет ответить здесь. Email не нужен — сохраните ссылку.':'The team can reply here. No email needed — just save the link.',
      'Карточка уже ждёт в разделе «Бэклог».':'Your feedback is now in the Backlog.',
      'Не удалось открыть переписку':'Could not open the conversation',
      'Не удалось отправить сообщение':'Could not send the message',
      'Ответ отправлен клиенту ✅':'Reply sent to the customer ✅',
      'Ссылка скопирована':'Link copied','Личная ссылка скопирована':'Private link copied'
    }
  };
  const originals = new WeakMap();
  const attrOriginals = new WeakMap();
  let language = 'ru';
  const reverse = Object.fromEntries(Object.entries(dictionaries.en).map(([ru,en]) => [en,ru]));
  function translateText(node) {
    if (!node || node.nodeType !== Node.TEXT_NODE || !node.parentElement) return;
    if (/^(SCRIPT|STYLE|TEXTAREA|INPUT|CODE|PRE)$/.test(node.parentElement.tagName)) return;
    if (!originals.has(node)) originals.set(node, node.nodeValue);
    let source = originals.get(node);
    // App code may update an existing text node after localization; capture that new source text.
    if (node.nodeValue !== source && node.nodeValue !== (language === 'en' ? (dictionaries.en[source.trim()] || source.trim()) : source)) {
      source = node.nodeValue;
      originals.set(node, source);
    }
    const trimmed = source.trim();
    if (!trimmed) return;
    const translated = language === 'en' ? (dictionaries.en[trimmed] || trimmed) : trimmed;
    if (node.nodeValue !== translated) node.nodeValue = translated;
  }
  function translateElement(el) {
    if (!(el instanceof Element)) return;
    ['placeholder','title','aria-label'].forEach(attr => {
      if (!el.hasAttribute(attr)) return;
      let saved = attrOriginals.get(el);
      if (!saved) { saved = {}; attrOriginals.set(el, saved); }
      if (!(attr in saved)) saved[attr] = el.getAttribute(attr);
      const source = saved[attr];
      const translated = language === 'en' ? (dictionaries.en[source] || source) : source;
      if (el.getAttribute(attr) !== translated) el.setAttribute(attr, translated);
    });
    el.childNodes.forEach(child => {
      if (child.nodeType === Node.TEXT_NODE) translateText(child);
      else if (child.nodeType === Node.ELEMENT_NODE) translateElement(child);
    });
  }
  function applyLanguage(next) {
    language = next === 'en' ? 'en' : 'ru';
    document.documentElement.lang = language;
    try { localStorage.setItem('vf_language', language); } catch (_) {}
    translateElement(document.body);
    const select = document.getElementById('language-toggle');
    if (select && select.value !== language) select.value = language;
  }
  function init() {
    const select = document.getElementById('language-toggle');
    if (select) select.addEventListener('change', () => applyLanguage(select.value));
    let saved = 'ru';
    try { saved = localStorage.getItem('vf_language') || 'ru'; } catch (_) {}
    applyLanguage(saved);
    const observer = new MutationObserver(records => {
      records.forEach(record => {
        if (record.type === 'characterData') translateText(record.target);
        record.addedNodes && record.addedNodes.forEach(node => {
          if (node.nodeType === Node.TEXT_NODE) translateText(node);
          else if (node.nodeType === Node.ELEMENT_NODE) translateElement(node);
        });
      });
    });
    observer.observe(document.body, {subtree:true, childList:true, characterData:true});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, {once:true});
  else init();
})();