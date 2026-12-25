"""One offline Open Code Review run. JSON on stdin -> JSON on stdout.

It needs a repository to search in, so a throwaway one is built from the text in the job: two commits,
before and after the change. The files arrive already stripped of credentials. The key comes in the
CODEBILLI_PROVIDER_KEY environment variable. HOME points into the throwaway folder too, because Open
Code Review writes a session journal there that holds source code.
"""

import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

KEY = os.environ.pop("CODEBILLI_PROVIDER_KEY", "")
PROTOCOL = {"anthropic": "anthropic", "openai": "openai-responses"}  # everything else speaks chat completions
BASE = {
    "anthropic": "https://api.anthropic.com",
    "openai": "https://api.openai.com",
    "deepseek": "https://api.deepseek.com",
    "openrouter": "https://openrouter.ai/api",
    "gemini": "https://generativelanguage.googleapis.com/v1beta/openai",
}
IDENT = ["-c", "user.name=codebilli", "-c", "user.email=codebilli@example.com", "-c", "commit.gpgsign=false",
         "-c", "core.hooksPath=/dev/null", "-c", "core.autocrlf=false"]


def binary() -> str:
    arch = {"arm64": "arm64", "aarch64": "arm64", "x86_64": "x64", "amd64": "x64"}[platform.machine().lower()]
    name = f"ocr-{'darwin' if sys.platform == 'darwin' else 'linux'}-{arch}"
    return str(Path(__file__).parent / "ocr" / "node_modules" / "@alibaba-group" / name / "bin" / "opencodereview")


def safe(path: str) -> bool:
    parts = path.split("/")
    # Its own settings folder could carry rules written by the pull request, so it never gets in.
    return bool(path) and not path.startswith("/") and "\0" not in path and not any(
        p in ("", ".", "..") or p.lower() in (".git", ".opencodereview", ".gitattributes", ".gitmodules") for p in parts)


def write(root: Path, path: str, text: str) -> None:
    target = root / path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text, encoding="utf-8", newline="")


def main() -> dict:
    job = json.load(sys.stdin)
    provider = job["provider"]
    work = Path(tempfile.mkdtemp(prefix="codebilli-ocr-"))
    try:
        repo, home = work / "repo", work / "home"
        repo.mkdir(), home.mkdir()
        env = {"PATH": os.environ["PATH"], "HOME": str(home), "LANG": "C.UTF-8", "TMPDIR": str(work), "GIT_CONFIG_NOSYSTEM": "1"}
        for name in ("SSL_CERT_FILE",):
            if name in os.environ:
                env[name] = os.environ[name]

        def git(*args: str) -> str:
            return subprocess.run(["git", "-C", str(repo), *IDENT, *args], env=env, check=True, capture_output=True, text=True).stdout.strip()

        git("init", "-q", "-b", "main")
        for path, text in job["files"].items():
            if safe(path):
                write(repo, path, text)
        for c in job["changed"]:
            if safe(c["path"]) and c["before"] is None:
                (repo / c["path"]).unlink(missing_ok=True)
            elif safe(c["path"]):
                write(repo, c["path"], c["before"])
        git("add", "-A", "-f"), git("commit", "-qm", "before", "--allow-empty")
        base = git("rev-parse", "HEAD")
        for c in job["changed"]:
            if safe(c["path"]) and c["after"] is None:
                (repo / c["path"]).unlink(missing_ok=True)
            elif safe(c["path"]):
                write(repo, c["path"], c["after"])
        git("add", "-A", "-f"), git("commit", "-qm", "after", "--allow-empty")

        # Local development only: a gateway or a fake server. DeepSeek's address is used as it is.
        url = job.get("baseUrl") or BASE[provider]
        if job.get("baseUrl") and provider == "openrouter" or not job.get("baseUrl") and provider in ("openrouter", "openai"):
            url = url.rstrip("/") + "/v1"
        elif job.get("baseUrl") and provider == "openai":
            url = url.rstrip("/") + "/v1"
        env.update(OCR_LLM_URL=url, OCR_LLM_TOKEN=KEY, OCR_LLM_MODEL=job["model"], OCR_LLM_TIMEOUT="240",
                   OCR_LLM_PROTOCOL=PROTOCOL.get(provider, "openai"))
        if provider == "anthropic":
            env["OCR_LLM_AUTH_HEADER"] = "x-api-key"
        context = work / "context.md"
        context.write_text(job.get("background", ""), encoding="utf-8")
        out = work / "out.json"
        run = subprocess.run(
            [binary(), "review", "--repo", str(repo), "--from", base, "--to", "main", "--format", "json", "--output", str(out),
             "--audience", "agent", "--effort", job.get("effort", "medium"), "--max-tokens-budget", str(job["tokenBudget"]),
             "--concurrency", "4", "--timeout", "8", *(["--background-file", str(context)] if job.get("background") else [])],
            env=env, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=job.get("timeoutSeconds", 900))
        result = json.loads(out.read_text(encoding="utf-8")) if out.exists() and out.stat().st_size else {}
        summary = result.get("summary") or {}
        cached, written = summary.get("cache_read_tokens") or 0, summary.get("cache_write_tokens") or 0
        usage = {"input": summary.get("input_tokens") or 0, "cachedInput": cached, "cacheWrite": written, "output": summary.get("output_tokens") or 0,
                 "calls": (result.get("tool_calls") or {}).get("total") or 0}
        error = None
        if run.returncode and not result.get("comments"):
            # Only a status number may leave: the message can quote the prompt.
            code = re.search(r"\b(40[0-4]|422|429|5\d\d)\b", (run.stderr or "") + str(result.get("message") or "") + json.dumps(result.get("warnings") or []))
            error = {"401": "AuthenticationError", "403": "PermissionDeniedError", "404": "NotFoundError", "429": "RateLimitError", "400": "BadRequestError"}.get(code[1], f"http{code[1]}") if code else "ocr_failed"
        findings = [
            {"path": c.get("path"), "line": c.get("start_line"), "endLine": c.get("end_line"),
             "title": f"{c.get('category') or 'problem'}", "body": c.get("content") or "", "quote": c.get("existing_code") or "", "severity": c.get("severity")}
            for c in result.get("comments") or []
            if c.get("category") not in ("style", "documentation", "test", "maintainability")
        ]
        return {"findings": findings, "usage": usage, "error": error, "partial": bool(summary.get("budget_exceeded")) or result.get("status") not in (None, "complete", "success"), "status": str(result.get("status"))[:40]}
    except subprocess.TimeoutExpired:
        return {"error": "timeout"}
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as exc:
        return {"error": type(exc).__name__}
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    json.dump(main(), sys.stdout)
