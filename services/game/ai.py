"""Server-side model transport and validated decisions; browser keys never enter here."""
from __future__ import annotations

import json
import copy
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, HTTPRedirectHandler, build_opener

from .validation import ApiError
from .config import validate_ai_http_headers
from .ai_decision import prepare_decision, decode_decision, corrective_input
from .prompt_tokens import count_tokens


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, url):
        return None


# Like the desktop client, never forward private provider headers to a redirect.
# Keep a named transport boundary so network tests do not need live credentials.
urlopen = build_opener(_NoRedirect).open

def default_decision(prompt):
    if "default_actions" in prompt:
        return prompt["default_actions"]
    actions = prompt.get("actions", [])
    if not actions:
        raise ApiError("当前 AI 提示没有合法动作", 409)
    minimum = max(0, int(prompt.get("min", 1)))
    if minimum == 0:
        return []
    # Prefer ordinary summons and attacks to passing; engine validates all choices.
    def score(action):
        label = str(action.get("label", "")).lower()
        if "通常召唤" in label or "攻击" in label or "attack" in label:
            return 0
        if "特殊召唤" in label:
            return 1
        if "战斗" in label:
            return 2
        if "结束" in label or "取消" in label or "不发动" in label:
            return 9
        return 5
    ordered = sorted(actions, key=score)
    return [a["id"] for a in ordered[:max(1, minimum)]]

def _usage_tokens(data, fallback):
    """Provider totals already include cached input and reasoning output tokens."""
    usage = data.get("usage") if isinstance(data, dict) else None
    if not isinstance(usage, dict):
        return fallback
    for input_key, output_key in (("input_tokens", "output_tokens"),
                                  ("prompt_tokens", "completion_tokens")):
        input_tokens, output_tokens = usage.get(input_key), usage.get(output_key)
        if all(type(value) is int and value >= 0 for value in (input_tokens, output_tokens)):
            return input_tokens + output_tokens
    total = usage.get("total_tokens")
    return total if type(total) is int and total >= 0 else fallback


def _estimate_prompt(payload, output_limit):
    remainder = {key: value for key, value in payload.items() if key not in ("input", "instructions")}
    content = count_tokens(str(payload.get("input", ""))) + count_tokens(str(payload.get("instructions", ""))) + count_tokens(json.dumps(remainder, ensure_ascii=False, separators=(",", ":")))
    return content + (content + 19) // 20 + 1024 + output_limit


def _prompt_budget(payload, limit, output_limit):
    """Mac budget: preserve current evidence and trim only oldest typed history."""
    def estimate():
        return _estimate_prompt(payload, output_limit)
    if estimate() <= limit:
        return
    try:
        value = json.loads(payload["input"])
        history = value["state"]["duel_history"]
        original = copy.deepcopy(history["events"])
        if not isinstance(original, list) or not original:
            raise ValueError()
    except (KeyError, TypeError, ValueError):
        raise ApiError("当前局面、卡组和候选已超过上下文上限，请提高高级配置中的上下文上限", 502) from None
    omitted = history.get("omitted_events", 0)
    omitted = omitted if type(omitted) is int else 0
    def drop(count):
        history.update(events=original[count:], omitted_events=omitted + count, complete=False, truncation_reason="total_prompt_budget")
        payload["input"] = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    drop(len(original))
    if estimate() > limit:
        raise ApiError("当前局面、卡组和候选已超过上下文上限，请提高高级配置中的上下文上限", 502)
    low, high = 1, len(original)
    while low < high:
        middle = (low + high) // 2
        drop(middle)
        if estimate() <= limit:
            high = middle
        else:
            low = middle + 1
    drop(low)
    while estimate() > limit and low < len(original):
        low += 1
        drop(low)
    if estimate() > limit:
        raise ApiError("上下文上限不足", 502)


def _merge_body(target, extra):
    """JObject.Merge semantics used by Mac: merge objects, replace arrays/null."""
    for key, value in extra.items():
        if isinstance(target.get(key), dict) and isinstance(value, dict):
            _merge_body(target[key], value)
        else:
            target[key] = copy.deepcopy(value)


def model_text(config, system, content, json_output=False, history=None, *, schema=None, quota=None, user_id=None):
    target = urlsplit(config["base_url"].strip())
    if target.scheme not in ("http", "https") or not target.netloc or target.username or target.password or target.query or target.fragment:
        raise ApiError("服务端模型地址格式不正确", 502)
    path = target.path.rstrip("/") or "/v1"
    base = target._replace(path=path, query="", fragment="").geturl()
    api = config.get("api", "responses")
    max_output = min(128000, max(128, int(config.get("max_output_tokens", 4096))))
    timeout = min(600, max(5, int(config.get("timeout", 90))))
    if json_output and schema is None:
        # Responses gateways validate JSON mode against input messages and
        # may exclude the separate instructions field from that check.
        content = "请只返回 JSON 对象。\n" + content
    if api == "responses":
        endpoint = base if base.endswith("/responses") else base + "/responses"
        model_input = [*history, {"role": "user", "content": content}] if history else content
        payload = {"model": config["model"], "instructions": system, "input": model_input,
                   "store": False, "stream": False, "max_output_tokens": max_output}
        if schema is not None:
            payload["text"] = {"format": {"type": "json_schema", "name": "duel_decision", "strict": True, "schema": copy.deepcopy(schema)}}
        elif json_output:
            payload["text"] = {"format": {"type": "json_object"}}
    else:
        endpoint = base if base.endswith("/chat/completions") else base + "/chat/completions"
        payload = {"model": config["model"], "messages": [{"role": "system", "content": system}, *(history or []), {"role": "user", "content": content}],
                   "stream": False, "max_completion_tokens": max_output}
        if schema is not None:
            payload["response_format"] = {"type": "json_schema", "json_schema": {"name": "duel_decision", "strict": True, "schema": copy.deepcopy(schema)}}
            payload["store"] = False
        elif json_output:
            payload["response_format"] = {"type": "json_object"}
    if schema is not None:
        effort = config.get("reasoning_effort", "low")
        if effort:
            payload["reasoning" if api == "responses" else "reasoning_effort"] = {"effort": effort} if api == "responses" else effort
        extra = config.get("extra_body", {})
        reserved = {"model", "input", "instructions", "text", "stream", "store", "tools", "tool_choice", "previous_response_id", "conversation", "background", "messages", "response_format"}
        if not isinstance(extra, dict) or any(not isinstance(key, str) or key.lower() in reserved for key in extra):
            raise ApiError("服务端模型额外参数不能覆盖模型、对战输入、输出格式或会话设置", 502)
        _merge_body(payload, extra)
        if api == "responses":
            actual_output = payload.get("max_output_tokens")
            if type(actual_output) is not int or not 128 <= actual_output <= 128000:
                raise ApiError("实际输出上限应在 128～128000 tokens 之间", 502)
            max_output = actual_output
            _prompt_budget(payload, int(config.get("prompt_budget_tokens", 200000)), max_output)
        else:
            actual_output = payload.get("max_completion_tokens")
            if type(actual_output) is not int or not 128 <= actual_output <= 128000:
                raise ApiError("实际输出上限应在 128～128000 tokens 之间", 502)
            max_output = actual_output
            # Budget the actual chat messages/schema while retaining the same
            # typed-history-only truncation contract as the Responses route.
            budget_input = {"instructions": system, "input": content,
                            **{key: value for key, value in payload.items() if key != "messages"}}
            if history:
                budget_input["messages"] = payload["messages"][1:-1]
            _prompt_budget(budget_input, int(config.get("prompt_budget_tokens", 200000)), max_output)
            payload["messages"][-1]["content"] = budget_input["input"]
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    if config.get("sk"):
        headers["Authorization"] = "Bearer " + config["sk"]
    try:
        custom_headers = validate_ai_http_headers(config.get("http_headers", {}))
    except ValueError:
        raise ApiError("服务端模型请求头配置不正确", 502) from None
    for name, content in custom_headers.items():
        previous = next((key for key in headers if key.lower() == name.lower()), None)
        if previous:
            del headers[previous]
        headers[name] = content
    encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    request = Request(endpoint, data=encoded, headers=headers, method="POST")
    # A UTF-8 byte bound covers text tokenizers without depending on a model's
    # tokenizer. Extra framing and the explicit output limit are held atomically
    # before I/O, so concurrent rooms cannot spend the same remaining allowance.
    reserved_tokens = len(encoded) + 1024 + max_output
    reservation = None
    if quota is not None:
        if not isinstance(user_id, str) or not user_id or user_id.startswith("ai:"):
            raise ApiError("当前模型请求缺少有效的玩家账号", 409)
        reservation = quota.reserve(user_id, reserved_tokens, timeout=timeout)
    try:
        with urlopen(request, timeout=timeout) as response:
            raw = response.read(2 * 1024 * 1024)
    except HTTPError as error:
        status = error.code
        error.close()
        if reservation is not None:
            quota.release(reservation)
        raise ApiError(f"服务端模型返回 HTTP {status}，请检查服务端 AI 配置", 502) from None
    except (URLError, TimeoutError, OSError, ValueError):
        if reservation is not None:
            quota.release(reservation)
        raise ApiError("服务端模型请求失败，请检查服务端 AI 配置及网络", 502) from None
    try:
        data = json.loads(raw)
    except (ValueError, UnicodeError):
        # HTTP success can still contain malformed output. It consumed upstream
        # work and is charged conservatively rather than becoming a free retry.
        if reservation is not None:
            quota.settle(reservation, reserved_tokens)
        raise ApiError("模型未返回可读回复，请重试", 502) from None
    if reservation is not None:
        quota.settle(reservation, _usage_tokens(data, reserved_tokens))
    try:
        if api == "responses":
            if not isinstance(data, dict):
                raise ValueError()
            status = data.get("status")
            if status == "incomplete":
                raise ApiError("AI 输出未完成，请提高输出上限或降低思考强度", 502)
            if status is not None and status != "completed":
                raise ApiError("AI 服务未完成请求，请检查模型和服务配置", 502)
            parts = [part for item in data.get("output", []) if isinstance(item, dict) and item.get("type") in (None, "message") for part in item.get("content", []) if isinstance(part, dict)]
            if any(part.get("type") == "refusal" for part in parts):
                raise ApiError("AI 拒绝了本次对战决策", 502)
            answer = "".join(part["text"] for part in parts if part.get("type") == "output_text" and isinstance(part.get("text"), str)) or data.get("output_text", "")
        else:
            choice = data["choices"][0]
            if choice.get("finish_reason") == "length":
                raise ApiError("AI 输出未完成，请提高输出上限或降低思考强度", 502)
            if choice.get("finish_reason") == "content_filter" or choice.get("message", {}).get("refusal"):
                raise ApiError("AI 拒绝了本次对战决策", 502)
            answer = choice["message"]["content"]
        if isinstance(answer, list):
            if any(isinstance(part, dict) and part.get("type") == "refusal" for part in answer):
                raise ApiError("AI 拒绝了本次对战决策", 502)
            answer = "".join(part.get("text", "") for part in answer if isinstance(part, dict))
        if not isinstance(answer, str) or not answer.strip() or len(answer) > 262144:
            raise ValueError()
        return answer.strip()
    except (KeyError, TypeError, ValueError, AttributeError):
        raise ApiError("模型未返回可读回复，请重试", 502) from None

def model_decision(config, state, profile, *, validate=None, quota=None, user_id=None):
    try:
        contract = prepare_decision(state, profile)
    except (KeyError, TypeError, ValueError, AttributeError):
        raise ApiError("当前 AI 提示没有满足约束的合法动作", 502) from None
    if "automatic" in contract:
        try:
            return decode_decision(contract, contract["automatic"]["answer"], validate)
        except ValueError:
            raise ApiError("当前 AI 提示没有满足约束的合法动作", 502) from None
    model_input = contract["input"]
    for _ in range(3):
        answer = model_text(config, contract["instructions"], json.dumps(model_input, ensure_ascii=False, separators=(",", ":")),
                            schema=contract["schema"], quota=quota, user_id=user_id)
        try:
            return decode_decision(contract, answer, validate)
        except (KeyError, TypeError, ValueError, AttributeError) as error:
            model_input = corrective_input(contract, answer, error)
    raise ApiError("AI 连续返回不合法的选择，对战已停止。请重试或调整模型", 502)
