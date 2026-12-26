"""One offline PR-Agent review. JSON on stdin -> JSON on stdout.

PR-Agent runs in plain-diff mode: it has no GitHub access and publishes nothing. The provider key
arrives in the CODEBILLI_PROVIDER_KEY environment variable, never in argv or in the job JSON.
"""

import json
import os
import re
import shutil
import sys
import tempfile

# Decided before PR-Agent is imported: bundled price map, no telemetry.
os.environ["LITELLM_LOCAL_MODEL_COST_MAP"] = "True"
KEY = os.environ.pop("CODEBILLI_PROVIDER_KEY", "")

KEY_SETTING = {
    "anthropic": "anthropic.key",
    "openai": "openai.key",
    "deepseek": "openai.key",
    "openrouter": "openai.key",
    "gemini": "google_ai_studio.gemini_api_key",
}
# DeepSeek and OpenRouter speak the OpenAI protocol, so they use that route with their own address.
OPENAI_COMPATIBLE = {"deepseek": "https://api.deepseek.com", "openrouter": "https://openrouter.ai/api"}
MODEL_PREFIX = {"anthropic": "anthropic/", "openai": "openai/", "deepseek": "openai/", "gemini": "gemini/", "openrouter": "openai/"}
PROVIDER_ERROR = re.compile(r"\b(AuthenticationError|PermissionDeniedError|NotFoundError|RateLimitError|BadRequestError|"
                            r"ContextWindowExceededError|InternalServerError|ServiceUnavailableError|APIConnectionError|UnprocessableEntityError|APIStatusError|"
                            r"APIError|Timeout)\b")
SAFE_ERROR = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,60}$")


# OpenRouter passes a request on to many companies. Only those that neither keep nor train on it may get code.
PRIVATE_HOSTS = {"data_collection": "deny", "zdr": True}


def on_openrouter(thinking: bool) -> None:
    """PR-Agent has no setting for this and refuses it in litellm.extra_body, so it is added to every call it makes.

    Fails when the call is no longer where we expect it: better no review than code sent to the wrong company.
    """
    import litellm
    from pr_agent.algo.ai_handlers import litellm_ai_handler as handler

    original = handler.acompletion

    async def private(*args, **kwargs):
        body = dict(kwargs.get("extra_body") or {})
        body["provider"] = {**(body.get("provider") or {}), **PRIVATE_HOSTS}
        if not thinking:
            body["reasoning"] = {"enabled": False}
            kwargs.pop("reasoning_effort", None)
        return await original(*args, **{**kwargs, "extra_body": body})

    handler.acompletion = litellm.acompletion = private


def main() -> dict:
    job = json.load(sys.stdin)
    provider = job["provider"]
    # PR-Agent reads .pr_agent.toml from the working directory's repository. Run somewhere empty.
    work = tempfile.mkdtemp(prefix="codebilli-")
    os.chdir(work)
    diff_path, out_path = os.path.join(work, "pr.diff"), os.path.join(work, "review.json")
    with open(diff_path, "w", encoding="utf-8") as fh:
        fh.write(job["diff"])

    from pr_agent import cli
    from pr_agent.algo import run_details
    from pr_agent.config_loader import get_settings
    from pr_agent.log import get_logger

    # Its log lines can hold prompt text. Keep only the name of the last provider error.
    seen = {"error": None}

    def sink(message):
        names = PROVIDER_ERROR.findall(str(message))
        if names:
            seen["error"] = names[-1]

    get_logger().remove()
    get_logger().add(sink, level="DEBUG", format="{message} {exception}")

    usage = {"input": 0, "cachedInput": 0, "cacheWrite": 0, "output": 0, "calls": 0}
    original = run_details.add_token_usage

    def record(value):
        details = run_details.RunDetails()
        token = run_details._run_details.set(details)
        try:
            original(value)
        finally:
            run_details._run_details.reset(token)
        usage["calls"] += 1
        usage["input"] += details.prompt_tokens
        usage["cachedInput"] += details.cache_read_tokens
        usage["cacheWrite"] += details.cache_creation_tokens
        usage["output"] += details.completion_tokens
        original(value)

    run_details.add_token_usage = record

    settings = get_settings()
    options = {
        "config.model": MODEL_PREFIX[provider] + job["model"],
        "config.fallback_models": [],
        "config.num_retries": 0,
        "config.retry_same_model_on_timeout": False,
        "config.ai_timeout": job.get("timeoutSeconds", 240),
        "config.max_model_tokens": job["maxInputTokens"],
        "config.custom_model_max_tokens": job["maxInputTokens"],
        "config.max_output_tokens": job["maxOutputTokens"],
        "config.max_description_tokens": job.get("maxContextTokens", 12000),
        "config.reasoning_effort": job.get("effort", "medium"),
        "config.enable_claude_adaptive_thinking": provider == "anthropic",
        "config.use_repo_settings_file": False,
        "config.use_global_settings_file": False,
        "config.propagate_command_errors": True,
        "config.repo_context_files": [],
        "config.verbosity_level": 0,
        "pr_reviewer.num_max_findings": job.get("maxFindings", 8),
        "pr_reviewer.require_tests_review": False,
        "pr_reviewer.require_estimate_effort_to_review": False,
        "pr_reviewer.require_security_review": False,
        "pr_reviewer.require_ticket_analysis_review": False,
        "pr_reviewer.enable_risk_checks": False,
        "pr_reviewer.persistent_finding_state": False,
        "pr_reviewer.min_finding_confidence": 1,
        "pr_reviewer.extra_instructions": job.get("rules", ""),
        "plain_diff.title": job.get("title", ""),
        "plain_diff.description": job.get("description", ""),
        KEY_SETTING[provider]: KEY,
    }
    base = job.get("baseUrl") or OPENAI_COMPATIBLE.get(provider)
    if base and provider in ("openai", "deepseek", "openrouter"):
        options["openai.api_base"] = base if provider == "deepseek" else base + "/v1"
    elif base:
        os.environ["ANTHROPIC_API_BASE" if provider == "anthropic" else "GEMINI_API_BASE"] = base
    if provider == "openrouter":
        on_openrouter(job.get("thinking", True))
    for name, value in options.items():
        settings.set(name, value)

    error = None
    try:
        code = cli.run(["--diff-file", diff_path, "--json-output", out_path, "review"])
        if code:
            error = seen["error"] or "engine_failed"
    except SystemExit:
        error = "engine_exit"
    except Exception as exc:  # the message can quote the prompt, so only the type leaves
        name = type(exc).__name__
        error = name if SAFE_ERROR.match(name) else "engine_error"

    review = {}
    if os.path.exists(out_path):
        with open(out_path, encoding="utf-8") as fh:
            review = json.load(fh)
    elif error is None:
        error = "no_output"
    os.chdir("/")
    shutil.rmtree(work, ignore_errors=True)

    body = review.get("review", review)
    issues = body.get("key_issues_to_review") or []
    findings = [
        {
            "path": str(i.get("relevant_file") or "").strip(),
            "line": i.get("start_line"),
            "endLine": i.get("end_line"),
            "title": str(i.get("issue_header") or "").strip(),
            "body": str(i.get("issue_content") or "").strip(),
            "quote": i.get("existing_code") if isinstance(i.get("existing_code"), str) else "",
            "confidence": i.get("confidence"),
        }
        for i in issues
        if isinstance(i, dict)
    ]
    return {"findings": findings, "usage": usage, "error": error}


if __name__ == "__main__":
    # PR-Agent prints the review to stdout; keep stdout for our JSON only.
    real_stdout = os.dup(1)
    os.dup2(os.open(os.devnull, os.O_WRONLY), 1)
    result = main()
    with os.fdopen(real_stdout, "w", encoding="utf-8") as out:
        json.dump(result, out)
