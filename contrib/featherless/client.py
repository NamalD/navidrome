"""Shared Featherless OpenAI-compatible API client with retry, concurrency, and key loading.

Reads FEATHERLESS_API_KEY from the environment or ~/.config/featherless.env.
Never logs or writes the API key to disk.
"""

from __future__ import annotations

import json
import os
import re
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Any

DEFAULT_BASE_URL = "https://api.featherless.ai/v1"
DEFAULT_KEY_FILE = Path.home() / ".config" / "featherless.env"


def load_api_key(key_file: Path | None = None) -> str:
    """Return FEATHERLESS_API_KEY from env or a private env file, or raise RuntimeError."""
    env_val = os.environ.get("FEATHERLESS_API_KEY", "").strip()
    if env_val:
        return env_val

    path = key_file or DEFAULT_KEY_FILE
    if path.exists():
        for raw in path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("export "):
                line = line[len("export ") :].strip()
            if "=" not in line:
                continue
            k, v = line.split("=", 1)
            if k.strip() == "FEATHERLESS_API_KEY":
                val = v.strip().strip('"').strip("'")
                if val:
                    return val

    raise RuntimeError(
        f"FEATHERLESS_API_KEY not found in environment or {path}. "
        f"Create {path} with FEATHERLESS_API_KEY=<your-key> (chmod 600)."
    )


def extract_json(text: str) -> dict[str, Any]:
    """Parse a JSON object from raw model output, tolerating markdown code fences or prose wrappers."""
    cleaned = text.strip()
    # Strip <think>...</think> blocks from reasoning models if present.
    cleaned = re.sub(r"<think>.*?</think>", "", cleaned, flags=re.S).strip()

    fence = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", cleaned, flags=re.S)
    if fence:
        cleaned = fence.group(1).strip()

    try:
        parsed = json.loads(cleaned)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass

    # Fallback: find the outermost {...} object.
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end > start:
        parsed = json.loads(cleaned[start : end + 1])
        if isinstance(parsed, dict):
            return parsed

    raise ValueError(f"Model output did not contain a valid JSON object: {text[:240]!r}")


@dataclass
class FeatherlessClient:
    api_key: str
    base_url: str = DEFAULT_BASE_URL
    timeout: int = 120
    max_retries: int = 5
    backoff_base: float = 2.0

    @classmethod
    def from_env(cls, key_file: Path | None = None, base_url: str | None = None) -> "FeatherlessClient":
        return cls(
            api_key=load_api_key(key_file),
            base_url=(base_url or os.environ.get("FEATHERLESS_BASE_URL") or DEFAULT_BASE_URL).rstrip("/"),
        )

    def _request(self, method: str, path: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        url = f"{self.base_url}/{path.lstrip('/')}"
        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        headers = {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
            "User-Agent": "navidrome-featherless/1.0",
        }

        last_err: Exception | None = None
        for attempt in range(self.max_retries):
            req = urllib.request.Request(url, data=data, headers=headers, method=method)
            try:
                with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                    return json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as e:
                body = ""
                try:
                    body = e.read().decode("utf-8", errors="replace")[:400]
                except Exception:
                    pass
                last_err = RuntimeError(f"HTTP {e.code} from {path}: {body}")
                if e.code in (429, 500, 502, 503, 504) and attempt + 1 < self.max_retries:
                    retry_after = e.headers.get("Retry-After") if e.headers else None
                    sleep_s = float(retry_after) if retry_after and retry_after.isdigit() else self.backoff_base * (2**attempt)
                    time.sleep(min(sleep_s, 30.0))
                    continue
                raise last_err from e
            except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:
                last_err = e
                if attempt + 1 < self.max_retries:
                    time.sleep(min(self.backoff_base * (2**attempt), 20.0))
                    continue
                raise

        assert last_err is not None
        raise last_err

    def list_models(self) -> list[str]:
        """Return available model IDs from /v1/models."""
        res = self._request("GET", "/models")
        items = res.get("data", [])
        return [m["id"] for m in items if isinstance(m, dict) and "id" in m]

    def chat_text(
        self,
        model: str,
        system: str,
        user: str,
        *,
        temperature: float = 0.2,
        max_tokens: int = 1200,
        enable_thinking: bool = False,
    ) -> str:
        payload: dict[str, Any] = {
            "model": model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        if not enable_thinking:
            payload["chat_template_kwargs"] = {"enable_thinking": False}

        last_err: Exception | None = None
        for attempt in range(3):
            res = self._request("POST", "/chat/completions", payload)
            choices = res.get("choices") or []
            if not choices:
                last_err = RuntimeError(f"Empty choices returned by {model}")
            else:
                content = choices[0].get("message", {}).get("content", "")
                if isinstance(content, str) and content.strip():
                    return content
                last_err = RuntimeError(f"Empty message content returned by {model}")
            if attempt < 2:
                time.sleep(2.0 * (attempt + 1))
        assert last_err is not None
        raise last_err

    def chat_json(
        self,
        model: str,
        system: str,
        user: str,
        *,
        temperature: float = 0.15,
        max_tokens: int = 1400,
        parse_retries: int = 2,
    ) -> dict[str, Any]:
        last_err: Exception | None = None
        for attempt in range(parse_retries + 1):
            prompt = user if attempt == 0 else (
                user + "\n\nIMPORTANT: Return ONLY a single valid JSON object. No markdown, no explanation."
            )
            raw = self.chat_text(model, system, prompt, temperature=temperature, max_tokens=max_tokens)
            try:
                return extract_json(raw)
            except Exception as e:
                last_err = e
        assert last_err is not None
        raise last_err
