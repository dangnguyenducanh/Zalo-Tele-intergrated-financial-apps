# What the service reads from its environment (agent/.env on the host, docs/06 §6.13). The settings of the earlier design (the local model's address and name, the monthly limit) are not read: a leftover value in agent/.env changes nothing (docs/02 §2.15.3).
import os
from dataclasses import dataclass, field

from pymongo.uri_parser import parse_uri


MIN_SECRET_LENGTH = 32  # `openssl rand -hex 32` (docs/06): the service is on a public tunnel with no rate limit


class ConfigError(Exception):
    """The service must not start. The message names variables, never their values."""


@dataclass(frozen=True)
class Settings:
    agent_secret: str = field(repr=False)  # repr=False: a settings object that lands in a log shows no secret
    mongodb_uri_agent: str = field(repr=False)
    embed_model: str = 'BAAI/bge-m3'  # must have a revision in models.lock
    anthropic_api_key: str | None = field(default=None, repr=False)  # Claude Haiku 5.5, the only model (docs/02 §2.15); unset = no model, the rules answer. repr=False: a settings object in a log shows no key
    openrouter_api_key: str | None = field(default=None, repr=False)  # the same Haiku through OpenRouter; when set it is used instead of anthropic_api_key
    haiku_model: str = 'claude-haiku-5-5'
    trace_max_mb: float = 150  # `turnTraces` is cut back to this size, oldest rows first (docs/02 §2.13.1: the free cluster has 512 MB for everything)

    @classmethod
    def from_env(cls, env=os.environ):
        missing = [name for name in ('AGENT_SECRET', 'MONGODB_URI_AGENT') if not env.get(name, '').strip()]
        if missing:
            raise ConfigError(f'{" and ".join(missing)} must be set in agent/.env: the service never runs open')
        if len(env['AGENT_SECRET'].strip()) < MIN_SECRET_LENGTH:
            raise ConfigError(f'AGENT_SECRET must be at least {MIN_SECRET_LENGTH} characters (openssl rand -hex 32)')
        try:
            parse_uri(env['MONGODB_URI_AGENT'])
        except Exception:  # not chained and not echoed: the string holds the user's password
            raise ConfigError('MONGODB_URI_AGENT is not a MongoDB connection string') from None
        try:
            trace_max = float(env.get('TRACE_MAX_MB', '').strip() or cls.trace_max_mb)
        except ValueError:
            trace_max = 0
        if not trace_max > 0:  # also NaN
            raise ConfigError('TRACE_MAX_MB must be a number above 0 (megabytes)')
        return cls(
            agent_secret=env['AGENT_SECRET'],
            mongodb_uri_agent=env['MONGODB_URI_AGENT'],
            embed_model=env.get('EMBED_MODEL') or cls.embed_model,
            anthropic_api_key=env.get('ANTHROPIC_API_KEY', '').strip() or None,
            openrouter_api_key=env.get('OPENROUTER_API_KEY', '').strip() or None,
            haiku_model=env.get('HAIKU_MODEL', '').strip() or cls.haiku_model,
            trace_max_mb=trace_max,
        )
