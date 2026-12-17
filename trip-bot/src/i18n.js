// All text people see, in Uzbek (Latin script) and Russian.
// O = what the owner sees (his chosen language, /uz or /ru). A = what the travel agent sees (AGENT_LANG).
// Admin output and error alerts stay in English and live in flow.js.

export const LANGS = ['uz', 'ru'];
export const normLang = (l) => (LANGS.includes(l) ? l : 'uz');

// Russian plural: plural(5, ['вариант', 'варианта', 'вариантов'])
export function plural(n, [one, few, many]) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

export const PICK_TEXT = 'Tilni tanlang · Выберите язык';
export const PICK_BUTTONS = [[['🇺🇿 Oʻzbekcha', 'lg:uz'], ['🇷🇺 Русский', 'lg:ru']]];

export const COMMANDS = {
  uz: [
    { command: 'status', description: 'Joriy safar holati' },
    { command: 'trips', description: 'Safarlarim' },
    { command: 'passport', description: 'Pasport maʼlumotlarini saqlash (shifrlangan)' },
    { command: 'cancel', description: 'Joriy safarni bekor qilish' },
    { command: 'help', description: 'Yordamchidan qanday foydalanish' },
    { command: 'uz', description: '🇺🇿 Oʻzbek tili' },
    { command: 'ru', description: '🇷🇺 Русский язык' },
  ],
  ru: [
    { command: 'status', description: 'Статус текущей поездки' },
    { command: 'trips', description: 'Мои поездки' },
    { command: 'passport', description: 'Сохранить паспорт (в зашифрованном виде)' },
    { command: 'cancel', description: 'Отменить текущую поездку' },
    { command: 'help', description: 'Как пользоваться помощником' },
    { command: 'uz', description: '🇺🇿 Oʻzbek tili' },
    { command: 'ru', description: '🇷🇺 Русский язык' },
  ],
};

export const STRANGER = (id) => `Bu shaxsiy yordamchi. Bot egasiga soʻrovingiz yuborildi — ruxsat berilsa, shu yerda xabar olasiz. (Telegram ID: <code>${id}</code>)\n\nЭто личный помощник. Владельцу бота отправлен ваш запрос — если доступ дадут, вы получите сообщение здесь. (Telegram ID: <code>${id}</code>)`;

// Durations in words: 90 -> "1 soat 30 daqiqa" / "1 ч 30 мин", 1440 -> "1 kun" / "1 дн." (never "1440 daqiqa").
const durUz = (m) => (m >= 1440 && m % 1440 === 0 ? `${m / 1440} kun` : m >= 60 ? `${Math.floor(m / 60)} soat${m % 60 ? ` ${m % 60} daqiqa` : ''}` : `${m} daqiqa`);
const durRu = (m) => (m >= 1440 && m % 1440 === 0 ? `${m / 1440} дн.` : m >= 60 ? `${Math.floor(m / 60)} ч${m % 60 ? ` ${m % 60} мин` : ''}` : `${m} мин`);

export const O = {
  uz: {
    langSet: 'Til: Oʻzbekcha 🇺🇿',
    help: 'Assalomu alaykum! Men sizning safar yordamchingizman. Qayerga va qachon borishingiz kerakligini matn yoki ovozli xabar bilan yozing — oʻzbek, rus yoki ingliz tilida. Men soʻrovni tayyorlayman, sayohat agentingiz bilan ishlayman, chiptalar va eslatmalarni shu yerda saqlayman.\n\n/passport — pasport maʼlumotlarini saqlash (shifrlangan holda)\n/status — joriy safar holati\n/trips — safarlaringiz\n/cancel — joriy safarni bekor qilish\n/uz · /ru — tilni almashtirish',
    menu: ['Yangi safar', 'Safarlarim', 'Holat'],
    route: 'Yoʻnalish', dates: 'Sanalar', travelers: 'Yoʻlovchilar', flight: 'Parvoz', baggage: 'Bagaj', hotel: 'Mehmonxona', budget: 'Byudjet', notes: 'Izoh',
    nights: (n) => `${n} kecha`,
    noPref: 'belgilanmagan', notSet: 'belgilanmagan', notStated: 'koʻrsatilmagan', origin: 'Toshkent',
    checkTitle: 'Soʻrovingizni tekshiring',
    passportNote: 'Pasportingiz siz variant tanlamaguningizcha shifrlangan holda saqlanadi.',
    nOptions: (n) => `${n} ta variant`, optionLabel: (n) => `${n}-variant`,
    recommended: 'tavsiya etiladi', back: 'Qaytish', cancellation: 'Bekor qilish', why: (l) => `Nega ${l}`,
    booked: 'Bron qilindi', out: 'Ketish', seeVoucher: 'vaucherga qarang', total: 'Jami',
    reminders: 'Eslatmalar', remCheckin: 'onlayn roʻyxatdan oʻtish', remLeave: 'aeroportga yoʻl olish', remCheckinBack: 'qaytish: onlayn roʻyxatdan oʻtish', remLeaveBack: 'qaytish: aeroportga yoʻl olish',
    noFlightTime: 'Reys vaqti topilmadi, shuning uchun eslatmalar qoʻyilmadi.',
    miles: ['Soʻrov tasdiqlandi', 'Variantlar topildi', 'Variant tanlandi', 'Bron qilindi'],
    steps: { draft: 'Tasdiqlashingiz kutilmoqda', sent: 'Agentda', offers: 'Variantlar tayyor, tanlov sizda', chosen: 'Agent bron qilmoqda', booked: 'Bron qilindi, hujjatlar tayyor', done: 'Safar yakunlandi' },
    collecting: 'Maʼlumotlar yigʻilmoqda',
    agentDue: (time) => `Agent javobi kutilmoqda: ${time} gacha.`,
    trip: 'Safar',
    statusWord: { collecting: 'maʼlumot yigʻilmoqda', draft: 'tasdiq kutilmoqda', sent: 'agentda', offers: 'variantlar tayyor', chosen: 'bron qilinmoqda', booked: 'bron qilindi', done: 'yakunlandi', cancelled: 'bekor qilindi' },
    tooLarge: 'Bu fayl juda katta. Iltimos, 15 MB dan kichik fayl yuboring.',
    canRead: 'Men matn, ovozli xabar, audio fayl, dumaloq video, rasm va PDF fayllarni oʻqiy olaman.',
    passedOn: 'Agentga yetkazdim.',
    readFail: 'Hozir buni oʻqiy olmadim. Iltimos, bir daqiqadan soʻng qayta urinib koʻring.',
    heard: 'Eshitdim',
    needMore: (list) => `Soʻrovni tayyorlash uchun yana kerak: ${list}.`,
    field: { destination: 'qayerga borish', date_from: 'joʻnash sanasi', date_to: 'qaytish sanasi', travelers: 'yoʻlovchilar soni' },
    btnApprove: 'Tasdiqlash va agentga yuborish', btnEdit: 'Tahrirlash', btnCancel: 'Bekor qilish', btnApproveShort: 'Tasdiqlash va yuborish',
    whereWhen: 'Qayerga va qachon borishingiz kerak?',
    whereWhenVoice: 'Qayerga va qachon borishingiz kerak? Matn yoki ovozli xabar yuboring.',
    noTrip: 'Hozir faol safar yoʻq.',
    noTripTell: 'Hozir faol safar yoʻq. Qayerga va qachon borishingiz kerakligini yozing.',
    noCancel: 'Bekor qilinadigan safar yoʻq.',
    passportHow: 'Bitta xabarda yuboring, masalan:\n<code>/passport AZIZBEK UBAYDULLAYEV, FA1234567, 2031-05-01 gacha amal qiladi</code>\nMen uni shifrlab saqlayman, xabaringizni oʻchiraman va agentga faqat siz variant tanlaganingizdan keyin beraman.',
    passportSaved: 'Pasport saqlandi va shifrlandi. Xabaringizni bu chatdan oʻchirdim.',
    unknownCmd: 'Bunday buyruqni bilmayman. /help ni bosing.',
    noTripsYet: 'Hali safarlar yoʻq. Qayerga va qachon borishingiz kerakligini yozing.',
    yourTrips: 'Safarlaringiz',
    notAllowed: 'Ruxsat yoʻq.',
    staleBtn: 'Bu tugma eskirgan.',
    editWhat: 'Nimani oʻzgartiray? Masalan: «13–16-noyabrga oʻzgartir» yoki «ikkinchi yoʻlovchi qilib Boburni qoʻsh».',
    nothingChanged: 'Yaxshi, hech narsa oʻzgarmadi.',
    sentToAgent: (time) => `Agentga yuborildi. Variantlar kelishi bilan xabar beraman (${time} gacha kutilmoqda).`,
    optionGone: 'Bu variant endi mavjud emas.',
    noPassport: 'Pasport maʼlumotlaringiz menda yoʻq. Ularni /passport orqali yuboring yoki agentga bevosita bering.',
    booking: (l) => `Tayyor. Agent bron qilmoqda: ${l}. Chipta va vaucher tayyor boʻlgach, shu yerda paydo boʻladi.`,
    askedOther: 'Agentdan boshqa variantlarni soʻradim.',
    cancelQ: (code, dest) => `${code} — ${dest} safarini bekor qilaymi?`,
    cancelTerms: (l, terms) => `${l} boʻyicha bekor qilish shartlari: ${terms}.`,
    btnYesCancel: 'Ha, bekor qilish', btnKeep: 'Qoldirish',
    cancelled: (code, told) => `${code} safari bekor qilindi.${told ? ' Agentga xabar berdim.' : ''}`,
    agentMsg: 'Agentdan xabar', agentWrote: 'Agent yozdi', fromAgent: 'Agentdan', file: '(fayl)',
    agentUnreadable: (code) => `Agent ${code} boʻyicha javob berdi, lekin uni oʻqiy olmadim. Agentning xabari:`,
    offersPending: (dest, n) => `${dest} boʻyicha ${n} ta variant keldi. Agentdan yetishmayotgan maʼlumotni soʻradim, kelishi bilan koʻrsataman.`,
    btnOther: 'Boshqa variantlarni soʻrash',
    icsCaption: 'Safarni kalendaringizga qoʻshish uchun faylni oching.',
    nudgeDraft: (dest, code) => `${dest} safari boʻyicha ${code} soʻrovi hali tasdiqlashingizni kutmoqda.`,
    agentLate: (code) => `Agent ${code} boʻyicha hali javob bermadi. Unga eslatma yubordim.`,
    nudgeOffers: (dest, code) => `${dest} (${code}) boʻyicha variantlar tanlovingizni kutmoqda. Narxlar oʻzgarishi mumkin, shuning uchun tezroq tanlagan maʼqul.`,
    checkin: (route, flight) => `Ertaga parvoz: ${route}.\nReys: ${flight}\nOnlayn roʻyxatdan oʻtish hozir ochiq boʻlishi kerak.`,
    btnTicket: 'Chiptani ochish', ticketWord: 'Chipta',
    leave: (route, time) => `Reysingiz (${route}) soat ${time} da, 3 soatdan keyin. Aeroportga yoʻl olish vaqti boʻldi.`,
    welcomeBack: (dest, code) => `Safardan eson-omon qaytganingiz bilan! ${dest} safari (${code}) yopildi; uni /trips da topishingiz mumkin.`,
    mirrorGroup: 'Agent guruhi', mirrorBot: 'Bot → agent', mirrorAgent: 'Agent',
    passportHidden: '(pasport maʼlumotlari agentga yuborildi, bu yerda yashirilgan)',
    icsFlight: 'Parvoz', icsTrip: 'Safar', icsLeave: 'Aeroportga yoʻl olish vaqti',
    priceUnknown: 'narxi nomaʼlum',
    refund: { full: 'toʻliq qaytariladi', penalty: 'jarima bilan qaytariladi', none: 'qaytarilmaydi', unknown: 'koʻrsatilmagan' },
    // Mock tickets (PDF text is written with plain ASCII letters; ʻ becomes ')
    pdf: {
      ticket: 'ELEKTRON CHIPTA (TEST HUJJATI, SAFAR UCHUN YAROQSIZ)', ref: 'Bron raqami', passenger: 'Yoʻlovchi',
      voucher: 'MEHMONXONA VAUCHERI (TEST HUJJATI)', checkIn: 'Kirish', checkOut: 'Chiqish', guest: 'Mehmon',
      ticketFile: 'Chipta', voucherFile: 'Mehmonxona_vaucheri',
    },
  },
  ru: {
    langSet: 'Язык: русский 🇷🇺',
    help: 'Здравствуйте! Я ваш помощник по поездкам. Напишите или надиктуйте голосом, куда и когда вам нужно поехать — на узбекском, русском или английском. Я подготовлю заявку, поработаю с вашим турагентом и буду хранить здесь билеты и напоминания.\n\n/passport — сохранить паспортные данные (в зашифрованном виде)\n/status — статус текущей поездки\n/trips — ваши поездки\n/cancel — отменить текущую поездку\n/uz · /ru — сменить язык',
    menu: ['Новая поездка', 'Мои поездки', 'Статус'],
    route: 'Маршрут', dates: 'Даты', travelers: 'Пассажиры', flight: 'Перелёт', baggage: 'Багаж', hotel: 'Отель', budget: 'Бюджет', notes: 'Примечания',
    nights: (n) => `${n} ${plural(n, ['ночь', 'ночи', 'ночей'])}`,
    noPref: 'не указан', notSet: 'не указан', notStated: 'не указано', origin: 'Ташкент',
    checkTitle: 'Проверьте заявку',
    passportNote: 'Паспорт хранится в зашифрованном виде, пока вы не выберете вариант.',
    nOptions: (n) => `${n} ${plural(n, ['вариант', 'варианта', 'вариантов'])}`, optionLabel: (n) => `Вариант ${n}`,
    recommended: 'рекомендую', back: 'Обратно', cancellation: 'Отмена', why: (l) => `Почему ${l}`,
    booked: 'Забронировано', out: 'Туда', seeVoucher: 'см. ваучер', total: 'Итого',
    reminders: 'Напоминания', remCheckin: 'онлайн-регистрация', remLeave: 'выезд в аэропорт', remCheckinBack: 'обратно: онлайн-регистрация', remLeaveBack: 'обратно: выезд в аэропорт',
    noFlightTime: 'Время рейса не найдено, поэтому напоминания не установлены.',
    miles: ['Запрос подтверждён', 'Варианты найдены', 'Вариант выбран', 'Забронировано'],
    steps: { draft: 'Ожидает вашего подтверждения', sent: 'У агента', offers: 'Варианты готовы, выбор за вами', chosen: 'Агент бронирует', booked: 'Забронировано, документы готовы', done: 'Поездка завершена' },
    collecting: 'Собираю детали',
    agentDue: (time) => `Ответ агента ожидается до ${time}.`,
    trip: 'Поездка',
    statusWord: { collecting: 'сбор данных', draft: 'ждёт подтверждения', sent: 'у агента', offers: 'варианты готовы', chosen: 'бронируется', booked: 'забронировано', done: 'завершена', cancelled: 'отменена' },
    tooLarge: 'Файл слишком большой. Пожалуйста, отправьте файл меньше 15 МБ.',
    canRead: 'Я понимаю текст, голосовые сообщения, аудиофайлы, видеокружки, фото и PDF.',
    passedOn: 'Передал агенту.',
    readFail: 'Не получилось разобрать сообщение. Попробуйте ещё раз через минуту.',
    heard: 'Услышал',
    needMore: (list) => `Чтобы подготовить заявку, мне ещё нужно: ${list}.`,
    field: { destination: 'куда', date_from: 'дата вылета', date_to: 'дата возвращения', travelers: 'количество пассажиров' },
    btnApprove: 'Подтвердить и отправить агенту', btnEdit: 'Изменить', btnCancel: 'Отменить', btnApproveShort: 'Подтвердить и отправить',
    whereWhen: 'Куда и когда вам нужно поехать?',
    whereWhenVoice: 'Куда и когда вам нужно поехать? Можно текстом или голосом.',
    noTrip: 'Сейчас активной поездки нет.',
    noTripTell: 'Сейчас активной поездки нет. Напишите, куда и когда вам нужно поехать.',
    noCancel: 'Нет поездки для отмены.',
    passportHow: 'Отправьте одним сообщением, например:\n<code>/passport AZIZBEK UBAYDULLAYEV, FA1234567, действителен до 2031-05-01</code>\nЯ сохраню его в зашифрованном виде, удалю ваше сообщение и передам агенту только после того, как вы выберете вариант.',
    passportSaved: 'Паспорт сохранён и зашифрован. Ваше сообщение я удалил из чата.',
    unknownCmd: 'Не знаю такой команды. Нажмите /help.',
    noTripsYet: 'Поездок пока нет. Напишите, куда и когда вам нужно поехать.',
    yourTrips: 'Ваши поездки',
    notAllowed: 'Нет доступа.',
    staleBtn: 'Эта кнопка устарела.',
    editWhat: 'Что изменить? Например: «перенеси на 13–16 ноября» или «добавь Бобура вторым пассажиром».',
    nothingChanged: 'Хорошо, ничего не меняю.',
    sentToAgent: (time) => `Отправил агенту. Напишу, как только придут варианты (ожидаю до ${time}).`,
    optionGone: 'Этот вариант больше недоступен.',
    noPassport: 'У меня нет ваших паспортных данных. Отправьте их через /passport или передайте агенту напрямую.',
    booking: (l) => `Готово. Агент бронирует: ${l}. Билет и ваучер появятся здесь, когда будут готовы.`,
    askedOther: 'Попросил у агента другие варианты.',
    cancelQ: (code, dest) => `Отменить поездку ${code} — ${dest}?`,
    cancelTerms: (l, terms) => `Условия отмены для «${l}»: ${terms}.`,
    btnYesCancel: 'Да, отменить', btnKeep: 'Оставить',
    cancelled: (code, told) => `Поездка ${code} отменена.${told ? ' Я сообщил агенту.' : ''}`,
    agentMsg: 'Сообщение от агента', agentWrote: 'Агент написал', fromAgent: 'От агента', file: '(файл)',
    agentUnreadable: (code) => `Агент ответил по ${code}, но я не смог разобрать ответ. Его сообщение:`,
    offersPending: (dest, n) => `По направлению ${dest} пришло ${n} ${plural(n, ['вариант', 'варианта', 'вариантов'])}. Я уточнил у агента недостающие детали и покажу варианты, как только он ответит.`,
    btnOther: 'Попросить другие варианты',
    icsCaption: 'Откройте файл, чтобы добавить поездку в календарь.',
    nudgeDraft: (dest, code) => `Заявка ${code} (${dest}) всё ещё ждёт вашего подтверждения.`,
    agentLate: (code) => `Агент ещё не ответил по ${code}. Я отправил ему напоминание.`,
    nudgeOffers: (dest, code) => `Варианты по ${dest} (${code}) ждут вашего выбора. Цены могут измениться, лучше выбрать поскорее.`,
    checkin: (route, flight) => `Завтра вылет: ${route}.\nРейс: ${flight}\nОнлайн-регистрация уже должна быть открыта.`,
    btnTicket: 'Открыть билет', ticketWord: 'Билет',
    leave: (route, time) => `Ваш рейс (${route}) в ${time}, через 3 часа. Пора выезжать в аэропорт.`,
    welcomeBack: (dest, code) => `С возвращением! Поездка ${dest} (${code}) закрыта, её можно найти в /trips.`,
    mirrorGroup: 'Группа агента', mirrorBot: 'Бот → агент', mirrorAgent: 'Агент',
    passportHidden: '(паспортные данные отправлены агенту, здесь скрыты)',
    icsFlight: 'Перелёт', icsTrip: 'Поездка', icsLeave: 'Пора выезжать в аэропорт',
    priceUnknown: 'цена неизвестна',
    refund: { full: 'полный возврат', penalty: 'возврат со штрафом', none: 'без возврата', unknown: 'не указано' },
    // The PDF's built-in font has no Cyrillic, so Russian-mode mock tickets are in English, like real e-tickets.
    pdf: {
      ticket: 'E-TICKET (TEST DOCUMENT, NOT VALID FOR TRAVEL)', ref: 'Booking ref', passenger: 'Passenger',
      voucher: 'HOTEL VOUCHER (TEST DOCUMENT)', checkIn: 'Check-in', checkOut: 'Check-out', guest: 'Guest',
      ticketFile: 'Ticket', voucherFile: 'Hotel_voucher',
    },
  },
};

export const A = {
  uz: {
    request: 'SOʻROV', route: 'Yoʻnalish', dates: 'Sanalar', travelers: 'Yoʻlovchilar', flight: 'Parvoz', baggage: 'Bagaj', hotel: 'Mehmonxona', budget: 'Byudjet', notes: 'Izoh',
    nights: (n) => `${n} kecha`, noPref: 'belgilanmagan', notSet: 'belgilanmagan', origin: 'Toshkent',
    ask: 'Iltimos, har bir variantni alohida yozing: reyslar, bagaj normasi, mehmonxona, umumiy narx, bekor qilish shartlari.',
    baggageAsk: 'aytilmagan — har bir variantda bagaj normasini yozing',
    note: (code) => `Azizbekdan ${code} boʻyicha izoh:`, fileAttached: '(fayl biriktirilgan)',
    chose: (l, price) => `Azizbek tanladi: ${l} (${price}). Iltimos, bron qiling va chipta hamda vaucherni shu yerga yuboring.`,
    passport: (code) => `${code} uchun pasport maʼlumotlari:`,
    noPassport: (code) => `${code} uchun pasport maʼlumotlari hali yoʻq. Azizbek ularni oʻzi yuboradi.`,
    other: (code) => `Azizbek ${code} boʻyicha boshqa variantlarni soʻramoqda, soʻrov oʻsha:`,
    cancel: (code) => `Azizbek ${code} safarini bekor qildi. Iltimos, u boʻyicha qilingan bronlarni bekor qiling va shu yerda tasdiqlang.`,
    clarify: 'Rahmat. Azizbekka koʻrsatishdan oldin, iltimos, quyidagilarni qoʻshing:',
    gap: { price: 'umumiy narx', times: 'reys vaqtlari', terms: 'bekor qilish shartlari' },
    ack: 'Qabul qildim, rahmat. Azizbekka yuborildi.',
    sla: (code, time) => `Eslatma: ${code} soʻrovi ${time} dan beri variantlarni kutmoqda.`,
    unreadable: 'Bu faylni oʻqiy olmadim.',
    chatId: (id) => `Bu chat ID raqami: <code>${id}</code> — uni AGENT_CHAT_ID ga yozing.`,
    // mock agent's own lines
    mockBooked: 'Bron qilindi. Chipta va mehmonxona vaucherini yuboryapman.',
    mockCancelled: 'Bekor qilindi. Pul qaytarish tarif qoidalariga koʻra boʻladi, summani ertaga tasdiqlayman.',
    mockNoted: 'Qabul qilindi, rahmat.',
    geminiLang: 'Uzbek (Latin script)',
  },
  ru: {
    request: 'ЗАЯВКА', route: 'Маршрут', dates: 'Даты', travelers: 'Пассажиры', flight: 'Перелёт', baggage: 'Багаж', hotel: 'Отель', budget: 'Бюджет', notes: 'Примечания',
    nights: (n) => `${n} ${plural(n, ['ночь', 'ночи', 'ночей'])}`, noPref: 'не указан', notSet: 'не указан', origin: 'Ташкент',
    ask: 'Пожалуйста, опишите каждый вариант отдельно: перелёты, норма багажа, отель, общая стоимость, условия отмены.',
    baggageAsk: 'не указан — укажите норму багажа в каждом варианте',
    note: (code) => `Комментарий Азизбека по ${code}:`, fileAttached: '(файл приложен)',
    chose: (l, price) => `Азизбек выбрал: ${l} (${price}). Пожалуйста, забронируйте и пришлите сюда билет и ваучер.`,
    passport: (code) => `Паспортные данные для ${code}:`,
    noPassport: (code) => `Паспортных данных для ${code} пока нет. Азизбек пришлёт их сам.`,
    other: (code) => `Азизбек просит другие варианты по ${code}, заявка та же:`,
    cancel: (code) => `Азизбек отменил поездку ${code}. Пожалуйста, отмените все брони по ней и подтвердите здесь.`,
    clarify: 'Спасибо. Прежде чем показать варианты Азизбеку, пожалуйста, уточните:',
    gap: { price: 'общая стоимость', times: 'время рейсов', terms: 'условия отмены' },
    ack: 'Получил, спасибо. Отправил Азизбеку.',
    sla: (code, time) => `Напоминание: заявка ${code} ждёт вариантов с ${time}.`,
    unreadable: 'Не смог прочитать этот файл.',
    chatId: (id) => `ID этого чата: <code>${id}</code> — впишите его в AGENT_CHAT_ID.`,
    mockBooked: 'Забронировал. Отправляю билет и ваучер на отель.',
    mockCancelled: 'Отменил. Возврат по правилам тарифа, сумму подтвержу завтра.',
    mockNoted: 'Принято, спасибо.',
    geminiLang: 'Russian',
  },
};

export const agentLang = (env) => normLang(env.AGENT_LANG);
export const AL = (env) => A[agentLang(env)];

// ======================= sections: My trips and Personal secretary =======================

Object.assign(O.uz, {
  help: '<b>Assalomu alaykum!</b>\nMen sizning shaxsiy yordamchingizman.\n\n✈️ <b>Mening safarlarim</b>\nTuragent bilan aloqa, marshrutlar, bronlar, hujjatlar\n\n🗂 <b>Shaxsiy kotib</b>\nTaqvim, eslatmalar, tarjimalar, xatlar\n\nPastdagi tugmani bosing, yozing yoki ovozli xabar yuboring — oʻzbek, rus yoki ingliz tilida. Masalan:\n<blockquote>• Istanbulga 12–15-noyabr, ertalabki reys\n• Ertaga 15:00 da Hilton’da uchrashuv\n• Har kuni 8 da dori ichishni eslat\n• Bu matnni rus tiliga tarjima qil: …\n• Elchixonaga viza boʻyicha xat yoz</blockquote>',
  kbTrips: '✈️ Safarlarim', kbSec: '🗂 Kotib',
  tripsTitle: '✈️ <b>Mening safarlarim</b>',
  tripsHint: 'Yangi safar uchun qayerga va qachon borishingizni yozing yoki ovozli xabar yuboring.',
  btnNewTrip: '➕ Yangi safar', btnAllTrips: '📋 Barchasi', btnCurrentTrip: '🔎 Joriy safar',
  btnWriteAgent: '💬 Agentga yozish', btnOptions: '📋 Variantlarni koʻrish', btnDocs: (n) => `📎 Hujjatlar (${n})`,
  btnTripIcs: '📅 Kalendar fayli', btnFlightTime: '🕒 Reys vaqtini kiritish', btnCancelTrip: '❌ Safarni bekor qilish',
  statusLabel: 'Holat', bookingTitle: 'Bron',
  noDocs: 'Bu safar uchun hujjatlar hali yoʻq.',
  agentAsk: 'Agentga nima deb yozay? Matn yoki ovozli xabar yuboring.',
  flightTimeAsk: 'Reys qachon uchadi? Masalan: «12-noyabr 07:40».',
  flightTimeSet: 'Reys vaqti saqlandi.',
  flightTimeBad: 'Sana va vaqtni tushunmadim. Masalan: «12-noyabr 07:40».',
  noFlightTime: 'Reys vaqti topilmadi, shuning uchun eslatmalar qoʻyilmadi. «🕒 Reys vaqtini kiritish» tugmasi orqali qoʻshishingiz mumkin.',

  secTitle: '🗂 <b>Shaxsiy kotib</b>',
  secHint: 'Tugmani bosing yoki oddiy soʻz bilan yozing, masalan:\n<blockquote>• Ertaga 15:00 da Hilton’da investorlar bilan uchrashuv\n• Har kuni ertalab 8 da dori ichishni eslat\n• Ushbu matnni rus tiliga tarjima qil: … (yoki hujjat rasmini yuboring)\n• Germaniya elchixonasiga viza boʻyicha xat yoz</blockquote>',
  btnToday: '📅 Bugun', btnTomorrow: '📅 Ertaga', btnWeek: '📆 Hafta', btnReminders: '⏰ Eslatmalar',
  btnTranslate: '🌐 Tarjima', btnLetter: '✉️ Xat yozish', btnCalLink: '📲 Telefonga ulash',
  today: 'Bugun', tomorrow: 'Ertaga',
  agendaEmpty: 'Bu kunlarga rejalar yoʻq.',
  allDay: 'kun boʻyi', flightWord: 'Reys', tripWord: 'Safar',
  eventAdded: '✅ <b>Taqvimga qoʻshildi</b>',
  remindBefore: (m) => (m > 0 ? `⏰ ${durUz(m)} oldin eslataman.` : '⏰ Boshlanish vaqtida eslataman.'),
  conflict: (list) => `⚠️ Shu vaqtda boshqa reja bor: ${list}`,
  btnDelete: '🗑 Oʻchirish', btnIcs: '📎 .ics fayl',
  deleted: 'Oʻchirildi.',
  eventHeadsUp: (m, title) => (m > 1 ? `📅 <b>${durUz(m)}dan keyin:</b> ${title}` : `📅 <b>Hozir:</b> ${title}`),
  reminderSet: '⏰ <b>Eslatma qoʻyildi</b>',
  repeatWord: { daily: 'har kuni', weekdays: 'ish kunlari', weekly: 'har hafta', monthly: 'har oy' },
  reminderPast: 'Bu vaqt oʻtib ketgan. Qaysi vaqtga qoʻyay?',
  eventPast: 'Kechirasiz, bu vaqt oʻtib ketgan koʻrinadi. Qaysi kun va soatga yozib qoʻyay?',
  reminderFire: '⏰ <b>Eslatma</b>',
  btnDone: '✅ Bajarildi', btnStop: '⏹ Takrorlashni toʻxtatish', btnSnooze15: '⏰ +15 daqiqa', btnSnooze60: '⏰ +1 soat',
  snoozed: (time) => `Yaxshi, ${time} da yana eslataman.`,
  doneOk: 'Yaxshi ✅', stopped: 'Takrorlash toʻxtatildi.',
  remindersTitle: '⏰ <b>Eslatmalar</b>',
  remindersEmpty: 'Faol eslatmalar yoʻq. Masalan, yozing: «Ertaga 9 da Boburga qoʻngʻiroq qilishni eslat».',
  translateChoose: 'Qaysi tilga tarjima qilay?', btnAuto: '🔄 Avtomatik',
  translateMode: (target) => `🌐 <b>Tarjima rejimi</b>${target ? ` (→ ${target.toUpperCase()})` : ''}\nMatn, ovozli xabar, rasm yoki PDF yuboring — tarjima qilaman.\nChiqish: pastdagi menyu tugmasi yoki /menu.`,
  translationTitle: (src, tgt) => `🌐 <b>${src && tgt ? `${src} → ${tgt}` : src || tgt}</b>`,
  nothingToTranslate: 'Tarjima qilinadigan matn yoki faylni yuboring.',
  letterAsk: 'Kimga va nima haqida xat yozay? Masalan: «Germaniya elchixonasiga viza koʻrib chiqishni tezlashtirish haqida rasmiy xat».',
  btnRevise: '✏️ Oʻzgartirish', btnLetterTranslate: '🌐 Boshqa tilga',
  reviseAsk: 'Nimani oʻzgartiray? Masalan: «qisqaroq qil», «rasmiyroq», «sanani 15-noyabr deb yoz».',
  letterLangAsk: 'Qaysi tilga oʻgiray?', letterGone: 'Bu xat topilmadi.',
  writing: '✍️ Yozyapman…',
  btnCalNew: '🔄 Yangi havola (eskisi oʻchadi)',
  calRenewed: '✅ Yangi havola tayyor. Eskisi endi ishlamaydi — telefoningizga yangisini qoʻshing.',
  calLink: (url) => `📲 <b>Telefon kalendariga ulash</b>\nBu havolani bir marta qoʻshsangiz, taqvimdagi uchrashuvlar va safarlar telefoningiz kalendarida oʻzi paydo boʻladi.\n\n<b>iPhone:</b> Sozlamalar → Kalendar → Hisoblar → Hisob qoʻshish → Boshqa → Obuna kalendari → havolani qoʻying.\n<b>Google Calendar</b> (kompyuterda): Boshqa kalendarlar → «+» → URL orqali → havolani qoʻying.\n\n<code>${url}</code>\n\nBu havolani hech kimga bermang.`,
  briefTitle: '☀️ <b>Xayrli tong!</b> Bugungi rejalaringiz:',
  chatFallback: 'Tushunmadim. Safar, uchrashuv, eslatma, tarjima yoki xat haqida yozing.',
  btnMenu: 'Menyu',
});

Object.assign(O.ru, {
  help: '<b>Здравствуйте!</b>\nЯ ваш личный помощник.\n\n✈️ <b>Мои поездки</b>\nСвязь с турагентом, маршруты, брони, документы\n\n🗂 <b>Личный секретарь</b>\nКалендарь, напоминания, переводы, письма\n\nНажмите кнопку внизу, напишите или отправьте голосовое — на узбекском, русском или английском. Например:\n<blockquote>• Стамбул, 12–15 ноября, утренний рейс\n• Завтра в 15:00 встреча в Hilton\n• Напоминай каждый день в 8 выпить лекарство\n• Переведи на узбекский: …\n• Напиши письмо в посольство насчёт визы</blockquote>',
  kbTrips: '✈️ Поездки', kbSec: '🗂 Секретарь',
  tripsTitle: '✈️ <b>Мои поездки</b>',
  tripsHint: 'Для новой поездки напишите или скажите голосом, куда и когда вам нужно.',
  btnNewTrip: '➕ Новая поездка', btnAllTrips: '📋 Все поездки', btnCurrentTrip: '🔎 Текущая поездка',
  btnWriteAgent: '💬 Написать агенту', btnOptions: '📋 Посмотреть варианты', btnDocs: (n) => `📎 Документы (${n})`,
  btnTripIcs: '📅 Файл для календаря', btnFlightTime: '🕒 Указать время рейса', btnCancelTrip: '❌ Отменить поездку',
  statusLabel: 'Статус', bookingTitle: 'Бронь',
  noDocs: 'Документов по этой поездке пока нет.',
  agentAsk: 'Что передать агенту? Отправьте текст или голосовое.',
  flightTimeAsk: 'Когда вылет? Например: «12 ноября 07:40».',
  flightTimeSet: 'Время рейса сохранено.',
  flightTimeBad: 'Не понял дату и время. Например: «12 ноября 07:40».',
  noFlightTime: 'Время рейса не найдено, поэтому напоминания не установлены. Его можно указать кнопкой «🕒 Указать время рейса».',

  secTitle: '🗂 <b>Личный секретарь</b>',
  secHint: 'Нажмите кнопку или напишите своими словами, например:\n<blockquote>• Завтра в 15:00 встреча с инвесторами в Hilton\n• Напоминай каждый день в 8 утра выпить лекарство\n• Переведи на узбекский: … (или пришлите фото документа)\n• Напиши письмо в посольство Германии насчёт визы</blockquote>',
  btnToday: '📅 Сегодня', btnTomorrow: '📅 Завтра', btnWeek: '📆 Неделя', btnReminders: '⏰ Напоминания',
  btnTranslate: '🌐 Перевод', btnLetter: '✉️ Написать письмо', btnCalLink: '📲 В телефон',
  today: 'Сегодня', tomorrow: 'Завтра',
  agendaEmpty: 'На эти дни планов нет.',
  allDay: 'весь день', flightWord: 'Рейс', tripWord: 'Поездка',
  eventAdded: '✅ <b>Добавил в календарь</b>',
  remindBefore: (m) => (m > 0 ? `⏰ Напомню за ${durRu(m)}` : '⏰ Напомню в момент начала.'),
  conflict: (list) => `⚠️ На это время уже есть: ${list}`,
  btnDelete: '🗑 Удалить', btnIcs: '📎 Файл .ics',
  deleted: 'Удалено.',
  eventHeadsUp: (m, title) => (m > 1 ? `📅 <b>Через ${durRu(m)}:</b> ${title}` : `📅 <b>Сейчас:</b> ${title}`),
  reminderSet: '⏰ <b>Напоминание установлено</b>',
  repeatWord: { daily: 'каждый день', weekdays: 'по будням', weekly: 'каждую неделю', monthly: 'каждый месяц' },
  reminderPast: 'Это время уже прошло. На когда поставить?',
  eventPast: 'Извините, это время, кажется, уже прошло. На какой день и время записать?',
  reminderFire: '⏰ <b>Напоминание</b>',
  btnDone: '✅ Сделано', btnStop: '⏹ Больше не повторять', btnSnooze15: '⏰ +15 мин', btnSnooze60: '⏰ +1 час',
  snoozed: (time) => `Хорошо, напомню ещё раз в ${time}.`,
  doneOk: 'Отлично ✅', stopped: 'Повтор отключён.',
  remindersTitle: '⏰ <b>Напоминания</b>',
  remindersEmpty: 'Активных напоминаний нет. Например, напишите: «Напомни завтра в 9 позвонить Бобуру».',
  translateChoose: 'На какой язык перевести?', btnAuto: '🔄 Автоматически',
  translateMode: (target) => `🌐 <b>Режим перевода</b>${target ? ` (→ ${target.toUpperCase()})` : ''}\nОтправьте текст, голосовое, фото или PDF — переведу.\nВыход: кнопка меню внизу или /menu.`,
  translationTitle: (src, tgt) => `🌐 <b>${src && tgt ? `${src} → ${tgt}` : src || tgt}</b>`,
  nothingToTranslate: 'Отправьте текст или файл для перевода.',
  letterAsk: 'Кому и о чём написать? Например: «официальное письмо в посольство Германии с просьбой ускорить рассмотрение визы».',
  btnRevise: '✏️ Изменить', btnLetterTranslate: '🌐 На другой язык',
  reviseAsk: 'Что изменить? Например: «короче», «официальнее», «укажи дату 15 ноября».',
  letterLangAsk: 'На какой язык перевести?', letterGone: 'Письмо не найдено.',
  writing: '✍️ Пишу…',
  btnCalNew: '🔄 Новая ссылка (старая отключится)',
  calRenewed: '✅ Новая ссылка готова. Старая больше не работает — добавьте в телефон новую.',
  calLink: (url) => `📲 <b>Подключить к календарю телефона</b>\nДобавьте эту ссылку один раз — встречи и поездки будут сами появляться в календаре телефона.\n\n<b>iPhone:</b> Настройки → Календарь → Учётные записи → Добавить → Другое → Подписной календарь → вставьте ссылку.\n<b>Google Календарь</b> (на компьютере): Другие календари → «+» → Добавить по URL → вставьте ссылку.\n\n<code>${url}</code>\n\nНикому не передавайте эту ссылку.`,
  briefTitle: '☀️ <b>Доброе утро!</b> Ваши планы на сегодня:',
  chatFallback: 'Не понял. Напишите про поездку, встречу, напоминание, перевод или письмо.',
  btnMenu: 'Меню',
});

COMMANDS.uz.splice(0, COMMANDS.uz.length,
  { command: 'menu', description: 'Asosiy menyu' },
  { command: 'today', description: 'Bugungi rejalar' },
  { command: 'reminders', description: 'Eslatmalar' },
  { command: 'trips', description: 'Safarlarim' },
  { command: 'status', description: 'Joriy safar holati' },
  { command: 'passport', description: 'Pasport maʼlumotlarini saqlash (shifrlangan)' },
  { command: 'cancel', description: 'Joriy safarni bekor qilish' },
  { command: 'help', description: 'Yordam' },
  { command: 'uz', description: '🇺🇿 Oʻzbek tili' },
  { command: 'ru', description: '🇷🇺 Русский язык' });
COMMANDS.ru.splice(0, COMMANDS.ru.length,
  { command: 'menu', description: 'Главное меню' },
  { command: 'today', description: 'Планы на сегодня' },
  { command: 'reminders', description: 'Напоминания' },
  { command: 'trips', description: 'Мои поездки' },
  { command: 'status', description: 'Статус текущей поездки' },
  { command: 'passport', description: 'Сохранить паспорт (в зашифрованном виде)' },
  { command: 'cancel', description: 'Отменить текущую поездку' },
  { command: 'help', description: 'Помощь' },
  { command: 'uz', description: '🇺🇿 Oʻzbek tili' },
  { command: 'ru', description: '🇷🇺 Русский язык' });

// The bot's own page in Telegram: the text of an empty chat (before /start) and the line under its name.
// Uzbek is the default; Russian for Russian-language apps. Set by /setup.
export const ABOUT = {
  uz: { description: 'Shaxsiy yordamchingiz.\n\n✈️ Safarlar: reys va mehmonxona qidirish, bronlar, hujjatlar\n🗂 Kotib: taqvim, eslatmalar, tarjimalar, xatlar\n\nOddiy soʻz yoki ovozli xabar bilan yozing — oʻzbek yoki rus tilida.', short_description: 'Shaxsiy yordamchi: safarlar, taqvim, eslatmalar, tarjimalar, xatlar' },
  ru: { description: 'Ваш личный помощник.\n\n✈️ Поездки: поиск рейсов и отелей, брони, документы\n🗂 Секретарь: календарь, напоминания, переводы, письма\n\nПишите своими словами или голосом — на узбекском или русском.', short_description: 'Личный помощник: поездки, календарь, напоминания, переводы, письма' },
};

// Labels of the bottom keyboard in every language, to recognise a tap whatever language is set.
// (The longer labels are the ones used until 2026-12-16: a keyboard sent before then is still on people's screens.)
export const KB_TRIPS = new Set([...LANGS.map((l) => O[l].kbTrips), '✈️ Mening safarlarim', '✈️ Мои поездки']);
export const KB_SEC = new Set([...LANGS.map((l) => O[l].kbSec), '🗂 Shaxsiy kotib', '🗂 Личный секретарь']);

// Trip request: what the bot asks for itself (not Gemini), from what is really missing.
O.uz.askMissing = (list) => `Aniqlashtirib bering: ${list}.`;
O.ru.askMissing = (list) => `Уточните, пожалуйста: ${list}.`;
O.uz.optionalHint = 'Xohlasangiz, reys vaqti va mehmonxona boʻyicha istaklaringizni ham yozing.';
O.ru.optionalHint = 'Если хотите, напишите и пожелания по времени рейса и отелю.';
O.uz.baggageByFare = 'tarifga koʻra (agent har bir variantda yozadi)';
O.ru.baggageByFare = 'по тарифу (агент укажет в каждом варианте)';

// One-way and flexible dates (card and agent request)
Object.assign(O.uz, { oneWay: 'bir tomonga', flexible: 'moslashuvchan' });
Object.assign(O.ru, { oneWay: 'в одну сторону', flexible: 'гибко' });
Object.assign(A.uz, { oneWay: 'bir tomonga', flexible: 'sanalar moslashuvchan' });
Object.assign(A.ru, { oneWay: 'в одну сторону', flexible: 'даты гибкие' });

// Optional questions (he can send without answering) and the agent's note for flexible dates
O.uz.askOptional = (list) => `Agar bilsangiz, yozing: ${list}. Bilmasangiz, shunday yuboravering — agent aniqlashtiradi.`;
O.ru.askOptional = (list) => `Если знаете, напишите: ${list}. Если нет — отправляйте так, агент уточнит.`;
O.uz.field.date_from = 'qachon (taxminan boʻlsa ham)';
O.ru.field.date_from = 'когда (хотя бы примерно)';
A.uz.flexAsk = 'Sanalar moslashuvchan: eng arzon sanalarni taklif qiling.';
A.ru.flexAsk = 'Даты гибкие: предложите самые дешёвые даты.';

// Search mode (no travel agent): the bot finds flights and hotels itself
Object.assign(O.uz, {
  searching: '🔎 Reyslar va mehmonxonalarni qidiryapman. Odatda 1–2 daqiqa.',
  searchingAgain: '🔎 Boshqa variantlarni qidiryapman…',
  searchFailed: 'Hozir variantlarni topa olmadim. Birozdan keyin qayta urinib koʻring.',
  btnRetrySearch: '🔁 Qayta qidirish',
  pricesApprox: 'ℹ️ Narxlar taxminiy. Aniq narx va boʻsh joylar — havolalarda.',
  linkAirline: 'Aviakompaniya', linkHotel: 'Mehmonxona',
  chosenSearch: (l) => `✅ Tanlandi: <b>${l}</b>.`,
  bookHint: 'Quyidagi havolalar orqali bron qiling. Bron qilgach «Bron qildim» tugmasini bosing yoki chiptani shu yerga yuboring — eslatmalar va taqvimni qoʻyaman.',
  btnApproveSearch: 'Tasdiqlash va qidirish',
  btnBooked: '✅ Bron qildim', btnPickOther: '↩️ Boshqa variant tanlash', btnBookingLinks: '🔗 Bron havolalari',
  docSaved: (code) => `📎 Hujjat saqlandi (${code}).`,
  noAgentNote: 'Turagent ulanmagan. Bronni oʻzgartirish uchun bron qilgan saytingizdan foydalaning.',
  stepsSearch: { sent: 'Variantlar qidirilmoqda', chosen: 'Bron qilishingiz kutilmoqda', booked: 'Bron qilindi' },
  statusWordSearch: { sent: 'qidirilmoqda', chosen: 'bron kutilmoqda' },
});
Object.assign(O.ru, {
  searching: '🔎 Ищу рейсы и отели. Обычно 1–2 минуты.',
  searchingAgain: '🔎 Ищу другие варианты…',
  searchFailed: 'Сейчас не получилось найти варианты. Попробуйте ещё раз чуть позже.',
  btnRetrySearch: '🔁 Искать снова',
  pricesApprox: 'ℹ️ Цены примерные. Точная цена и наличие мест — по ссылкам.',
  linkAirline: 'Авиакомпания', linkHotel: 'Отель',
  chosenSearch: (l) => `✅ Выбрано: <b>${l}</b>.`,
  bookHint: 'Забронируйте по ссылкам ниже. После брони нажмите «Я забронировал» или пришлите билет сюда — поставлю напоминания и добавлю в календарь.',
  btnApproveSearch: 'Подтвердить и искать',
  btnBooked: '✅ Я забронировал', btnPickOther: '↩️ Выбрать другой вариант', btnBookingLinks: '🔗 Ссылки для брони',
  docSaved: (code) => `📎 Документ сохранён (${code}).`,
  noAgentNote: 'Турагент не подключён. Чтобы изменить бронь, используйте сайт, где бронировали.',
  stepsSearch: { sent: 'Ищу варианты', chosen: 'Ждёт вашей брони', booked: 'Забронировано' },
  statusWordSearch: { sent: 'поиск', chosen: 'ждёт брони' },
});

// Search mode (no agent): texts that would otherwise mention the agent
O.uz.search = {
  help: O.uz.help.replace('Turagent bilan aloqa, marshrutlar, bronlar, hujjatlar', 'Reys va mehmonxona qidirish, bronlar, hujjatlar'),
  passportHow: 'Bitta xabarda yuboring, masalan:\n<code>/passport AZIZBEK UBAYDULLAYEV, FA1234567, 2031-05-01 gacha amal qiladi</code>\nMen uni shifrlab saqlayman va xabaringizni chatdan oʻchiraman.',
  baggageByFare: 'tarifga koʻra (har bir variantda koʻrsatiladi)',
  askOptional: (list) => `Agar bilsangiz, yozing: ${list}. Bilmasangiz, shunday yuboravering.`,
};
O.ru.search = {
  help: O.ru.help.replace('Связь с турагентом, маршруты, брони, документы', 'Поиск рейсов и отелей, брони, документы'),
  passportHow: 'Отправьте одним сообщением, например:\n<code>/passport AZIZBEK UBAYDULLAYEV, FA1234567, действителен до 2031-05-01</code>\nЯ сохраню его в зашифрованном виде и удалю ваше сообщение из чата.',
  baggageByFare: 'по тарифу (указан в каждом варианте)',
  askOptional: (list) => `Если знаете, напишите: ${list}. Если нет — отправляйте так.`,
};

// Prices from Aviasales (Travelpayouts token set)
O.uz.pricesAviasales = 'ℹ️ Reys narxlari Aviasales’dan (soʻnggi qidiruvlar asosida). Aniq narx — havolada.';
O.ru.pricesAviasales = 'ℹ️ Цены на рейсы — с Aviasales (по недавним поискам). Точная цена — по ссылке.';

// Tickets
Object.assign(O.uz, {
  ticketRead: (flight, when) => `✈️ Chiptadan oʻqidim: <b>${flight}</b>, ${when}. Eslatmalar shu vaqtga qoʻyiladi.`,
  ticketNoTime: 'Undan reys vaqtini oʻqiy olmadim — vaqtni tugma orqali kiriting.',
  ticketNoTrip: 'Bu hujjat qaysi safarga tegishli ekanini tushunmadim. Chiptani aniqroq rasm yoki PDF qilib yuboring.',
  checkTimeHint: 'ℹ️ Reys vaqti qidiruvdan olindi. Chiptangizni yuborsangiz, aniq vaqtni oʻqib olaman.',
  btnChangeTime: '🕒 Vaqtni oʻzgartirish',
});
Object.assign(O.ru, {
  ticketRead: (flight, when) => `✈️ Прочитал из билета: <b>${flight}</b>, ${when}. Напоминания будут на это время.`,
  ticketNoTime: 'Не смог прочитать время рейса — укажите его кнопкой.',
  ticketNoTrip: 'Не понял, к какой поездке относится документ. Пришлите билет более чётким фото или PDF.',
  checkTimeHint: 'ℹ️ Время рейса взято из поиска. Пришлите билет — прочитаю точное время.',
  btnChangeTime: '🕒 Изменить время',
});

// Never silent
O.uz.sorryError = 'Kechirasiz, xabaringizni qayta ishlashda xatolik boʻldi. Iltimos, yana bir bor yuboring.';
O.ru.sorryError = 'Извините, при обработке сообщения произошла ошибка. Пожалуйста, отправьте его ещё раз.';
O.uz.sorryLost = 'Kechirasiz, oxirgi xabaringizga javob bera olmadim (juda uzoq davom etdi). Iltimos, yana bir bor yuboring.';
O.ru.sorryLost = 'Извините, не успел ответить на ваше последнее сообщение (обработка заняла слишком долго). Пожалуйста, отправьте его ещё раз.';

O.uz.perNight = '/kecha';
O.ru.perNight = '/ночь';

// The trip took place: stop reminders
Object.assign(O.uz, {
  btnFinishTrip: '✅ Safar yakunlandi (eslatmalarni toʻxtatish)',
  tripFinished: (code, dest) => `Yaxshi, ${dest} safari (${code}) yakunlandi — u haqida boshqa eslatmayman.`,
});
Object.assign(O.ru, {
  btnFinishTrip: '✅ Поездка состоялась (без напоминаний)',
  tripFinished: (code, dest) => `Хорошо, поездка ${dest} (${code}) завершена — больше не напоминаю.`,
});

// Questions unrelated to trips or his work: a fixed, polite answer (no Gemini text)
O.uz.offTopic = 'Bu savolga javob bera olmayman — men safarlar va ish yordamchisiman. Yordam bera olaman: ✈️ safar va reys qidirish, 📅 uchrashuvlar va eslatmalar, 🌐 tarjima, ✉️ xat yozish. Safarlaringiz bilan bogʻliq savollar (viza, ob-havo, valyuta va h.k.) ham boʻlsa, bemalol soʻrang.';
O.ru.offTopic = 'На этот вопрос не отвечу — я помощник по поездкам и работе. Могу помочь: ✈️ найти рейс и отель, 📅 встречи и напоминания, 🌐 перевод, ✉️ письма. Вопросы о поездках (виза, погода, валюта и т.п.) — тоже пожалуйста.';

// Tone: the main user is a top executive. Every fixed text is courteous ("siz" / "вы"), never curt.
Object.assign(O.uz, {
  staleBtn: 'Bu tugma endi amal qilmaydi — kechirasiz.',
  unknownCmd: 'Kechirasiz, bunday buyruq menda yoʻq. Barcha imkoniyatlarni /help orqali koʻrishingiz mumkin.',
  chatFallback: 'Kechirasiz, fikringizni toʻliq tushuna olmadim. Safar, uchrashuv, eslatma, tarjima yoki xat haqida yozsangiz, darhol yordam beraman.',
  readFail: 'Kechirasiz, xabaringizni hozir oʻqiy olmadim. Bir daqiqadan soʻng yana yuborsangiz, albatta koʻrib chiqaman.',
  nothingToTranslate: 'Tarjima qilishim kerak boʻlgan matn yoki faylni yuborsangiz kifoya.',
  ticketNoTrip: 'Kechirasiz, bu hujjat qaysi safarga tegishli ekanini aniqlay olmadim. Chiptani aniqroq rasm yoki PDF koʻrinishida yuborsangiz, darhol qoʻshib qoʻyaman.',
  ticketNoTime: 'Kechirasiz, hujjatdan reys vaqtini oʻqiy olmadim — vaqtni quyidagi tugma orqali kiritib qoʻysangiz boʻladi.',
  reminderPast: 'Bu vaqt allaqachon oʻtib ketgan. Eslatmani qaysi vaqtga qoʻyib beray?',
  noTrip: 'Hozircha faol safaringiz yoʻq.',
  noCancel: 'Hozircha bekor qilinadigan safaringiz yoʻq.',
  canRead: 'Matn, ovozli xabar, audio, video, rasm, PDF, Word, Excel yoki PowerPoint fayl yuborishingiz mumkin — barchasini tushunaman.',
  tooLarge: 'Kechirasiz, bu fayl juda katta. 15 MB dan kichikroq fayl yuborsangiz, darhol koʻrib chiqaman.',
  optionGone: 'Kechirasiz, bu variant endi mavjud emas.',
  letterGone: 'Kechirasiz, bu xatni topa olmadim.',
  offTopic: 'Kechirasiz, bu masalada yordam bera olmayman — men safarlaringiz va ish rejalaringiz boʻyicha yordamchiman. Siz uchun reys va mehmonxona topishim, uchrashuv va eslatmalarni rejalashtirishim, matnlarni tarjima qilishim va xatlar tayyorlashim mumkin. Safar bilan bogʻliq savollaringiz (viza, ob-havo, valyuta) boʻlsa, mamnuniyat bilan javob beraman.',
  flightTimeBad: 'Kechirasiz, sana va vaqtni aniqlay olmadim. Masalan, «12-noyabr 07:40» shaklida yozsangiz boʻladi.',
  noAgentNote: 'Bronga oʻzgartirish kiritish uchun uni rasmiylashtirgan saytdan foydalanishingiz kerak boʻladi.',
  searchFailed: 'Kechirasiz, hozir variantlarni topa olmadim. Birozdan soʻng qayta urinib koʻrsak boʻladi.',
  notAllowed: 'Kechirasiz, bu amal siz uchun mavjud emas.',
});
Object.assign(O.ru, {
  staleBtn: 'Эта кнопка уже неактуальна — извините.',
  unknownCmd: 'Извините, такой команды у меня нет. Все возможности — в /help.',
  chatFallback: 'Извините, я не совсем понял. Напишите о поездке, встрече, напоминании, переводе или письме — сразу помогу.',
  readFail: 'Извините, не удалось прочитать сообщение. Отправьте его ещё раз через минуту — обязательно разберу.',
  nothingToTranslate: 'Пришлите, пожалуйста, текст или файл для перевода.',
  ticketNoTrip: 'Извините, не смог определить, к какой поездке относится документ. Пришлите билет более чётким фото или PDF — сразу добавлю.',
  ticketNoTime: 'Извините, не смог прочитать время рейса — его можно указать кнопкой ниже.',
  reminderPast: 'Это время уже прошло. На какое время поставить напоминание?',
  noTrip: 'Сейчас активных поездок нет.',
  noCancel: 'Сейчас нет поездок для отмены.',
  canRead: 'Можно присылать текст, голосовые, аудио, видео, фото, PDF, Word, Excel и PowerPoint — я всё пойму.',
  tooLarge: 'Извините, файл слишком большой. Пришлите, пожалуйста, файл до 15 МБ.',
  optionGone: 'Извините, этот вариант больше недоступен.',
  letterGone: 'Извините, не нашёл это письмо.',
  offTopic: 'Извините, с этим помочь не смогу — я ваш помощник по поездкам и рабочим делам. Могу найти рейс и отель, запланировать встречи и напоминания, перевести текст и подготовить письмо. С вопросами о поездках (виза, погода, валюта) — с удовольствием помогу.',
  flightTimeBad: 'Извините, не смог определить дату и время. Например, напишите «12 ноября 07:40».',
  noAgentNote: 'Чтобы изменить бронь, воспользуйтесь сайтом, где она оформлена.',
  searchFailed: 'Извините, сейчас не удалось найти варианты. Попробуем ещё раз чуть позже.',
  notAllowed: 'Извините, это действие вам недоступно.',
});

// A country instead of a city
O.uz.field.city = 'qaysi shaharga';
O.uz.cityHint = 'Quyidagilardan birini tanlang yoki «Boshqa shahar» tugmasini bosib, istalgan shahar nomini yozing.';
O.uz.btnOtherCity = '✏️ Boshqa shahar';
O.uz.cityTypeAsk = 'Qaysi shaharga uchasiz? Shahar nomini yozing.';
O.ru.btnOtherCity = '✏️ Другой город';
O.ru.cityTypeAsk = 'В какой город летите? Напишите название.';
// Search results built from Aviasales data
Object.assign(O.uz, {
  nonstop: 'toʻgʻri reys', stopsN: (n) => `${n} ta qoʻnish`, inAir: (h, m) => `yoʻlda ${h} soat${m ? ` ${m} daq` : ''}`,
  nearDatesNote: (d) => `${d} uchun Aviasales’da reys topilmadi. Quyida eng yaqin sanalardagi reyslar — sanasiga eʼtibor bering.`,
  fewFaresNote: (d) => `${d} uchun Aviasales’da shu reyslar topildi. Boshqalari ham boʻlishi mumkin — havoladagi jonli qidiruvda koʻrinadi.`,
  whyCheapDirect: 'eng arzon va toʻgʻri reys', whyDirect: 'toʻgʻri reys, qoʻnishsiz', whyCheapest: 'eng arzon narx', whyFewStops: 'kamroq qoʻnish, qulayroq yoʻl',
  fareTerms: 'Bagaj va qaytarish shartlari har bir tarifda farq qiladi — Aviasales’da koʻrsatilgan.',
  hotelsTitle: (dates, where) => `🏨 <b>Mehmonxonalar</b> · ${where} · ${dates}\nBooking.com’da shu kunlar uchun, mehmonlar bahosi boʻyicha:`,
  hotelsAll: 'barchasi',
  hotelNeedsDates: '🏨 Qaytish sanasini yozsangiz, shu kunlar uchun mehmonxonalarni ham topib beraman.',
  noFaresFound: (route, d) => `Kechirasiz, Aviasales’da ${route} yoʻnalishi boʻyicha ${d} uchun saqlangan narxlar topilmadi. Taxminiy maʼlumot bermaslik uchun reyslarni oʻzim toʻqib chiqarmadim.\n\nQuyidagi havolada Aviasales jonli qidiruvi ochiladi, yoki sanani oʻzgartirib qayta qidirishim mumkin.`,
  btnLiveSearch: '🔎 Aviasales’da jonli qidiruv', btnChangeDates: '✏️ Sanani oʻzgartirish',
  addedNearNote: (d, n) => `${d} uchun Aviasales’da ${n} ta reys topildi; yaqin kunlardagi reyslar ham qoʻshildi — sanasiga eʼtibor bering.`,
  hotelOneNight: '<i>Qaytish sanasi hali yoʻq, shuning uchun 1 kecha koʻrsatildi. Qaytish sanasini yozsangiz, aniq kunlarga moslayman.</i>',
  unknownPlace: (d) => `«${d}» degan shaharni topa olmadim — shahar nomini aniqroq yozing`,
  forPeople: (n) => `${n} kishi uchun`,
});
Object.assign(O.ru, {
  nonstop: 'прямой', stopsN: (n) => `${n} ${n === 1 ? 'пересадка' : n < 5 ? 'пересадки' : 'пересадок'}`, inAir: (h, m) => `в пути ${h} ч${m ? ` ${m} мин` : ''}`,
  nearDatesNote: (d) => `На ${d} рейсов на Aviasales не нашлось. Ниже рейсы на ближайшие даты — обратите внимание на дату.`,
  fewFaresNote: (d) => `На ${d} на Aviasales нашлись эти рейсы. Могут быть и другие — они видны в живом поиске по ссылке.`,
  whyCheapDirect: 'самый дешёвый и прямой', whyDirect: 'прямой рейс, без пересадок', whyCheapest: 'самая низкая цена', whyFewStops: 'меньше пересадок, удобнее',
  fareTerms: 'Багаж и условия возврата зависят от тарифа — они указаны на Aviasales.',
  hotelsTitle: (dates, where) => `🏨 <b>Отели</b> · ${where} · ${dates}\nНа Booking.com на эти даты, по оценкам гостей:`,
  hotelsAll: 'все',
  hotelNeedsDates: '🏨 Напишите дату возвращения — подберу и отели на эти дни.',
  noFaresFound: (route, d) => `Извините, на Aviasales нет сохранённых цен по направлению ${route} на ${d}. Чтобы не давать недостоверных данных, я не стал придумывать рейсы.\n\nПо ссылке ниже откроется живой поиск Aviasales, или я могу поискать на другие даты.`,
  btnLiveSearch: '🔎 Живой поиск на Aviasales', btnChangeDates: '✏️ Изменить даты',
  addedNearNote: (d, n) => `На ${d} на Aviasales нашлось рейсов: ${n}; добавлены рейсы на соседние дни — обратите внимание на дату.`,
  hotelOneNight: '<i>Даты возвращения пока нет, поэтому показана 1 ночь. Напишите дату возвращения — подстрою под точные дни.</i>',
  unknownPlace: (d) => `не нашёл город «${d}» — напишите название точнее`,
  forPeople: (n) => `на ${n} чел.`,
});
O.ru.cityHint = 'Выберите ниже или нажмите «Другой город» и напишите любой.';
O.uz.notUnderstood = 'Kechirasiz, bu javobni tushunmadim.';
O.ru.notUnderstood = 'Извините, не понял ответ.';
O.ru.field.city = 'в какой город';

// Calendar: the whole year in one message
O.uz.btnYear = '🗓 Yil'; O.ru.btnYear = '🗓 Год';
O.uz.repeatsTitle = '🔁 Takroriy eslatmalar'; O.ru.repeatsTitle = '🔁 Повторяющиеся напоминания';
const MONTHS = {
  uz: ['Yanvar', 'Fevral', 'Mart', 'Aprel', 'May', 'Iyun', 'Iyul', 'Avgust', 'Sentabr', 'Oktabr', 'Noyabr', 'Dekabr'],
  ru: ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'],
};
O.uz.monthName = (iso) => `${MONTHS.uz[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
O.ru.monthName = (iso) => `${MONTHS.ru[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;

// Many days at once: a calendar picture or schedule he sends (secretary.importEvents).
Object.assign(O.uz, {
  importFound: (n) => `🗓 <b>Quyidagi ${n} ta rejani oʻqidim:</b>`,
  importPast: (n) => `(Oʻtib ketgan ${n} ta sana qoʻshilmaydi.)`,
  importAsk: 'Ularni kalendaringizga qoʻshaymi?',
  markedDay: '📌 Belgilangan kun',
  btnImportAdd: (n) => `✅ Qoʻshish (${n})`, btnImportNo: '❌ Kerak emas',
  importDone: (n) => (n ? `✅ <b>${n} ta reja kalendaringizga qoʻshildi.</b> Telefon kalendarida ham koʻrinadi, agar u ulangan boʻlsa.` : 'Bularning barchasi kalendaringizda allaqachon bor.'),
  importNone: 'Kechirasiz, rasmda belgilangan kunlarni aniqlay olmadim. Iltimos, aniqroq rasm yuboring yoki kunlarni yozib bering, masalan: «12, 15 va 20-yanvar — safar».',
  importAllPast: 'Rasmdagi belgilangan kunlarning barchasi oʻtib ketgan, shuning uchun hech narsa qoʻshmadim.',
});
Object.assign(O.ru, {
  importFound: (n) => `🗓 <b>Я прочитал (${n}):</b>`,
  importPast: (n) => `(Прошедшие дни, ${n}, не добавляю.)`,
  importAsk: 'Добавить их в ваш календарь?',
  markedDay: '📌 Отмеченный день',
  btnImportAdd: (n) => `✅ Добавить (${n})`, btnImportNo: '❌ Не нужно',
  importDone: (n) => (n ? `✅ <b>Добавил в календарь: ${n}.</b> Если календарь телефона подключён, они появятся и там.` : 'Всё это уже есть в вашем календаре.'),
  importNone: 'Извините, не удалось разобрать отмеченные дни на изображении. Пожалуйста, пришлите более чёткое фото или напишите даты, например: «12, 15 и 20 января — поездка».',
  importAllPast: 'Все отмеченные дни на изображении уже прошли, поэтому я ничего не добавил.',
});

// Cancelling or moving an event he names in a message (secretary.changeEvent).
Object.assign(O.uz, {
  eventNotFound: 'Kechirasiz, kalendaringizda bunday tadbirni topa olmadim. Roʻyxatdan koʻrib chiqasizmi?',
  eventDeleteAsk: 'Shu tadbirni kalendardan oʻchiraymi?',
  eventWhichDelete: 'Qaysi birini oʻchiray?',
  eventWhichMove: 'Qaysi birini koʻchiray?',
  eventMoved: '✅ <b>Koʻchirildi</b>',
  eventChanged: '✅ <b>Oʻzgartirildi</b>',
  wasWhen: (w) => `Avval: ${w}`,
  moveWhen: 'Qaysi kun va soatga koʻchiray?',
  movePast: 'Kechirasiz, bu vaqt oʻtib ketgan koʻrinadi. Qaysi kun va soatga koʻchiray?',
  btnKeep: 'Yoʻq, qolsin',
});
Object.assign(O.ru, {
  eventNotFound: 'Извините, такого события в вашем календаре я не нашёл. Посмотрите список?',
  eventDeleteAsk: 'Удалить это событие из календаря?',
  eventWhichDelete: 'Какое из них удалить?',
  eventWhichMove: 'Какое из них перенести?',
  eventMoved: '✅ <b>Перенёс</b>',
  eventChanged: '✅ <b>Изменил</b>',
  wasWhen: (w) => `Было: ${w}`,
  moveWhen: 'На какой день и время перенести?',
  movePast: 'Извините, это время, кажется, уже прошло. На какой день и время перенести?',
  btnKeep: 'Нет, оставить',
});

// He edited a message the bot had already answered (index.editedMessage).
O.uz.editedNote = '✏️ Xabarni tahrirlaganingizni koʻrdim. Avvalgi matnga javob berib boʻlganman — iltimos, toʻgʻrilangan matnni yangi xabar qilib yuboring.';
O.ru.editedNote = '✏️ Вижу, что вы изменили сообщение. На прежний текст я уже ответил — пожалуйста, отправьте исправленный текст новым сообщением.';

// Files: formats the bot cannot open, and files with nothing in them.
Object.assign(O.uz, {
  cantReadFile: (name) => `Kechirasiz, ${name ? `«${name}» faylini` : 'bu turdagi faylni'} ocha olmadim. Iltimos, uni PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx) yoki rasm (skrinshot) koʻrinishida yuboring — darhol koʻrib chiqaman.`,
  emptyFile: (name) => `Kechirasiz, ${name ? `«${name}» faylidan` : 'bu fayldan'} matn oʻqiy olmadim. Iltimos, uni PDF yoki rasm (skrinshot) koʻrinishida yuboring.`,
});
Object.assign(O.ru, {
  cantReadFile: (name) => `Извините, не удалось открыть ${name ? `файл «${name}»` : 'файл этого типа'}. Пожалуйста, пришлите его в виде PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx) или фото (скриншота) — сразу посмотрю.`,
  emptyFile: (name) => `Извините, не удалось прочитать текст из ${name ? `файла «${name}»` : 'этого файла'}. Пожалуйста, пришлите его в виде PDF или фото (скриншота).`,
});

// "Other options" and "cheaper?" in search mode (search.runSearch): what the new list is, said plainly.
Object.assign(O.uz, {
  noOtherFlights: 'Kechirasiz, Aviasales’da shu sanalar uchun boshqa reys topilmadi. Mavjud variantlar quyidagilar:',
  cheaperNear: (d, min) => `${d ? d + ' uchun' : 'Shu sanalar uchun'} eng arzoni ${min} USD edi. Yaqin kunlarda arzonroq reyslar bor — sanasiga eʼtibor bering:`,
  noCheaperOthers: (min) => `Kechirasiz, Aviasales’da bundan arzoni topilmadi: eng arzoni — ${min} USD (avval koʻrsatilgan). Quyida boshqa reyslar:`,
  noCheaperSame: (min) => `Kechirasiz, Aviasales’da bundan arzoni topilmadi (yaqin kunlarda ham): eng arzoni — ${min} USD. Mavjud variantlar:`,
});
Object.assign(O.ru, {
  noOtherFlights: 'Извините, других рейсов на эти даты на Aviasales нет. Вот что есть:',
  cheaperNear: (d, min) => `${d ? 'На ' + d : 'На эти даты'} самый дешёвый был ${min} USD. В соседние дни есть рейсы дешевле — обратите внимание на дату:`,
  noCheaperOthers: (min) => `Извините, дешевле на Aviasales не нашлось: самый дешёвый — ${min} USD (показан раньше). Ниже другие рейсы:`,
  noCheaperSame: (min) => `Извините, дешевле на Aviasales не нашлось (и в соседние дни тоже): самый дешёвый — ${min} USD. Вот что есть:`,
});
O.uz.baggageOnAviasales = 'tarifga koʻra (Aviasales’da koʻrsatiladi)';
O.ru.baggageOnAviasales = 'по тарифу (указан на Aviasales)';

// The welcome with the picture: the greeting and the two sections are drawn on it, so the text under it is short.
O.uz.helpShort = 'Pastdagi tugmani bosing, yozing yoki ovozli xabar yuboring — oʻzbek, rus yoki ingliz tilida. Masalan:\n<blockquote>• Istanbulga 12–15-noyabr, ertalabki reys\n• Ertaga 15:00 da Hilton’da uchrashuv\n• Har kuni 8 da dori ichishni eslat\n• Bu matnni rus tiliga tarjima qil: …\n• Elchixonaga viza boʻyicha xat yoz</blockquote>';
O.ru.helpShort = 'Нажмите кнопку внизу, напишите или отправьте голосовое — на узбекском, русском или английском. Например:\n<blockquote>• Стамбул, 12–15 ноября, утренний рейс\n• Завтра в 15:00 встреча в Hilton\n• Напоминай каждый день в 8 выпить лекарство\n• Переведи на узбекский: …\n• Напиши письмо в посольство насчёт визы</blockquote>';
// Words drawn on the pictures (draw.js).
O.uz.pic = { hello: 'Assalomu alaykum!', sub: 'Shaxsiy yordamchingiz', tag: 'tavsiya', arrives: 'yetib borish',
  tiles: [['Safarlarim', 'Reyslar, mehmonxonalar,', 'bronlar, hujjatlar'], ['Kotib', 'Taqvim, eslatmalar,', 'tarjimalar, xatlar']],
  dur: (h, m) => `${h} soat${m ? ` ${m} daq` : ''}`, more: (n) => `+ yana ${n} ta` };
O.ru.pic = { hello: 'Здравствуйте!', sub: 'Ваш личный помощник', tag: 'рекомендую', arrives: 'прилёт',
  tiles: [['Поездки', 'Рейсы, отели,', 'брони, документы'], ['Секретарь', 'Календарь, напоминания,', 'переводы, письма']],
  dur: (h, m) => `${h} ч${m ? ` ${m} мин` : ''}`, more: (n) => `+ ещё ${n}` };
O.uz.hotelsShort = (dates) => `🏨 <b>Mehmonxonalar</b> · ${dates}:`; O.ru.hotelsShort = (dates) => `🏨 <b>Отели</b> · ${dates}:`;
Object.assign(O.uz.pic, { current: 'Joriy safar', tripsSub: 'Reyslar, mehmonxonalar, bronlar', sec: 'Shaxsiy kotib', soon: 'Bugun va ertaga', morning: 'Xayrli tong!', trip: 'Safar' });
Object.assign(O.ru.pic, { current: 'Текущая поездка', tripsSub: 'Рейсы, отели, брони', sec: 'Личный секретарь', soon: 'Сегодня и завтра', morning: 'Доброе утро!', trip: 'Поездка' });
Object.assign(O.uz.pic, { intro: 'Men sizning shaxsiy yordamchingizman.', choose: 'Tanlash' });
Object.assign(O.ru.pic, { intro: 'Я ваш личный помощник.', choose: 'Выбрать' });
// /plain and /rich: the look of the messages (an old Telegram app cannot show the rich ones).
O.uz.lookPlain = 'Yaxshi, endi xabarlarni oddiy koʻrinishda yuboraman. Yangi koʻrinishga qaytish uchun: /rich';
O.uz.lookRich = 'Yaxshi, xabarlar yana yangi koʻrinishda boʻladi. Agar ular ochilmasa: /plain';
O.ru.lookPlain = 'Хорошо, теперь буду присылать сообщения в простом виде. Вернуть новый вид: /rich';
O.ru.lookRich = 'Хорошо, сообщения снова будут в новом виде. Если они не открываются: /plain';
