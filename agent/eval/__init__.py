# The evals and the load test of the agent service (docs/07 §7.9.6, §7.9.7): `python -m agent.eval skills | load`. They run by hand on the agent host against a
# throwaway MongoDB; CI only tests the runners themselves, with the fake model and a local mongod (agent/tests/test_eval.py).
