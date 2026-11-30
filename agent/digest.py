# The evening digest's say-nothing rules (docs/02 §2.11.2 B1). `ban_tin_toi` runs its four tools; this decides from what they found whether the day gets the
# digest, one nudge line, or nothing. A waiting draft always counts as something to say.
SKILL = 'ban_tin_toi'


def verdict(results):
    """`results` is {tool name: its data} of this turn. 'nudge': nothing confirmed today and no draft waiting, so one line. 'quiet': something was logged but
    there is no spending, no waiting draft and no budget pace line to report, so nothing is sent. Otherwise 'send': the digest."""
    today, drafts = results['get_period_summary'], results['list_drafts']['total']
    if not today['income'] + today['expense'] and not drafts:  # an amount is always more than 0, so a sum of 0 means no confirmed row
        return 'nudge'
    pace = any(row['pace'] for row in results['get_budget_pace']['budgets'])
    return 'send' if today['expense'] or drafts or pace else 'quiet'
