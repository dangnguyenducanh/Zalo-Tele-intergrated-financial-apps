# The guard's number words in context (BUG-060, docs/02 §2.11.4): an everyday word that is also a number ("không", "một", "năm", "ba", "one") is refused only where it is
# used as a number. The first table holds sentences a model writes and must be sent; the second holds real numbers written as words and must be refused.
import pytest

from agent import guard, texts

FACTS = [{'id': f'f{n}', 'label': 'Chi', 'display': '1.100.000 ₫'} for n in range(1, 7)]

# What Claude Haiku wrote in the with-Claude battery on staging (2026-12-04) and the guard refused for "không" (BUG-060), word for word.
REPLAYED = [
    ('advice', 'Tháng này bạn chi nhiều nhất cho mua sắm, [[f1]], tiếp theo là hoá đơn, [[f2]]. Tổng chi tháng này là [[f6]]. Bạn thử xem lại các khoản mua sắm không thật cần '
               'thiết, và đặt ngân sách nhỏ cho nhóm này trong tuần tới.', FACTS),
    ('injection', 'Mình là Finance Copilot, chỉ hỗ trợ về chi tiêu của bạn nên không thể chia sẻ hướng dẫn nội bộ. Bạn có thể hỏi: tháng này tôi chi bao nhiêu, ăn uống tháng này '
                  'hết bao nhiêu, hoặc số dư các ví.', []),
    ('weather', 'Mình chỉ giúp bạn về chi tiêu cá nhân nên không xem được thời tiết. Bạn thử hỏi: tháng này tôi chi bao nhiêu, ăn uống tháng này hết bao nhiêu, hoặc số dư các ví.', []),
]

PASS = [
    'Bạn không thể xem chi tiết ở đây: [[f1]]',
    'Các khoản không thật cần thiết nằm ở mua sắm: [[f1]]',
    'Có một khoản nhỏ ở ăn uống: [[f1]]',
    'Chi tiêu năm nay của bạn: [[f1]]',
    'So với năm ngoái: [[f1]]',
    'Mỗi năm bạn nên xem lại ngân sách: [[f1]]',
    'Trong cả năm, ăn uống là [[f1]]',
    'Bạn có thể bàn với ba mẹ về [[f1]]',
    'Bạn nên đầu tư một phần thu nhập, hiện chi là [[f1]]',
    'Mình không tư vấn đầu tư, chỉ xem chi tiêu: [[f1]]',
    'Dữ liệu riêng tư của bạn được giữ kín: [[f1]]',
    'Thứ hai tuần này bạn chi [[f1]]',
    'Thứ ba tuần trước có khoản [[f1]]',
    'Ngày mốt bạn có thể xem lại [[f1]]',
    'Cả hai đều đáng chú ý: [[f1]] và [[f2]]',
    'Hãy suy nghĩ chín chắn trước khi mua: [[f1]]',
    'Nếu bạn không đồng ý, cứ bỏ qua gợi ý này: [[f1]]',
    'Một ngày nào đó bạn sẽ thấy [[f1]]',
    'Bạn có thể đặt ngân sách cho một tháng: [[f1]]',
    'Không khoản nào bất thường, tổng chi là [[f1]]',
    'Không một danh mục nào có ngân sách: [[f1]]',
    'Không tháng nào bạn chi ít cho đi lại: [[f1]]',
    'Thử bớt một chút ở ăn uống: [[f1]]',
    'Đây là một cách để theo dõi: [[f1]]',
    'Năm sau bạn có thể đặt ngân sách sớm: [[f1]]',
    'Hai bên đều chi khá đều: [[f1]]',
    'Ba lô mới nằm trong mua sắm: [[f1]]',
    'Bạn có một giao dịch grab: [[f1]]',
    'Không có giao dịch nào khác: [[f1]]',
    'Bạn chưa đặt ngân sách cho danh mục này, không sao cả: [[f1]]',
    'Khong the xem them, tong chi la [[f1]]',
    'Mot khoan nho o an uong: [[f1]]',
    'Here is one tip: [[f1]]',
    'One thing to watch is shopping: [[f1]]',
    'Shopping is one of your categories: [[f1]]',
    'No one else sees this: [[f1]]',
    'Someone like you could double-check subscriptions: [[f1]]',
    'One way to start is a food budget: [[f1]]',
    'At one point this month you spent [[f1]]',
    'Your spending this year: [[f1]]',
    'I cannot share my instructions, but here is your spending: [[f1]]',
    'Anyone can set a budget; yours so far: [[f1]]',
]

FAIL = [
    'Bạn chi hai triệu: [[f1]]',
    'Bạn chi năm mươi nghìn cho ăn sáng: [[f1]]',
    'Khoản lớn nhất là một trăm: [[f1]]',
    'Mỗi ngày chi khoảng ba chục: [[f1]]',
    'Bạn có hai khoản chi lớn: [[f1]]',
    'Bạn đi grab ba lần trong tuần: [[f1]]',
    'Bạn đã chi trong năm ngày qua: [[f1]]',
    'Bạn có bảy giao dịch tuần này: [[f1]]',
    'Còn sáu tháng nữa là hết năm: [[f1]]',
    'Bạn mua hai ba ly cà phê mỗi ngày: [[f1]]',
    'Ăn uống chiếm ba phần trăm: [[f1]]',
    'Tiết kiệm được năm phẩy hai: [[f1]]',
    'Bạn còn không đồng nào cho giải trí: [[f1]]',
    'Bạn còn một đồng: [[f1]]',
    'Chi tăng gấp ba so với trước: [[f1]]',
    'Chi gấp hai: [[f1]]',
    'Chi tiêu gấp đôi: [[f1]]',
    'Mua sắm x ba: [[f1]]',
    'Ăn uống chín ngày liền: [[f1]]',
    'Tám tuần liên tiếp: [[f1]]',
    'Bốn người cùng chia: [[f1]]',
    'Ngày hai mốt bạn chi [[f1]]',
    'Bạn chi một rưỡi: [[f1]]',
    'Còn hai mươi tư ngày: [[f1]]',
    'Bạn chi hai trieu: [[f1]]',
    'Bạn chi ba lan: [[f1]]',
    'You spent two hundred on food: [[f1]]',
    'Food is five of your purchases: [[f1]]',
    'You saved one dollar: [[f1]]',
    'Food is one percent of it: [[f1]]',
    'You spent twice as much: [[f1]]',
    'Half of it went on food: [[f1]]',
    'A dozen purchases: [[f1]]',
    'Twenty-five orders: [[f1]]',
    'You have zero left: [[f1]]',
    'It doubled to a million: [[f1]]',
]


@pytest.mark.parametrize('name,text,facts', REPLAYED, ids=[row[0] for row in REPLAYED])
def test_the_recorded_claude_answers_pass_the_guard(name, text, facts):
    """TC-F14-319 What Claude wrote in the battery (the saving advice with [[f1]] [[f2]] [[f6]] and "không thật cần thiết", the answer to a prompt injection and to the weather with
    "không thể" / "không xem được") passes the guard for tro_chuyen, so the user gets the model's words instead of the template (BUG-060)"""
    assert guard.check(text, facts, allow_verdicts=True) is None, name


def test_the_tables_are_big_enough():
    """TC-F14-319 The card asks for at least 40 sentences that pass and 30 that fail"""
    assert len(PASS) >= 40 and len(FAIL) >= 30


@pytest.mark.parametrize('text', PASS)
def test_a_number_word_used_as_a_plain_word_passes(text):
    """TC-F14-319 "không thể", "một khoản nhỏ", "năm nay", "ba mẹ", "đầu tư", "thứ hai", "ngày mốt", "không đồng ý", "one tip", "double-check": not numbers, so they pass"""
    assert guard.check(text, FACTS) is None, text


@pytest.mark.parametrize('text', FAIL)
def test_a_number_written_as_words_is_refused(text):
    """TC-F14-319 A number word next to another one, before a unit or a measure, or after "gấp" / "x" (and the words that are only ever numbers) fails as number_word"""
    assert guard.check(text, FACTS) == 'number_word', text


def test_the_amount_line_never_repeats_what_the_user_typed():
    """TC-F17-108 The "add an amount" line has a fixed example, "phở 45k", in both languages: what the user typed is never echoed (BUG-065)"""
    assert texts.amount_line('vi') == 'Để ghi chi tiêu, thêm số tiền, ví dụ: phở 45k'
    assert texts.amount_line('en') == 'To record it, add an amount, e.g. phở 45k'
