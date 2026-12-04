import { describe, expect, test } from 'vitest';
import bounds from '../../shared/fixtures/amount-bounds.json' with { type: 'json' };
import { classify, classifyWithRule } from '../src/bot/ask.js';
import { moneyIn } from '../src/services/pendingActions.js';

// docs/02 §2.11.1: the first rule that fires decides. Each row is [text, followUp, answer, rule that decided].
const row = (text, answer, rule, followUp = false) => [text, followUp, answer, rule];

describe('TC-F14-24 classify: a row per rule of docs/02 §2.11.1, in order', () => {
  test.each([
    // 1. starts with "?"
    row('?phở 45k', 'question', '1'),
    row('? tháng này ăn uống hết bao nhiêu', 'question', '1'),
    // 2. more than one non-empty line
    row('tháng 10 thu bao nhiêu\nhôm qua chi bao nhiêu', 'capture', '2'),
    row('phở 45k\n\ngrab 32k', 'capture', '2'),
    row('còn tháng trước\ntổng kết tuần', 'capture', '2', true), // even in a follow-up
    row('phở 45k?\n?grab 32k', 'capture', '2'),
    // 3. ends with "?", even with an amount
    row('phở 45k?', 'question', '3'),
    row('hôm nay ăn gì?', 'question', '3'),
    row('45k có nhiều không ?', 'question', '3'),
    // 4. last word chưa / không / ko, or "bao nhiêu" anywhere
    row('tháng 10 thu bao nhiêu', 'question', '4'),
    row('tháng 3 năm 2025 tiêu bao nhiêu', 'question', '4'),
    row('7 ngày qua tiêu bao nhiêu', 'question', '4'),
    row('45k là nhiều chưa', 'question', '4'),
    row('momo còn bao nhiêu', 'question', '4'),
    row('thang nay an uong het bao nhieu', 'question', '4'), // without accents
    row('tháng này tiêu nhiều không', 'question', '4'),
    row('tháng này ăn ngoài nhiều ko', 'question', '4'),
    row('phở 45k bao nhiêu', 'question', '4'), // rule 4 comes before the amount of rule 5
    row('cà phê không đường 25', 'capture', '8'), // "không" is not the last word
    // 5. an explicit amount, once time words and counts are out of the way
    row('phở 45k', 'capture', '5'),
    row('sửa xe 150k', 'capture', '5'),
    row('cơm 1tr2', 'capture', '5'),
    row('phở 45 k', 'capture', '5'),
    row('grab 150.000', 'capture', '5'),
    row('lương 15000000', 'capture', '5'),
    row('thuê nhà năm 2026 36tr', 'capture', '5'),
    row('chi 7 ngày qua 150k', 'capture', '5'),
    row('ăn tối tháng 10k', 'capture', '5'), // a unit makes the 10 money
    row('ăn tối tháng 10 k', 'capture', '5'),
    row('phở 45k', 'capture', '5', true), // a follow-up never turns a typed amount into a question
    row('thuê nhà năm 2026 36tr', 'capture', '5', true),
    // 5b. top N or N khoản, and no other number left
    row('5 khoản chi lớn nhất tuần trước', 'question', '5b'),
    row('top 3 cafe', 'question', '5b'),
    row('Top 5 chi tiêu tháng 10', 'question', '5b'),
    row('10 khoản gần nhất', 'question', '5b'),
    row('top 3 cafe 50', 'capture', '8'), // another number is left: not a question
    row('top 3 cafe 50k', 'capture', '5'),
    // 6. strong question markers
    row('khi nào hết tiền', 'question', '6'),
    row('bao giờ lương về', 'question', '6'),
    row('chi tiêu thế nào', 'question', '6'),
    row('tại sao tháng này tiêu nhiều', 'question', '6'),
    row('vi sao thang nay tieu nhieu', 'question', '6'),
    row('tổng kết tuần trước', 'question', '6'),
    row('so với tháng trước', 'question', '6'),
    row('how much did I spend', 'question', '6'),
    row('why so high', 'question', '6'),
    row('sao tháng này tiêu nhiều vậy', 'question', '6'), // "sao" first
    row('tháng này tiêu nhiều vậy sao', 'question', '6'), // "sao" last
    row('tháng này tiêu mấy lần', 'question', '6'), // "mấy" with its diacritics
    row('may 50', 'capture', '8'), // without diacritics it is "may"
    row('mua sao biển 50', 'capture', '8'), // "sao" in the middle is a word like any other
    // 6, weak cues: only at the start, and only when no number is left, not even a bare one
    row('tìm phở', 'question', '6'),
    row('top cafe', 'question', '6'),
    row('còn lại tháng này', 'question', '6'),
    row('tìm phở tháng 10', 'question', '6'), // the month is a date, not a number left over
    row('tim heo 50', 'capture', '8'), // no accent on "tim", and a bare number
    row('tìm phở 45', 'capture', '8'), // a bare number is left
    row('crop top 120', 'capture', '8'), // "top" is not the first word
    // 7. a follow-up with no explicit amount (D11: a bare number is not an amount)
    row('còn tháng trước', 'question', '7', true),
    row('phở 45', 'question', '7', true),
    row('còn 3 tháng trước', 'question', '7', true),
    row('cà phê', 'question', '7', true),
    row('ăn tối tháng 10 50', 'question', '7', true),
    // 8. anything else is a capture; a bare number is still guessed as thousands, no amount gives the help text
    row('phở 45', 'capture', '8'),
    row('còn 3 tháng trước', 'capture', '8'),
    row('cà phê không đường 25', 'capture', '8'),
    row('ăn tối tháng 10 50', 'capture', '8'),
    // Rule 7b (T90, docs/02 §2.14.3): a single line with a letter and no number at all, once the time phrases and counts are out, is a question: it reaches the assistant instead of the help text.
    row('hello bot', 'question', '7b'),
    row('xin chào', 'question', '7b'),
    row('cảm ơn nhé', 'question', '7b'),
    row('how are you', 'question', '7b'),
    row('làm sao để tiết kiệm', 'question', '7b'),
    row('bạn là ai', 'question', '7b'),
    row('phở', 'question', '7b'), // the assistant answers "to record it, add an amount, e.g. phở 45k"
    row('chi tiêu 7 ngày qua', 'question', '7b'), // the 7 is a count of rule 5, so no number is left (before 7b: a capture that drafted nothing)
    row('đã chi gì tháng 9', 'question', '7b'),
    row('chi tiêu năm 2025', 'question', '7b'),
    row('đã mua gì ở Circle K tháng này', 'question', '7b'),
    row('tiền nhà tháng 10', 'question', '7b'),
    row('phở 45', 'capture', '8'), // a number is left: rule 8 as before
    row('chào 2', 'capture', '8'),
    row('...', 'capture', '8'), // no letter
    row('+', 'capture', '8'),
    row('😀', 'capture', '8'),
    row('năm 2025', 'capture', '8'), // the time phrase leaves nothing, no letter either
    row('phở\ngrab 32k', 'capture', '2'), // two lines are a capture by rule 2
    row('trả 500 ngay', 'capture', '8'),
    row('', 'capture', '8'),
  ])('TC-F14-24 "%s" (followUp %s) → %s by rule %s', (text, followUp, answer, rule) => {
    expect(classifyWithRule(text, { followUp })).toEqual({ answer, rule });
    expect(classify(text, { followUp })).toBe(answer);
  });

  test('TC-F14-24 followUp is false when it is left out', () => {
    expect(classify('phở 45')).toBe('capture');
    expect(classify('phở 45', {})).toBe('capture');
    expect(classify('phở 45', { followUp: true })).toBe('question');
  });

  test('TC-F14-24 surrounding spaces and a missing text change nothing', () => {
    expect(classify('  ?phở 45k  ')).toBe('question');
    expect(classify('  phở 45k  ')).toBe('capture');
    expect(classify(undefined)).toBe('capture');
    expect(classify(undefined, { followUp: true })).toBe('question');
  });

  test('TC-F14-24 the accents that matter are checked on the typed word, in either Unicode form', () => {
    expect(classify('tìm phở')).toBe('question');
    expect(classify('tìm phở')).toBe('question'); // "tìm" typed as i + combining grave
    expect(classify('tuần này tiêu mấy lần')).toBe('question'); // "mấy" in NFD
    expect(classify('tim phở')).toBe('question'); // 7b: no number, a letter (it was a capture before T90)
  });
});

// BUG-044: "/hoi …" is the question command of the chat bots (docs/02 §2.11.1 row 3); QuickAdd and the parse route only run classify.
describe('TC-F14-57 classify: a text whose first word is the /hoi command is a question', () => {
  test.each([
    ['/hoi phở 45k', 'question'],
    ['/hỏi phở 45k', 'question'],
    ['/Hoi phở 45k', 'question'],
    ['/HỎI phở 45k', 'question'],
    ['/ho\u0309i phở 45k', 'question'], // "ỏ" as o + combining hook (NFD)
    ['  /hoi  tháng này ăn uống hết bao nhiêu', 'question'],
    ['/hoi', 'question'],
    ['/hoi@my_bot phở 45k', 'question'],
    ['/hoi phở 45k\ngrab 32k', 'question'], // the router takes "/hoi" before anything else, whatever follows
    ['/hoiphở 45k', 'capture'], // one word, not the command
    ['/hoi_phở 45k', 'capture'],
    ['hoi phở 45k', 'capture'], // no slash
    ['phở 45k /hoi', 'capture'], // not the first word
    ['/today', 'question'], // another command is no /hoi; as typed text with a letter and no number it is rule 7b (a chat reads it as a command before classify)
  ])('TC-F14-57 "%s" → %s', (text, answer) => {
    expect(classify(text)).toBe(answer);
    if (answer === 'question') expect(classifyWithRule(text, { followUp: true }).answer).toBe('question');
  });
});

// Every message the parser tests read as money, with no follow-up (docs/02 §2.11.8 "capture is unchanged").
describe('TC-F14-24 classify: every text the parser reads as an expense or income is still a capture', () => {
  test.each([
    ...['45k', '45 k', '45 nghìn', '45 ngàn', '45ng', '1tr', '1 triệu', '1m', '1tr2', '1tr25', '1.5tr', '1,5tr', '150.000', '150,000', '150000', '150000đ', '150000 vnd', '45'].map(
      (written) => `phở ${written}`,
    ),
    '+lương 15tr',
    '+ 500k',
    'thưởng tết 2tr',
    'nhận 200k',
    'salary 15tr',
    'bonus 1tr',
    'received 300k',
    'lì xì 500k',
    'PHỞ BÒ 45k',
    'bánh mì 20k',
    'coffee 30k',
    'grab 32k',
    'gửi xe 5k',
    'sửa xe 200k',
    'tiền nhà 3tr',
    'abc 45k',
    'bunker 45k',
    'phở 45k mm',
    'phở 45k BANK',
    'phở 45k hôm qua',
    'phở 45k hqua',
    'phở 45k yesterday',
    'phở 45k 15/11',
    'phở 45k 15/11/2025',
    'grab 32k hôm qua mm',
    'Cà phê Highlands 55k tm hôm qua',
    '2 ly trà sữa 50k',
    '1tr25',
    '45',
    'cafe 10000000000000',
    'cafe 20000000000000',
    'thuê nhà năm 2026 36tr',
    'học phí năm 2025 12.000.000',
    'bảo hiểm năm 2026 1500000',
    'ăn tối tháng 10 50',
    'thuê nhà 36tr năm 2026',
    'tiền nhà tháng 11 5tr',
    'ăn tối tháng 10 50k',
    'cắt tóc nam 50k',
    'cắt tóc nam 50000',
    'áo nam 2000k',
    'gửi xe tháng 100k',
    'gửi xe tháng 100',
    'thuê nhà tháng 13',
    'ăn tối tháng 10k',
    'ăn tối tháng 10 k',
    'ăn tối tháng 10 nghìn',
    'thuê nhà năm 2.026',
    'học phí năm 1899',
    'học phí năm 2100',
    'năm 2025', // nothing but a time phrase: no letter is left, so rule 8 and the parser's help text
    'phở 45k, grab 32k',
    'trả 500 ngay',
    'tim heo 50',
    'crop top 120',
    'may 50',
    'cà phê không đường 25',
    'sửa xe 150k',
  ])('TC-F14-24 "%s" is a capture', (text) => {
    expect(classify(text, { followUp: false })).toBe('capture');
  });
});

// ---- T90 (docs/07 §7.12.2 TC-F17-70): rule 7b ----

describe('TC-F17-70 classify rule 7b: a single line with a letter and no number at all is a question', () => {
  test('TC-F17-70 "xin chào", "cảm ơn nhé", "how are you", "làm sao để tiết kiệm", "bạn là ai" and "phở" are questions by 7b, never a follow-up; a number left, no letter, or two lines is not 7b; the time phrase is taken out first', () => {
    for (const text of ['xin chào', 'cảm ơn nhé', 'how are you', 'làm sao để tiết kiệm', 'bạn là ai', 'phở', 'chi tiêu 7 ngày qua', 'đã chi gì tháng 9']) {
      expect([text, classifyWithRule(text, { followUp: false })]).toEqual([text, { answer: 'question', rule: '7b' }]);
    }
    for (const [text, rule] of [['phở 45', '8'], ['chào 2', '8'], ['...', '8'], ['+', '8'], ['😀', '8'], ['phở\ngrab 32k', '2']]) {
      expect([text, classifyWithRule(text, { followUp: false })]).toEqual([text, { answer: 'capture', rule }]);
    }
    // Rules 1 to 7 keep their place: every row of TC-F14-24 above still decides as before, and a follow-up is rule 7, which comes first.
    expect(classifyWithRule('xin chào', { followUp: true })).toEqual({ answer: 'question', rule: '7' });
    expect(classifyWithRule('phở 45k', { followUp: false })).toEqual({ answer: 'capture', rule: '5' });
    expect(classifyWithRule('hôm nay ăn gì?', { followUp: false }).rule).toBe('3');
  });
});

// ---- T97 (BUG-052, docs/02 §2.11.1 rule 5a): a request or a question that holds an amount is no money spent ----

describe('TC-F14-316 classify rule 5a: a budget, change, memory, amount-filter or advice request with an amount is a question, not a capture', () => {
  test.each([
    // a budget noun
    row('đặt ngân sách ăn uống 3 triệu', 'question', '5a'), // the proposal skill's own example
    row('set my transport budget to 600k', 'question', '5a'),
    row('tháng này chi 400 triệu ngân sách cho ăn uống', 'question', '5a'),
    row('đổi ngân sách di chuyển thành 2tr', 'question', '5a'),
    row('dat ngan sach an uong 3tr', 'question', '5a'), // without accents
    row('hạn mức ăn uống 2 triệu', 'question', '5a'),
    row('đặt ngân sách ăn uống 3000', 'question', '5a'), // a bare number too (rule 8 would draft 3.000.000 ₫)
    // a change verb as the first word: a delete verb with a record word or a time word, any other with a record word right after it or "thành" / "to"
    row('xoá khoản phở 45k hôm qua', 'question', '5a'),
    row('xoá khoản phở 45k', 'question', '5a'),
    row('xoá phở 45k hôm qua', 'question', '5a'),
    row('xóa grab tối qua 80k', 'question', '5a'),
    row('delete the 45k pho from yesterday', 'question', '5a'),
    row('delete the 45k coffee expense', 'question', '5a'),
    row('set my food budget to 3tr', 'question', '5a'),
    row('remove grab 80k yesterday', 'question', '5a'),
    row('sửa khoản phở 45k thành 50k', 'question', '5a'),
    row('sửa phở hôm qua thành 50k', 'question', '5a'),
    row('change coffee to 30k', 'question', '5a'),
    row('xoa khoan pho 45k', 'question', '5a'),
    row('đổi giao dịch grab hôm qua 80k', 'question', '5a'),
    // a memory verb
    row('nhớ giúp tôi là tôi muốn tiết kiệm 5 triệu mỗi tháng', 'question', '5a'),
    row('ghi nhớ tiền nhà 5tr', 'question', '5a'),
    row('remember rent is 5tr', 'question', '5a'),
    // an amount comparison right before the amount
    row('các khoản chi trên 500k tháng này', 'question', '5a'),
    row('giao dịch lớn hơn 1 triệu', 'question', '5a'),
    row('chi tiêu trên 500k tuần này', 'question', '5a'),
    row('khoản chi dưới 50k', 'question', '5a'),
    row('expenses over 500k', 'question', '5a'),
    row('spending more than 1tr', 'question', '5a'),
    row('chi tiêu ít hơn 100k hôm qua', 'question', '5a'),
    // an advice marker
    row('tôi muốn tiết kiệm 10 triệu trong 3 tháng, nên làm gì', 'question', '5a'),
    row('tiết kiệm 2tr làm sao', 'question', '5a'),
    row('should I spend 5tr on a phone', 'question', '5a'),
    row('đặt ngân sách ăn uống 3 triệu', 'question', '5a', true), // the web drawer (followUp true) too
  ])('TC-F14-316 "%s" (followUp %s) → %s by rule %s', (text, followUp, answer, rule) => {
    expect(classifyWithRule(text, { followUp })).toEqual({ answer, rule });
  });

  // Real captures stay captures: a verb that starts a purchase, a look-alike word without its accent, a unit before "sách".
  test.each([
    ['phở 45k', '5'],
    ['cà phê 30k', '5'],
    ['lương 20tr', '5'],
    ['grab 80k hôm qua', '5'],
    ['sửa xe 150k', '5'], // "sửa" first, but a repair, not an edit
    ['đặt cọc 2tr', '5'],
    ['đặt vé máy bay 2tr', '5'],
    ['đổi dầu 300k', '5'],
    ['copy tài liệu 20k', '5'],
    ['đặt giao hàng 30k', '5'], // "giao" alone is no "giao dịch"
    ['xoa bóp 300k', '5'], // a massage: "xoa" without its accent and no record word after it
    ['nho 50k', '5'], // grapes, not "nhớ"
    ['nến thơm 100k', '5'], // a candle, not "nên"
    ['mua than 50k', '5'], // charcoal, not "more than"
    ['lẩu đuôi bò 200k', '5'],
    ['mua 2 cuốn sách 100 ngàn', '5'],
    ['sách 100 ngàn', '5'],
    ['tiền nhà tháng 11 5tr', '5'],
    // review of PR #192: a delete verb with no record word and no time word is a purchase
    ['xóa phở 45k', '5'],
    ['xóa xăm 2tr', '5'],
    ['xóa hình xăm 2tr', '5'],
    ['xoá nếp nhăn 3tr', '5'],
    ['xóa thâm 400k', '5'],
    ['xoá mụn 500k', '5'],
    ['remove tattoo 3tr', '5'],
    ['remove lông 200k', '5'],
    ['xóa nợ 2tr', '5'],
    // "tô" (a bowl) and "to" (big) are no English "to"; "to" counts only after set / change / copy
    ['đặt 2 tô phở 90k', '5'],
    ['đặt tô bún bò 50k', '5'],
    ['đặt tô hủ tiếu 45k', '5'],
    ['đổi tô mới 100k', '5'],
    ['đặt bánh kem to 500k', '5'],
    // a comparison before a count, not before the amount
    ['hơn 2 ly trà sữa 60k', '5'],
    ['ăn lẩu hơn 5 người 1tr', '5'],
    ['trên 2 vé 300k', '5'],
    ['mua trên 10 món 500k', '5'],
    ['đặt ship hơn 2 lần 60k', '5'],
    // "đuôi" (a tail) is no "dưới"
    ['cắt tóc đuôi 100k', '5'],
    ['nối tóc đuôi 500k', '5'],
  ])('TC-F14-316 "%s" is still a capture by rule %s', (text, rule) => {
    expect(classifyWithRule(text, { followUp: false })).toEqual({ answer: 'capture', rule });
  });

  test('TC-F14-316 several lines stay a capture (rule 2), and a request with no number is left to the later rules', () => {
    expect(classifyWithRule('phở 45k\ncà phê 30k\nlương 20tr', { followUp: false })).toEqual({ answer: 'capture', rule: '2' });
    expect(classifyWithRule('làm sao để tiết kiệm', { followUp: false })).toEqual({ answer: 'question', rule: '7b' });
    expect(classifyWithRule('xoá khoản phở hôm qua', { followUp: false })).toEqual({ answer: 'question', rule: '7b' });
  });
});

// BUG-061: the agent reads an amount bound ("trên 500k", "less than 80k") from the same words rule 5a reads as a comparison (agent/routing.py amount_bounds). The shared table holds both sides.
describe('TC-F17-108 every bound of shared/fixtures/amount-bounds.json is a question here, and its one amount is the bound', () => {
  test.each(bounds.rows.filter((row) => row.minAmount || row.maxAmount))('$text', (row) => {
    expect(classify(row.text, { followUp: false })).toBe('question');
    if (!(row.minAmount && row.maxAmount)) expect(moneyIn(row.text)).toBe(row.minAmount ?? row.maxAmount);
  });
});
