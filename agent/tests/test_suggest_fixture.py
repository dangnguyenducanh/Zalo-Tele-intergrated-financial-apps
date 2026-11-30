# suggest_budgets on shared/fixtures/suggest-budgets.json (docs/02 §2.11.2 B4, T61): Express's suggestBudgets() in services/budgets.js reads the same file
# in vitest (TC-F14-180), so "Dùng gợi ý", the monthly report's suggestions and this tool cannot drift apart. A real mongod with auth, no model.
import json
import time
from datetime import date, datetime
from pathlib import Path

import pytest
from bson import ObjectId
from pymongo import MongoClient

from agent.tools import default_registry
from agent.tools.registry import ToolContext
from agent.tools.suggest_budgets import suggestion
from turn_helpers import NOW, make_user

ROOT = Path(__file__).resolve().parents[2]
FIXTURE = json.loads((ROOT / 'shared' / 'fixtures' / 'suggest-budgets.json').read_text(encoding='utf-8'))


def call(mongo, db_name, user, month):
    client = MongoClient(mongo.agent_uri, tz_aware=True)
    try:
        ctx = ToolContext(user_id=user, today=date(2026, 11, 25), language='vi', deadline=time.monotonic() + 30, db=client[db_name])
        return default_registry().call('suggest_budgets', {'month': month}, {}, ctx)
    finally:
        client.close()


@pytest.mark.parametrize('row', FIXTURE['rounding'], ids=lambda row: row['name'])
def test_rounding_rows_of_the_shared_file(row):
    """TC-F14-181 suggestion() on every rounding row of shared/fixtures/suggest-budgets.json gives the row's limit, as suggestedLimit() in services/budgets.js does"""
    assert suggestion(row['totals']) == row['suggested']


@pytest.mark.parametrize('scenario', FIXTURE['scenarios'], ids=lambda scenario: scenario['name'])
def test_scenarios_of_the_shared_file(mongo, world, agent_db, scenario):
    """TC-F14-181 the suggest_budgets tool on every scenario of shared/fixtures/suggest-budgets.json (the Vietnam month edges, drafts, deleted rows, incomes, other users, the new year) gives the scenario's suggestions, in its order, as suggestBudgets() in services/budgets.js does"""
    user, other = make_user(world), make_user(world, email='other@example.com')
    made = {}
    for key, spec in scenario['categories'].items():
        owner = other if spec.get('owner') == 'other' else user
        kind = spec.get('type', 'expense')
        made[key] = (world['categories'].insert_one({'userId': owner, 'type': kind, 'names': {'vi': key, 'en': key}, 'keywords': [], 'deletedAt': NOW if spec.get('deleted') else None}).inserted_id, owner, kind)
    for row in scenario['transactions']:
        category, owner, kind = made[row['category']]
        world['transactions'].insert_one({
            'userId': owner, 'walletId': ObjectId(), 'categoryId': category, 'type': kind, 'amount': row['amount'], 'note': '', 'status': row.get('status', 'confirmed'),
            'occurredAt': datetime.fromisoformat(row['at'].replace('Z', '+00:00')), 'deletedAt': NOW if row.get('deleted') else None})
    result = call(mongo, agent_db.name, user, scenario['month'])
    key_of = {str(category): key for key, (category, _, _) in made.items()}
    assert result.ok
    assert [{'category': key_of[s['categoryId']], 'suggested': s['suggested'], 'months': s['months']} for s in result.data['suggestions']] == scenario['suggestions']


def test_the_file_is_the_one_express_reads():
    """TC-F14-181 the shared file has the pieces both sides rely on: rounding rows of 1, 2 and 3 months, an exact step and one over it, a January scenario and an empty one"""
    totals = [row['totals'] for row in FIXTURE['rounding']]
    assert {len(t) for t in totals} >= {1, 2, 3}
    assert any(t == [50000] and row['suggested'] == 50000 for t, row in zip(totals, FIXTURE['rounding']))
    assert any(t == [50001] and row['suggested'] == 100000 for t, row in zip(totals, FIXTURE['rounding']))
    assert any(s['month'].endswith('-01') for s in FIXTURE['scenarios'])
    assert any(not s['suggestions'] for s in FIXTURE['scenarios'])
