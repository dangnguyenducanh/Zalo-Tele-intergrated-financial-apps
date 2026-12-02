# What the service reads from its environment (agent/.env on the GPU host, docs/06 §6.13).
import ipaddress
import os
from dataclasses import dataclass, field
from urllib.parse import urlsplit

from pymongo.uri_parser import parse_uri


MIN_SECRET_LENGTH = 32  # `openssl rand -hex 32` (docs/06): the service is on a public tunnel with no rate limit


class ConfigError(Exception):
    """The service must not start. The message names variables, never their values."""


@dataclass(frozen=True)
class Settings:
    agent_secret: str = field(repr=False)  # repr=False: a settings object that lands in a log shows no secret
    mongodb_uri_agent: str = field(repr=False)
    llm_model: str = 'qwen3.5-2b'  # vLLM's served name; /health reports it
    embed_model: str = 'BAAI/bge-m3'  # must have a revision in models.lock
    vllm_base_url: str | None = None  # vLLM's OpenAI-compatible API on this machine; unset = no model, the rules answer (docs/02 §2.11.4)
    anthropic_api_key: str | None = field(default=None, repr=False)  # Claude Haiku 5.5 (docs/02 §2.14.4); unset = Haiku is not available. repr=False: a settings object in a log shows no key
    haiku_model: str = 'claude-haiku-5-5'
    haiku_monthly_usd: float = 5  # from this month's Haiku spend reaching it, Haiku is off until the Vietnam month ends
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
        vllm = env.get('VLLM_BASE_URL', '').strip() or None
        if vllm and not on_this_machine(vllm):
            raise ConfigError('VLLM_BASE_URL must be an http(s) address on this machine (127.0.0.1): prompts never leave it')
        try:
            trace_max = float(env.get('TRACE_MAX_MB', '').strip() or cls.trace_max_mb)
        except ValueError:
            trace_max = 0
        if not trace_max > 0:  # also NaN
            raise ConfigError('TRACE_MAX_MB must be a number above 0 (megabytes)')
        try:
            monthly = float(env.get('HAIKU_MONTHLY_USD', '').strip() or cls.haiku_monthly_usd)
        except ValueError:
            monthly = 0
        if not monthly > 0:  # also NaN
            raise ConfigError('HAIKU_MONTHLY_USD must be a number above 0 (dollars a month)')
        return cls(
            agent_secret=env['AGENT_SECRET'],
            mongodb_uri_agent=env['MONGODB_URI_AGENT'],
            llm_model=env.get('LLM_MODEL') or cls.llm_model,
            embed_model=env.get('EMBED_MODEL') or cls.embed_model,
            vllm_base_url=vllm,
            anthropic_api_key=env.get('ANTHROPIC_API_KEY', '').strip() or None,
            haiku_model=env.get('HAIKU_MODEL', '').strip() or cls.haiku_model,
            haiku_monthly_usd=monthly,
            trace_max_mb=trace_max,
        )


def on_this_machine(url):
    """An http(s) URL whose host is localhost or a loopback address. The model sees the user's questions, so no other machine may get them."""
    try:
        parts = urlsplit(url)
        host = parts.hostname
        return parts.scheme in ('http', 'https') and bool(host) and (host == 'localhost' or ipaddress.ip_address(host).is_loopback)
    except ValueError:  # a host that is no address, or a port out of range
        return False
