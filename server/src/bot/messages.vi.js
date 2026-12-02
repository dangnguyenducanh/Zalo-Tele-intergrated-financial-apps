// Every reply the bots send, in Vietnamese. messages.en.js has the same keys in English.
// Amounts and dates arrive already formatted for `locale` by core.js.
const paceDaily = (perDay) => `tối đa ${perDay}/ngày`; // the daily limit, the same words as the Budgets chip (client i18n budgets.pace)
const dd = (n) => String(n).padStart(2, '0');

export default {
  locale: 'vi-VN',
  pleaseLink: (appUrl) => `Vui lòng liên kết tài khoản: mở ${appUrl}/bot rồi gửi /link MÃ`,
  tapToLink: (url) => `Hoặc bấm để liên kết: ${url} (hiệu lực 10 phút)`,
  invalidCode: 'Mã liên kết không đúng hoặc đã hết hạn. Hãy tạo mã mới trên trang Bot.',
  linked: (name) => `✅ Đã liên kết với tài khoản ${name}. Thử gửi: phở 45k`,
  alreadyLinked: 'Tài khoản chat này đã liên kết với một tài khoản web. Huỷ liên kết trên trang Bot trước khi dùng mã khác.',
  locked: 'Tài khoản web của bạn đang bị khoá nên bot không ghi gì cả.',
  help: [
    'Gửi mỗi khoản trên một dòng, ví dụ:',
    'phở 45k',
    'grab 32k hôm qua mm',
    '+lương 15tr',
    'Câu hỏi (ví dụ: /hoi tháng này ăn uống hết bao nhiêu) không được ghi thành khoản chi.',
    'Chia hoá đơn: "cơm 1tr2 chia 4", hoặc gửi "chia 3" khi có khoản nháp đang chờ.',
    'Sửa nhanh: "/sua 50k", "/sua mm hôm qua", "/sua ăn uống" (số tiền, ví, ngày, danh mục). Gõ "hoàn tác" để xoá khoản vừa lưu, "khôi phục" nếu xoá nhầm.',
    'Lệnh: /today (hôm nay), /month (tháng này), /dubao (dự báo ngân sách), /visao (vì sao chi nhiều hơn), /ngansach <danh mục> <số tiền> (đặt ngân sách tháng này), /hoi (câu hỏi), /dongy (đồng ý thao tác trợ lý đề xuất), /thoi (huỷ thao tác đó), /model qwen|tudong|haiku (mô hình trả lời), /sua (sửa), /tongket (tổng kết hôm nay), /tuan (tổng kết tuần), /thang (tổng kết tháng), /chep (chép ngân sách tháng trước), /dunggoiy (dùng ngân sách gợi ý), /nhac toi|tuan|tat (nhắc), /dinhky (khoản định kỳ), /lang vi|en, /help',
  ].join('\n'),
  expense: 'Chi',
  income: 'Thu',
  draft: (summary) => `📝 ${summary}`,
  replyHint: 'Trả lời "ok" để lưu, "huy" để huỷ, hoặc chỉ số tiền đúng (ví dụ 55k) để sửa.',
  nextPending: (summary) => `⏭️ Khoản nháp tiếp theo đang chờ: ${summary}`,
  // `copyBudgets` and `useSuggested` are the two buttons under the monthly report (B4); `month` is the number of the month whose budgets are copied (11 → "T11").
  buttons: { save: '✅ Lưu', discard: '❌ Huỷ', edit: '✏️ Sửa', copyBudgets: (month) => `📋 Chép T${month}`, useSuggested: '✨ Dùng gợi ý', setBudget: (limit) => `💰 Đặt ${limit}`, yes: '✅ Đồng ý', no: '✖️ Thôi' },
  readingReceipt: '🧾 Đang đọc hoá đơn…',
  receiptItems: ({ count, reconciled }) => `🧾 ${count} dòng hàng · ${reconciled ? 'cộng lại khớp tổng tiền' : 'cộng lại không khớp tổng tiền, hãy kiểm tra'}`,
  receiptUnavailable: 'Chưa đọc được hoá đơn vì dịch vụ đọc hoá đơn không phản hồi. Hãy gõ số tiền, ví dụ: siêu thị 125k',
  noAmountLines: ({ lines, max }) => `⚠️ Chưa ghi dòng ${lines}: không đọc được số tiền (tối đa ${max}), ví dụ: phở 45k`,
  receiptUnreadable: 'Không tìm thấy tổng tiền trên ảnh này. Hãy gõ số tiền, ví dụ: siêu thị 125k',
  receiptCapReached: 'Hôm nay bạn đã hết lượt đọc hoá đơn. Hãy gõ số tiền, ví dụ: siêu thị 125k, hoặc gửi lại ảnh vào ngày mai',
  saved: (summary) => `✅ Đã lưu: ${summary}`,
  discarded: (summary) => `❌ Đã huỷ: ${summary}`,
  notFound: 'Không tìm thấy khoản nháp này.',
  alreadyConfirmed: 'Khoản này đã được lưu rồi.',
  nothingPending: 'Không có khoản nháp nào đang chờ.',
  overallBudget: 'Tổng',
  // `daily` (the daily limit, docs/02 §2.11.2 A2) is null before day 5 and once the limit is reached.
  budgetWarning: ({ name, percent, spent, limit, over, daily }) =>
    (over ? `🚨 Vượt ngân sách "${name}": ${percent}% (${spent} / ${limit})` : `⚠️ Ngân sách "${name}" đã dùng ${percent}% (${spent} / ${limit})`) +
    (daily ? ` · ${paceDaily(daily)}` : ''),
  today: ({ date, expense, income }) => `📅 Hôm nay ${date}\nChi: ${expense}\nThu: ${income}`,
  month: ({ month, expense, income, budget, categoryBudgets }) =>
    [
      `📅 Tháng ${month}`,
      `Chi: ${expense}`,
      `Thu: ${income}`,
      budget && `Ngân sách: ${budget.percent}% (${budget.spent} / ${budget.limit})${budget.daily ? ` · ${paceDaily(budget.daily)}` : ''}`,
      ...categoryBudgets.map((b) => `Ngân sách "${b.name}": ${b.percent}% (${b.spent} / ${b.limit})${b.daily ? ` · ${paceDaily(b.daily)}` : ''}`),
    ]
      .filter(Boolean)
      .join('\n'),
  // /dubao (docs/02 §2.11.2 A2). `perDay` is null once the limit is reached; `overDate` is null when the month never goes over.
  paceHeader: ({ month, day, daysInMonth }) => `📊 Dự báo tháng ${month} (ngày ${day}/${daysInMonth})`,
  paceOverall: ({ name, spent, limit, left, daysLeft, perDay, projectedEnd, overDate }) =>
    `${name}: đã chi ${spent} / ${limit}. ` +
    (perDay === null ? 'Đã vượt ngân sách. ' : `Còn ${left} cho ${daysLeft} ngày → ${paceDaily(perDay)}. `) +
    `Theo nhịp này cuối tháng ≈ ${projectedEnd}${overDate ? `, vượt khoảng ${overDate}` : ''}.`,
  paceCategory: ({ name, perDay, projectedEnd, overDate }) =>
    `${name}: ${perDay === null ? 'đã vượt ngân sách' : paceDaily(perDay)}` + (overDate ? `. Cuối tháng ≈ ${projectedEnd}, vượt khoảng ${overDate}` : '') + '.',
  paceDate: (day, month) => `${dd(day)}/${dd(month)}`,
  paceTooEarly: ({ day, from }) => `Dự báo chỉ có từ ngày ${from} của tháng (hôm nay là ngày ${day}): mới vài ngày thì chưa đủ số liệu để đoán.`,
  paceNoBudget: 'Tháng này chưa có ngân sách nên chưa có gì để dự báo. Hãy đặt ngân sách trên trang Ngân sách của web.',
  // B2, the early warning that starts the evening digest (docs/02 §2.11.2). `overDate` is null when the straight-line month never goes over its limit.
  earlyWarning: ({ name, percent, day, projectedEnd, limit, overDate, perDay, daysLeft }) =>
    `⚠️ Ngân sách "${name}" mới dùng ${percent}% sau ${day} ngày, nhưng theo nhịp này cuối tháng ≈ ${projectedEnd} / ${limit}${overDate ? ` (vượt khoảng ${overDate})` : ''}.\n` +
    `Để vừa: ${paceDaily(perDay)} trong ${daysLeft} ngày còn lại.`,
  // /chep and /dunggoiy (B4): `month` is 'MM/YYYY'. They say what was created and what was left as it was.
  copyDone: ({ month, count }) => `Đã tạo ${count} ngân sách cho ${month} (ngân sách đã có giữ nguyên).`,
  copyNothing: ({ from, to }) => `Không có ngân sách nào để chép: tháng ${from} chưa đặt ngân sách nào, hoặc tháng ${to} đã có hết.`,
  suggestDone: ({ month, count, kept }) => `Đã tạo ${count} ngân sách gợi ý cho ${month} (theo trung vị 3 tháng trước)${kept > 0 ? `; ${kept} ngân sách đã có giữ nguyên` : ''}.`,
  suggestAllThere: ({ month }) => `Tháng ${month} đã có đủ các ngân sách gợi ý, không đổi gì.`,
  suggestNothing: ({ month }) => `Chưa có chi tiêu nào trong 3 tháng trước tháng ${month} để gợi ý ngân sách.`,
  // /ngansach and the tip button of /visao (docs/02 §2.11.2 A3). `month` is 'MM/YYYY'; `old` is null when the category has no budget that month.
  budgetUsage: 'Dùng: /ngansach <danh mục> <số tiền>, ví dụ: /ngansach ăn uống 3tr (đặt ngân sách tháng này cho danh mục chi đó).',
  budgetNoCategory: (name) => `Không thấy danh mục chi "${name}". Gõ đúng tên một danh mục chi của bạn, ví dụ: /ngansach ăn uống 3tr`,
  budgetGone: 'Không tìm thấy danh mục này nữa nên mình không đặt ngân sách.',
  budgetCreated: ({ name, month, limit }) => `✅ Đã đặt ngân sách "${name}" tháng ${month}: ${limit}.`,
  budgetChanged: ({ name, month, old, limit }) => `✅ Đã đổi ngân sách "${name}" tháng ${month} từ ${old} thành ${limit}.`,
  budgetSame: ({ name, month, limit }) => `Ngân sách "${name}" tháng ${month} đã là ${limit}, không đổi gì.`,
  budgetAsk: ({ name, month, limit, old }) => (old ? `Đặt ngân sách "${name}" tháng ${month} thành ${limit} (đang là ${old})?` : `Đặt ngân sách "${name}" tháng ${month} là ${limit}?`),
  budgetCancelled: 'Đã bỏ qua, ngân sách không đổi.',
  budgetTipHint: (command) => `Để đặt ngân sách này, gõ: ${command}`,
  languageSet: 'Đã chuyển sang tiếng Việt.',
  // /nhac (docs/02 §2.11.2 B1): the reply says what was chosen, then (notifyHow*) where it arrives on this chat app. Off needs no "where".
  notifyDaily: '🔔 Đã bật bản tin buổi tối: khoảng 20:00 mình gửi tổng kết ngày (chi tiêu hôm nay, khoản nháp đang chờ, hạn mức mỗi ngày, chuỗi ngày ghi chép), cùng báo cáo tuần và tháng, và nháp cho các khoản định kỳ (như tiền nhà) vào tối hôm trước ngày đến hạn. Tắt bằng /nhac tat.',
  notifyWeekly: '🔔 Đã chọn báo cáo tuần: mình gửi báo cáo tuần và tháng, không gửi bản tin mỗi tối, nhưng vẫn soạn nháp cho các khoản định kỳ (như tiền nhà) vào tối hôm trước ngày đến hạn. Đổi bằng /nhac toi hoặc /nhac tat.',
  notifyOff: '🔕 Đã tắt nhắc. Gõ /nhac toi để bật lại bản tin buổi tối.',
  notifyHowTelegram: 'Mình gửi thẳng vào chat này.',
  notifyHowZalo: 'Zalo không cho bot nhắn trước, nên mình gửi kèm tin trả lời tiếp theo của bạn.',
  modelNames: { qwen: 'Qwen · máy chủ riêng', auto: 'Tự động', haiku: 'Haiku 5.5' },
  modelUsage: 'Dùng: /model qwen (máy chủ của chúng tôi), /model tudong (Qwen trước, Haiku 5.5 khi Qwen không trả lời được) hoặc /model haiku (Haiku 5.5 trước).',
  modelCurrent: (name) => `Mô hình đang trả lời: ${name}.`,
  modelSet: (name) => `Đã chọn: ${name}.`,
  modelAnthropic: 'Câu hỏi, các con số cần để trả lời và ảnh hoá đơn của bạn sẽ được gửi tới Anthropic (Claude Haiku 5.5) khi mô hình này trả lời. Tên, email và số điện thoại không bao giờ được gửi.',
  modelNotEnabled: 'Haiku 5.5 chưa được bật nên chưa chọn được Tự động hay Haiku. Bạn vẫn dùng Qwen.',
  notifyUsage: 'Dùng: /nhac toi (bản tin mỗi tối), /nhac tuan (báo cáo tuần và tháng), /nhac tat (tắt).',
  // /tongket on a day that has nothing to report (the evening digest says nothing then).
  digestQuiet: 'Hôm nay chưa có khoản chi nào và không có khoản nháp đang chờ.',
  nothingToSplit: 'Không có khoản nháp nào đang chờ để chia. Hãy gửi khoản trước, ví dụ: cơm 1tr2 chia 4',
  fixed: (summary) => `✏️ Đã sửa: ${summary}`,
  nothingToFix: 'Không có khoản nào để sửa: không có khoản nháp đang chờ và không có khoản nào vừa lưu trong 15 phút qua.',
  undone: (summary) => `🗑️ Đã xoá khoản vừa lưu: ${summary}. Gõ "khôi phục" nếu xoá nhầm.`,
  nothingToUndo: 'Không có khoản nào vừa lưu để hoàn tác.',
  restored: (summary) => `♻️ Đã khôi phục: ${summary}`,
  nothingToRestore: 'Không có khoản nào vừa hoàn tác để khôi phục.',
  hintBig: ({ name, times, median }) => `⚠️ Lớn gấp ${times} lần khoản "${name}" thường ngày (${median}). Gõ nhầm?`,
  hintDuplicate: ({ name }) => `⚠️ Giống một khoản "${name}" vừa nhập trong 10 phút qua. Nhập trùng?`,
  offerTap: '❓ Chưa rõ danh mục. Chọn một, lần sau mình tự xếp:',
  offerType: (names) => `❓ Chưa rõ danh mục. Gõ tên một danh mục để mình ghi nhớ: ${names}`,
  learned: ({ name, word }) => `Đã chuyển sang ${name} và ghi nhớ "${word}". Lần sau mình tự xếp (sửa ở trang Danh mục).`,
  moved: ({ name }) => `Đã chuyển sang ${name}.`,
  hasCategory: 'Khoản này đã có danh mục rồi.',
  // B3 (docs/02 §2.11.2): the recurring-bill draft the cron prepares, and /dinhky. `name` is the first 2 words of the bill's note.
  recurringLead: (name) => `🔁 Ngày mai bạn thường chi "${name}". Nháp sẵn, kiểm tra rồi lưu nhé:`,
  recurringHeader: '🔁 Khoản định kỳ trong 180 ngày qua:',
  recurringItem: ({ name, amount, every, next, confidence, count }) => `• ${name} ~${amount} · ~${every} ngày/lần · lần tới ~${next} · tin cậy ${confidence} (${count} lần)`,
  recurringNone: 'Chưa thấy khoản định kỳ nào chắc chắn. Mình cần một khoản ghi từ 3 lần trở lên, cách nhau đều đặn, trong 180 ngày qua.',
  recurringOn: 'Tối hôm trước ngày đến hạn mình soạn sẵn một nháp cho từng khoản; bạn xem rồi mới lưu.',
  recurringOff: 'Nhắc nhở đang tắt nên mình chưa soạn nháp. Gõ /nhac toi hoặc /nhac tuan để bật: mình soạn sẵn nháp vào tối hôm trước ngày đến hạn, bạn xem rồi mới lưu.',
  // The reply to a bare 1-3 (or an old button) once the assistant's "which one?" ran out (docs/02 §2.11.3): never a draft.
  askBackExpired: 'Câu hỏi đã hết hạn, hãy hỏi lại',
  // C3 (docs/02 §2.11.4): a change the assistant proposed, as a card with ✅ Đồng ý / ✖️ Thôi (Zalo: the typed /dongy and /thoi). `summary` is the agent's card text.
  actionHint: 'Gõ /dongy để đồng ý hoặc /thoi để huỷ.',
  proposalRefused: 'Mình chưa đề xuất được thay đổi nào vì chưa khớp với điều bạn viết. Bạn nói rõ việc cần làm và số tiền nhé, ví dụ: "? đặt ngân sách ăn uống 3tr".',
  actionDone: (summary) => `Đã xong: ${summary}`, // the fixed line when the agent cannot word the reply: the change has been made
  actionCancelled: (summary) => `Đã huỷ, không có gì thay đổi: ${summary}`,
  actionGone: 'Thao tác này đã hết hạn hoặc không còn hiệu lực.',
  actionAlready: 'Thao tác này đã được xử lý rồi.',
  actionFailed: 'Chưa thực hiện được: danh mục hoặc giao dịch trong thao tác này không còn nữa.',
  nothingToConfirm: 'Không có thao tác nào đang chờ bạn xác nhận.',
};
