// Every reply the bots send, in English. Same keys as messages.vi.js.
const paceDaily = (perDay) => `at most ${perDay} a day`; // the daily limit, the same words as the Budgets chip (client i18n budgets.pace)
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export default {
  locale: 'en-US',
  pleaseLink: (appUrl) => `Please link your account: open ${appUrl}/bot and send /link CODE`,
  tapToLink: (url) => `Or tap to link: ${url} (valid 10 minutes)`,
  invalidCode: 'This link code is wrong or has expired. Create a new one on the Bot page.',
  linked: (name) => `✅ Linked to the account of ${name}. Try sending: coffee 30k`,
  alreadyLinked: 'This chat account is already linked to a web account. Unlink it on the Bot page before using another code.',
  locked: 'Your web account is locked, so the bot will not record anything.',
  help: [
    'Send one item per line, for example:',
    'coffee 30k',
    'grab 32k yesterday mm',
    '+salary 15tr',
    'A question (e.g. /hoi how much did I spend on food this month) is never recorded as an expense.',
    'Split a bill: "dinner 1tr2 chia 4", or send "chia 3" while a draft is waiting.',
    'Quick fix: "/sua 50k", "/sua mm yesterday", "/sua food" (amount, wallet, date, category). Send "hoàn tác" (or "undo") to delete the last saved item, "khôi phục" if that was a mistake.',
    'Commands: /today, /month, /dubao (budget forecast), /visao (why spending rose), /ngansach <category> <amount> (set the budget of this month), /hoi (a question), /dongy (accept what the assistant proposed), /thoi (decline it), /model qwen|tudong|haiku (answering model), /sua (fix), /tongket (today\'s summary), /tuan (weekly summary), /thang (monthly summary), /chep (copy last month\'s budgets), /dunggoiy (use suggested budgets), /nhac toi|tuan|tat (reminders), /dinhky (recurring bills), /lang vi|en, /help',
  ].join('\n'),
  expense: 'Expense',
  income: 'Income',
  draft: (summary) => `📝 ${summary}`,
  replyHint: 'Reply "ok" to save, "huy" to discard, or just the right amount (e.g. 55k) to correct it.',
  nextPending: (summary) => `⏭️ Next draft waiting: ${summary}`,
  // `copyBudgets` and `useSuggested` are the two buttons under the monthly report (B4); `month` is the number of the month whose budgets are copied (11 → "Nov").
  buttons: { save: '✅ Save', discard: '❌ Discard', edit: '✏️ Edit', copyBudgets: (month) => `📋 Copy ${MONTHS[month - 1]}`, useSuggested: '✨ Use suggestions', setBudget: (limit) => `💰 Set ${limit}`, yes: '✅ Yes', no: '✖️ No' },
  readingReceipt: '🧾 Reading receipt…',
  receiptItems: ({ count, reconciled }) => `🧾 ${count} line items · ${reconciled ? 'they add up to the total' : 'they do not add up to the total, please check'}`,
  receiptUnavailable: "Couldn't read the receipt because the receipt reader is not answering. Please type the amount, e.g. groceries 125k",
  noAmountLines: ({ lines, max }) => `⚠️ Line ${lines} not recorded: no amount I could read (at most ${max}), e.g. coffee 30k`,
  receiptUnreadable: "Couldn't find a total on this photo. Please type the amount, e.g. groceries 125k",
  receiptCapReached: "You've used up today's receipt reads. Please type the amount, e.g. groceries 125k, or send the photo again tomorrow",
  saved: (summary) => `✅ Saved: ${summary}`,
  discarded: (summary) => `❌ Discarded: ${summary}`,
  notFound: 'This draft was not found.',
  alreadyConfirmed: 'This one is already saved.',
  nothingPending: 'There is no draft waiting.',
  overallBudget: 'Overall',
  // `daily` (the daily limit, docs/02 §2.11.2 A2) is null before day 5 and once the limit is reached.
  budgetWarning: ({ name, percent, spent, limit, over, daily }) =>
    (over ? `🚨 Over the "${name}" budget: ${percent}% (${spent} / ${limit})` : `⚠️ The "${name}" budget is ${percent}% used (${spent} / ${limit})`) +
    (daily ? ` · ${paceDaily(daily)}` : ''),
  today: ({ date, expense, income }) => `📅 Today ${date}\nSpent: ${expense}\nReceived: ${income}`,
  month: ({ month, expense, income, budget, categoryBudgets }) =>
    [
      `📅 Month ${month}`,
      `Spent: ${expense}`,
      `Received: ${income}`,
      budget && `Budget: ${budget.percent}% (${budget.spent} / ${budget.limit})${budget.daily ? ` · ${paceDaily(budget.daily)}` : ''}`,
      ...categoryBudgets.map((b) => `"${b.name}" budget: ${b.percent}% (${b.spent} / ${b.limit})${b.daily ? ` · ${paceDaily(b.daily)}` : ''}`),
    ]
      .filter(Boolean)
      .join('\n'),
  // /dubao (docs/02 §2.11.2 A2). `perDay` is null once the limit is reached; `overDate` is null when the month never goes over.
  paceHeader: ({ month, day, daysInMonth }) => `📊 Forecast for ${month} (day ${day} of ${daysInMonth})`,
  paceOverall: ({ name, spent, limit, left, daysLeft, perDay, projectedEnd, overDate }) =>
    `${name}: spent ${spent} of ${limit}. ` +
    (perDay === null ? 'Over budget. ' : `${left} left for ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} → ${paceDaily(perDay)}. `) +
    `At this pace the month ends at about ${projectedEnd}${overDate ? `, over around ${overDate}` : ''}.`,
  paceCategory: ({ name, perDay, projectedEnd, overDate }) =>
    `${name}: ${perDay === null ? 'over budget' : paceDaily(perDay)}` + (overDate ? `. Month end about ${projectedEnd}, over around ${overDate}` : '') + '.',
  paceDate: (day, month) => `${MONTHS[month - 1]} ${day}`,
  paceTooEarly: ({ day, from }) => `The forecast starts on day ${from} of the month (today is day ${day}): a few days of spending is too little to go on.`,
  paceNoBudget: 'There is no budget for this month, so there is nothing to forecast. Set one on the Budgets page of the web app.',
  // B2, the early warning that starts the evening digest (docs/02 §2.11.2). `overDate` is null when the straight-line month never goes over its limit.
  earlyWarning: ({ name, percent, day, projectedEnd, limit, overDate, perDay, daysLeft }) =>
    `⚠️ The "${name}" budget is only ${percent}% used after ${day} days, but at this pace the month ends at about ${projectedEnd} / ${limit}${overDate ? ` (over around ${overDate})` : ''}.\n` +
    `To stay within it: ${paceDaily(perDay)} for the ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left.`,
  // /chep and /dunggoiy (B4): `month` is 'MM/YYYY'. They say what was created and what was left as it was.
  copyDone: ({ month, count }) => `Created ${count} ${count === 1 ? 'budget' : 'budgets'} for ${month} (budgets already there are kept).`,
  copyNothing: ({ from, to }) => `Nothing to copy: ${from} has no budgets, or ${to} has them all already.`,
  suggestDone: ({ month, count, kept }) =>
    `Created ${count} suggested ${count === 1 ? 'budget' : 'budgets'} for ${month} (from the median of the 3 months before)${kept > 0 ? `; ${kept} already there ${kept === 1 ? 'was' : 'were'} kept` : ''}.`,
  suggestAllThere: ({ month }) => `${month} already has all the suggested budgets, nothing changed.`,
  suggestNothing: ({ month }) => `There is no spending in the 3 months before ${month} to suggest budgets from.`,
  // /ngansach and the tip button of /visao (docs/02 §2.11.2 A3). `month` is 'MM/YYYY'; `old` is null when the category has no budget that month.
  budgetUsage: 'Use: /ngansach <category> <amount>, for example /ngansach transport 3tr (sets this month\'s budget for that expense category).',
  budgetNoCategory: (name) => `No expense category called "${name}". Type the name of one of your expense categories, for example /ngansach transport 3tr`,
  budgetGone: 'That category is gone, so no budget was set.',
  budgetCreated: ({ name, month, limit }) => `✅ Budget "${name}" for ${month} set to ${limit}.`,
  budgetChanged: ({ name, month, old, limit }) => `✅ Budget "${name}" for ${month} changed from ${old} to ${limit}.`,
  budgetSame: ({ name, month, limit }) => `The "${name}" budget for ${month} is already ${limit}, nothing changed.`,
  budgetAsk: ({ name, month, limit, old }) => (old ? `Set the "${name}" budget for ${month} to ${limit} (it is ${old} now)?` : `Set the "${name}" budget for ${month} to ${limit}?`),
  budgetCancelled: 'Skipped, the budget is unchanged.',
  budgetTipHint: (command) => `To set this budget, type: ${command}`,
  languageSet: 'Switched to English.',
  // /nhac (docs/02 §2.11.2 B1): the reply says what was chosen, then (notifyHow*) where it arrives on this chat app. Off needs no "where".
  notifyDaily: '🔔 Evening digest is on: around 8 pm I send the day\'s summary (today\'s spending, drafts still waiting, your daily limit, your logging streak), plus the weekly and monthly reports, and drafts for your recurring bills (like rent) the evening before they are due. Turn it off with /nhac tat.',
  notifyWeekly: '🔔 Weekly reports are on: I send the weekly and monthly reports, not the evening digest, but still drafts for your recurring bills (like rent) the evening before they are due. Change it with /nhac toi or /nhac tat.',
  notifyOff: '🔕 Reminders are off. Send /nhac toi to turn the evening digest back on.',
  notifyHowTelegram: 'I send it straight to this chat.',
  notifyHowZalo: 'Zalo does not let a bot message first, so I add it to my next reply to you.',
  modelNames: { qwen: 'Qwen · our server', auto: 'Auto', haiku: 'Haiku 5.5' },
  modelUsage: 'Use: /model qwen (our server), /model tudong (Qwen first, Haiku 5.5 when Qwen cannot answer) or /model haiku (Haiku 5.5 first).',
  modelCurrent: (name) => `Answering model: ${name}.`,
  modelSet: (name) => `Chosen: ${name}.`,
  modelAnthropic: 'Your question, the figures needed to answer it and your receipt photos will be sent to Anthropic (Claude Haiku 5.5) when it answers. Your name, email and phone number are never sent.',
  modelNotEnabled: 'Haiku 5.5 is not enabled, so Auto and Haiku cannot be chosen yet. You keep Qwen.',
  notifyUsage: 'Use: /nhac toi (evening digest), /nhac tuan (weekly and monthly reports), /nhac tat (off).',
  // /tongket on a day that has nothing to report (the evening digest says nothing then).
  digestQuiet: 'Nothing spent today and no drafts waiting.',
  nothingToSplit: 'There is no draft waiting to split. Send the item first, e.g. dinner 1tr2 chia 4',
  fixed: (summary) => `✏️ Fixed: ${summary}`,
  nothingToFix: 'Nothing to fix: no draft is waiting and nothing was saved from this chat in the last 15 minutes.',
  undone: (summary) => `🗑️ Deleted the item you just saved: ${summary}. Send "khôi phục" if that was a mistake.`,
  nothingToUndo: 'There is nothing saved from this chat to undo.',
  restored: (summary) => `♻️ Restored: ${summary}`,
  nothingToRestore: 'There is nothing undone to restore.',
  hintBig: ({ name, times, median }) => `⚠️ ${times} times your usual "${name}" amount (${median}). A typo?`,
  hintDuplicate: ({ name }) => `⚠️ Same amount as a recent "${name}" entry in the last 10 minutes. Entered twice?`,
  offerTap: '❓ Category unclear. Pick one and I will file it myself next time:',
  offerType: (names) => `❓ Category unclear. Type the name of a category so I remember it: ${names}`,
  learned: ({ name, word }) => `Moved to ${name} and remembered "${word}". Next time I file it myself (edit it on the Categories page).`,
  moved: ({ name }) => `Moved to ${name}.`,
  hasCategory: 'This one already has a category.',
  // B3 (docs/02 §2.11.2): the recurring-bill draft the cron prepares, and /dinhky. `name` is the first 2 words of the bill's note.
  recurringLead: (name) => `🔁 Tomorrow you usually pay "${name}". A draft is ready, check it and save:`,
  recurringHeader: '🔁 Recurring bills in the last 180 days:',
  recurringItem: ({ name, amount, every, next, confidence, count }) => `• ${name} ~${amount} · every ~${every} days · next ~${next} · confidence ${confidence} (${count} times)`,
  recurringNone: 'No sure recurring bill yet. I need something logged 3 or more times, evenly spaced, within the last 180 days.',
  recurringOn: 'The evening before one is due I prepare a draft for it; you look at it and save it yourself.',
  recurringOff: 'Reminders are off, so I prepare no drafts. Send /nhac toi or /nhac tuan to turn them on: I prepare a draft the evening before each bill is due, and you save it yourself.',
  // The reply to a bare 1-3 (or an old button) once the assistant's "which one?" ran out (docs/02 §2.11.3): never a draft.
  askBackExpired: 'That question has expired, please ask it again',
  // C3 (docs/02 §2.11.4): a change the assistant proposed, as a card with ✅ Yes / ✖️ No (Zalo: the typed /dongy and /thoi). `summary` is the agent's card text.
  actionHint: 'Type /dongy to accept or /thoi to decline.',
  proposalRefused: 'I could not suggest a change that matches what you wrote. Please say what to do and the amount, for example: "? set the food budget to 3tr".',
  actionDone: (summary) => `Done: ${summary}`, // the fixed line when the agent cannot word the reply: the change has been made
  actionCancelled: (summary) => `Cancelled, nothing was changed: ${summary}`,
  actionGone: 'This action has expired or is no longer valid.',
  actionAlready: 'This action was already answered.',
  actionFailed: 'It could not be done: the category or the transaction in this action is gone.',
  nothingToConfirm: 'There is nothing waiting for your confirmation.',
};
