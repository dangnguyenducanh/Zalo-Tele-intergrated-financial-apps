# The tools of the agent service (docs/02 §2.11.3 "Tools"). `default_registry()` holds every tool that is built.
from . import (compare_periods, find_unusual, get_budget_pace, get_budgets, get_category_totals, get_period_summary, get_streak, get_wallet_balances, list_drafts,
               list_transactions, pick_tip, propose_action, query_transactions, read_receipt, remember, search_transactions, suggest_budgets, suggest_category)
from .registry import Tool, ToolRegistry


def default_registry():
    registry = ToolRegistry()
    registry.add(Tool(
        name='get_period_summary', description='Income, expense and net of the confirmed transactions over a period (start, end: local days).',
        args=get_period_summary.Args, handler=get_period_summary.handle, collections=('transactions',)))
    registry.add(Tool(
        name='get_category_totals',
        description='Totals per category over a period (start, end: local days): the categories asked for, or the biggest ones of a type.',
        args=get_category_totals.Args, handler=get_category_totals.handle, collections=('transactions', 'categories')))
    registry.add(Tool(
        name='get_wallet_balances', description='The current balance of each wallet, or of the wallets asked for.',
        args=get_wallet_balances.Args, handler=get_wallet_balances.handle, collections=('wallets', 'transactions')))
    registry.add(Tool(
        name='compare_periods', description='Income and expense of a period against the period one calendar unit before it, and with top the categories that changed most (start, end: local days; categoryIds?; type?; top?).',
        args=compare_periods.Args, handler=compare_periods.handle, collections=('transactions', 'categories'), hidden=('unit', 'type', 'top')))
    registry.add(Tool(
        name='list_transactions', description='The confirmed transactions over a period (start, end), newest or biggest first, at most 20 (type?, categoryIds?, walletIds?, minAmount?, maxAmount?, order, limit).',
        args=list_transactions.Args, handler=list_transactions.handle, collections=('transactions', 'categories', 'wallets'), hidden=('lookup',)))  # the delete lookup's words come from the user, never the model
    registry.add(Tool(
        name='get_budgets', description='The budgets of a month with what is spent and what is left (month: YYYY-MM; categoryIds?).',
        args=get_budgets.Args, handler=get_budgets.handle, collections=('budgets', 'transactions', 'categories')))
    registry.add(Tool(
        name='get_budget_pace', description='What is left to spend each day and the month-end projection for each budget of the current month (month: YYYY-MM; categoryIds?).',
        args=get_budget_pace.Args, handler=get_budget_pace.handle, collections=('budgets', 'transactions'), hidden=('explain',)))
    registry.add(Tool(
        name='suggest_budgets', description='A limit for each expense category of a month: the median of its totals over the 3 months before, rounded up to 50.000 ₫ (month: YYYY-MM).',
        args=suggest_budgets.Args, handler=suggest_budgets.handle, collections=('transactions', 'budgets', 'categories')))
    registry.add(Tool(
        name='query_transactions',
        description='The typed query, for a question no other tool answers: one query object over the confirmed transactions (kind aggregate or list; measure sum, count, avg, max, net or avg_per_day; '
                    'type; period {from, to}, to not after today, at most 400 days; compareTo; filters {categoryIds, walletIds, weekdays, minAmount, maxAmount, text}; groupBy; order; orderBy value or key; limit).',
        args=query_transactions.QueryIR, handler=query_transactions.handle, collections=('transactions', 'categories', 'wallets')))
    registry.add(Tool(
        name='list_drafts', description='The transactions the user typed or sent and has not confirmed yet (drafts), newest first, at most 20, with how many wait.',
        args=list_drafts.Args, handler=list_drafts.handle, collections=('transactions', 'categories')))
    registry.add(Tool(
        name='get_streak', description='How many days in a row the user logged something: Vietnam days with a confirmed transaction, counted back from today (or from yesterday while today has none yet).',
        args=get_streak.Args, handler=get_streak.handle, collections=('transactions',)))
    registry.add(Tool(
        name='find_unusual', description='The expenses of a period (start, end: local days) that are more than 3 times the median of their category over the 90 days before it.',
        args=find_unusual.Args, handler=find_unusual.handle, collections=('transactions', 'categories')))
    registry.add(Tool(
        name='pick_tip', description='One tip for the period from the numbered rules R2 (category spike), R3 (pace over budget) and R5 (top category without a budget), with a budget card when it proposes one.',
        args=pick_tip.Args, handler=pick_tip.handle, collections=('transactions', 'budgets', 'categories'), hidden=('start', 'end', 'unit', 'categoryIds')))
    registry.add(Tool(
        name='search_transactions', description='The confirmed transactions over a period (start, end) whose note or receipt merchant contains the text, any accent or case, newest first, at most 20 (text, limit).',
        args=search_transactions.Args, handler=search_transactions.handle, collections=('transactions', 'categories')))
    registry.add(Tool(
        name='propose_action',
        description='Propose one change for the user to confirm; nothing is changed until they do: kind set_budget (category or overall, month, limit), copy_budgets (from a month to the next) or delete_transaction (id of a row shown this turn).',
        args=propose_action.Args, handler=propose_action.handle, side_effect='proposal', collections=('categories', 'transactions', 'budgets', 'pendingActions')))
    registry.add(Tool(
        name='read_receipt', description='Read a receipt photo into the total to pay, the printed money lines and the items. No argument: the image comes from the request, never from the model.',
        args=read_receipt.Args, handler=read_receipt.handle, timeout_ms=50_000))  # a photo takes a few seconds; the model call itself stops at 45 s (llm.RECEIPT_CALL_SECONDS)
    registry.add(Tool(
        name='suggest_category',
        description='The categories of the user ranked by how near they are, by meaning, to a draft (note, merchant?, items?): the nearest first, each with its score. Expense categories only, never the fallback.',
        args=suggest_category.Args, handler=suggest_category.handle, collections=('categories', 'agentCategoryVectors', 'agentMemory')))
    registry.add(Tool(
        name='remember', description='Store one fact the user confirmed, "word → category", so the next suggestion for that word is that category (word, categoryId), or what the user asked to remember in their own words (fact). '
                                     'Run by name after a tap or a request to remember, never offered to the model.',
        args=remember.Args, handler=remember.handle, side_effect='write_agent', collections=('agentMemory', 'categories')))
    return registry
