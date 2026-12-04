# The fixed lines of a reply that no skill owns (docs/02 §2.11.3 "generate_answer": templates for no data, failures and
# the help text), in both languages, and how a period is named in a reply.
MAX_TEXT = 500

COMMANDS = {
    'vi': 'Lệnh: /today (hôm nay), /month (tháng này), /hoi (câu hỏi), /lang vi|en, /help',
    'en': 'Commands: /today, /month, /hoi (a question), /lang vi|en, /help',
}
SOURCE = {'vi': 'Nguồn', 'en': 'Source'}


def help_text(examples, language):
    """What the assistant can answer: up to 3 example questions, one from each of the first enabled pipeline skills, then
    the plain commands."""
    head = ('Mình trả lời được các câu hỏi về thu chi của bạn, ví dụ:' if language == 'vi'
            else 'I can answer questions about your income and spending, for example:')
    return '\n'.join([head, *(f'- {example}' for example in examples[:3]), COMMANDS[language]])


def cap_line(cap, language):
    line = (f'Bạn đã dùng hết {cap} câu hỏi hôm nay trên kênh này, mai hỏi tiếp nhé. Các lệnh thường vẫn dùng được.'
            if language == 'vi' else f'You have used all {cap} questions for today on this channel; ask again tomorrow. The plain commands still work.')
    return f'{line}\n{COMMANDS[language]}'


def too_long(language):
    return (f'Câu hỏi dài quá {MAX_TEXT} ký tự, bạn hỏi ngắn hơn nhé.' if language == 'vi'
            else f'That question is longer than {MAX_TEXT} characters; please ask it shorter.')


def failed(language):
    return ('Mình chưa lấy được số liệu lúc này, bạn thử lại sau nhé.' if language == 'vi'
            else 'I could not read your figures just now; please try again later.')


def nudge(language):
    """The evening digest's one line for a day with nothing logged and no draft waiting. No digit in it: every number of a reply comes from a tool."""
    return ('Hôm nay bạn chưa ghi khoản nào. Gõ nhanh một khoản chi hoặc thu để giữ chuỗi ghi chép nhé.' if language == 'vi'
            else 'You have not logged anything today. Type an expense or an income to keep your logging streak going.')


def done(summary, language):
    if not summary:
        return 'Đã xong.' if language == 'vi' else 'Done.'
    return f'Đã xong: {summary}' if language == 'vi' else f'Done: {summary}'


def expired(language):
    return ('Thao tác này đã hết hạn hoặc không còn hiệu lực.' if language == 'vi'
            else 'This action has expired or is no longer valid.')


def declined(summary, language):
    """The reply to a card the user said no to: nothing was changed."""
    if not summary:
        return 'Đã huỷ, không có gì thay đổi.' if language == 'vi' else 'Cancelled, nothing was changed.'
    return f'Đã huỷ, không có gì thay đổi: {summary}' if language == 'vi' else f'Cancelled, nothing was changed: {summary}'


BUDGET_SOURCE = {'vi': 'Ngân sách đã đặt và chi tiêu đã xác nhận {range}', 'en': 'The budgets set and confirmed spending {range}'}  # the line under what a confirmed budget change reads back


def proposal(summary, language):
    """The reply to a request to change something (C3, docs/02 §2.11.4): what is proposed, in our words, and that nothing has changed yet. The card itself is Express's."""
    return (f'Mình đề xuất: {summary}\nChưa có gì thay đổi cho đến khi bạn xác nhận (thẻ hết hạn sau 10 phút).' if language == 'vi'
            else f'I suggest: {summary}\nNothing changes until you confirm (the card expires in 10 minutes).')


def no_proposal(language):
    """The reply when the model found nothing it could propose: no card, nothing written."""
    return ('Mình chưa đề xuất được thay đổi nào. Bạn nói rõ hơn nhé, ví dụ: "đặt ngân sách ăn uống 3 triệu".' if language == 'vi'
            else 'I could not suggest a change. Please say it more clearly, for example: "set the food budget to 3 million".')


def change_needs_model(language):
    """The reply to a request to change something when the model gate is closed or Haiku failed (BUG-056): nothing changed, a change needs the AI model, and the page where the user
    can make it. The page names are the app's own (Ngân sách / Giao dịch, Budgets / Transactions)."""
    return ('Thay đổi dữ liệu (đặt hay chép ngân sách, xoá giao dịch) cần mô hình AI của trợ lý, mà lúc này mô hình không dùng được, nên mình chưa thay đổi gì. '
            'Bạn làm trực tiếp trên trang Ngân sách hoặc Giao dịch nhé.' if language == 'vi'
            else "Changes (setting or copying budgets, deleting a transaction) need the assistant's AI model, which is not available right now, so nothing was changed. "
                 'You can make the change on the Budgets or Transactions page.')


MONTHS_EN = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
NAMES = {  # a Period's name (period.py) in a reply: (Vietnamese, English)
    'today': ('hôm nay', 'today'), 'yesterday': ('hôm qua', 'yesterday'),
    'this_week': ('tuần này', 'this week'), 'last_week': ('tuần trước', 'last week'), 'weekend': ('cuối tuần', 'the weekend'),
    'this_month': ('tháng này', 'this month'), 'last_month': ('tháng trước', 'last month'),
}


def span(period):
    """The days a reply covers, the way a source line shows them: 25/11/2026, 11/2026, 2026 or 19/11/2026–25/11/2026."""
    if period.start == period.end:
        return f'{period.start:%d/%m/%Y}'
    if period.unit == 'month':
        return f'{period.start:%m/%Y}'
    if period.unit == 'year':
        return f'{period.start:%Y}'
    return f'{period.start:%d/%m/%Y}–{period.end:%d/%m/%Y}'


def describe(period, language):
    """The period named as the question did, with its days: "tháng này (11/2026)", "tuần trước (16/11/2026–22/11/2026)"."""
    index = 0 if language == 'vi' else 1
    if period.name in NAMES:
        return f'{NAMES[period.name][index]} ({span(period)})'
    if period.name == 'month':
        return (f'tháng {period.start.month}/{period.start.year}' if language == 'vi'
                else f'{MONTHS_EN[period.start.month - 1]} {period.start.year}')
    if period.name == 'year':
        return f'năm {period.start.year}' if language == 'vi' else f'the year {period.start.year}'
    if period.name == 'range':  # "từ 1/11 đến 15/11" (BUG-055)
        return (f'từ {period.start:%d/%m/%Y} đến {period.end:%d/%m/%Y}' if language == 'vi'
                else f'from {period.start:%d/%m/%Y} to {period.end:%d/%m/%Y}')
    if period.name == 'days':
        days = (period.end - period.start).days + 1
        return f'{days} ngày qua ({span(period)})' if language == 'vi' else f'the last {days} days ({span(period)})'
    return f'ngày {span(period)}' if language == 'vi' else f'on {span(period)}'  # a date


# ---- ask-back and skipped conditions (T46) ----

def ask_which(language):
    return 'Bạn muốn hỏi ý nào?' if language == 'vi' else 'Which one do you mean?'


def ask_back(question, options, language):
    """The numbered list an ask-back shows (and Zalo's user answers by typing a number): the question, the options, how to reply."""
    reply = (f'Trả lời 1-{len(options)} trong 10 phút.' if language == 'vi' else f'Reply 1-{len(options)} within 10 minutes.')
    return '\n'.join([question, *(f"{option['n']}. {option['label']}" for option in options), reply])


def ask_back_expired(language):
    return 'Câu hỏi đã hết hạn, hãy hỏi lại' if language == 'vi' else 'That question has expired, please ask it again'


def ask_back_gone(language):
    return ('Lựa chọn này không còn dùng được nữa (danh mục, ví hoặc kỹ năng đã đổi), bạn hỏi lại nhé.' if language == 'vi'
            else 'That choice no longer works (a category, wallet or skill has changed), please ask again.')


KIND = {'category': ('danh mục', 'category'), 'wallet': ('ví', 'wallet')}


def entity_label(entity, language):
    """"danh mục Ăn uống", "ví MoMo"."""
    return f"{KIND[entity['kind']][0 if language == 'vi' else 1]} {entity['name']}"


def skipped(items, language):
    """The conditions of the question that the skill could not use, said out loud instead of dropped (docs/02 §2.11.3)."""
    return f"{'Bỏ qua điều kiện' if language == 'vi' else 'Skipped conditions'}: {'; '.join(items)}"


def capped_count(count, cap, language):
    """"50 khoản (chỉ hiển thị tối đa 20)": the N of a "top N" that is more than a tool gives."""
    return f'{count} khoản (chỉ hiển thị tối đa {cap})' if language == 'vi' else f'{count} items (showing at most {cap})'


def tie_label(entities, language):
    """Words that name more than one row: "danh mục Momo / ví Momo (trùng tên, không đoán)"."""
    names = ' / '.join(entity_label(entity, language) for entity in entities)
    return f'{names} ({"trùng tên, không đoán" if language == "vi" else "same name, not guessing"})'


# ---- small talk (T90, docs/02 §2.14.3) ----

BOT = {'vi': 'Chi Tiêu Bot', 'en': 'Financial Bot'}  # what the assistant calls itself, by the language of the answer (`lang`), not of the app: screen titles do not change
AMOUNT_LINE = {'vi': 'Để ghi chi tiêu, thêm số tiền, ví dụ: {text} 45k', 'en': 'To record it, add an amount, e.g. {text} 45k'}
LINE_TEXT = 40  # characters of what the user typed that the "add an amount" line repeats


def amount_line(text, language):
    """The line under an answer to a text with no amount ("phở"): how to record it. The example is what the user typed, cut at a word."""
    typed = ' '.join(str(text or '').split())
    typed = typed if len(typed) <= LINE_TEXT else typed[:LINE_TEXT].rsplit(' ', 1)[0]
    return AMOUNT_LINE[language].format(text=typed)
