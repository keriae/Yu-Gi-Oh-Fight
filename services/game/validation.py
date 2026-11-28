"""Shared HTTP-facing validation and safe application errors."""
from __future__ import annotations

class ApiError(Exception):
    def __init__(self, message, status=400):
        self.message, self.status = str(message), status
        super().__init__(self.message)

def safe_text(value, field, maximum=120, default=""):
    if value is None:
        value = default
    if not isinstance(value, str) or len(value) > maximum or "\x00" in value:
        raise ApiError(f"{field} 格式不正确（最多 {maximum} 字）")
    return value.strip()

def strict_fields(body, allowed):
    if set(body) - set(allowed):
        raise ApiError("请求包含不支持的字段；模型密钥只能保存在浏览器本地")

def presentation_flag(body):
    enabled = body.get("presentation_sync", False)
    if type(enabled) is not bool:
        raise ApiError("presentation_sync 需为布尔值")
    return enabled
